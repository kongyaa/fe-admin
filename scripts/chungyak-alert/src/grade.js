// 청약 등급(로또청약, 고려, 안전마진 없음, 패스, 판정 보류). 외부 호출과 파일 입출력이 없는 순수 함수만 둔다.
// 내부 판정(STATUS, src/lotto.js)에서 파생하는 값이라 알림과 로또 판정은 이 값을 보지 않는다. 기준은 docs/SETUP.md의 9장을 참고한다.
import { STATUS, WEAK_ALERT_MARK } from './lotto.js';
import { CONFIDENCE, brandTier, restrictedType } from './market-estimate.js';

export const GRADE = {
  LOTTO: '로또청약',
  CONSIDER: '고려',
  NO_MARGIN: '안전마진 없음',
  PASS: '패스',
  HOLD: '판정 보류',
};

// 주간 메일 구역 순서. 패스는 싣지 않는다.
export const WEEKLY_GRADES = [GRADE.LOTTO, GRADE.CONSIDER, GRADE.NO_MARGIN, GRADE.HOLD];

// 등급별 Notion 선택지 색. 새로 만들거나 없는 선택지를 더할 때만 쓴다.
export const GRADE_COLORS = {
  [GRADE.LOTTO]: 'orange',
  [GRADE.CONSIDER]: 'green',
  [GRADE.NO_MARGIN]: 'yellow',
  [GRADE.PASS]: 'red',
  [GRADE.HOLD]: 'gray',
};

// 로그 건수의 이름. 건수만 남긴다.
export const GRADE_COUNT_NAMES = {
  [GRADE.LOTTO]: 'grade_lotto',
  [GRADE.CONSIDER]: 'grade_consider',
  [GRADE.NO_MARGIN]: 'grade_no_margin',
  [GRADE.PASS]: 'grade_pass',
  [GRADE.HOLD]: 'grade_hold',
};

// 기준에 공식 표준은 없다. config.json의 grade가 없거나 숫자가 아니면 이 값을 쓴다.
export const GRADE_DEFAULTS = {
  positiveMinRate: 0.03,
  considerMinRate: -0.03,
  passMaxRate: -0.1,
  considerMinQuality: 2,
  stationMaxMinutes: 10,
  minUnits: 300,
  minTrades: 50,
};

export function gradeSettings(grade) {
  const given = grade !== null && typeof grade === 'object' && !Array.isArray(grade) ? grade : {};
  return Object.fromEntries(Object.entries(GRADE_DEFAULTS).map(([name, fallback]) => [name, Number.isFinite(given[name]) ? given[name] : fallback]));
}

// 저장된 Notion 값(옛 `로또 여부` 값 포함)을 내부 판정으로 읽는다. 알림과 이전 로또 유지가 이 값을 쓴다.
// 로또청약과 옛 값 로또는 로또다. 고려, 안전마진 없음, 패스는 로또가 아닌 아님으로 본다. 모르는 값은 null이다.
const STORED_STATUS = {
  로또청약: STATUS.LOTTO,
  로또: STATUS.LOTTO,
  고려: STATUS.NOT,
  '안전마진 없음': STATUS.NOT,
  패스: STATUS.NOT,
  '판정 보류': STATUS.UNDETERMINED,
  아님: STATUS.NOT,
  '확인 필요': STATUS.CHECK,
  '판별 불가': STATUS.UNDETERMINED,
  '대상 외': STATUS.OUT_OF_SCOPE,
};

export const statusFromStored = (name) => STORED_STATUS[name] ?? null;

// 저장된 행이 근거 약함·큰 마진 알림 대상인지. Notion 열을 늘리지 않으려고 판별 근거의 표시(WEAK_ALERT_MARK)로 알아본다.
// 등급이 판정 보류(옛 값 확인 필요 포함)일 때만 본다. 로또청약 등 다른 등급의 근거에 같은 말이 있어도 알림 대상이 아니다.
export function weakAlertFromStored(name, reasonText) {
  const status = statusFromStored(name);
  if (status !== STATUS.UNDETERMINED && status !== STATUS.CHECK) return false;
  return typeof reasonText === 'string' && reasonText.includes(WEAK_ALERT_MARK);
}

// 저장된 값에서 읽는 등급. 옛 값은 알 수 있는 만큼만 옮긴다. 옛 아님은 어느 등급인지 몰라 null이다.
const STORED_GRADE = {
  로또청약: GRADE.LOTTO,
  로또: GRADE.LOTTO,
  고려: GRADE.CONSIDER,
  '안전마진 없음': GRADE.NO_MARGIN,
  패스: GRADE.PASS,
  '판정 보류': GRADE.HOLD,
  '확인 필요': GRADE.HOLD,
  '판별 불가': GRADE.HOLD,
  '대상 외': GRADE.HOLD,
};

export const gradeFromStored = (name) => STORED_GRADE[name] ?? null;

// 내부 판정만 있고 등급을 계산하지 않은 경우의 등급. 아님은 세 등급 중 어느 것인지 몰라 null이다.
const STATUS_GRADE = {
  [STATUS.LOTTO]: GRADE.LOTTO,
  [STATUS.CHECK]: GRADE.HOLD,
  [STATUS.UNDETERMINED]: GRADE.HOLD,
  [STATUS.OUT_OF_SCOPE]: GRADE.HOLD,
};

export const gradeFromStatus = (status) => STATUS_GRADE[status] ?? null;

const isNumber = Number.isFinite;

// 소수 둘째 자리까지 적는다. -3.04%가 기준(-3%) 아래인데 -3.0%로 읽히지 않게 한다.
const ratePercent = (rate) => `${rate >= 0 ? '+' : ''}${(Math.round(rate * 10000) / 100).toFixed(2)}%`;

// 입지: 서울이거나 입력한 역 도보(분)가 기준 이하. 역 도보는 사용자가 Notion에 입력한 값이다.
function locationItem({ notice, walkMinutes }, settings) {
  const label = '입지';
  if (notice.region === '서울') return { label, ok: true, text: '서울' };
  if (!isNumber(walkMinutes)) return { label, ok: false, text: '자료 없음(역 도보 미입력)' };
  return { label, ok: walkMinutes <= settings.stationMaxMinutes, text: `역 도보 ${walkMinutes}분` };
}

// 공급 세대수를 보지 않는 종류. 무순위·잔여세대와 임의공급은 성격상 공급 세대수가 적어 거래 건수만 본다.
const UNITS_EXEMPT = { remainder: '무순위라', arbitrary: '임의공급이라' };

// 규모·환금성: 이 공고의 공급 세대수(단지 전체 규모가 아님)와 시세 추정에 쓴 거래 건수가 모두 기준 이상이어야 한다.
// 무순위·잔여세대와 임의공급은 거래 건수만 본다. 근거에 공급 세대수를 제외했다고 적는다.
function scaleItem({ evaluation, notice }, settings) {
  const label = '규모·환금성';
  const trades = isNumber(evaluation.tradeSamples) ? evaluation.tradeSamples : null;
  const tradesOk = trades !== null && trades >= settings.minTrades;
  const tradesText = trades === null ? '거래 자료 없음' : `거래 ${trades}건`;
  const exempt = UNITS_EXEMPT[notice.kind];
  if (exempt) return { label, ok: tradesOk, text: `${tradesText} (공급 세대수는 ${exempt} 제외)` };
  const units = isNumber(notice.supplyUnits) ? notice.supplyUnits : null;
  const unitsOk = units !== null && units >= settings.minUnits;
  const unitsText = units === null ? '공급 세대수 자료 없음' : `공급 세대수 ${units}`;
  const ok = unitsOk && tradesOk;
  if (ok) return { label, ok, text: `${unitsText}, ${tradesText}` };
  const failed = [unitsOk ? null : unitsText, tradesOk ? null : tradesText].filter(Boolean);
  return { label, ok, text: failed.join(', ') };
}

// 브랜드: 단지명과 시공사로 본 등급이 상위나 중위. 기존 시세 보정과 같은 분류(brandTier)다.
function brandItem({ notice }, config) {
  const label = '브랜드';
  if (!notice.name && !notice.builder) return { label, ok: false, text: '자료 없음' };
  const tier = brandTier({ name: notice.name, builder: notice.builder }, config.market.adjustment.brand);
  return { label, ok: tier === 'top' || tier === 'mid', text: '' };
}

// 품질 점수(0~3). 자료가 없는 항목은 0점이고 근거에 자료 없음으로 적는다.
export function qualityOf(input, config) {
  const settings = gradeSettings(config.grade);
  const items = [locationItem(input, settings), scaleItem(input, settings), brandItem(input, config)];
  return { score: items.filter((item) => item.ok).length, items };
}

const itemText = (item) => `${item.label} ${item.ok ? '✓' : '✗'}${item.text ? ` ${item.text}` : ''}`;

// 판정에 쓴 신뢰도. 분양권·역 정보 조회 실패로만 내려간 값은 내려가기 전 값이다(로또 판정과 같은 기준, src/lotto.js).
const confidenceOf = (evaluation) => evaluation.effectiveConfidence ?? evaluation.confidence;

// 판정 보류 사유 코드. 로그 건수 grade_hold_<코드>의 이름이다. low_confidence는 세부(HOLD_LOW)를 함께 센다.
export const HOLD = {
  RESTRICTED: 'restricted',
  UNDETERMINED: 'undetermined',
  OUT_OF_SCOPE: 'out_of_scope',
  NO_ESTIMATE: 'no_estimate',
  LOW_CONFIDENCE: 'low_confidence',
  NO_RATE: 'no_rate',
  UPSIDE: 'upside',
};

// 신뢰도 하의 세부. 같은 단지 표본 부족, 비교 단지 동네 불일치, 시군구 범위, 연식, 지번(법정동) 읽기 실패, 그 밖(표본·오차 기준 미달).
export const HOLD_LOW = {
  SAME_SAMPLES: 'same_samples',
  LOCAL_MISMATCH: 'local_mismatch',
  SIGUNGU_SCOPE: 'sigungu_scope',
  AGE: 'age',
  JIBUN: 'jibun',
  OTHER: 'other',
};

// 로그 건수 이름 전체. main이 0으로 시작해 센다.
export const HOLD_COUNT_NAMES = [
  ...Object.values(HOLD).map((code) => `grade_hold_${code}`),
  ...Object.values(HOLD_LOW).map((sub) => `grade_hold_low_${sub}`),
];

const LOW_TEXT = {
  [HOLD_LOW.SAME_SAMPLES]: '같은 단지 표본 부족',
  [HOLD_LOW.LOCAL_MISMATCH]: '비교 단지 동네 불일치',
  [HOLD_LOW.SIGUNGU_SCOPE]: '시군구 범위',
  [HOLD_LOW.AGE]: '연식',
  [HOLD_LOW.JIBUN]: '지번 실패',
  [HOLD_LOW.OTHER]: '표본·오차 기준 미달',
};

// 신뢰도 하의 세부들(앞이 주된 까닭). evidence는 판정이 남긴 근거 요약(src/lotto.js의 evidenceOf)이다. 없으면(예전 값) 빈 목록이다.
// 지번 실패는 법정동을 못 읽어 위치를 모를 때 맨 앞에, 지번만 못 읽었을 때(같은 단지를 지번으로 찾지 못함)는 뒤에 둔다.
export function lowConfidenceCauses(evidence) {
  if (!evidence) return [];
  if (evidence.path === 'same') return [HOLD_LOW.SAME_SAMPLES];
  const gate = evidence.gate ?? [];
  const causes = [];
  if (gate.includes('noLocality') || evidence.jibun === 'noPlace') causes.push(HOLD_LOW.JIBUN);
  if (gate.includes('localShare')) causes.push(HOLD_LOW.LOCAL_MISMATCH);
  if (gate.includes('scope') || evidence.townWide) causes.push(HOLD_LOW.SIGUNGU_SCOPE);
  if (gate.includes('age') || evidence.ageStep > 0) causes.push(HOLD_LOW.AGE);
  if (evidence.jibun === 'unparsed' && !causes.includes(HOLD_LOW.JIBUN)) causes.push(HOLD_LOW.JIBUN);
  return causes.length > 0 ? causes : [HOLD_LOW.OTHER];
}

// 신뢰도 하 사유의 괄호 안. 세부 이름에 같은 단지 창이나 공고 동 소속 단지 수를 붙인다.
function lowDetail(causes, evidence) {
  return causes.map((cause) => {
    if (cause === HOLD_LOW.SAME_SAMPLES && evidence?.windowMonths) return `${LOW_TEXT[cause]}: ${evidence.windowMonths}개월 창`;
    if (cause === HOLD_LOW.LOCAL_MISMATCH && isNumber(evidence?.local) && isNumber(evidence?.total)) return `${LOW_TEXT[cause]}: 공고 동 소속 ${evidence.local}/${evidence.total}`;
    return LOW_TEXT[cause];
  }).join(', ');
}

// 증거가 약해 등급을 정하지 않는 까닭. 없으면 null이고, 있으면 { code, sub, text }다. 약한 근거로 패스, 안전마진 없음, 고려를 내지 않는다.
function holdReason({ evaluation, notice }, config) {
  const restricted = restrictedType(notice, config.market);
  if (restricted) return { code: HOLD.RESTRICTED, text: `제한 유형(${restricted})` };
  if (evaluation.status === STATUS.UNDETERMINED) return { code: HOLD.UNDETERMINED, text: '판별 불가' };
  if (evaluation.status === STATUS.OUT_OF_SCOPE) return { code: HOLD.OUT_OF_SCOPE, text: '대상 외' };
  if (!isNumber(evaluation.margin)) return { code: HOLD.NO_ESTIMATE, text: '시세 추정 없음' };
  const confidence = confidenceOf(evaluation);
  if (confidence !== CONFIDENCE.MID && confidence !== CONFIDENCE.HIGH) {
    const causes = confidence === CONFIDENCE.LOW ? lowConfidenceCauses(evaluation.evidence) : [];
    const detail = causes.length > 0 ? `(${lowDetail(causes, evaluation.evidence)})` : '';
    return { code: HOLD.LOW_CONFIDENCE, sub: causes[0] ?? null, text: `시세 신뢰도 ${confidence ?? '없음'}${detail}` };
  }
  if (!isNumber(evaluation.marginRate)) return { code: HOLD.NO_RATE, text: '마진율 없음' };
  return null;
}

// 시세 상향 가능성 사유. 같은 시군구 분양권·입주권 ㎡당 중위가가 추정보다 크게 높아 패스·안전마진 없음을 믿기 어렵다.
const upsideText = (upside) => `시세 상향 가능성(같은 시군구 분양권·입주권 ㎡당 중위가가 추정의 ${upside.ratio.toFixed(2)}배, ${upside.samples}건), 직접 확인`;

// 등급을 정한다. 결과는 { grade, detail, line }이다. detail은 근거 요약(주간 메일에 쓴다), line은 판별 근거 끝에 붙일 한 줄이다.
// 품질을 쟀으면 quality도 있다.
// 입력: evaluation(status, margin, marginRate, confidence, effectiveConfidence, tradeSamples), notice(kind, region, supplyUnits, builder, name, houseSecd, typeLabel),
// walkMinutes(저장된 역 도보 분), config(grade, market). 로또의 마진 기준은 쓰지 않는다. 로또는 이미 정한 status다.
// 로또청약은 정확히 STATUS.LOTTO다. 안전 마진과 마진율 기준은 판정(src/lotto.js)이 이미 적용했다.
export function gradeNotice({ evaluation, notice, walkMinutes = null, config }) {
  const result = (grade, detail, extra = {}) => ({ grade, detail, line: `등급: ${grade}${detail ? ` (${detail})` : ''}`, ...extra });
  if (evaluation.status === STATUS.LOTTO) return result(GRADE.LOTTO, isNumber(evaluation.marginRate) ? `마진율 ${ratePercent(evaluation.marginRate)}` : '');
  const why = holdReason({ evaluation, notice }, config);
  if (why) return result(GRADE.HOLD, why.text, { holdCode: why.code, holdSub: why.sub ?? null });

  const settings = gradeSettings(config.grade);
  const quality = qualityOf({ evaluation, notice, walkMinutes }, config);
  const rate = evaluation.marginRate;
  let grade;
  // 마진율이 양수로 뚜렷하면(positiveMinRate) 품질과 무관하게 고려다. 시세 수준(-3% ~ +3%)일 때만 품질로 가른다.
  if (rate >= settings.positiveMinRate) grade = GRADE.CONSIDER;
  else if (rate >= settings.considerMinRate) grade = quality.score >= settings.considerMinQuality ? GRADE.CONSIDER : GRADE.NO_MARGIN;
  else if (rate >= settings.passMaxRate) grade = quality.score === 0 ? GRADE.PASS : GRADE.NO_MARGIN;
  else grade = GRADE.PASS;
  // 시세 상향 가능성이 있으면 패스와 안전마진 없음은 판정 보류로 돌린다. 시세를 낮게 잡았을 수 있어서다. 로또청약과 고려는 그대로 둔다.
  if ((grade === GRADE.PASS || grade === GRADE.NO_MARGIN) && evaluation.upside && isNumber(evaluation.upside.ratio)) {
    return result(GRADE.HOLD, `${upsideText(evaluation.upside)}; 마진율 ${ratePercent(rate)}`, { holdCode: HOLD.UPSIDE, holdSub: null });
  }
  return result(grade, `마진율 ${ratePercent(rate)}, ${quality.items.map(itemText).join(', ')}`, { quality });
}

// Notion 글 한도(2000자) 안에서 판별 근거 끝에 등급 줄을 붙인다. 넘치면 앞의 근거를 줄여 등급 줄이 잘리지 않게 한다.
export function appendGradeLine(reason, line, limit = 2000) {
  if (!reason) return line;
  const room = limit - line.length - 1;
  const head = reason.length > room ? `${reason.slice(0, Math.max(room - 1, 0))}…` : reason;
  return `${head}\n${line}`;
}
