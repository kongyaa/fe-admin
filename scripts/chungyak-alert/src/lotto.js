import {
  STATION,
  adoptLocality,
  badSharedGainConfig,
  buildSubject,
  cleanTrades,
  effectiveConfidence,
  estimateBestMargin,
  evidenceSufficient,
  excludedType,
  firstRedevelopmentReference,
  lookupCandidates,
  marginRateOf,
  matchApartment,
  meetsMarginAndRate,
  meetsMarginRule,
  qualifiesAsLotto,
  readPresaleByCodes,
  readTradesFor,
  repairDong,
  sameComplexRows,
  sameComplexShortModels,
  sameComplexWindows,
  sharedGainOf,
  stressSettings,
  upsideCheck,
  upsideSettings,
  validLottoConfig,
  validMarginConfig,
} from './market-estimate.js';
import { GRADE_TYPE, GROUP, groupOf, gradeTypeOf } from './notice-class.js';
import { hasLhModels } from './lh-detail-map.js';
import { priceFactsOf, topPriceOf } from './price-facts.js';
import { lhRecommendPending, recommendForProfile, unapplicableReason } from './recommend.js';
import { resolveAddress } from './sgg-codes.js';
import { AppError, completeMonths, safeError } from './util.js';

export const STATUS = {
  LOTTO: '로또',
  NOT: '아님',
  UNDETERMINED: '판별 불가',
  OUT_OF_SCOPE: '대상 외',
  // 조건에는 해당하나 시세 근거가 약해 로또라고 보기 어려운 경우. 긴급 알림은 보내지 않고 주간 메일과 표에서만 알린다.
  // 신뢰도 하인데 마진이 아주 크면(weakEvidenceAlert) 예외로 [로또 후보·근거 약함] 긴급 알림을 보낸다. 상태는 그대로 확인 필요다.
  CHECK: '확인 필요',
};

// 근거 약함·큰 마진 알림 대상임을 판별 근거에 적는 말. Notion 열을 늘리지 않으려고 저장된 판별 근거에서 이 말로 알아본다(src/grade.js의 weakAlertFromStored).
// 판별 근거의 앞쪽(까닭 바로 뒤)에 두어 2,000자로 잘려도 남게 한다.
export const WEAK_ALERT_MARK = '근거 약함·큰 마진 알림 대상';

const eok = (manwon) => {
  const text = (manwon / 10000).toFixed(1);
  return `${text === '-0.0' ? '0.0' : text}억`;
};

const percent = (ratio) => {
  const value = Math.round((ratio - 1) * 100);
  return `${value >= 0 ? '+' : ''}${value}%`;
};

// 조건형 로또 후보. key는 lotto.triggerPriceCheck의 키다.
function flagTrigger(notice, lotto) {
  const flag = (key, label) => ({ key, label });
  if (notice.kind === 'remainder') {
    if (notice.houseSecd === '04' && lotto.includeRemainder) return flag('remainder', '수도권 무순위·잔여세대');
    if (notice.houseSecd === '06' && lotto.includeResupply) return flag('resupply', '수도권 불법행위 재공급');
  }
  if (notice.kind === 'arbitrary' && lotto.includeArbitrary) return flag('arbitrary', '수도권 임의공급');
  if (notice.kind === 'apt') {
    if (lotto.includePriceCap && notice.flags.priceCap) return flag('priceCap', '분양가상한제 적용');
    if (lotto.includePublicDistrict && notice.flags.publicDistrict) return flag('publicDistrict', '공공주택지구');
  }
  // LH 공공분양은 분양가상한제 대상이다. flags.priceCap은 상세 정보를 덮을 때 분양 유형에만 켠다(src/lh-detail-map.js).
  if (notice.kind === 'lh' && lotto.includePriceCap && notice.flags?.priceCap) return flag('priceCap', 'LH 공공분양(분양가상한제)');
  return null;
}

// 로또 판별(시세 추정)을 거쳐 긴급 알림이 갈 수 있는 공고인지. 알림 지역이고 제외 유형(토지임대·지분적립)이 아니며 APT이거나 조건형 후보다(evaluatePrice와 같은 갈래).
// 판정 순서(src/main.js의 evaluationOrder)가 같은 단지 창 추가 조회를 이 공고들에 먼저 쓰게 하는 데 쓴다. 대상 외 경로는 분양가 사실 조회를 쓴다.
export function alertPriceCheck(notice, config) {
  if (!config.alertRegions.includes(notice.region) || excludedType(notice, config.market)) return false;
  return notice.kind === 'apt' || Boolean(flagTrigger(notice, config.lotto));
}

// 무순위(houseSecd 04) 공고명의 차수. 청약홈 API에는 차수 필드가 없어 공고명(HOUSE_NM)에서만 읽는다.
// "무순위(사후)(14차)", "사후무순위 3차"처럼 무순위·사후·잔여 뒤의 숫자를 먼저 보고, 없으면 이름 끝 괄호의 차수를 본다.
// 청약홈 무순위 공고명은 차수를 이름 끝 괄호에 둔다. 확인한 사례는 둘이다: 공고문 파일명 "단지명(14차) 무순위
// 입주자모집공고문"과, 2차 단지가 없는 단일 단지의 무순위 공고명 "빌리브센트하이(2차)".
// 단지 차수를 "단지(3차)"처럼 괄호로 적은 이름은 차수로 잘못 읽는다. 단지 차수는 보통 괄호 없이 적어 null이다.
export function parseRemainderRound(name) {
  const text = String(name ?? '');
  const match = /(?:무순위|사후|잔여)\D{0,10}?(\d{1,3})\s*차/.exec(text) ?? /\((\d{1,3})\s*차\)\s*$/.exec(text);
  const round = match ? Number(match[1]) : null;
  return round > 0 ? round : null;
}

// 임의공급 공고명의 차수. 무순위처럼 공고명(HOUSE_NM)에서만 읽는다. "임의공급 2차", "임의공급(3차)"처럼 임의 뒤의 숫자를 먼저 보고,
// 없으면 이름 끝 괄호의 차수를 본다. 단지 차수를 "단지(2차)"처럼 이름 끝 괄호로 적은 이름은 차수로 잘못 읽는다(무순위와 같은 한계).
export function parseArbitraryRound(name) {
  const text = String(name ?? '');
  const match = /임의\D{0,10}?(\d{1,3})\s*차/.exec(text) ?? /\((\d{1,3})\s*차\)\s*$/.exec(text);
  const round = match ? Number(match[1]) : null;
  return round > 0 ? round : null;
}

function stationText(basis) {
  if (basis.stationState === STATION.USED) return `역 도보 ${basis.walkMinutes}분(입력)`;
  if (basis.stationState === STATION.NO_DATA) {
    const why = basis.stationLookupFailed ? '역 정보 조회를 못 해' : '비교 단지 역 정보 부족으로';
    return `역 도보 ${basis.walkMinutes}분(입력), ${why} 역 보정 없음`;
  }
  return '역 도보 미입력, 역 보정 없음';
}

const areaText = (area) => String(Number(area.toFixed(1)));

const ageScope = (maxAge) => (maxAge === null ? '연식 무관' : `${maxAge}년 이내`);

// 판별 근거에는 쓴 비교 단지를 모두 적는다. 단지명은 국토부 공개 자료다. Notion 한도 2000자 안에 든다.
function basisText(basis) {
  if (basis.kind === 'same') {
    const ipju = basis.ipjuSamples > 0 ? `, 입주권 포함 ${basis.ipjuSamples}건` : '';
    const window = basis.windowStep > 0 ? `, ${basis.windowMonths}개월 창으로 넓혀 신뢰도 ${basis.windowStep}단계 낮춤` : '';
    return `같은 단지 거래 ${basis.samples}건(분양권 ${basis.presaleSamples}건${ipju}${window}), 보정 없음`;
  }
  const names = basis.comparables
    .map((item) => `${item.name || '이름 없음'} ${eok(item.reference)}(${item.walkBand ? `${item.walkBand}, ` : ''}브랜드 ${percent(item.brandRatio)}, 연식 ${percent(item.ageRatio)})`)
    .join(', ');
  const outliers = basis.outliers > 0 ? `, 이상치 ${basis.outliers}곳 제외` : '';
  const scope = basis.townWide ? '시군구, 같은 읍·면 단지를 찾지 못해 신뢰도 하' : basis.scope;
  const wards = basis.crossWard ? '; 구 없는 주소라 어느 구에서도 공고 법정동 거래를 찾지 못해 모든 구를 합쳐 신뢰도 한 단계 낮춤' : '';
  return `${stationText(basis)}; 비교 단지 ${basis.comparables.length}곳 표본 ${basis.samples}건(${scope}, ${ageScope(basis.maxAge)}${outliers}), 보정 후 ${areaText(basis.area)}㎡ 기준${wards}: ${names}`;
}

function safeText(best) {
  if (best.basis.kind === 'same') return `하위 25% 시세 ${eok(best.safeValue)}`;
  const percentText = `${Math.round(best.discount * 100)}%`;
  if (!best.discountMeasured) return `보수 시세 ${eok(best.safeValue)}(비교 단지가 적어 오차를 재지 못해 차감 없음)`;
  if (best.discountExceeded) return `보수 시세 ${eok(best.safeValue)}(검증 오차가 상한 ${percentText}를 넘어 ${percentText}만 차감, 실제 위험은 더 큼)`;
  return `보수 시세 ${eok(best.safeValue)}(추정 시세에서 검증 오차 ${percentText} 차감)`;
}

// 카카오톡용 짧은 근거. 메시지 200자 안에 들도록 마진과 신뢰도만 적는다.
const rateText = (rate) => (Number.isFinite(rate) ? `${Math.round(rate * 100)}%(분양가 대비)` : '없음');
const shortPriceText = (best) => `안전 마진 ${eok(best.margin)}, 마진율 ${rateText(best.marginRate)} (${best.houseType}, 신뢰도 ${best.confidence})`;

const priceText = (best) => `${shortPriceText(best)}; `
  + `${basisText(best.basis)}; ${safeText(best)}에서 분양가 ${eok(best.price)}, 옵션 ${best.optionCost}만 원, 취득세 ${best.tax}만 원 차감`;

// 주택형별 최고 분양가를 공급 세대수로 가중 평균한다(만원). 0세대인 주택형은 가중치 0이다.
// 세대수를 모르는 주택형이 하나라도 있거나 세대수 합이 0이면 단순 평균이다.
export function averagePriceOf(models) {
  const priced = (models ?? []).filter((model) => model.price > 0);
  if (priced.length === 0) return null;
  const known = priced.every((model) => Number.isFinite(model.households) && model.households >= 0);
  const households = known ? priced.reduce((sum, model) => sum + model.households, 0) : 0;
  const weightOf = (model) => (households > 0 ? model.households : 1);
  const total = priced.reduce((sum, model) => sum + weightOf(model), 0);
  return Math.round(priced.reduce((sum, model) => sum + model.price * weightOf(model), 0) / total);
}

// 평균·최저 분양가와 주택형별 문구. 공고가 주는 사실이라 판정과 무관하게 적는다(src/price-facts.js).
const priceFacts = (models) => priceFactsOf(models, averagePriceOf);

// 판정하지 않는 공고(대상 외 경로와 조기 반환)의 분양가 사실. 최고 분양가는 모든 주택형의 최고 분양가 중 가장 큰 값이다.
// 마진, 추정 시세, 시세 신뢰도, 판단 주택형은 두지 않는다.
const factFields = (models) => ({ topPrice: topPriceOf(models), ...priceFacts(models) });

// 판정과 무관한 분양가 조회. LH는 상세 정보를 덮을 때 읽어 둔 주택형을 쓰고 새로 부르지 않는다.
// 청약홈은 options.getFactModels(실행당 조회 한도가 있다, src/price-facts.js)로 부른다. 없으면 부르지 않는다.
// 표시용 값이라 실패해도 오류 메일 없이 실행당 한 번만 건수로 남기고 비워 둔다.
async function lookupFactModels(notice, { getFactModels, onSoftOnce }) {
  if (notice.kind === 'lh') return notice.models ?? null;
  if (!getFactModels) return null;
  try {
    return await getFactModels(notice);
  } catch {
    onSoftOnce('price_facts_lookup_failed');
    return null;
  }
}

// 근거 약함 게이트의 까닭(src/market-estimate.js의 evidenceGateOf)을 판별 근거에 적는 말.
const GATE_TEXT = {
  noLocality: '공고 법정동을 읽지 못함',
  localShare: '공고 동 소속 비교 단지 1/3 미만',
  scope: '시군구 범위',
  age: '연식 기준 초과',
};

const gateText = (reasons, market) => reasons
  .map((reason) => (reason === 'age' && Number.isFinite(market?.evidenceGate?.maxAgeYears) ? `연식 ${market.evidenceGate.maxAgeYears}년 초과` : GATE_TEXT[reason] ?? reason))
  .join(', ');

const countText = (label, count) => (count > 0 ? `${label} ${count}건` : null);

// 판별 근거 끝에 붙이는 시세 출처 한 줄. 같은 단지 경로는 거래 종류별 건수와 조회 창을, 비교 단지 경로(대체)는 범위, 연식, 표본,
// 공고 동(읍·면) 소속 비교 단지 수와 근거 약함 게이트의 까닭을 적는다.
export function sourceLine(best, market) {
  const { basis } = best;
  if (basis.kind === 'same') {
    const parts = [countText('매매', basis.saleSamples), countText('분양권', basis.presaleSamples), countText('입주권', basis.ipjuSamples)].filter(Boolean);
    return `시세 출처: 같은 단지 ${parts.join('·') || `거래 ${basis.samples}건`}(${basis.windowMonths}개월 창)${contestText(basis.contest)}`;
  }
  const local = basis.local === null || basis.local === undefined ? '공고 동 모름' : `공고 동 소속 ${basis.local}/${basis.total}`;
  const age = basis.meanAge === null || basis.meanAge === undefined ? '' : `, 평균 ${basis.meanAge}년`;
  const gate = basis.gate?.length > 0 ? `; 근거 약함(${gateText(basis.gate, market)})` : '';
  return `시세 출처: 대체(비교 단지) ${basis.scope} ${basis.comparables.length}곳 ${basis.samples}건(${ageScope(basis.maxAge)}${age}), ${local}${gate}${contestText(basis.contest)}`;
}

// 넓힌 창의 같은 단지 추정과 비교 단지 추정을 겨뤘으면(src/market-estimate.js의 chooseCandidate) 시세 출처 줄 끝에 붙이는 말.
function contestText(contest) {
  if (!contest) return '';
  if (contest.winner === 'comparables') return `; 같은 단지 ${contest.windowMonths}개월 창 추정(신뢰도 ${contest.same})보다 신뢰도가 높아 대체 사용`;
  return `; 대체(비교 단지) 신뢰도 ${contest.comparables}가 높지 않아 같은 단지 사용`;
}

// 시세 상향 가능성 한 줄. 비교 단지 경로에서 같은 시군구 분양권·입주권 ㎡당 중위가가 추정보다 크게 높을 때만 붙인다.
export function upsideLine(upside, area) {
  const months = upside.months ? `${upside.months}개월 ` : '';
  return `시세 상향 가능성: 같은 시군구 ${months}분양권·입주권 ${upside.samples}건(${areaText(area)}㎡ 안팎)의 ㎡당 중위가가 추정의 ${upside.ratio.toFixed(2)}배, 직접 확인`;
}

const DASHES = /[‐-―−－]/g;

// 지번은 가장 작은 지역 단위(리가 있으면 리, 없으면 동·읍·면) 바로 뒤의 숫자다. 공고 주소는 `20-4번지 일대`, `123번지`,
// `65-1 외 3필지`, `100일원`처럼 꼬리가 붙어 본번(-부번)만 읽는다. 산 지번(`산 12`)과 블록(`A-17BL`)은 국토부 지번과 맞출 수 없어 null이다.
export function subjectJibun(address, umd, village) {
  const place = village ?? umd;
  if (!place) return null;
  const tokens = String(address ?? '').replace(/[(),]/g, ' ').replace(DASHES, '-').trim().split(/\s+/);
  const index = tokens.indexOf(place);
  if (index < 0) return null;
  const match = /^(\d+(?:-\d+)?)(?:번지|일대|일원|외|및|~|$)/.exec(tokens[index + 1] ?? '');
  return match ? match[1] : null;
}

// 지번 읽기 상태(판정 보류 사유의 세부와 감사용). ok, noPlace(법정동·읍면을 읽지 못함), missing(지역 뒤에 숫자 지번이 없음, 블록·도로명 등),
// unparsed(지역 뒤가 숫자로 시작하지만 읽지 못함, 산 지번 등).
export function jibunState(address, umd, village) {
  const place = village ?? umd;
  if (!place) return 'noPlace';
  if (subjectJibun(address, umd, village)) return 'ok';
  const tokens = String(address ?? '').replace(/[(),]/g, ' ').trim().split(/\s+/);
  const next = tokens[tokens.indexOf(place) + 1] ?? '';
  return /^(산\s*)?\d/.test(next) || next === '산' ? 'unparsed' : 'missing';
}

// 공고 단지 입력이 있을 때만 비교 단지의 역 정보를 조회한다. 조회 실패는 클라이언트가 한 번만 로그에 남긴다.
// 코드 오류는 조회 실패로 숨기지 않고 호출한 쪽의 오류 처리로 올린다.
async function resolveStations({ aptInfo, codes, subject, models, rows, windows = [], lotto, market, today, onSoft }) {
  const stations = new Map();
  if (!aptInfo || !Number.isFinite(subject.walkMinutes)) return { stations, failed: false };
  const candidates = lookupCandidates({ models, rows, subject, windows, lotto, market, today });
  if (candidates.length === 0) return { stations, failed: false };
  try {
    // 구가 없는 주소의 시는 구 코드마다 단지 목록을 받아 합친다.
    const directory = [];
    for (const code of codes) directory.push(...(await aptInfo.getDirectory(code)));
    for (const complex of candidates) {
      const apartment = matchApartment(complex, directory, market);
      if (!apartment) {
        onSoft('apt_name_unmatched');
        continue;
      }
      const station = await aptInfo.getStation(apartment.code);
      if (station) stations.set(complex.key, station);
    }
    return { stations, failed: false };
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { stations: new Map(), failed: true };
  }
}

// getModels/getTrades 실패는 판정을 막지 않고 onError로 모은다. getPresale과 aptInfo는 실패해도 신뢰도만 낮춘다.
// 판정에 추천 전형을 붙인다. 프로필이 없으면 recommendation 필드를 두지 않아 Notion의 추천 열을 건드리지 않는다.
// 추천 문구는 저장되는 판별 근거에만 붙이고, 카카오톡의 짧은 근거에는 넣지 않는다. 프로필 내용은 어디에도 적지 않는다.
// 프로필이 있으면 신청할 수 없는 공고인지(unapplicable: null, 'region', 'ended')도 붙인다. 주택형 조회가 실패하면 자료를 모르는 것으로 본다.
export async function evaluateLotto(notice, options) {
  let models = null;
  let modelsFailed = false;
  // LH 주택형은 조회하지 않고 상세 정보를 덮을 때 읽어 둔 값(notice.models)을 쓴다. 없으면 null이다.
  const source = notice.kind === 'lh' ? async () => notice.models ?? null : options.getModels;
  const getModels = async (target) => {
    try {
      models = await source(target);
    } catch (error) {
      // 청약홈 주택형이 재시도 뒤에도 비었을 때(applyhome_models_empty). 저장된 행에 주택형별 분양가가 있었으면(storedModelPrices)
      // 있던 자료가 사라진 것이라 장애로 보고 조회 실패로 둔다. 없었으면 철회됐거나 원래 없는 공고일 수 있어 이 기능 전처럼 빈 목록(자료 없음)이다.
      // 빈 응답이 연이어 조회기의 차단기가 걸린 뒤(error.breaker)는 장애로 보고 조회 실패다. 어느 쪽이든 models_empty로 센다.
      if (error?.kind === MODELS_EMPTY && error.breaker) (options.onSoftOnce ?? options.onSoft ?? (() => {}))('models_empty_breaker');
      if (error?.kind === MODELS_EMPTY && !error.breaker && !options.storedModelPrices) {
        (options.onSoft ?? (() => {}))('models_empty');
        models = Object.assign([], { emptyResponse: true });
        return models;
      }
      modelsFailed = true;
      throw error;
    }
    if (!models) modelsFailed = true;
    return models;
  };
  // 분양가 사실 조회는 신청할 수 없어 저장하지 않을 공고에는 하지 않는다(관심 체크 행은 예외). 이 경로에서는 판정용 주택형을 읽지 않았으므로
  // 주택형을 모르는 것으로 본 판단과 아래의 unapplicable이 같다.
  const getFactModels = options.getFactModels && options.profile
    ? async (target) => {
      const dropped = unapplicableReason({ notice: target, models: null, profile: options.profile, config: options.config, today: options.today });
      return dropped && !options.interest ? null : options.getFactModels(target);
    }
    : options.getFactModels;
  const priced = await evaluatePrice(notice, { ...options, getModels, getFactModels });
  if (!options.profile) return priced;
  const unapplicable = unapplicableReason({ notice, models: modelsFailed ? null : models, profile: options.profile, config: options.config, today: options.today });
  // 추천 문구(v2 이름표 포함)는 판별 근거에만 붙인다. 카카오톡·긴급 알림의 짧은 근거는 붙이기 전 값으로 고정한다.
  const evaluation = { ...priced, unapplicable, shortReason: priced.shortReason ?? priced.reason };
  // APT 주택형 조회가 실패하면 특별공급 세대를 몰라 저장된 추천을 그대로 둔다. 실행마다 추천이 바뀌지 않게 한다.
  if (notice.kind === 'apt' && modelsFailed) {
    const kept = '(추천: 조회 실패로 이전 값 유지)';
    return { ...evaluation, reason: evaluation.reason ? `${evaluation.reason}\n${kept}` : kept };
  }
  // LH 상세·공급 조회가 실패했거나 상한에 걸리면 단계를 몰라 저장된 추천을 그대로 둔다. 실행마다 추천이 바뀌지 않게 한다.
  if (lhRecommendPending(notice, options.config)) {
    const kept = '(추천: 조회 실패로 이전 값 유지)';
    return { ...evaluation, reason: evaluation.reason ? `${evaluation.reason}\n${kept}` : kept };
  }
  // 추천이 없어도 v2 신청자 정보의 예치금 부족처럼 남길 말이 있으면 판별 근거에 붙인다.
  // trackUnknown은 추천이 없는 까닭이 확인된 것이 아니라 단계 자료가 없어서일 때다(src/recommend.js). 긴급 알림을 막지 않는 데 쓴다.
  const { recommendation, text, trackUnknown } = recommendForProfile({ notice, models, profile: options.profile, config: options.config, today: options.today });
  if (!text) return { ...evaluation, recommendation, ...(trackUnknown ? { trackUnknown } : {}) };
  return { ...evaluation, recommendation, ...(trackUnknown ? { trackUnknown } : {}), reason: evaluation.reason ? `${evaluation.reason}\n${text}` : text };
}

// LH 상세·공급 조회 상태별 판별 불가 사유.
const LH_PENDING_REASONS = {
  failed: 'LH 상세 조회 실패',
  capped: 'LH 상세 조회 한도 초과',
  supply_failed: 'LH 공급 정보 조회 실패',
};

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// lotto.triggerPriceCheck가 일반 객체가 아니면 없는 것(예전 동작)으로 보고, true인 조건만 가격을 확인한다.
const priceCheckOn = (lotto, key) => isPlainObject(lotto.triggerPriceCheck) && lotto.triggerPriceCheck[key] === true;

// remainderMaxRound(무순위)와 arbitraryMaxRound(임의공급)가 양의 정수일 때만 반복 공급 규칙을 쓴다. null이면 끈다.
const roundSetting = (value) => (Number.isInteger(value) && value > 0 ? value : null);
const maxRoundOf = (lotto, key = 'remainder') => roundSetting(key === 'arbitrary' ? lotto.arbitraryMaxRound : lotto.remainderMaxRound);

// 반복 공급 차수를 읽는 조건과 읽는 법. 불법행위 재공급에는 차수가 없다.
const ROUND_READERS = { remainder: (name) => parseRemainderRound(name), arbitrary: (name) => parseArbitraryRound(name) };

// 반복 공급(무순위 remainderMaxRound차, 임의공급 arbitraryMaxRound차 이상)이면 그 차수, 아니면 null이다. 시세를 보지 않는 조건이면 null이다.
function repeatedRoundOf(trigger, notice, lotto) {
  if (!trigger || !priceCheckOn(lotto, trigger.key) || !ROUND_READERS[trigger.key]) return null;
  const round = ROUND_READERS[trigger.key](notice.name);
  const maxRound = maxRoundOf(lotto, trigger.key);
  return round !== null && maxRound !== null && round >= maxRound ? round : null;
}

// 있는데 형식이 틀린 조건형 설정. 예전 동작으로 돌아가므로 로그의 soft=bad_trigger_config로 알린다.
export function badTriggerConfig(lotto) {
  const checks = lotto.triggerPriceCheck;
  const badRound = (value) => value !== undefined && value !== null && roundSetting(value) === null;
  return (checks !== undefined && !isPlainObject(checks)) || badRound(lotto.remainderMaxRound) || badRound(lotto.arbitraryMaxRound);
}

// 로또 마진 기준(lotto.minMarginManwon 0 이상)이 틀리면 어떤 공고도 로또가 될 수 없다. 로그의 soft=bad_margin_config로 알린다.
// 마진율 조건은 없어 lotto.minMarginRate는 보지 않는다.
export const badMarginConfig = (lotto) => !validLottoConfig(lotto);

// 비교 범위를 넓혀 쓴 추정이면 판별 근거에 덧붙일 말. 읍·면 주소가 같은 읍·면 단지를 못 찾아 시군구로 넓힌 경우가 가장 위험하다.
// 더 좁은 범위를 실제로 볼 수 있었을 때만 적는다(basis.widened).
// 구 없는 주소를 구 전체 거래로 쟀으면(basis.crossWard) 그 말도 적는다.
function scopeNote(basis) {
  if (basis.kind !== 'comparables') return null;
  const notes = [];
  if (basis.widened) notes.push(basis.townWide ? '비교 범위 확대(같은 읍·면 단지 없어 시군구)' : `비교 범위 확대(${basis.scope})`);
  if (basis.crossWard) notes.push('구 없는 주소라 구 전체 합산');
  return notes.length > 0 ? notes.join(', ') : null;
}

// 시세 추정의 판정. 마진이 0 이하면 아님, 로또 조건(로또가 될 수 있는 근거, 안전 마진 1억 이상)을 넘으면 로또,
// 마진은 양수인데 못 넘으면 확인 필요다. rule은 로또 근거 규칙(임의공급은 같은 단지 경로만, src/market-estimate.js의 lottoEvidence)이다.
const gradeOf = (best, lotto, rule = {}) => {
  if (!(best.margin > 0)) return 'not';
  return qualifiesAsLotto(best, lotto, rule) ? 'lotto' : 'check';
};

// 로또 조건 중 넘지 못한 마진 기준. 근거에는 실제 값을, 주간 메일용 사유에는 기준만 적는다.
function missedMargins(best, lotto) {
  // 기준 설정이 틀렸으면 값을 찍지 않는다(NaN이 근거에 나오지 않게).
  if (!validLottoConfig(lotto)) return [{ actual: '로또 기준 설정 오류', bound: '로또 기준 설정 오류' }];
  // 실제 값은 만 원 단위로 적는다. 억 단위로 줄이면 9,999만 원이 "1.0억 < 1.0억"으로 읽힌다.
  return [{ actual: `안전 마진 ${best.margin}만 원 < ${lotto.minMarginManwon}만 원`, bound: `안전 마진 ${eok(lotto.minMarginManwon)} 미만` }];
}

// 확인 필요인 까닭. 근거가 약하면(evidenceSufficient가 아님, 비교 단지 실효 신뢰도 하) 시세 근거가 약하다는 것을,
// 임의공급이 비교 단지만으로 기준을 넘었으면 같은 단지 거래가 없다는 것을, 아니면 넘지 못한 마진 기준을 적는다.
// note는 주간 메일의 확인 필요 항목에 쓰는 짧은 사유다. 마진과 신뢰도는 메일에서 따로 적는다.
// low는 근거가 약해서인지다. 근거 약함·큰 마진 알림(weakAlertOf)은 이 경우만 본다.
function checkCause(best, lotto, rule = {}) {
  if (rule.sameOnly && best.basis?.kind !== 'same' && evidenceSufficient(best, rule) && meetsMarginRule(best, lotto)) {
    return { sameOnly: true, reason: '임의공급은 같은 단지 거래로만 로또 판정(비교 단지 추정만 있음)', note: '임의공급, 같은 단지 거래 없음(비교 단지 추정만)' };
  }
  if (!evidenceSufficient(best, rule)) {
    const scope = scopeNote(best.basis);
    return { low: true, reason: `시세 근거가 약함(신뢰도 하${scope ? `, ${scope}` : ''})`, note: `시세 근거가 약함${scope ? `(${scope})` : ''}` };
  }
  const missed = missedMargins(best, lotto);
  return {
    reason: `마진이 기준에 못 미침(${missed.map((item) => item.actual).join(', ')})`,
    note: `마진이 기준에 못 미침(${missed.map((item) => item.bound).join(' 또는 ')})`,
  };
}

// 근거 약함·큰 마진 알림(lotto.weakEvidenceAlert)의 실효 기준. 안전 마진은 로또 기준보다 느슨해지지 않게 로또 기준과 큰 쪽을 쓴다.
// 로또에는 마진율 조건이 없어졌지만 이 알림은 자기 마진율 기준(minMarginRate)을 그대로 쓴다. 안전 마진과 마진율을 모두 넘어야 한다.
// 설정이 없거나 enabled가 false이거나, 이 설정(validMarginConfig)이나 로또 기준(validLottoConfig)의 값이 틀리면 null이라 알림 대상이 없다.
export function weakAlertBar(lotto) {
  const setting = lotto?.weakEvidenceAlert;
  if (!isPlainObject(setting) || setting.enabled === false) return null;
  if (!validMarginConfig(setting) || !validLottoConfig(lotto)) return null;
  return {
    minMarginManwon: Math.max(setting.minMarginManwon, lotto.minMarginManwon),
    minMarginRate: setting.minMarginRate,
  };
}

// 있는데 형식이 틀린 근거 약함 알림 설정. 알림이 꺼지므로 로그의 soft=bad_weak_alert_config로 알린다.
export function badWeakAlertConfig(lotto) {
  const setting = lotto.weakEvidenceAlert;
  if (setting === undefined || setting === null) return false;
  if (!isPlainObject(setting)) return true;
  return setting.enabled !== false && !validMarginConfig(setting);
}

// 확인 필요의 까닭이 근거 약함이고(마진 기준 미달이 아니고) 안전 마진과 마진율이 근거 약함 알림 기준을 모두 넘는지.
// 읍·면 공고를 시군구 전체 단지로 잰 추정(townWide)과 비교 단지 추정만 있는 임의공급(rule.sameOnly)은 알리지 않는다.
function weakAlertOf(best, lotto, cause, rule = {}) {
  if (!cause.low) return false;
  if (best.basis?.townWide === true) return false;
  if (rule.sameOnly && best.basis?.kind !== 'same') return false;
  const bar = weakAlertBar(lotto);
  return Boolean(bar) && meetsMarginAndRate(best, bar);
}

// 저장된 행의 근거 약함·큰 마진 알림 표시(판별 근거의 WEAK_ALERT_MARK, src/notion-store.js의 weakEvidenceAlert)를 지금 설정으로 다시 본다.
// 이번 실행에서 다시 판정하지 않은 행(carriedStatus)과 조회 실패로 이전 판정을 유지하는 행(keepPreviousLotto)이 쓴다.
// - 지금 설정의 기준(weakAlertBar)이 없으면(꺼짐, 설정 오류) 표시가 있어도 알림 대상이 아니다.
// - 저장된 안전 마진(margin)과 마진율(marginRate)이 있으면 각각 지금 기준 이상이어야 한다. 기준을 올렸으면 예전 표시로 알리지 않는다.
// - 값이 없으면(옛 행, 조회 실패로 값을 쓰지 않은 행) 표시만 본다.
export function storedWeakAlert(row, lotto) {
  if (row?.weakEvidenceAlert !== true) return false;
  const bar = weakAlertBar(lotto);
  if (!bar) return false;
  if (Number.isFinite(row.margin) && row.margin < bar.minMarginManwon) return false;
  if (Number.isFinite(row.marginRate) && row.marginRate < bar.minMarginRate) return false;
  return true;
}

// 조회 실패로 낮아진 신뢰도를 되돌려 판정했으면 판별 근거 끝에 밝힐 말.
function lookupNoteOf(best) {
  const level = effectiveConfidence(best);
  return level !== best.confidence ? `; 분양권·역 정보 조회 실패로 신뢰도를 ${best.confidence}로 낮췄으나 ${level} 기준으로 판정` : '';
}

// 조건형 로또 후보의 최종 판정. lotto.triggerPriceCheck에서 켠 조건만 시세를 본다. 기본 설정은 불법행위 재공급을 포함해 모두 켜 예외가 없다. 설정으로 끈 조건만 늘 로또다.
// 시세를 보는 조건은 일반 공고와 같은 기준(gradeOf)으로 가른다.
// 1) 추정이 있고 안전 마진이 0 이하면 신뢰도와 상관없이 아님.
// 2) 신뢰도 중 이상이고 안전 마진 lotto.minMarginManwon 이상, 마진율 lotto.minMarginRate 이상이면 로또.
// 3) 마진은 양수인데 신뢰도가 하이거나 마진 기준 중 하나라도 못 넘으면 확인 필요(STATUS.CHECK). 긴급 알림은 보내지 않는다.
//    다만 신뢰도 하 때문이고 마진이 근거 약함 알림 기준(weakAlertBar)을 넘으면 weakEvidenceAlert를 붙여 [로또 후보·근거 약함] 알림을 보낸다.
// 4) 추정이 없으면 확인 필요다. 시세를 모르는 채로 로또라고 알리지 않는다.
// 5) 무순위(재공급에는 차수가 없다)가 remainderMaxRound차 이상이면 확인 필요가 될 공고도, 추정이 없는 공고도 아님이다(repeatedRound).
//    임의공급은 arbitraryMaxRound차 이상이 같다. 반복 공급은 같은 단지 거래 근거(스트레스 검사 없이 근거 충분)로 로또 조건을 넘을 때만 로또다.
//    비교 단지 추정이나 스트레스 검사로만 넘는 공고는 아님(등급 패스)이고 근거 약함 알림도 없다(evaluatePrice의 rule).
// 신뢰도는 분양권·역 정보 조회 실패로만 내려갔으면 내려가기 전 값으로 본다(effectiveConfidence). 조회 한 번 실패로
// 중 신뢰도의 로또가 확인 필요가 되어 알림이 사라지지 않게 한다. 표시하는 신뢰도는 하 그대로다.
function decideTrigger(trigger, { notice, best, undetermined, lookupFailed = false, lotto, rule = {} }) {
  const { key, label } = trigger;
  const candidate = {
    status: STATUS.LOTTO,
    reason: best ? `${label}; ${priceText(best)}` : label,
    shortReason: best ? `${label}; ${shortPriceText(best)}` : label,
  };
  if (!priceCheckOn(lotto, key)) return candidate;
  const round = repeatedRoundOf(trigger, notice, lotto);
  const repeated = round !== null;
  const repeatedResult = () => {
    const head = `${label} ${round}차 반복 공급`;
    return {
      status: STATUS.NOT,
      reason: `${head}; ${best ? priceText(best) : `시세 추정 없음(${undetermined})`}`,
      shortReason: `${head}; ${best ? shortPriceText(best) : '시세 추정 없음'}`,
      repeatedRound: round,
    };
  };
  // 반복 공급이면 확인 필요 대신 아님이다. 같은 공고가 계속 나오는 무순위를 근거가 약한 채로 알리지 않는다. 근거 약함·큰 마진 알림 대상이어도 같다.
  const checkResult = (head, note, lookupNote = '') => (repeated ? repeatedResult() : {
    status: STATUS.CHECK,
    reason: `${best ? `${head}; ${priceText(best)}` : head}${lookupNote}`,
    shortReason: best ? `${head}; ${shortPriceText(best)}` : head,
    checkNote: note,
  });
  if (!best) {
    const head = `${label} 해당이나 시세 추정 없음(${undetermined})`;
    // 시세 조회 실패로 모르는 것이면 반복 공급보다 먼저 확인 필요로 두고, keepPreviousLotto가 저장된 로또를 유지한다.
    // 일시적인 조회 실패가 3차 이상 무순위의 로또를 아님으로 내리지 않게 한다.
    if (lookupFailed) return { status: STATUS.CHECK, reason: head, shortReason: head, checkNote: head, lookupFailed: true };
    return checkResult(head, head);
  }
  const lookupNote = lookupNoteOf(best);
  const grade = gradeOf(best, lotto, rule);
  if (grade === 'not') {
    return {
      status: STATUS.NOT,
      reason: `${label} 해당이나 시세 대비 이점 없음; ${priceText(best)}${lookupNote}`,
      shortReason: `${label} 해당이나 시세 이점 없음; ${shortPriceText(best)}`,
      // 반복 공급이면 등급은 근거와 상관없이 패스다(src/grade.js).
      ...(repeated ? { repeatedRound: round } : {}),
    };
  }
  if (grade === 'lotto') return lookupNote ? { ...candidate, reason: `${candidate.reason}${lookupNote}` } : candidate;
  const cause = checkCause(best, lotto, rule);
  if (!repeated && weakAlertOf(best, lotto, cause, rule)) {
    return weakAlertResult({
      reason: `${label} 해당이나 ${cause.reason}; ${WEAK_ALERT_MARK}; ${priceText(best)}${lookupNote}`,
      shortReason: `${label}; ${shortPriceText(best)}; ${cause.reason}`,
      checkNote: `${label} 해당이나 ${cause.note}`,
    });
  }
  return checkResult(`${label} 해당이나 ${cause.reason}`, `${label} 해당이나 ${cause.note}`, lookupNote);
}

// 근거 약함·큰 마진 알림 대상의 확인 필요. 등급은 판정 보류 그대로이고 로또로 올리지 않는다.
// 카카오톡은 200자라 shortReason은 마진을 앞에 둔다. 시세 근거가 약하다는 말은 알림 머리말과 안내 줄에도 있다.
const weakAlertResult = ({ reason, shortReason, checkNote }) => ({ status: STATUS.CHECK, reason, shortReason, checkNote, weakEvidenceAlert: true });

// 조건 없는 APT의 판정. 조건형 공고와 같은 등급 기준(gradeOf)을 쓴다. 추정이 없는 경우는 부르는 쪽이 판별 불가로 정한다.
function decideByMargin(best, lotto, rule = {}) {
  const reason = `${priceText(best)}${lookupNoteOf(best)}`;
  const shortReason = shortPriceText(best);
  const grade = gradeOf(best, lotto, rule);
  if (grade === 'lotto') return { status: STATUS.LOTTO, reason, shortReason };
  if (grade === 'not') return { status: STATUS.NOT, reason, shortReason };
  const cause = checkCause(best, lotto, rule);
  if (weakAlertOf(best, lotto, cause, rule)) {
    return weakAlertResult({ reason: `${cause.reason}; ${WEAK_ALERT_MARK}; ${reason}`, shortReason: `${shortReason}; ${cause.reason}`, checkNote: cause.note });
  }
  return { status: STATUS.CHECK, reason: `${cause.reason}; ${reason}`, shortReason: `${cause.reason}; ${shortReason}`, checkNote: cause.note };
}

// 추정이 없으면 best가 null이고 undetermined에 까닭이 있다. failed는 실거래 조회가 실패해 이번에는 모르는 경우,
// unmapped는 단지 주소의 시군구 코드를 찾지 못한 경우다.
// 같은 단지 표본이 모자란 주택형이 있으면 조회 창을 market.sameComplex.windowMonths 순서로 넓힌다. 넓힌 창마다 { months, rows, presaleOk }를 돌려준다.
// raw는 지금까지 읽은 전체 원본 행(정리 전)이고 covered는 읽은 개월 수다. 추가 조회는 windowReader가 상한과 첫 장애 중단을 맡는다.
// 기본 창의 분양권 조회가 이번 실행에서 실패했으면(presaleOk false) 같은 API를 더 부르지 않고 넓히지 않는다.
// incomplete는 넓혀야 할 창을 windowReader가 주지 못한 경우(상한, 시간, 장애)다. 이번 실행 사정으로 모르는 것이라 판정을 조회 실패처럼 다룬다.
// 기본 창의 분양권 조회 실패(같은 API가 승인 전이면 매번 실패한다)와 창 설정이 없는 경우는 넓히지 않을 뿐 incomplete가 아니다.
async function readSameComplexWindows({ windowReader, codes, models, rows, raw, subject, presaleOk, lotto, market, today, onWindow }) {
  const windows = [];
  let covered = lotto.tradeMonths;
  let all = raw;
  let incomplete = false;
  if (!windowReader || !presaleOk) return { windows, raw: all, covered, incomplete };
  let short = sameComplexShortModels({ models, rows, subject, lotto, market, today });
  for (const months of sameComplexWindows(market, lotto)) {
    if (short.length === 0) break;
    const extra = await windowReader.read(codes, completeMonths(today, months).slice(covered));
    if (!extra) {
      incomplete = true;
      break;
    }
    all = [...all, ...extra];
    covered = months;
    const windowLotto = { ...lotto, tradeMonths: months };
    const windowRows = cleanTrades(all, { market, lotto: windowLotto, today });
    windows.push({ months, rows: windowRows, presaleOk });
    onWindow(months);
    short = sameComplexShortModels({ models: short, rows: windowRows, subject, lotto: windowLotto, market, today });
  }
  return { windows, raw: all, covered, incomplete };
}

// 시세 상향 가능성. 비교 단지 경로일 때만 같은 시군구 market.upsideCheck.months개월 분양권·입주권을 본다. 창을 넓히며 이미 읽은 달은 다시 부르지 않는다.
// 분양권 조회가 실패한 실행(presaleOk false)에서는 보지 않는다.
async function checkUpside({ best, windowReader, codes, raw, covered, presaleOk, lotto, market, today }) {
  const setting = upsideSettings(market, lotto);
  if (!setting || best?.basis.kind !== 'comparables' || !windowReader || !presaleOk) return null;
  let all = raw;
  if (covered < setting.months) {
    const extra = await windowReader.read(codes, completeMonths(today, setting.months).slice(covered), { trades: false });
    if (!extra) return null;
    all = [...all, ...extra];
  }
  const rows = cleanTrades(all.filter((row) => row.presale), { market, lotto: { ...lotto, tradeMonths: setting.months }, today });
  const result = upsideCheck({ rows, best, lotto, market });
  return result ? { ...result, months: setting.months } : null;
}

// 공고 유형에 맞춘 시세 설정. 불법행위 재공급은 같은 단지 최소 표본을 market.sameComplex.resupplyMinSamples(2)로 낮춘다.
// 같은 단지 창 확대(sameComplexShortModels)와 추정(estimateFromSameComplex)이 모두 이 값을 쓴다.
function marketFor(notice, market) {
  const min = market.sameComplex?.resupplyMinSamples;
  if (notice.kind !== 'remainder' || notice.houseSecd !== '06' || !Number.isInteger(min) || min < 1) return market;
  return { ...market, sameComplex: { ...market.sameComplex, minSamples: min } };
}

// rule은 로또 근거 규칙(임의공급은 { sameOnly: true }), reference는 첫 재개발 참고 마진을 낼지(검증된 도심 재개발 그룹)다.
async function estimateNotice(notice, models, { config, today, getTrades, getPresale, aptInfo, windowReader = null, walkMinutes, preferConfident, rule = {}, reference = false, onError, onSoft, onValuation = () => {} }) {
  const { lotto } = config;
  const market = marketFor(notice, config.market);
  const { codes, fallbackCode, umd, village } = resolveAddress(notice.address, notice.region);
  if (codes.length === 0) return { best: null, undetermined: '시군구 코드 미매핑', unmapped: true };
  try {
    const months = completeMonths(today, lotto.tradeMonths);
    // 구로 나뉜 시의 주소에 구가 없으면 코드가 여럿이라 구마다 조회한다(src/sgg-codes.js). 공고 법정동이 나오는 구의 거래만 쓰고,
    // 구 코드가 모두 비면 구 없는 시 코드로 한 번 더 조회한다(readTradesFor).
    const read = await readTradesFor(getTrades, { codes, fallbackCode }, months, { umd, village });
    const trades = read.rows;
    // 지역 안 공고의 실거래가 한 건도 없으면(대체 코드도 비면) 코드 문제일 수 있다. 판정은 그대로 두고 건수만 센다.
    if (trades.length === 0) onSoft('trade_lookup_empty');
    const presale = await readPresaleByCodes(getPresale, read.codes, months);
    const raw = [...trades, ...presale.rows];
    const rows = cleanTrades(raw, { market, lotto, today });
    // 공고 주소의 동이 거래 행에 없으면 행정동을 법정동으로 바꾼다(광명1동 → 광명동, src/market-estimate.js의 repairDong).
    // 그래도 없으면 주소의 동을 그대로 두고 확인하지 못한 동(umdUnverified)으로 표시한다. 같은 단지 거래 찾기만 다른 동의 행을 빼지 않고,
    // 근거 약함 게이트, 비교 단지, 첫 재개발 참고 마진은 주소의 동을 그대로 쓴다(아파트 거래가 없는 동의 첫 재개발).
    const repaired = repairDong(umd, raw);
    const place = repaired ?? umd;
    const unverified = Boolean(umd) && repaired === null;
    if (repaired !== umd) onValuation(repaired ? 'umd_repaired' : 'umd_unverified');
    const context = { market, lotto, today };
    const subjectOf = (umdUnverified) => buildSubject({
      name: notice.name,
      builder: notice.builder,
      umd: place,
      village,
      jibun: subjectJibun(notice.address, umd, village),
      walkMinutes,
      moveIn: notice.moveIn ?? null,
      today,
      repeatSale: isRepeatSale(notice),
      umdUnverified,
      market,
    });
    // 위치를 모르면 같은 단지 거래(새 거래 행의 이름 일치)의 동·지번을 공고 위치로 쓴다(adoptLocality). 기본 창에서 먼저, 넓힌 창에서 한 번 더 본다.
    const given = adoptLocality(subjectOf(unverified), rows, models, context);
    const wide = await readSameComplexWindows({
      windowReader, codes: read.codes, models, rows, raw, subject: given, presaleOk: presale.ok, lotto, market, today,
      onWindow: (windowMonths) => onValuation(`same_window_read_${windowMonths}`),
    });
    const widest = wide.windows.at(-1)?.rows ?? rows;
    // 넓힌 창의 거래에 주소의 동이 나오면 확인한 동이다.
    const stillUnverified = unverified && repairDong(umd, wide.raw) !== umd;
    const subject = adoptLocality(stillUnverified === unverified ? given : subjectOf(stillUnverified), widest, models, context);
    if (subject.adopted) onValuation('locality_adopted');
    const lookup = await resolveStations({ aptInfo, codes: read.codes, subject, models, rows, windows: wide.windows, lotto, market, today, onSoft });
    const best = estimateBestMargin({
      models,
      rows,
      subject,
      stations: lookup.stations,
      stationLookupFailed: lookup.failed,
      presaleOk: presale.ok,
      crossWard: read.crossWard,
      preferConfident,
      windows: wide.windows,
      rule,
      lotto,
      market,
      today,
    });
    // 넓혀야 할 같은 단지 창을 못 읽었으면(windowIncomplete) 기본 창 결과를 그대로 쓰되 이번 실행에서 다 보지 못한 것으로 표시한다.
    const incomplete = wide.incomplete ? { windowIncomplete: true } : {};
    // 첫 재개발 참고 마진. 같은 단지 거래로 시세를 낸 공고는 보지 않는다(자기 시세가 있다).
    // 첫 재개발이면 같은 구 신축이 모자라 참고 마진이 없어도 { first: true, margin: null }을 남긴다. 등급이 마진 음수의 첫 재개발을 패스 대신 보류로 둔다.
    const ref = reference && best?.basis.kind !== 'same'
      ? firstRedevelopmentReference({ models, rows, subject, lotto, market, today, maxAgeYears: newBuildMaxAge(config) })
      : null;
    const refField = ref ? { reference: ref } : {};
    if (!best) return { best, undetermined: '실거래 표본 부족', ...incomplete, ...refField };
    const upside = await checkUpside({ best, windowReader, codes: read.codes, raw: wide.raw, covered: wide.covered, presaleOk: presale.ok, lotto, market, today });
    // unverified: 주소에 동이 분명히 있으나 그 동의 거래가 없어 확인하지 못함(등급 사유 '동네 거래 없음'). 지번 읽기 실패와 다르다.
    const jibun = subject.adopted ? 'adopted' : subject.umdUnverified ? 'unverified' : !place && !village ? 'noPlace' : jibunState(notice.address, umd, village);
    // 비교 단지 경로인데 같은 단지 거래가 있었는지(표본 부족으로 같은 단지 경로가 되지 못함). 등급의 오래된 비교 단지 보류가 쓴다(src/grade.js).
    const sameRows = best.basis.kind === 'same' ? null : sameComplexRows(widest, subject, best.area, context).length;
    return { best, undetermined: null, upside, jibun, sameRows, ...incomplete, ...refField };
  } catch (error) {
    onError(safeError(error));
    return { best: null, undetermined: '실거래 조회 실패', failed: true };
  }
}

// 이미 지었을 수 있는 단지의 공고인지. 무순위·재공급·임의공급과, APT 라벨로 올라온 조합원 자격상실·제명 세대나 회차 붙은 재공급이다.
// 입주 전 옛 건물 매매를 가르는 기준(src/market-estimate.js의 isPreCompletionSale)이 다르다. 처음 분양하는 APT는 입주 예정 연도 - 1보다 앞선 매매를 뺀다.
const REPEAT_SALE_NAME = /자격\s*상실|제명|잔여\s*세대|\d+\s*회차/;
export const isRepeatSale = (notice) => notice.kind === 'remainder' || notice.kind === 'arbitrary' || REPEAT_SALE_NAME.test(String(notice.name ?? ''));

// 첫 재개발 참고 마진의 신축 기준(년). config.grade.newBuildMaxAgeYears, 없으면 10년.
const newBuildMaxAge = (config) => (Number.isFinite(config.grade?.newBuildMaxAgeYears) ? config.grade.newBuildMaxAgeYears : 10);

// 등급(src/grade.js)이 보류 사유의 세부와 등급 사유를 가르는 데 쓰는 근거 요약. Notion 열로는 쓰지 않는다.
const evidenceOf = (best, jibun, sameRows = null) => ({
  path: best.basis.kind,
  windowMonths: best.basis.windowMonths ?? null,
  windowStep: best.basis.windowStep ?? 0,
  ipjuSamples: best.basis.ipjuSamples ?? 0,
  // 같은 단지 경로의 거래 종류별 건수. 등급 사유(src/grade.js)가 "같은 단지 입주권 5건"처럼 적는다.
  samples: best.basis.samples ?? null,
  saleSamples: best.basis.saleSamples ?? 0,
  presaleSamples: best.basis.presaleSamples ?? 0,
  gate: best.basis.gate ?? [],
  local: best.basis.local ?? null,
  total: best.basis.total ?? null,
  scope: best.basis.scope ?? null,
  maxAge: best.basis.maxAge ?? null,
  ageStep: best.basis.ageStep ?? 0,
  townWide: Boolean(best.basis.townWide),
  // 비교 단지의 평균 연식(년)과, 비교 단지 경로일 때 같은 단지 거래 행 수(표본 부족). 등급의 오래된 비교 단지 보류가 쓴다(src/grade.js).
  meanAge: best.basis.meanAge ?? null,
  sameRows: Number.isFinite(sameRows) ? sameRows : null,
  jibun: jibun ?? null,
  // 넓힌 창의 같은 단지 추정과 비교 단지 추정을 겨뤘으면 이긴 경로와 두 신뢰도(src/market-estimate.js의 chooseCandidate). 아니면 null이다.
  contest: best.basis.contest ?? null,
});

// 추정을 Notion 열 값으로 옮긴다. estimated는 estimateNotice의 결과(지번 읽기 상태, 시세 상향 가능성)다.
const priceFields = (best, estimated = {}, rule = {}) => ({
  topPrice: best.price,
  // 안전 마진과 최고 분양가를 정한 주택형의 전용면적(㎡)
  judgedArea: Number.isFinite(best.area) ? Math.round(best.area * 100) / 100 : null,
  estimate: best.estimate,
  margin: best.margin,
  marginRate: best.marginRate,
  confidence: best.confidence,
  // 판정에 쓴 신뢰도. 분양권·역 정보 조회 실패로만 내려간 값은 내려가기 전 값이다(effectiveConfidence). 표시하는 confidence는 그대로다.
  effectiveConfidence: effectiveConfidence(best),
  // 건수만 센다. 같은 단지 거래로 계산하면 역 보정이 필요 없어 비어 있다.
  stationState: best.basis.stationState ?? null,
  complexOutliers: best.outliers ?? 0,
  // 시세 추정에 쓴 거래 건수(같은 단지 거래 또는 비교 단지 표본). 청약 등급의 환금성에 쓴다(src/grade.js).
  tradeSamples: best.basis.samples ?? null,
  evidence: evidenceOf(best, estimated.jibun, estimated.sameRows),
  // 근거 충분(같은 단지 경로이거나 비교 단지 실효 신뢰도 중 이상). 등급(src/grade.js)이 쓴다.
  evidenceSufficient: evidenceSufficient(best, rule),
  // 시세 상향 가능성(flagged일 때만). APT 계열에서는 오를 신호다(src/grade.js).
  ...(estimated.upside?.flagged ? { upside: { ratio: estimated.upside.ratio, samples: estimated.upside.samples, months: estimated.upside.months } } : {}),
});

// 넓혀야 할 같은 단지 창을 이번 실행에서 못 읽었을 때 판별 근거에 붙이는 줄.
const WINDOW_INCOMPLETE_LINE = '같은 단지 넓힌 창: 이번 실행의 조회 한도·장애로 못 읽어 기본 창으로 판정(다음 실행에서 다시 봄)';

// 판별 근거 끝에 시세 출처 줄과(있으면) 시세 상향 가능성 줄, 넓힌 창을 못 읽었다는 줄을 붙인다.
const withSourceLines = (reason, best, estimated, market) => {
  const lines = [
    sourceLine(best, market),
    ...(estimated.upside?.flagged ? [upsideLine(estimated.upside, best.area)] : []),
    ...(estimated.windowIncomplete ? [WINDOW_INCOMPLETE_LINE] : []),
  ];
  return [reason, ...lines].filter(Boolean).join('\n');
};

// 청약홈 주택형 조회가 재시도 뒤에도 비었을 때의 오류 종류(src/sources/applyhome.js). 오류 메일 대신 soft로 센다.
const MODELS_EMPTY = 'applyhome_models_empty';

// 차익 공유 유형(나눔형, 신혼희망타운)의 내 몫을 안전 마진에 반영한다. 양수 마진에만 계수를 곱하고 음수 마진은 그대로 둔다.
// 마진율은 바꾼 마진을 최고 분양가로 나눈 값이다. 추정 시세, 시세 신뢰도, 분양가, 근거 경로는 그대로다.
// 바꾸기 전 마진과 마진율은 sharedGain에 남겨 등급 사유와 판별 근거에 함께 적는다. 신혼희망타운은 계수 1.0이라 차감이 없다.
export function applySharedGain(best, shared) {
  const margin = best.margin > 0 ? Math.round(best.margin * shared.factor) : best.margin;
  return {
    ...best,
    margin,
    marginRate: marginRateOf(margin, best.price),
    sharedGain: { type: shared.type, factor: shared.factor, marginBefore: best.margin, marginRateBefore: best.marginRate },
  };
}

// 차익 공유를 반영했으면 판별 근거 앞에 붙이는 머리말. 신혼희망타운은 수익공유형 대출을 받을 때 차익을 나누므로 대출 조건 확인을 적는다.
function sharedGainHead(best) {
  const shared = best.sharedGain;
  if (!shared) return null;
  if (shared.factor === 1) return shared.type === '신혼희망' ? '신혼희망타운(차익 공유 차감 없음, 수익공유형 대출 조건 확인)' : null;
  // 음수 마진은 바꾸지 않으므로 머리말도 없다.
  if (shared.marginBefore === best.margin) return null;
  const rate = (value) => (Number.isFinite(value) ? `${Math.round(value * 100)}%` : '없음');
  return `차익 공유(${shared.type}, 내 몫 ×${shared.factor}) 반영: 안전 마진 ${eok(shared.marginBefore)} → ${eok(best.margin)}, 마진율 ${rate(shared.marginRateBefore)} → ${rate(best.marginRate)}`;
}

async function evaluatePrice(notice, { config, today, getModels, getFactModels, getTrades, getPresale, aptInfo, windowReader = null, walkMinutes = null, onError = () => {}, onSoft = () => {}, onSoftOnce = onSoft, onValuation = () => {} }) {
  const { lotto, market } = config;
  const result = (status, reason, extra = {}) => ({
    status, reason, topPrice: null, estimate: null, margin: null, marginRate: null, confidence: null, ...extra,
  });

  // 대상 외 경로의 분양가는 공고의 사실이라 적는다. 판정, 마진, 추정 시세는 건드리지 않는다.
  const facts = async () => factFields(await lookupFactModels(notice, { getFactModels, onSoftOnce }));

  if (!config.alertRegions.includes(notice.region)) {
    return result(STATUS.OUT_OF_SCOPE, '알림 지역이 아님', await facts());
  }
  // 판정 조건보다 먼저 본다. 저장된 추정 값이 남지 않도록 clearMarket으로 지우게 한다.
  if (badSharedGainConfig(market)) onSoftOnce('bad_shared_gain_config');
  // 차익을 나누는 유형(나눔형, 신혼희망타운)은 보통 공고처럼 판정하고 안전 마진에 내 몫을 곱한다(아래 applySharedGain).
  // 토지임대부, 지분적립형은 표에서 빼는 유형이라 관심 행만 여기 온다. 예전처럼 판정하지 않고 추정 값을 비운다.
  const shared = sharedGainOf(notice, market);
  const restricted = excludedType(notice, market);
  if (restricted) {
    // 평균 분양가는 공고의 사실이라 제한 유형에도 적는다. 실거래는 조회하지 않는다.
    // 표시용 값이라 실패해도 오류 메일 없이 실행당 한 번만 건수로 남긴다.
    let restrictedModels = null;
    try {
      restrictedModels = await getModels(notice);
    } catch {
      onSoftOnce('average_price_lookup_failed');
    }
    return result(STATUS.OUT_OF_SCOPE, `제한 유형(${restricted})은 로또 판별과 안전 마진 대상이 아님`, {
      clearMarket: true,
      ...factFields(restrictedModels),
    });
  }

  // LH 공고는 상세·공급 정보로 주택형과 단지 주소를 읽었을 때만 판별한다(조회 상태는 src/lh-detail-map.js의 lhDetailState).
  // 조회가 실패했거나 상한에 걸리면 이번에는 모르는 것이라 판별 불가로 두어 저장된 로또를 유지한다(keepPreviousLotto).
  // 자료가 없거나(요청 코드 없음, 쓸 수 있는 주택형 없음) 단지 주소를 찾지 못하면 예전처럼 대상 외다.
  if (notice.kind === 'lh') {
    const status = notice.noticeStatus ? ` (${notice.noticeStatus})` : '';
    const lhFacts = factFields(notice.models);
    const pending = LH_PENDING_REASONS[notice.lhDetailState];
    // 상세·공급 조회 실패와 상한은 이번에 모르는 것이라 저장된 로또를 유지한다(lookupFailed).
    if (pending) return result(STATUS.UNDETERMINED, `${pending}${status}`, { ...lhFacts, lookupFailed: true });
    if (!hasLhModels(notice.models)) {
      if (notice.lhDetailState !== 'ok') return result(STATUS.OUT_OF_SCOPE, `LH 상세 정보 없음${status}`, lhFacts);
      return result(STATUS.OUT_OF_SCOPE, `${notice.lhModelsUnattached ? 'LH 단지 주소 미매핑' : 'LH 공급 정보 없음'}${status}`, lhFacts);
    }
    if (resolveAddress(notice.address, notice.region).codes.length === 0) return result(STATUS.OUT_OF_SCOPE, `LH 단지 주소 미매핑${status}`, lhFacts);
  }

  const trigger = flagTrigger(notice, lotto);
  // 임의공급은 같은 단지 거래로만 로또가 된다(비교 단지 추정이 1억을 넘어도 확인 필요, 등급 보류).
  // 불법행위 재공급은 넓힌 창(24개월까지)의 같은 단지 추정도 근거 충분이다. 다른 유형은 넓힌 창 추정이 신뢰도 중 이상일 때만 충분하다.
  const gradeType = gradeTypeOf(notice, config);
  // 스트레스 검사(market.stressTest): 근거가 깨끗한 비교 단지 추정과 넓힌 창의 같은 단지 추정은 보수 시세를 15% 더 깎아도 안전 마진이 1억 이상이면 근거 충분이다.
  const stress = stressSettings(market, lotto);
  const typeRule = gradeType === GRADE_TYPE.ARBITRARY ? { sameOnly: true } : gradeType === GRADE_TYPE.RESUPPLY ? { widenedSame: true } : {};
  // 반복 공급(무순위 3차, 임의공급 2차 이상)은 같은 단지 거래로만 로또가 되고 스트레스 검사를 쓰지 않는다. 비교 단지 추정이나 스트레스 검사로만
  // 로또 조건을 넘으면 확인 필요가 되고, decideTrigger가 반복 공급 아님(등급 패스)으로 둔다. 근거 약함 알림도 없다.
  const repeatedRule = repeatedRoundOf(trigger, notice, lotto) !== null;
  const rule = repeatedRule ? { ...typeRule, sameOnly: true } : stress ? { ...typeRule, stress } : typeRule;
  const usesPrice = notice.kind === 'apt' || Boolean(trigger);
  if (badTriggerConfig(lotto)) onSoftOnce('bad_trigger_config');
  if (badMarginConfig(lotto)) onSoftOnce('bad_margin_config');
  if (badWeakAlertConfig(lotto)) onSoftOnce('bad_weak_alert_config');

  if (!usesPrice) {
    const label = notice.kind === 'remainder' || notice.kind === 'arbitrary' ? '설정에서 제외된 유형' : '판별 대상 유형이 아님';
    return result(STATUS.OUT_OF_SCOPE, label, await facts());
  }

  let models = null;
  // 주택형이나 실거래 조회가 예외로 실패해 이번에는 추정을 모르는 경우. 자료가 없어서 추정이 없는 경우(주택형이 null로 옴, 표본 부족, 미매핑)와 구별한다.
  let lookupFailed = false;
  let modelsEmpty = false;
  try {
    models = await getModels(notice);
  } catch (error) {
    lookupFailed = true;
    // 오류 없이 빈 주택형 응답이 재시도 뒤에도 이어지고 저장된 분양가가 있었거나 차단기가 걸렸으면(evaluateLotto의 getModels)
    // 조회 실패처럼 이전 값(저장된 분양가, 이전 로또)을 두되 오류 메일은 보내지 않는다.
    modelsEmpty = error?.kind === MODELS_EMPTY;
    if (modelsEmpty) onSoft('models_empty');
    else onError(safeError(error));
  }
  const topPrice = topPriceOf(models);

  let best = null;
  let estimated = {};
  let undetermined = models ? null : modelsEmpty ? '주택형 정보 빈 응답' : '주택형 정보 조회 실패';
  if (models?.emptyResponse) {
    // 빈 주택형 응답인데 저장된 분양가가 없던 공고는 자료 없음이다(조회 실패가 아니라 이전 로또를 두지 않는다). 주택형이 없어 시세도 볼 수 없다.
    undetermined = '주택형 정보 빈 응답(저장된 분양가 없음)';
  } else if (models) {
    // 근거가 충분한 주택형을 먼저 본다. 조건형이든 일반 공고든 같은 기준이다. 임의공급은 같은 단지 경로만 로또 근거다.
    // 검증된 도심 재개발 그룹은 첫 재개발 참고 마진도 낸다(오를 신호, src/grade.js).
    estimated = await estimateNotice(notice, models, {
      config, today, getTrades, getPresale, aptInfo, windowReader, walkMinutes, preferConfident: true, rule, reference: groupOf(notice, config) === GROUP.REDEVELOPMENT, onError, onSoft, onValuation,
    });
    ({ best, undetermined } = estimated);
    if (best && shared) best = applySharedGain(best, shared);
    // 넓혀야 할 같은 단지 창을 이번 실행의 한도·장애로 못 읽었으면(windowIncomplete) 기본 창 결과를 그대로 쓰고 따로 표시한다.
    // lookupFailed와 섞지 않는다. lookupFailed는 decideTrigger에서 반복 공급 규칙보다 먼저 확인 필요로 두는 갈래라, 섞으면 넓힌 창만 못 읽은
    // 3차 이상 무순위(추정 없음)가 아님 대신 확인 필요가 된다. 저장된 로또·근거 약함 알림의 유지는 keepPreviousLotto가 windowIncomplete로 따로 본다.
    lookupFailed = Boolean(estimated.failed);
    if (!best && estimated.windowIncomplete) undetermined = `${undetermined}, 같은 단지 넓힌 창 못 읽음`;
  }

  const incomplete = estimated.windowIncomplete ? { windowIncomplete: true } : {};
  const extras = {
    ...(best?.sharedGain ? { sharedGain: best.sharedGain } : {}),
    ...(estimated.reference ? { reference: estimated.reference } : {}),
  };
  const price = { ...(best ? priceFields(best, estimated, rule) : { topPrice }), ...priceFacts(models), ...incomplete, ...extras };
  const head = best ? sharedGainHead(best) : null;
  const sourced = (reason) => (best ? withSourceLines(head ? `${head}; ${reason}` : reason, best, estimated, market) : reason);

  // LH는 비교 단지가 없는 신도시 블록이 많아, 추정이 없으면 다른 분양가상한제 공고와 달리 확인 필요가 아니라 판별 불가다.
  // 추정이 있으면 다른 조건형 공고와 같은 기준이다.
  if (notice.kind === 'lh' && !best) return result(STATUS.UNDETERMINED, `LH 공공분양; 시세 추정 없음(${undetermined})`, { ...price, ...(lookupFailed ? { lookupFailed: true } : {}) });
  if (trigger) {
    const { status, reason, ...extra } = decideTrigger(trigger, { notice, best, undetermined, lookupFailed, lotto, rule });
    return result(status, sourced(reason), { ...price, ...extra });
  }
  if (!best) return result(STATUS.UNDETERMINED, undetermined, { ...price, ...(lookupFailed ? { lookupFailed: true } : {}) });
  const { status, reason, ...extra } = decideByMargin(best, lotto, rule);
  return result(status, sourced(reason), { ...price, ...extra });
}

// 이번 판정이 조회 실패로 모르는 것(lookupFailed)이면 이전 로또를 유지한다. 조회 실패 하나로 알림이 조용히 사라지지 않게 하려는 것이다.
// 판별 불가이거나 시세 조회 실패로 추정을 못 구한 조건형 공고의 확인 필요가 여기에 든다. 조건 없는 공고와 LH도 같다.
// 자료가 없어서 모르는 경우(실거래 표본 부족, 시군구 코드 미매핑, 주택형 없음)는 실패가 아니라 유지하지 않는다. 아니면 로또가 영영 남는다.
// 시세로 정한 판정은 유지하지 않는다. 신뢰도 하 추정이 만든 아님·확인 필요, 신뢰도 중 이상 추정의 아님·확인 필요,
// 무순위 반복 공급으로 정한 아님이 모두 그렇다. 약한 추정이 이전 로또를 붙들어 로또가 아닌 공고에 긴급 알림이 가던 것을 없앤다.
// 이전 판정이 근거 약함·큰 마진 알림 대상이었으면(previousWeakAlert) 같은 까닭으로 그 표시를 유지한다. 상태는 확인 필요이고 로또로 올리지 않는다.
// previousWeakAlert는 저장된 표시를 지금 설정으로 다시 본 값(storedWeakAlert)을 넘긴다. 알림을 껐거나 기준을 저장된 마진보다 올렸으면 false라 유지하지 않는다.
// 넓혀야 할 같은 단지 창을 이번 실행의 한도·장애로 못 읽은 판정(windowIncomplete)도 조회 실패처럼 확인 필요·판별 불가일 때만 유지한다.
// 아님은 유지하지 않는다. 기본 창의 비교 단지로 마진이 0 이하라는 것은 시세로 정한 근거이고, 한도가 실행마다 걸리면 유지에 끝이 없어서다.
//
// 유지한 판정(keptPrevious)은 이번 실행의 시세 값(안전 마진, 마진율, 추정 시세, 판단 주택형)을 지운다. 다 보지 못한 실행의 값이라
// 등급(src/grade.js)과 알림 문구에 쓰지 않는다. Notion 저장(src/notion-store.js의 buildProperties)도 keptPrevious면 이 열들과 시세 신뢰도·
// 최고 분양가를 보내지 않아 저장된 값이 남는다(PATCH에서 빠진 속성은 바뀌지 않는다). 저장된 마진이 남아야 다음 실행의 storedWeakAlert가
// 같은 값으로 다시 본다. stored는 저장된 행이다. 알림의 짧은 근거에는 이번 실행의 마진 대신 저장된 안전 마진·마진율을 적는다(없으면 적지 않는다).
export function keepPreviousLotto(evaluation, previousStatus, { previousWeakAlert = false, stored = null } = {}) {
  if (previousStatus !== STATUS.LOTTO && !previousWeakAlert) return evaluation;
  const missing = evaluation.lookupFailed === true || evaluation.windowIncomplete === true;
  const unknown = missing && (evaluation.status === STATUS.UNDETERMINED || evaluation.status === STATUS.CHECK);
  if (!unknown) return evaluation;
  const weak = previousStatus !== STATUS.LOTTO;
  const label = weak ? `이전 판별 유지(${WEAK_ALERT_MARK})` : '이전 판별 유지';
  return {
    ...evaluation,
    ...KEPT_CLEARED,
    keptPrevious: true,
    status: weak ? STATUS.CHECK : STATUS.LOTTO,
    ...(weak ? { weakEvidenceAlert: true } : {}),
    reason: `${label} (이번 실행: ${evaluation.reason})`,
    shortReason: keptShortReason(label, evaluation, stored),
  };
}

// 유지한 판정에서 지우는 이번 실행의 시세 값. 공고의 사실(주택형별·평균·최저 분양가)과 경로 건수용 근거(evidence)는 둔다.
const KEPT_CLEARED = { estimate: null, margin: null, marginRate: null, judgedArea: null };

// 유지한 판정의 짧은 근거(카카오톡). 저장된 안전 마진이 있으면 200자에서 잘리지 않게 앞에 둔다. 이번 실행에 마진이 있었으면(넓힌 창을 못 읽어
// 기본 창으로 낸 추정) 다 보지 못한 값이라 적지 않고 까닭만 적는다. 마진이 없던 조회 실패는 예전처럼 이번 실행의 짧은 근거를 붙인다.
function keptShortReason(label, evaluation, stored) {
  const storedText = Number.isFinite(stored?.margin)
    ? `저장된 안전 마진 ${eok(stored.margin)}${Number.isFinite(stored.marginRate) ? `, 마진율 ${rateText(stored.marginRate)}` : ''}; `
    : '';
  const current = Number.isFinite(evaluation.margin)
    ? (evaluation.windowIncomplete ? '같은 단지 넓힌 창 못 읽음' : '조회 실패')
    : (evaluation.shortReason ?? evaluation.reason);
  return `${storedText}${label} (이번 실행: ${current})`;
}
