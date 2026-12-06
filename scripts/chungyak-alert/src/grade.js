// 청약 등급(로또, 시세차익형, 실거주형, 패스, 보류)과 등급 사유. 외부 호출과 파일 입출력이 없는 순수 함수만 둔다.
// 내부 판정(STATUS, src/lotto.js)에서 파생하는 값이라 알림은 이 값을 보지 않는다(로또는 정확히 STATUS.LOTTO다). 기준은 docs/SETUP.md의 9장을 참고한다.
// APT 계열(src/notice-class.js의 GRADE_TYPE.APT)은 다섯 등급, 그 밖의 유형은 로또, 패스, 보류의 세 등급이다.
import { STATUS, WEAK_ALERT_MARK } from './lotto.js';
import { CONFIDENCE } from './market-estimate.js';
import { GRADE_TYPE, GROUP, gradeTypeOf, groupOf } from './notice-class.js';

export const GRADE = {
  LOTTO: '로또',
  UPSIDE: '시세차익형',
  REAL_HOME: '실거주형',
  PASS: '패스',
  HOLD: '보류',
};

// 주간 메일 구역 순서. 패스는 싣지 않고 건수만 적는다.
export const WEEKLY_GRADES = [GRADE.LOTTO, GRADE.UPSIDE, GRADE.REAL_HOME, GRADE.HOLD];

// 등급별 Notion 선택지 색. 새로 만들거나 없는 선택지를 더할 때만 쓴다(사용자가 바꾼 색은 되돌리지 않는다).
export const GRADE_COLORS = {
  [GRADE.LOTTO]: 'green',
  [GRADE.UPSIDE]: 'blue',
  [GRADE.REAL_HOME]: 'yellow',
  [GRADE.PASS]: 'gray',
  [GRADE.HOLD]: 'default',
};

// 로그 건수의 이름. 건수만 남긴다.
export const GRADE_COUNT_NAMES = {
  [GRADE.LOTTO]: 'grade_lotto',
  [GRADE.UPSIDE]: 'grade_upside',
  [GRADE.REAL_HOME]: 'grade_real_home',
  [GRADE.PASS]: 'grade_pass',
  [GRADE.HOLD]: 'grade_hold',
};

// 신호 코드. 로그 건수 signal_<코드>의 이름이다. presale_block(같은 지구 앞 블록 분양권 웃돈)은 아직 구현하지 않아 늘 0이다(docs/SETUP.md 9장).
export const SIGNAL = {
  REF_MARGIN: 'ref_margin',
  UPSIDE: 'upside',
  COMPETITION: 'competition',
  PRESALE_BLOCK: 'presale_block',
  WEAK_DEMAND: 'weak_demand',
};
export const SIGNAL_COUNT_NAMES = Object.values(SIGNAL).map((code) => `signal_${code}`);

// 기준에 공식 표준은 없다. config.json의 grade가 없거나 숫자가 아니면 이 값을 쓴다.
export const GRADE_DEFAULTS = {
  upsideMinRate: -0.1,
  realHomeMinRate: -0.05,
  referenceMinMarginManwon: 10000,
  competitionMinRate: 10,
};

export function gradeSettings(grade) {
  const given = grade !== null && typeof grade === 'object' && !Array.isArray(grade) ? grade : {};
  const read = { ...given, competitionMinRate: given.competition?.minRate };
  return Object.fromEntries(Object.entries(GRADE_DEFAULTS).map(([name, fallback]) => [name, Number.isFinite(read[name]) ? read[name] : fallback]));
}

// 저장된 Notion 값(옛 등급과 옛 `로또 여부` 값 포함)을 내부 판정으로 읽는다. 알림과 이전 로또 유지가 이 값을 쓴다.
// 로또와 옛 로또청약은 로또다. 시세차익형, 실거주형, 패스와 옛 고려, 안전마진 없음은 로또가 아닌 아님이다.
// 보류와 옛 판정 보류, 직접 확인은 판별 불가다. 모르는 값은 null이다.
const STORED_STATUS = {
  [GRADE.LOTTO]: STATUS.LOTTO,
  [GRADE.UPSIDE]: STATUS.NOT,
  [GRADE.REAL_HOME]: STATUS.NOT,
  [GRADE.PASS]: STATUS.NOT,
  [GRADE.HOLD]: STATUS.UNDETERMINED,
  로또청약: STATUS.LOTTO,
  고려: STATUS.NOT,
  '안전마진 없음': STATUS.NOT,
  '판정 보류': STATUS.UNDETERMINED,
  '직접 확인': STATUS.UNDETERMINED,
  아님: STATUS.NOT,
  '확인 필요': STATUS.CHECK,
  '판별 불가': STATUS.UNDETERMINED,
  '대상 외': STATUS.OUT_OF_SCOPE,
};

export const statusFromStored = (name) => STORED_STATUS[name] ?? null;

// 저장된 값에서 읽는 등급. 옛 값은 새 등급으로 옮긴다: 로또청약 → 로또, 고려·안전마진 없음 → 실거주형,
// 판정 보류·직접 확인·확인 필요(와 옛 판별 불가, 대상 외) → 보류. 옛 아님은 어느 등급인지 몰라 null이다.
const STORED_GRADE = {
  [GRADE.LOTTO]: GRADE.LOTTO,
  [GRADE.UPSIDE]: GRADE.UPSIDE,
  [GRADE.REAL_HOME]: GRADE.REAL_HOME,
  [GRADE.PASS]: GRADE.PASS,
  [GRADE.HOLD]: GRADE.HOLD,
  로또청약: GRADE.LOTTO,
  고려: GRADE.REAL_HOME,
  '안전마진 없음': GRADE.REAL_HOME,
  '판정 보류': GRADE.HOLD,
  '직접 확인': GRADE.HOLD,
  '확인 필요': GRADE.HOLD,
  '판별 불가': GRADE.HOLD,
  '대상 외': GRADE.HOLD,
};

export const gradeFromStored = (name) => STORED_GRADE[name] ?? null;

// 저장된 행이 근거 약함·큰 마진 알림 대상인지. Notion 열을 늘리지 않으려고 판별 근거의 표시(WEAK_ALERT_MARK)로 알아본다.
// 등급이 보류(옛 판정 보류, 직접 확인, 확인 필요 포함)이거나 시세차익형(근거가 약해도 오를 신호가 있으면 시세차익형이다)일 때만 본다.
// 로또 등 다른 등급의 근거에 같은 말이 있어도 알림 대상이 아니다. 옛 대상 외는 보지 않는다.
export function weakAlertFromStored(name, reasonText) {
  const grade = gradeFromStored(name);
  if (grade !== GRADE.HOLD && grade !== GRADE.UPSIDE) return false;
  if (statusFromStored(name) === STATUS.OUT_OF_SCOPE) return false;
  return typeof reasonText === 'string' && reasonText.includes(WEAK_ALERT_MARK);
}

// 내부 판정만 있고 등급을 계산하지 않은 경우의 등급. 아님은 어느 등급인지 몰라 null이다.
const STATUS_GRADE = {
  [STATUS.LOTTO]: GRADE.LOTTO,
  [STATUS.CHECK]: GRADE.HOLD,
  [STATUS.UNDETERMINED]: GRADE.HOLD,
  [STATUS.OUT_OF_SCOPE]: GRADE.HOLD,
};

export const gradeFromStatus = (status) => STATUS_GRADE[status] ?? null;

const isNumber = Number.isFinite;

// 판정에 쓴 신뢰도. 분양권·역 정보 조회 실패로만 내려간 값은 내려가기 전 값이다(로또 판정과 같은 기준, src/lotto.js).
const confidenceOf = (evaluation) => evaluation.effectiveConfidence ?? evaluation.confidence;

// 근거 충분. 판정이 남긴 값(evidenceSufficient)을 쓰고, 없으면(예전 값) 기본 창의 같은 단지 경로(재공급은 넓힌 창도)이거나 신뢰도 중 이상인지로 본다.
function sufficientOf(evaluation, type) {
  if (typeof evaluation.evidenceSufficient === 'boolean') return evaluation.evidenceSufficient;
  if (evaluation.evidence?.path === 'same' && (!(evaluation.evidence.windowStep > 0) || type === GRADE_TYPE.RESUPPLY)) return true;
  const confidence = confidenceOf(evaluation);
  return confidence === CONFIDENCE.MID || confidence === CONFIDENCE.HIGH;
}

// 보류 사유 코드. 로그 건수 grade_hold_<코드>의 이름이다. low_confidence(근거 약함)는 세부(HOLD_LOW)를 함께 센다.
export const HOLD = {
  RESTRICTED: 'restricted',
  UNDETERMINED: 'undetermined',
  OUT_OF_SCOPE: 'out_of_scope',
  NO_ESTIMATE: 'no_estimate',
  LOW_CONFIDENCE: 'low_confidence',
  ARBITRARY_COMPARABLES: 'arbitrary_comparables',
  EXPENSIVE_SIGNAL: 'expensive_signal',
  FIRST_REDEVELOPMENT: 'first_redevelopment',
  OLD_COMPARABLES: 'old_comparables',
};

// 근거 약함의 세부. 같은 단지 표본 부족, 같은 단지 거래가 넓힌 창(12·24개월)에만 있음, 비교 단지 동네 불일치, 시군구 범위, 연식,
// 지번(법정동) 읽기 실패, 주소의 동에 거래 없음(동은 분명하지만 확인하지 못함), 그 밖(표본·오차 기준 미달).
export const HOLD_LOW = {
  SAME_SAMPLES: 'same_samples',
  SAME_WINDOW: 'same_window',
  NO_LOCAL_TRADES: 'no_local_trades',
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
  [HOLD_LOW.SAME_WINDOW]: '같은 단지 거래가 넓힌 창에만 있음',
  [HOLD_LOW.NO_LOCAL_TRADES]: '동네 거래 없음',
  [HOLD_LOW.LOCAL_MISMATCH]: '비교 단지 동네 불일치',
  [HOLD_LOW.SIGUNGU_SCOPE]: '시군구 범위',
  [HOLD_LOW.AGE]: '연식',
  [HOLD_LOW.JIBUN]: '지번 실패',
  [HOLD_LOW.OTHER]: '표본·오차 기준 미달',
};

// 근거 약함의 세부들(앞이 주된 까닭). evidence는 판정이 남긴 근거 요약(src/lotto.js의 evidenceOf)이다. 없으면(예전 값) 빈 목록이다.
// 지번 실패는 법정동을 못 읽어 위치를 모를 때 맨 앞에, 지번만 못 읽었을 때(같은 단지를 지번으로 찾지 못함)는 뒤에 둔다.
// 같은 단지 경로가 넓힌 창(12·24개월)에서만 추정이 났으면 표본 부족이 아니라 오래된 거래뿐이라는 것(same_window)을 적는다.
// 주소에 동이 분명한데 그 동의 거래가 없어 확인하지 못했으면(jibun 'unverified') 지번 실패가 아니라 동네 거래 없음이다.
export function lowConfidenceCauses(evidence) {
  if (!evidence) return [];
  if (evidence.path === 'same') return [evidence.windowStep > 0 ? HOLD_LOW.SAME_WINDOW : HOLD_LOW.SAME_SAMPLES];
  const gate = evidence.gate ?? [];
  const causes = [];
  if (evidence.jibun === 'unverified') causes.push(HOLD_LOW.NO_LOCAL_TRADES);
  if (gate.includes('noLocality') || evidence.jibun === 'noPlace') causes.push(HOLD_LOW.JIBUN);
  if (gate.includes('localShare')) causes.push(HOLD_LOW.LOCAL_MISMATCH);
  if (gate.includes('scope') || evidence.townWide) causes.push(HOLD_LOW.SIGUNGU_SCOPE);
  if (gate.includes('age') || evidence.ageStep > 0) causes.push(HOLD_LOW.AGE);
  if (evidence.jibun === 'unparsed' && !causes.includes(HOLD_LOW.JIBUN)) causes.push(HOLD_LOW.JIBUN);
  return causes.length > 0 ? causes : [HOLD_LOW.OTHER];
}

// ---- 등급 사유(Notion `등급 사유` 열, 주간 메일, 판별 근거의 등급 줄) ----
// 행마다 한 줄, GRADE_REASON_MAX자 안. 안전 마진과 마진율(알 때), 시세 근거, 그룹, 신호, 근거 약함 까닭을 적는다. 공고 이름은 담지 않는다.
export const GRADE_REASON_MAX = 100;

// 근거 약함·큰 마진 알림 대상의 표시. 등급 사유 앞과 주간 메일 줄에 붙인다.
export const WEAK_ALERT_TAG = '큰 마진·근거 약함';

// 시세 근거 약함의 머리말. 근거가 약한 시세차익형과 보류의 등급 사유에 쓴다.
export const WEAK_EVIDENCE_TEXT = '시세 근거 약함';

// 등급 사유를 GRADE_REASON_MAX자 안으로 자른다. 넘치면 끝을 줄임표로 바꾼다.
export function capGradeReason(text, limit = GRADE_REASON_MAX) {
  const chars = Array.from(String(text ?? ''));
  if (chars.length <= limit) return chars.join('');
  return `${chars.slice(0, Math.max(limit - 1, 0)).join('')}…`;
}

// 억 단위 표기. 1.2억, -0.3억, 2억. 0.1억 미만은 소수 둘째 자리(0.05억)까지 적는다.
const eok = (manwon) => {
  const value = manwon / 10000;
  const text = Math.abs(value) < 0.1 && value !== 0 ? value.toFixed(2) : value.toFixed(1);
  const trimmed = text.replace(/\.?0+$/, '');
  return `${trimmed === '-0' ? '0' : trimmed}억`;
};
const signedEok = (manwon) => `${manwon > 0 ? '+' : ''}${eok(manwon)}`;

// 마진율 표기. 정수면 6%, 아니면 소수 첫째 자리(-4.6%). -5% 기준 근처가 반올림으로 흐려지지 않게 한다.
const rateText = (rate) => `${Number((rate * 100).toFixed(1))}%`;

// 안전 마진과 마진율. 차익 공유(나눔형)로 바꿨으면 공유 전 값도 적는다.
function marginText(evaluation) {
  if (!isNumber(evaluation.margin)) return null;
  const shared = evaluation.sharedGain && evaluation.sharedGain.factor !== 1 ? evaluation.sharedGain : null;
  const before = shared && isNumber(shared.marginBefore) ? `(공유 전 ${eok(shared.marginBefore)})` : '';
  const rate = isNumber(evaluation.marginRate) ? `, 마진율 ${rateText(evaluation.marginRate)}` : '';
  const rateBefore = shared && isNumber(shared.marginRateBefore) && rate ? `(공유 전 ${rateText(shared.marginRateBefore)})` : '';
  return `안전 마진 ${eok(evaluation.margin)}${before}${rate}${rateBefore}`;
}

// 시세 근거 경로와 표본. 같은 단지 거래(종류가 하나면 그 이름)인지 비교 단지인지. 근거 요약이 없으면 null이다.
function basisText(evaluation) {
  const evidence = evaluation.evidence;
  const samples = isNumber(evaluation.tradeSamples) ? evaluation.tradeSamples : evidence?.samples ?? null;
  if (evidence?.path === 'same') {
    if (!isNumber(samples)) return '같은 단지 거래';
    const kinds = [['매매', evidence.saleSamples], ['분양권', evidence.presaleSamples], ['입주권', evidence.ipjuSamples]].filter(([, count]) => count > 0);
    const kind = kinds.length === 1 ? kinds[0][0] : '거래';
    const window = evidence.windowStep > 0 && evidence.windowMonths ? `, ${evidence.windowMonths}개월` : '';
    return `같은 단지 ${kind} ${samples}건${window}`;
  }
  if (evidence?.path === 'comparables') return `비교 단지 ${isNumber(samples) ? `${samples}건, ` : ''}신뢰도 ${confidenceOf(evaluation) ?? '없음'}`;
  return null;
}

// 근거 약함 까닭. 세부(lowConfidenceCauses)를 짧게 잇는다.
function weakText(evaluation) {
  const causes = lowConfidenceCauses(evaluation.evidence);
  const months = evaluation.evidence?.windowMonths;
  const text = (cause) => (cause === HOLD_LOW.SAME_WINDOW && isNumber(months) ? `같은 단지 거래가 ${months}개월 창에만 있음` : LOW_TEXT[cause]);
  return `${WEAK_EVIDENCE_TEXT}${causes.length > 0 ? `(${causes.map(text).join(', ')})` : ''}`;
}

// 판별 근거 글의 첫 까닭. 시세 추정 없음(까닭)이 있으면 괄호 안을, 없으면 첫 구절을 쓴다.
function causeOf(reason) {
  const text = String(reason ?? '');
  const inner = /시세 추정 없음\((.+?)\)(?=$|[;\n])/.exec(text);
  if (inner) return inner[1];
  return text.split(/[;\n]/)[0].trim() || null;
}

// APT 계열의 오를 신호와 약한 수요 신호. evaluation.reference(첫 재개발 참고 마진, src/lotto.js), evaluation.upside(시세 상향 가능성),
// evaluation.signals(같은 지구 앞 블록 경쟁률과 약한 수요, src/district-signals.js)에서 읽는다.
// 결과: { upside: [{ code, text }], weakDemand: { text } | null }
export function signalsOf(evaluation, settings) {
  const upside = [];
  const reference = evaluation.reference;
  if (reference && isNumber(reference.margin) && reference.margin >= settings.referenceMinMarginManwon) {
    upside.push({ code: SIGNAL.REF_MARGIN, text: `첫 재개발: 주변 신축 없음, 같은 구 신축 기준 참고 마진 ${signedEok(reference.margin)}` });
  }
  if (evaluation.upside && isNumber(evaluation.upside.ratio)) {
    upside.push({ code: SIGNAL.UPSIDE, text: `같은 구 분양권·입주권 시세가 추정의 ${evaluation.upside.ratio.toFixed(2)}배` });
  }
  const competition = evaluation.signals?.competition;
  if (competition && isNumber(competition.rate) && competition.rate >= settings.competitionMinRate) {
    upside.push({ code: SIGNAL.COMPETITION, text: `같은 지구 앞 블록 1순위 ${Number(competition.rate.toFixed(1))}:1` });
  }
  const weak = evaluation.signals?.weakDemand;
  const weakDemand = weak ? { text: `약한 수요: 같은 지구 앞 블록 ${weak.kind === 'shortfall' ? '1순위 미달' : '무순위·임의공급'}` } : null;
  return { upside, weakDemand };
}

// 이전 판정을 유지한 행(keptPrevious)의 등급 사유. 이번 실행의 시세 값은 지웠으므로 쓰지 않는다.
function keptReason(evaluation) {
  const why = evaluation.windowIncomplete === true && evaluation.lookupFailed !== true ? '같은 단지 넓힌 창 못 읽음' : '조회 실패';
  if (evaluation.status === STATUS.LOTTO) return `이전 로또 유지(이번 실행 ${why})`;
  return `이전 판정 유지(이번 실행 ${why})`;
}

// 등급을 정한다. 결과는 { grade, gradeReason, detail, line, group, signals, weakDemand, holdCode, holdSub }다.
// gradeReason은 Notion `등급 사유` 열과 주간 메일에 쓰는 한 줄, detail은 같은 값(예전 이름), line은 판별 근거 끝에 붙일 한 줄이다.
// signals는 셀 신호 코드 목록(약한 수요가 막은 오를 신호도 든다), weakDemand는 약한 수요 신호가 있었는지다.
// 입력: evaluation(status, margin, marginRate, confidence, effectiveConfidence, evidenceSufficient, tradeSamples, evidence, upside, reference,
// signals, sharedGain, repeatedRound, keptPrevious, weakEvidenceAlert, reason), notice(kind, houseSecd, name, typeLabel, flags), config(grade, lotto, market).
//
// 순서(APT 계열):
// 1) 로또: STATUS.LOTTO(근거 충분이고 안전 마진 1억 이상, src/lotto.js)
// 2) 시세차익형: 오를 신호가 하나 이상이고 약한 수요 신호가 없으며 마진율 -10% 이상. 근거가 약해도 된다(등급 사유에 시세 근거 약함을 적는다).
//    시세 추정이 없으면 첫 재개발 참고 마진 신호의 참고 마진율로 -10%를 본다.
// 3) 실거주형: 근거 충분, 오를 신호 없음, 마진율 -5% 이상
// 4) 패스: 근거 충분, 오를 신호 없음, 마진율 -5% 미만
// 5) 보류: 그 밖(추정 없음, 신호 없는 근거 약함, 신호는 있으나 마진율 -10% 미만)
// 근거가 약하면 패스가 되지 않으므로, 마진이 음수인 첫 재개발도 근거가 약하면 패스가 아니다(신호가 있으면 시세차익형, 없으면 보류).
// 검증된 도심 재개발 그룹에서는 구축 비교 단지로 시세를 낮게 잡았을 수 있어, 근거가 충분해도 패스가 될 공고(마진율 -5% 미만)를 보류로 둔다.
// 실거주형(마진율 -5% 이상)은 그대로 실거주형이다.
// - 첫 재개발(evaluation.reference.first, 같은 동에 신축 없음)이고 안전 마진이 음수: first_redevelopment. 같은 구 신축이 모자라 참고 마진이 없어도 같다.
// - 비교 단지 경로이고 안전 마진이 음수이며, 비교 단지 평균 연식이 grade.newBuildMaxAgeYears(10년)를 넘거나 같은 단지 거래가 한 건이라도 있음
//   (표본이 모자라 같은 단지 경로가 되지 못함): old_comparables.
// 약한 수요 신호가 있으면 오를 신호는 없는 것으로 보고 3)~5)로 간다.
//
// 그 밖의 유형: 로또(위와 같음), 패스(근거 충분이고 로또가 아님, 또는 반복 공급: 무순위 3차 이상, 임의공급 2차 이상), 보류(추정 없음, 근거 약함).
// 임의공급(사용자 기준, 2026-12-04): 비교 단지 추정만 있으면 안전 마진이 1억(lotto.minMarginManwon) 이상일 때 보류(로또 아님),
// 1억 미만이고 비교 단지 실효 신뢰도가 중 이상이면 패스다. 반복 공급(2차 이상) 패스는 그대로 먼저 본다.
export function gradeNotice({ evaluation, notice, config }) {
  const settings = gradeSettings(config.grade);
  const type = gradeTypeOf(notice, config);
  const apt = type === GRADE_TYPE.APT;
  const group = groupOf(notice, config);
  const found = apt ? signalsOf(evaluation, settings) : { upside: [], weakDemand: null };
  const weakTag = evaluation.weakEvidenceAlert === true ? `${WEAK_ALERT_TAG}; ` : '';
  const signalCodes = [...found.upside.map((item) => item.code), ...(found.weakDemand ? [SIGNAL.WEAK_DEMAND] : [])];
  // 신호와 약한 수요가 잘리지 않게 그룹 앞에 둔다. 시세 근거 경로(basis)는 맨 끝이라 넘치면 먼저 잘린다.
  // 약한 수요가 오를 신호를 덮으므로 약한 수요를 먼저 적는다.
  const signalParts = () => [
    found.weakDemand?.text ?? null,
    found.upside.length > 0 ? `신호: ${found.upside.map((item) => item.text).join(', ')}` : null,
  ];
  const tail = () => [...signalParts(), group ? `그룹 ${group}` : null];
  const result = (grade, parts, extra = {}) => {
    const gradeReason = capGradeReason(`${weakTag}${parts.filter(Boolean).join('; ')}`);
    return {
      grade,
      gradeReason,
      detail: gradeReason,
      line: `등급: ${grade}${gradeReason ? ` (${gradeReason})` : ''}`,
      group,
      signals: signalCodes,
      weakDemand: Boolean(found.weakDemand),
      ...extra,
    };
  };
  const hold = (code, parts, sub = null) => result(GRADE.HOLD, parts, { holdCode: code, holdSub: sub });
  const margin = marginText(evaluation);
  const basis = basisText(evaluation);
  const kept = evaluation.keptPrevious === true;

  if (evaluation.status === STATUS.LOTTO) {
    if (kept) return result(GRADE.LOTTO, [keptReason(evaluation), ...tail()]);
    return result(GRADE.LOTTO, [margin ?? `시세 확인 없는 조건형(${causeOf(evaluation.reason) ?? '조건 충족'})`, ...tail(), basis]);
  }
  if (type === GRADE_TYPE.EXCLUDED) return hold(HOLD.RESTRICTED, ['제외 유형(토지임대·지분적립)']);
  if (evaluation.status === STATUS.OUT_OF_SCOPE) return hold(HOLD.OUT_OF_SCOPE, [`대상 외(${causeOf(evaluation.reason) ?? '까닭 없음'})`, ...tail()]);
  if (kept) return hold(HOLD.UNDETERMINED, [keptReason(evaluation), ...tail()]);

  const sufficient = isNumber(evaluation.margin) && sufficientOf(evaluation, type);
  const lowHold = () => {
    const causes = lowConfidenceCauses(evaluation.evidence);
    return hold(HOLD.LOW_CONFIDENCE, [weakText(evaluation), margin, ...tail(), basis], causes[0] ?? null);
  };
  const noEstimate = () => hold(
    evaluation.status === STATUS.UNDETERMINED ? HOLD.UNDETERMINED : HOLD.NO_ESTIMATE,
    [`시세 추정 없음(${causeOf(evaluation.reason) ?? '까닭 없음'})`, ...tail()],
  );

  if (!apt) {
    if (isNumber(evaluation.repeatedRound)) return result(GRADE.PASS, [`반복 공급(${evaluation.repeatedRound}차)`, margin, basis]);
    if (!isNumber(evaluation.margin)) return noEstimate();
    if (!sufficient) return lowHold();
    // 임의공급은 같은 단지 거래 없이 비교 단지 추정만으로 1억 이상이면 로또가 아니라 보류다. 1억 미만은 비교 단지 신뢰도가 중 이상일 때만 패스다
    // (스트레스 검사로 채운 근거 충분은 1억 이상에서만 생기므로 여기서는 신뢰도를 따로 본다). 반복 공급 패스는 위에서 먼저 본다.
    if (type === GRADE_TYPE.ARBITRARY && evaluation.evidence?.path !== 'same') {
      const minMargin = config.lotto?.minMarginManwon;
      if (!isNumber(minMargin) || evaluation.margin >= minMargin) {
        return hold(HOLD.ARBITRARY_COMPARABLES, ['임의공급, 같은 단지 거래 없음(비교 단지로만 1억 이상)', margin, basis]);
      }
      const confidence = confidenceOf(evaluation);
      if (confidence !== CONFIDENCE.MID && confidence !== CONFIDENCE.HIGH) return lowHold();
    }
    return result(GRADE.PASS, [margin, basis]);
  }

  const rate = evaluation.marginRate;
  const upside = found.weakDemand ? [] : found.upside;
  // 시세 추정이 없으면(마진율 없음) 첫 재개발 참고 마진 신호(1억 이상)의 참고 마진율로 -10% 기준을 본다. 신호 (a)만으로도 시세차익형이 될 수 있게 한다.
  const referenceRate = upside.some((item) => item.code === SIGNAL.REF_MARGIN) && isNumber(evaluation.reference?.marginRate) ? evaluation.reference.marginRate : null;
  const upsideRate = isNumber(rate) ? rate : referenceRate;
  if (upside.length > 0 && isNumber(upsideRate) && upsideRate >= settings.upsideMinRate) {
    const evidenceNote = !isNumber(evaluation.margin) ? '시세 추정 없음(참고 마진으로 판단)' : sufficient ? null : WEAK_EVIDENCE_TEXT;
    return result(GRADE.UPSIDE, [evidenceNote, margin, ...tail(), basis]);
  }
  if (!isNumber(evaluation.margin)) return noEstimate();
  if (!sufficient) return lowHold();
  if (!isNumber(rate)) return noEstimate();
  if (upside.length > 0) return hold(HOLD.EXPENSIVE_SIGNAL, [`신호는 있으나 마진율 ${rateText(settings.upsideMinRate)} 미만`, margin, ...tail(), basis]);
  const realHome = rate >= settings.realHomeMinRate;
  if (!realHome && group === GROUP.REDEVELOPMENT && evaluation.margin < 0) {
    if (evaluation.reference?.first === true) return hold(HOLD.FIRST_REDEVELOPMENT, ['첫 재개발(주변 신축 없음), 마진 음수', margin, ...tail(), basis]);
    const old = oldComparablesOf(evaluation, config);
    if (old) return hold(HOLD.OLD_COMPARABLES, [old, margin, ...tail(), basis]);
  }
  return result(realHome ? GRADE.REAL_HOME : GRADE.PASS, [margin, ...tail(), basis]);
}

// 비교 단지 경로의 추정이 구축 비교 단지나 같은 단지 거래(표본 부족)를 두고 낸 값인지. 그렇다면 등급 사유의 첫 구절, 아니면 null이다.
function oldComparablesOf(evaluation, config) {
  const evidence = evaluation.evidence;
  if (evidence?.path !== 'comparables') return null;
  const maxAge = isNumber(config.grade?.newBuildMaxAgeYears) ? config.grade.newBuildMaxAgeYears : 10;
  if (isNumber(evidence.sameRows) && evidence.sameRows > 0) return `같은 단지 거래 ${evidence.sameRows}건 있으나 표본 부족(비교 단지 추정), 마진 음수`;
  if (isNumber(evidence.meanAge) && evidence.meanAge > maxAge) return `비교 단지 평균 ${evidence.meanAge}년(구축), 마진 음수`;
  return null;
}

// Notion 글 한도(2000자) 안에서 판별 근거 끝에 등급 줄을 붙인다. 넘치면 앞의 근거를 줄여 등급 줄이 잘리지 않게 한다.
export function appendGradeLine(reason, line, limit = 2000) {
  if (!reason) return line;
  const room = limit - line.length - 1;
  const head = reason.length > room ? `${reason.slice(0, Math.max(room - 1, 0))}…` : reason;
  return `${head}\n${line}`;
}
