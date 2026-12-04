// 거래사례 비교 방식의 시세와 안전 마진 계산. 외부 호출과 파일 입출력이 없는 순수 함수만 둔다.
// 금액은 만원, 단가는 만원/㎡다. 계수의 의미는 docs/SETUP.md의 10장을 참고한다.
import { median } from './util.js';
import { monthsForCode, reformPartners } from './sgg-codes.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const DAYS_PER_MONTH = 30.4375;
// 부동소수 누적 합이 경계값 바로 아래에 머무는 경우를 막는다.
const EPSILON = 1e-9;

export const CONFIDENCE = { HIGH: '상', MID: '중', LOW: '하' };


// 로마 숫자(Ⅱ, ⅲ)는 아라비아 숫자로 바꾼다. 단지명 정규화가 기호를 지워 '포레나Ⅱ'가 '포레나'와 같아지지 않게 한다.
const ROMAN = /[Ⅰ-Ⅻⅰ-ⅻ]/g;
const romanToDigits = (text) => text.replace(ROMAN, (char) => String(char.charCodeAt(0) - (char.charCodeAt(0) >= 0x2170 ? 0x2170 : 0x2160) + 1));
const compact = (value) => romanToDigits(String(value ?? '')).replace(/\s+/g, '').toLowerCase();

// 찾은 제한 유형의 키워드를 돌려준다. 띄어 쓴 공고명과 신혼희망타운 유형 코드도 잡는다.
export function restrictedType(notice, market) {
  const name = compact(notice.name);
  const keyword = market.restrictedNameKeywords.find((item) => name.includes(compact(item)));
  if (keyword) return keyword;
  // LH는 유형(`분양주택 토지임대부`, `공공분양신혼희망 …`, `… 나눔형`)에도 제한 유형이 온다. 청약홈 유형 라벨에는 이 단어가 없다.
  const type = compact(notice.typeLabel);
  const typeKeyword = market.restrictedNameKeywords.find((item) => type.includes(compact(item)));
  if (typeKeyword) return typeKeyword;
  return notice.houseSecd === '10' ? '신혼희망' : null;
}

// restrictedType과 같은 규칙으로 찾은 제한 유형 키워드를 모두 돌려준다(restrictedNameKeywords 순서).
// 이름과 유형에 여러 제한 유형이 섞인 공고(예: 나눔형이면서 토지임대부)를 가리는 데 쓴다.
export function restrictedKeywords(notice, market) {
  const name = compact(notice.name);
  const type = compact(notice.typeLabel);
  const found = market.restrictedNameKeywords.filter((item) => name.includes(compact(item)) || type.includes(compact(item)));
  if (notice.houseSecd === '10' && !found.includes('신혼희망')) found.push('신혼희망');
  return found;
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
// 차익 공유 계수는 0보다 크고 1 이하만 쓴다.
const validShare = (value) => Number.isFinite(value) && value > 0 && value <= 1;

// 있는데 형식이 틀린 market.sharedGain. 참고 마진을 계산하지 않으므로 로그의 soft=bad_shared_gain_config로 알린다.
export function badSharedGainConfig(market) {
  const shares = market.sharedGain;
  if (shares === undefined || shares === null) return false;
  return !isPlainObject(shares) || !Object.values(shares).every(validShare);
}

// 차익을 나누는 제한 유형(market.sharedGain, 나눔형과 신혼희망)의 참고 마진 계수. 결과는 { type, factor } 또는 null이다.
// 찾은 제한 유형이 모두 sharedGain에 있을 때만 쓴다. 토지임대부, 지분적립형이 하나라도 섞이면 null이라 예전처럼 마진을 비운다.
// 여럿이면 계수가 가장 작은 유형이다. 계수가 틀리면 null이다.
export function sharedGainOf(notice, market) {
  const shares = market.sharedGain;
  if (!isPlainObject(shares)) return null;
  const found = restrictedKeywords(notice, market);
  if (found.length === 0) return null;
  const items = found.map((type) => ({ type, factor: shares[type] }));
  if (!items.every((item) => validShare(item.factor))) return null;
  return items.reduce((low, item) => (item.factor < low.factor ? item : low));
}

// 판정에서 빼는 제한 유형. 차익을 나누는 유형(나눔형, 신혼희망타운)은 내 몫(sharedGainOf)으로 보통 공고처럼 판정하므로 빼지 않는다.
// 토지임대부, 지분적립형(또는 그것이 섞인 공고)만 남는다. 이 유형은 표에서도 뺀다(src/table-scope.js의 excludeTypeKeywords). 관심 행만 여기까지 온다.
export function excludedType(notice, market) {
  const restricted = restrictedType(notice, market);
  if (!restricted) return null;
  return sharedGainOf(notice, market) ? null : restricted;
}

export function monthsBetween(from, to) {
  return (Date.parse(to) - Date.parse(from)) / DAY_MS / DAYS_PER_MONTH;
}

// 값이 오름차순일 때 누적 가중치가 q에 처음 닿는 값. 표본 사이를 보간하지 않아 손으로 검산할 수 있다.
export function weightedQuantile(items, q) {
  const valid = items.filter((item) => Number.isFinite(item.value) && item.weight > 0);
  if (valid.length === 0) return null;
  const sorted = [...valid].sort((a, b) => a.value - b.value);
  const target = sorted.reduce((sum, item) => sum + item.weight, 0) * q;
  let cumulative = 0;
  for (const item of sorted) {
    cumulative += item.weight;
    if (cumulative + EPSILON >= target) return item.value;
  }
  return sorted.at(-1).value;
}

const quantile = (values, q) => weightedQuantile(values.map((value) => ({ value, weight: 1 })), q);

// 사분위 범위를 중위값으로 나눈 값. 표본이 하나면 0이다.
export function spreadOf(values) {
  const middle = quantile(values, 0.5);
  if (!(middle > 0)) return null;
  return (quantile(values, 0.75) - quantile(values, 0.25)) / middle;
}

// 1주택 유상취득, 감면 없음을 가정한다. 6억 원과 9억 원 사이는 세율이 직선으로 오른다.
export function acquisitionTax(price, tax) {
  let rate;
  if (price <= tax.lowPriceManwon) rate = tax.lowRate;
  else if (price >= tax.highPriceManwon) rate = tax.highRate;
  else {
    const position = (price - tax.lowPriceManwon) / (tax.highPriceManwon - tax.lowPriceManwon);
    rate = tax.lowRate + (tax.highRate - tax.lowRate) * position;
  }
  return Math.round(price * rate * (1 + tax.educationRatio));
}

export function stationFactor(minutes, station) {
  if (!Number.isFinite(minutes)) return station.otherFactor;
  return station.bands.find((band) => minutes <= band.maxMinutes)?.factor ?? station.otherFactor;
}

// 공동주택 상세 정보의 지하철역 거리를 분으로 바꾼다. 구간 값은 윗값으로, `20분초과`는 21로 본다. 읽지 못하면 null이다.
export function parseWalkMinutes(value) {
  const text = compact(value);
  const range = /^\d+~(\d+)분?(이내|이하|미만)?$/.exec(text);
  if (range) return Number(range[1]);
  const within = /^(\d+)분?(이내|이하|미만)?$/.exec(text);
  if (within) return Number(within[1]);
  const over = /^(\d+)분?초과$/.exec(text);
  return over ? Number(over[1]) + 1 : null;
}

// 단지명과 같은 정규화를 써서 S클래스와 에스클래스처럼 표기만 다른 브랜드를 같게 본다.
const tierOf = (text, tiers) => {
  const normalized = normalizeComplexName(text);
  if (!normalized) return null;
  return ['top', 'mid'].find((tier) => tiers[tier].some((keyword) => normalized.includes(normalizeComplexName(keyword)))) ?? null;
};

// 컨소시엄은 첫 번째로 적힌 회사를 주간사로 본다.
export function leadBuilder(builder) {
  return String(builder ?? '').split(/[,/&+·、]|\s및\s/).map((part) => part.trim()).find(Boolean) ?? '';
}

// 단지명의 브랜드를 먼저 보고, 없으면 시공사(주간사)를 본다. 모르면 중립 계수를 쓰는 other다.
export function brandTier({ name, builder }, brand) {
  return tierOf(name, brand.nameKeywords) ?? tierOf(leadBuilder(builder), brand.builderKeywords) ?? 'other';
}

export function ageFactor(ageYears, age) {
  const years = Math.min(Math.max(ageYears, 0), age.maxYears);
  return 1 - age.ratePerYear * years;
}

// 같은 단지가 영문과 한글 브랜드 표기로 섞여 두 단지로 세지지 않게 한글 표기로 맞춘다.
// 앞이 영문자이면 다른 낱말의 일부(BUS클래스, SKIPARK)이므로 바꾸지 않는다.
const BRAND_SPELLINGS = [
  [/(^|[^a-z])s클래스/g, '$1에스클래스'],
  [/(^|[^a-z])e편한세상/g, '$1이편한세상'],
  [/(^|[^a-z])sk뷰/g, '$1에스케이뷰'],
  [/(^|[^a-z])skview/g, '$1에스케이뷰'],
  [/(^|[^a-z])ipark/g, '$1아이파크'],
  [/(^|[^a-z])hillstate/g, '$1힐스테이트'],
  [/(^|[^a-z])thesharp/g, '$1더샵'],
];

export const normalizeComplexName = (name) => BRAND_SPELLINGS.reduce(
  (text, [pattern, korean]) => text.replace(pattern, korean),
  compact(name)
    .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
    .replace(/[^0-9a-z가-힣]/g, ''),
).replace(/(아파트|단지)+$/, '');

const lotKey = (row) => `${row.umd ?? ''}|${row.jibun ?? ''}|${normalizeComplexName(row.aptName)}`;

// 매매 자료에 단지 일련번호가 없을 수 있어 그때는 법정동, 지번, 단지명으로 묶는다.
// 같은 단지의 분양권 행처럼 일련번호가 없는 행은 같은 위치의 일련번호를 따른다.
function complexKeyFn(rows) {
  const seqByLot = new Map();
  for (const row of rows) if (row.aptSeq) seqByLot.set(lotKey(row), row.aptSeq);
  return (row) => {
    const seq = row.aptSeq || seqByLot.get(lotKey(row));
    return seq ? `seq:${seq}` : `lot:${lotKey(row)}`;
  };
}

// 취소 거래, 직거래, 저층, 토지임대부, 조회 기간 밖 거래를 뺀다. 값이 없는 항목은 거르는 근거로 쓰지 않는다.
export function cleanTrades(rows, { market, lotto, today }) {
  const filter = market.tradeFilter;
  return rows.filter((row) => {
    if (row.cancelled || row.landLease) return false;
    if (String(row.dealingGbn ?? '').includes('직거래')) return false;
    if (Number.isFinite(row.floor) && row.floor <= filter.lowFloorMax) return false;
    if (row.dealDate && monthsBetween(row.dealDate, today) > lotto.tradeMonths + 1) return false;
    return row.amount > 0 && row.area > 0;
  });
}

function recencyWeight(row, { market, lotto, today }) {
  const months = row.dealDate ? Math.max(monthsBetween(row.dealDate, today), 0) : lotto.tradeMonths;
  return 0.5 ** (months / market.tradeFilter.recencyHalfLifeMonths);
}

const withoutOutliers = (units, filter) => {
  if (units.length < filter.outlierMinSamples) return units;
  const middle = median(units.map((item) => item.value));
  return units.filter((item) => Math.abs(item.value - middle) <= middle * filter.outlierBand);
};

function unitsOf(rows, context) {
  const items = rows.map((row) => ({ value: row.amount / row.area, weight: recencyWeight(row, context), row }));
  return withoutOutliers(items, context.market.tradeFilter);
}

// 같은 평형인지. 판단 주택형 전용면적의 ±lotto.areaToleranceRate(10%) 안이다. 비율 설정이 없거나 틀리면 예전 값인 ±lotto.areaToleranceM2(3㎡)를 쓴다.
// 같은 단지 거래, 비교 단지, 시세 상향 검사, 첫 재개발 참고 마진이 모두 이 기준을 쓴다.
export function sameSize(rowArea, area, lotto) {
  const rate = lotto?.areaToleranceRate;
  if (Number.isFinite(rate) && rate > 0 && rate < 1) return Math.abs(rowArea - area) <= area * rate + EPSILON;
  return Math.abs(rowArea - area) <= lotto.areaToleranceM2;
}

const nearArea = (rows, area, lotto) => rows.filter((row) => sameSize(row.area, area, lotto));

// 입주권 행(src/sources/molit.js의 ipju)은 같은 단지 시세에만 쓴다. 비교 단지는 다른 단지의 시세로 공고 단지를 재므로,
// 조합원 권리 가격인 입주권이 섞이면 단지 사이 비교가 흔들린다(감사에서 다른 공고 3건의 마진이 흔들렸다).
const withoutIpju = (rows) => rows.filter((row) => !row.ipju);

// 면적이 비슷한 거래를 단지 단위로 묶는다. 단지마다 값 하나만 남겨 큰 단지가 결과를 좌우하지 못하게 한다.
// 비교 단지 경로 전용이라 입주권 행은 여기서 뺀다.
export function groupComplexes(allRows, area, context) {
  const { market, lotto, today } = context;
  const rows = withoutIpju(allRows);
  const keyOf = complexKeyFn(rows);
  const groups = new Map();
  for (const row of nearArea(rows, area, lotto)) {
    const key = keyOf(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const thisYear = Number(today.slice(0, 4));
  const complexes = [];
  for (const [key, group] of groups) {
    const kept = unitsOf(group, context);
    if (kept.length === 0 || kept.length < market.comparables.minComplexSamples) continue;
    const first = kept[0].row;
    const buildYears = group.map((row) => row.buildYear).filter(Boolean);
    const presaleOnly = group.every((row) => row.presale);
    complexes.push({
      key,
      aptName: first.aptName ?? '',
      umd: first.umd ?? null,
      jibun: group.find((row) => row.jibun)?.jibun ?? null,
      // 분양권만 있는 단지는 입주 전이라 신축으로 본다. 건축년도를 모르면 연식 보정을 하지 않는다.
      ageYears: buildYears.length > 0 ? thisYear - Math.max(...buildYears) : presaleOnly ? 0 : null,
      brandTier: brandTier({ name: first.aptName }, market.adjustment.brand),
      samples: kept.length,
      unit: weightedQuantile(kept, 0.5),
    });
  }
  return complexes;
}

// 브랜드를 뺀 고유 부분의 길이. 브랜드만 같은 단지를 부분 일치로 묶지 않으려고 쓴다.
function distinctiveLength(name, brand) {
  let rest = name;
  for (const keyword of [...brand.nameKeywords.top, ...brand.nameKeywords.mid]) {
    rest = rest.replaceAll(normalizeComplexName(keyword), '');
  }
  return rest.length;
}

const sameName = (a, b, { allowSubstring, minLength, minDistinctive, brand }) => {
  const left = normalizeComplexName(a);
  const right = normalizeComplexName(b);
  if (!left || !right) return false;
  if (left === right) return true;
  if (!allowSubstring) return false;
  const shorter = left.length < right.length ? left : right;
  const longer = shorter === left ? right : left;
  return shorter.length >= minLength && distinctiveLength(shorter, brand) >= minDistinctive && longer.includes(shorter);
};

// 공고 단지의 거래를 찾는다. 이름이 같거나, 같은 법정동의 같은 지번이면 같은 단지로 본다.
// 법정동을 모르면 시군구 전체와 비교하게 되므로 부분 일치를 인정하지 않는다.
// 국토부 법정동 이름(umdNm)은 '역삼동', '화도읍 마석우리', '마석우리'처럼 올 수 있다. 실응답의 형식은 확인하지 못해 모두 받는다.
export function parseLocality(text) {
  const tokens = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  return {
    town: tokens.find((token) => /(읍|면)$/.test(token)) ?? null,
    village: tokens.find((token) => /리$/.test(token)) ?? null,
    dong: tokens.find((token) => /(동|가)$/.test(token)) ?? null,
  };
}

// 공고 단지의 위치. umd가 읍·면이면 village(리)를 함께 쓴다. 테스트가 umd를 바꿔 넣을 수 있어 매번 계산한다.
export function subjectLocality(subject) {
  const umd = subject.umd ?? '';
  return {
    town: /(읍|면)$/.test(umd) ? umd : null,
    village: subject.village ?? null,
    dong: /(동|가)$/.test(umd) ? umd : null,
  };
}

const localityKind = (place) => (place.dong ? 'dong' : place.town || place.village ? 'town' : null);
const finestPlace = (place) => place.village ?? place.dong ?? place.town;

// 두 위치가 서로 다른 곳임이 확실한지 본다. 한쪽에 없는 단위는 판단에 쓰지 않는다.
export function localityConflict(a, b) {
  const kindA = localityKind(a);
  const kindB = localityKind(b);
  if (kindA && kindB && kindA !== kindB) return true;
  return ['town', 'village', 'dong'].some((part) => a[part] && b[part] && a[part] !== b[part]);
}

const sameFinestPlace = (a, b) => !localityConflict(a, b) && Boolean(finestPlace(a)) && finestPlace(a) === finestPlace(b);

// 거래 행이 공고 단지와 같은 읍·면·리·동을 가리키는지. 지역이 비어 있으면 모르는 것이므로 받는다.
// 리만 있는 행은 어느 읍·면인지 몰라 공고 단지의 리와 같을 때만 받는다.
const sharesPlace = (place, rowPlace) => {
  if (!rowPlace.town && !rowPlace.village && !rowPlace.dong) return true;
  return ['town', 'village', 'dong'].some((part) => place[part] && place[part] === rowPlace[part]);
};

// 공개 로그 진단용. 국토부 법정동 이름의 형식만 센다.
export function localityFormat(text) {
  const place = parseLocality(text);
  if (place.town) return 'town';
  if (place.village) return 'village';
  if (place.dong) return 'dong';
  return 'other';
}

// 단지명의 블록·단지·차수 표시(A51-1, A-12BL → a12, 3블록 → b3, 1단지 → d1, 2차·Ⅱ·끝의 숫자 → p2). 공백을 빼고 소문자로 본다.
// 블록·단지 표시는 괄호 안도 본다. 차수는 공고 이름에서는 괄호 밖에서만 읽고(괄호의 '(9차)'는 공급 차수), 거래 단지명(parenPhase)은
// 괄호 안도 읽는다(국토부 '검단센트럴포레나(2차)'). 같은 이름의 다른 차수 단지('포레나'와 '포레나2차')를 같은 단지로 보지 않게 한다.
// 공급 차수('무순위 14차', '무순위(사후) 3차', '2차 무순위', '제2차 임의공급', '계약취소주택 3차')는 단지 차수가 아니라 뺀다.
const SUPPLY_WORDS = '무순위|사후|잔여세대|잔여|임의공급|재공급|추가모집|추가|계약취소주택|계약취소|취소주택|취소분';
const PAREN = String.raw`(?:\([^)]*\))*`;
const SUPPLY_ROUND = new RegExp(String.raw`(?:${SUPPLY_WORDS})${PAREN}\d{1,2}차|\d{1,2}차${PAREN}(?:${SUPPLY_WORDS})|제\d{1,2}차`, 'g');
// 영문 로마 숫자(II, III, IV)도 차수다. 앞뒤가 영문자가 아닐 때만 본다.
const ASCII_ROMAN = { ii: '2', iii: '3', iv: '4' };
// 거래 단지명의 블록 표시 읽기(괄호 안 차수도 읽음).
const ROW_NAME = { parenPhase: true };
export function blockTokens(name, { parenPhase = false } = {}) {
  let text = compact(name).replace(DASHES, '-');
  const tokens = [];
  text = text.replace(/(?<![a-z])([a-z]{1,2})-?(\d{1,3}(?:-\d{1,2})?)(?![0-9-]|단지)/g, (all, letters, number) => {
    tokens.push(`${letters}${number}`);
    return ' ';
  });
  text = text.replace(/(\d{1,3})(단지|블록|bl)/g, (all, number, kind) => {
    tokens.push(`${kind === '단지' ? 'd' : 'b'}${number}`);
    return ' ';
  });
  const stripped = text.replace(SUPPLY_ROUND, ' ').replace(/(?<![a-z])(iii|ii|iv)(?![a-z])/g, (all) => ASCII_ROMAN[all]);
  const outside = parenPhase ? stripped.replace(/[()[\]]/g, ' ') : stripped.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ');
  const phases = [...outside.matchAll(/(\d{1,2})차/g)].map((match) => `p${match[1]}`);
  const trailing = /[가-힣a-z](\d{1,2})$/.exec(outside.replace(/(\d{1,2})차/g, ' ').trim());
  tokens.push(...phases, ...(trailing ? [`p${trailing[1]}`] : []));
  return [...new Set(tokens)].sort().join(',');
}

const DASHES = /[‐-―−－]/g;

// 공고 단지의 입주 예정 연도(입주 예정월 MVN_PREARNGE_YM에서). 모르면 null이다.
const moveInYearOf = (subject) => (Number.isInteger(subject.moveInYear) ? subject.moveInYear : null);

// 새 거래 행인지. 분양권·입주권이거나 건축년도가 입주 예정 연도 - 1 이상이다.
const isNewRow = (row, subject) => {
  if (row.presale) return true;
  const year = moveInYearOf(subject);
  return year !== null && Number.isFinite(row.buildYear) && row.buildYear >= year - 1;
};

// 옛 건물로 볼 최소 연식(년). 리모델링은 준공 15년, 재건축은 30년이 지나야 하므로 입주 예정 연도보다 이만큼 이상 앞서 지은 건물만 헐린 옛 건물일 수 있다.
export const OLD_BUILDING_MIN_AGE_YEARS = 15;
const oldBuildingMinAge = (market) => {
  const value = market?.sameComplex?.oldBuildingMinAgeYears;
  return Number.isInteger(value) && value >= 2 ? value : OLD_BUILDING_MIN_AGE_YEARS;
};

// 입주 전 공고에서 같은 지번의 옛 건물 매매인지(분양권·입주권은 남긴다). 입주 예정월이 오늘 뒤여야 한다.
// - 처음 분양하는 공고(APT 등): 건축년도가 입주 예정 연도 - 1보다 앞선 매매. 아직 짓지 않은 단지라 그 자리의 그런 매매는 옛 건물이다.
// - 무순위·재공급·임의공급(subject.repeatSale): 입주 예정월은 이미 지은 단지에서도 당첨자 입주 달이라 오늘 뒤일 수 있다. 그런 단지의 매매
//   (입주 예정 연도보다 몇 해 앞서 지은 공고 단지 자신)는 옛 건물이 아니므로 oldBuildingMinAgeYears(15년) 이상 앞선 매매만 뺀다.
const isPreCompletionSale = (row, subject) => {
  const year = moveInYearOf(subject);
  if (subject.beforeMoveIn !== true || year === null || row.presale || !Number.isFinite(row.buildYear)) return false;
  if (subject.repeatSale !== true) return row.buildYear < year - 1;
  const minAge = Number.isInteger(subject.oldBuildingMinAge) ? subject.oldBuildingMinAge : OLD_BUILDING_MIN_AGE_YEARS;
  return row.buildYear <= year - minAge;
};

// 공고 단지의 같은 단지 거래. 매매, 분양권, 입주권을 모두 합치는 곳은 여기뿐이다.
// 입주 전 공고는 같은 지번에 있던 옛 건물의 매매(isPreCompletionSale)를 뺀다.
// 공고 위치(법정동·읍면)를 모르면 이름의 부분 일치는 새 거래 행(isNewRow)에만 쓰고, 이름 일치는 블록·단지 표시(blockTokens)가 같을 때만 받는다.
// 같은 단지 거래에서 위치를 가져온 공고(adoptLocality, subject.adopted)도 이름 일치는 블록·단지 표시가 같을 때만 받는다.
// 블록 주소의 공고는 같은 동에 다른 블록 단지가 붙어 있어, 가져온 동으로 이름 일부 일치를 열면 다른 블록이 섞인다.
export function sameComplexRows(rows, subject, area, { market, lotto }) {
  const place = subjectLocality(subject);
  const known = Boolean(finestPlace(place));
  const blocks = known && subject.adopted !== true ? null : blockTokens(subject.name);
  const nameRule = {
    minLength: market.sameComplex.minNameLength,
    minDistinctive: market.sameComplex.minDistinctiveLength,
    brand: market.adjustment.brand,
  };
  return nearArea(rows, area, lotto).filter((row) => {
    if (isPreCompletionSale(row, subject)) return false;
    const rowPlace = parseLocality(row.umd);
    // 거래 자료에 없는 공고 동(subject.umdUnverified)은 다른 동의 행이라고 빼지 않는다. 그런 행은 이름이 정확히 같고
    // 고유 부분이 충분히 긴(minNameLength, minDistinctiveLength) 이름이며 블록·차수 표시가 같을 때만 받는다. 이름 일부 일치는 같은 곳을 아는 행에만 쓴다.
    if (localityConflict(place, rowPlace)) {
      if (subject.umdUnverified !== true) return false;
      const name = normalizeComplexName(subject.name);
      return name.length >= nameRule.minLength && distinctiveLength(name, nameRule.brand) >= nameRule.minDistinctive
        && blockTokens(row.aptName, ROW_NAME) === blockTokens(subject.name) && sameName(subject.name, row.aptName, { ...nameRule, allowSubstring: false });
    }
    if (subject.jibun && row.jibun && subject.jibun === row.jibun && sameFinestPlace(place, rowPlace)) return true;
    if (!known) {
      if (blockTokens(row.aptName, ROW_NAME) !== blocks) return false;
      return sameName(subject.name, row.aptName, { ...nameRule, allowSubstring: isNewRow(row, subject) });
    }
    if (blocks !== null && blockTokens(row.aptName, ROW_NAME) !== blocks) return false;
    // 포함 관계는 같은 곳임을 아는 행에만 쓴다. 다른 읍의 리만 적힌 행이 이름 일부로 묶이지 않게 한다.
    return sameName(subject.name, row.aptName, { ...nameRule, allowSubstring: sharesPlace(place, rowPlace) });
  });
}

// 공고 위치를 모르면 같은 단지 거래(sameComplexRows)의 법정동·읍면·리와 지번을 공고 위치로 쓴다. 주택형 면적마다 찾은 행을 모두 모아
// 가장 많이 나온 위치와 지번을 고른다. 위치를 알거나 같은 단지 거래가 없으면 subject를 그대로 돌려준다. 바꿨으면 adopted가 true다.
export function adoptLocality(subject, rows, models, context) {
  if (finestPlace(subjectLocality(subject))) return subject;
  const found = [];
  for (const model of models ?? []) {
    if (!(model.area > 0)) continue;
    found.push(...sameComplexRows(rows, subject, model.area, context));
  }
  const top = (values) => {
    const counts = new Map();
    for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
  };
  const umdText = top(found.map((row) => String(row.umd ?? '').trim()));
  if (!umdText) return subject;
  const place = parseLocality(umdText);
  const umd = place.dong ?? place.town ?? null;
  if (!umd && !place.village) return subject;
  const sameUmd = found.filter((row) => String(row.umd ?? '').trim() === umdText);
  return { ...subject, umd, village: place.village ?? null, jibun: subject.jibun ?? top(sameUmd.map((row) => row.jibun)), adopted: true };
}

// 보수 시세에 쓰는 할인율. 측정한 오차만 쓴다. 단지가 minComplexesForLoo(4곳) 이상이면 서로를 맞혀 본 오차와
// 퍼짐(사분위 범위/중위값)의 절반 중 큰 값을 maxDiscount(10%)까지 쓴다. 오차의 중위값은 다수가 서로 같으면 소수의
// 큰 차이를 보지 못해 퍼짐으로 보완한다. 측정할 수 없으면(measured: false) 할인하지 않고 판별 근거에 적는다. 신뢰도는 낮추지 않는다.
// exceeded는 측정값이 상한을 넘었다는 뜻이다.
export function safeDiscount({ looError, spread, comparables }, safe) {
  if (comparables < safe.minComplexesForLoo || looError === null || !Number.isFinite(looError)) {
    return { discount: 0, measured: false, exceeded: false };
  }
  const raw = Math.max(looError, Number.isFinite(spread) ? spread / 2 : 0);
  return { discount: Math.min(Math.max(raw, 0), safe.maxDiscount), measured: true, exceeded: raw > safe.maxDiscount, raw };
}

// 마진율은 안전 마진을 고른 주택형의 최고 분양가(마진 계산에 쓴 가격)로 나눈 비율이다.
// 보수 시세로 나누면 시세가 낮을수록 음수가 크게 부풀어, 분양가 대비로 바꿨다. 가격이 없거나 0이면 비율도 없다.
export function marginRateOf(margin, price) {
  return Number.isFinite(margin) && Number.isFinite(price) && price > 0 ? margin / price : null;
}

function candidateTotals(model, market, unitMiddle, unitLow) {
  const estimate = Math.round(unitMiddle * model.area);
  const safeValue = Math.round(unitLow * model.area);
  const optionCost = market.optionCostManwon;
  const tax = acquisitionTax(model.price, market.acquisitionTax);
  const margin = safeValue - model.price - optionCost - tax;
  return {
    houseType: model.houseType,
    // 전용면적(㎡). Notion `판단 주택형(㎡)`에 쓴다.
    area: model.area,
    price: model.price,
    estimate,
    safeValue,
    optionCost,
    tax,
    margin,
    marginRate: marginRateOf(margin, model.price),
  };
}

const lowerOneLevel = (level) => (level === CONFIDENCE.HIGH ? CONFIDENCE.MID : CONFIDENCE.LOW);

// 역 보정 상태. used: 적용, noInput: 공고 단지 입력 없음, noData: 입력은 있지만 비교 단지 값이 부족함
export const STATION = { USED: 'used', NO_INPUT: 'noInput', NO_DATA: 'noData' };

export function comparableConfidence({ samples, comparables, spread, looError, stationState, presaleOk, ageStep = 0, lastAgeStep = 0, scopePenalty = false, lastStepMinComplexes = Infinity, forceLow = false, discountExceeded = false }, confidence) {
  const { high, mid } = confidence;
  let level = CONFIDENCE.LOW;
  if (samples >= high.samples && comparables >= high.comparables && spread <= high.spread && looError !== null && looError <= high.looError) {
    level = CONFIDENCE.HIGH;
  } else if (samples >= mid.samples && comparables >= mid.comparables && spread <= mid.spread && (looError === null || looError <= mid.looError)) {
    level = CONFIDENCE.MID;
  }
  if (stationState === STATION.NO_INPUT && level === CONFIDENCE.HIGH) level = CONFIDENCE.MID;
  if (stationState === STATION.NO_DATA) level = lowerOneLevel(level);
  // 연식이 비슷한 단지가 부족해 넓혔으면 한 단계 내린다. 연식을 보지 않고 골랐으면 중까지만 오르고,
  // 단지가 lastStepMinComplexes(4곳) 미만이거나 서로 맞혀 볼 수 없거나 중 기준에 못 미치면 하다.
  // 신축 공고 단지를 구축으로 재면 시세가 낮게 잡히므로, 그래도 기준을 넘는 마진은 오히려 작게 잡힌 쪽이다.
  if (ageStep > 0 && ageStep < lastAgeStep) level = lowerOneLevel(level);
  if (ageStep > 0 && ageStep >= lastAgeStep) {
    const agreed = comparables >= lastStepMinComplexes && looError !== null && level !== CONFIDENCE.LOW;
    level = agreed ? CONFIDENCE.MID : CONFIDENCE.LOW;
  }
  // 같은 법정동에 거래가 충분했는데 연식 때문에 시군구로 넓혔으면 위치가 다른 만큼 한 단계 내린다.
  if (scopePenalty) level = lowerOneLevel(level);
  // 읍·면 공고 단지를 시군구 전체 단지로 쟀으면 다른 시장일 수 있어 하다.
  if (forceLow) level = CONFIDENCE.LOW;
  // 측정한 오차가 할인 상한을 넘으면 보수 시세가 실제 위험을 다 담지 못하므로 하다.
  if (discountExceeded) level = CONFIDENCE.LOW;
  return presaleOk ? level : lowerOneLevel(level);
}

// 같은 단지 표본으로 정한 시세. windowStep은 조회 창을 넓힌 단계(0은 기본 창 lotto.tradeMonths)이고 단계마다 신뢰도를 한 단계 내린다.
// 오래된 거래가 섞일수록 지금 시세와 멀어질 수 있어서다. 24개월 창(2단계)은 상에서 시작해도 하가 된다.
function estimateFromSameComplex(model, rows, { market, presaleOk, windowMonths, windowStep = 0, placeKnown = true, subjectName = null }, context) {
  const kept = unitsOf(rows, context);
  if (kept.length < market.sameComplex.minSamples) return null;
  const spread = spreadOf(kept.map((item) => item.value));
  const { highSamples, highSpread } = market.sameComplex;
  const level = kept.length >= highSamples && spread <= highSpread ? CONFIDENCE.HIGH : CONFIDENCE.MID;
  // 분양권 조회가 실패해도 매매 거래만으로 같은 단지 기준을 채우면 중 아래로 내리지 않는다.
  const saleOnly = kept.filter((item) => !item.row.presale).length;
  let confidence = level;
  if (!presaleOk) confidence = saleOnly >= market.sameComplex.minSamples ? CONFIDENCE.MID : lowerOneLevel(level);
  for (let step = 0; step < windowStep; step += 1) confidence = lowerOneLevel(confidence);
  return {
    ...candidateTotals(model, market, weightedQuantile(kept, 0.5), weightedQuantile(kept, 0.25)),
    confidence,
    basis: {
      kind: 'same',
      samples: kept.length,
      saleSamples: saleOnly,
      // 분양권(입주권 제외)과 입주권을 따로 센다.
      presaleSamples: kept.filter((item) => item.row.presale && !item.row.ipju).length,
      ipjuSamples: kept.filter((item) => item.row.ipju).length,
      windowMonths,
      windowStep,
      // 공고 위치(법정동·읍면)를 주소로 아는지. 같은 단지 거래에서 가져온 위치(adopted)와 거래 자료에 없는 동(umdUnverified)은 모르는 것이다.
      // 넓힌 창의 스트레스 검사(evidenceSufficient)는 위치를 알 때만 쓴다.
      placeKnown,
      // 쓴 거래의 단지명이 모두 공고 단지명과 정규화해 같은지. 위치를 모르는 공고의 이름 일부 일치 추정은 신뢰도 중 이상이거나 이 값이 참일 때만 근거 충분이다.
      nameExact: subjectName !== null && kept.every((item) => normalizeComplexName(item.row.aptName) === normalizeComplexName(subjectName)),
      // 표본 퍼짐(사분위 범위/중위값). 스트레스 검사의 깎는 폭(stressCutOf)에 쓴다.
      spread,
    },
  };
}

// 같은 단지 창을 넓힐 설정. market.sameComplex.windowMonths가 기본 창보다 긴 개월 수의 오름차순 목록일 때만 쓴다. 틀리면 넓히지 않는다.
export function sameComplexWindows(market, lotto) {
  const months = market.sameComplex?.windowMonths;
  if (!Array.isArray(months)) return [];
  const valid = months.every((value, index) => Number.isInteger(value) && value > lotto.tradeMonths && (index === 0 || value > months[index - 1]));
  return valid ? months : [];
}

// 같은 단지 표본이 주택형별 최소 표본 수(market.sameComplex.minSamples) 미만인 주택형. 이 주택형이 있을 때만 창을 넓힌다.
export function sameComplexShortModels({ models, rows, subject, lotto, market, today }) {
  const context = { market, lotto, today };
  return models.filter((model) => model.area > 0 && model.price > 0
    && unitsOf(sameComplexRows(rows, subject, model.area, context), context).length < market.sameComplex.minSamples);
}

const hasWalk = (complex) => Number.isFinite(complex.walkMinutes);

// 단지의 조건 계수. 값을 모르는 항목은 공고 단지와 같게 두어 그 항목의 보정이 생기지 않게 한다.
function conditionFactors(complex, adjustment, { useStation, subjectStation, subjectAge }) {
  return {
    station: useStation && hasWalk(complex) ? stationFactor(complex.walkMinutes, adjustment.station) : subjectStation,
    brand: adjustment.brand.factors[complex.brandTier] ?? adjustment.brand.factors.other,
    age: ageFactor(complex.ageYears ?? subjectAge, adjustment.age),
  };
}

const factorProduct = ({ station, brand, age }) => station * brand * age;

const boundFactor = (factor, adjustment) => Math.min(Math.max(factor, adjustment.minFactor), adjustment.maxFactor);

// 나머지 단지로 각 단지의 값을 맞혀 본 상대 오차의 중위값. 단지가 3곳 미만이면 검증할 수 없어 null이다.
export function leaveOneOutError(complexes, adjustment, options) {
  if (complexes.length < 3) return null;
  const errors = complexes.map((target) => {
    const targetFactor = factorProduct(conditionFactors(target, adjustment, options));
    const predictions = complexes
      .filter((other) => other !== target)
      .map((other) => {
        const otherFactor = factorProduct(conditionFactors(other, adjustment, options));
        return other.unit * boundFactor(targetFactor / otherFactor, adjustment);
      });
    return Math.abs(median(predictions) - target.unit) / target.unit;
  });
  return median(errors);
}

// 연식이 공고 단지와 가까운 단지를 먼저 고른다. 같은 법정동에 낡고 거래가 많은 단지가 섞여 있어도 신축 비교 단지가
// 밀려나지 않게 하려는 것이다. 연식 단계마다 법정동, 시군구 순으로 보고, 표본과 단지 수가 모자라면 단계를 넓힌다.
// 마지막 단계(null)는 연식을 보지 않으며 예전처럼 표본 수만 본다.
export function selectComparables(complexes, subject, { market, lotto }) {
  const { preferMaxAgeYears, ageWidenSteps, minComplexes, maxComparables } = market.comparables;
  const steps = [preferMaxAgeYears, ...ageWidenSteps];
  const total = (list) => list.reduce((sum, complex) => sum + complex.samples, 0);
  const place = subjectLocality(subject);
  const within = (test) => complexes.filter((complex) => {
    const other = parseLocality(complex.umd);
    return !localityConflict(place, other) && test(other);
  });
  // 동 주소는 법정동, 시군구 순이다. 읍·면 주소는 리, 같은 읍·면, 시군구 순이다. 큰 시군구 안의 다른 생활권을 먼저 쓰지 않게 한다.
  const scopes = place.town
    ? [
      ...(place.village ? [['리', within((other) => other.village === place.village)]] : []),
      // 같은 읍·면 안의 다른 리는 다른 곳이 아니라 넓힌 범위다. 리가 달라도 받는다.
      ['읍·면', complexes.filter((complex) => parseLocality(complex.umd).town === place.town)],
      ['시군구', complexes],
    ]
    : [['법정동', place.dong ? within((other) => other.dong === place.dong) : []], ['시군구', complexes]];
  const firstPool = scopes[0][1];
  const attempt = (ageStep, maxAge, scope, pool) => {
    const anyAge = maxAge === null;
    const eligible = anyAge
      ? pool
      : pool.filter((complex) => complex.ageYears !== null && Math.abs(complex.ageYears - subject.ageYears) <= maxAge);
    if (total(eligible) < lotto.minSamples) return null;
    if (!anyAge && eligible.length < minComplexes) return null;
    const picked = [...eligible].sort((a, b) => b.samples - a.samples).slice(0, maxComparables);
    // 가장 좁은 범위에 거래가 충분했는데 연식 때문에 넓혔으면 한 단계 내린다.
    const scopePenalty = scope !== scopes[0][0] && total(firstPool) >= lotto.minSamples;
    const townWide = Boolean(place.town) && scope === '시군구';
    // widened는 가장 좁은 범위가 아니라 넓힌 범위에서 비교 단지를 골랐다는 뜻이다. 연식 때문이든 거래가 모자라서든 같다.
    // 가장 좁은 범위를 실제로 볼 수 있었을 때만 넓힌 것이다. 법정동을 읽지 못한 동 주소는 처음부터 시군구라 넓힌 것이 아니다.
    const widened = scope !== scopes[0][0] && Boolean(place.town || place.dong);
    return { scope, picked, ageStep, lastAgeStep: steps.length - 1, maxAge, scopePenalty, townWide, widened };
  };
  // 기본(scopeFirst 꺼짐)은 연식 단계가 바깥이다. 켜면 가까운 범위를 연식보다 먼저 본다(같은 법정동의 구축 → 시군구의 신축).
  // 기본값을 두는 까닭은 docs/SETUP.md 9장에 적는다.
  if (market.comparables.scopeFirst === true) {
    for (const [scope, pool] of scopes) {
      for (const [ageStep, maxAge] of steps.entries()) {
        const found = attempt(ageStep, maxAge, scope, pool);
        if (found) return found;
      }
    }
    return null;
  }
  for (const [ageStep, maxAge] of steps.entries()) {
    for (const [scope, pool] of scopes) {
      const found = attempt(ageStep, maxAge, scope, pool);
      if (found) return found;
    }
  }
  return null;
}

// 고른 비교 단지 중 공고 단지와 같은 법정동(읍·면 주소는 같은 읍·면이나 리)에 있는 단지 수. 공고 위치를 모르면 null이다.
export function localComplexCount(complexes, subject) {
  const place = subjectLocality(subject);
  if (!place.dong && !place.town) return null;
  return complexes.filter((complex) => {
    const other = parseLocality(complex.umd);
    if (place.dong) return other.dong === place.dong;
    return other.town === place.town || (Boolean(place.village) && other.village === place.village);
  }).length;
}

// 근거 약함 게이트(market.evidenceGate). 비교 단지 경로에서 아래 중 하나라도 맞으면 실효 신뢰도를 하로 캡한다. 같은 단지 경로는 보지 않는다.
// - localShare: 쓴 비교 단지 중 공고 법정동·읍면 소속 비율이 minLocalShare 미만(noLocality: 공고 주소의 법정동·읍면을 읽지 못함)
// - scope: 고른 범위가 scopes(기본 시군구)에 있음
// - age: 연식 단계가 maxAgeYears(15년)를 넘음(연식 무관 포함)
// 설정이 없거나 enabled가 false면 보지 않는다.
export function evidenceGateOf({ scoped, used, subject }, gate) {
  const local = localComplexCount(used, subject);
  const info = { reasons: [], local, total: used.length };
  if (!gate || gate.enabled === false) return info;
  if (local === null) info.reasons.push('noLocality');
  else if (Number.isFinite(gate.minLocalShare) && used.length > 0 && local / used.length < gate.minLocalShare) info.reasons.push('localShare');
  if (Array.isArray(gate.scopes) && gate.scopes.includes(scoped.scope)) info.reasons.push('scope');
  if (Number.isFinite(gate.maxAgeYears) && (scoped.maxAge === null || scoped.maxAge > gate.maxAgeYears)) info.reasons.push('age');
  return info;
}

// 보정 뒤 단지들의 중위값에서 크게 벗어난 단지를 뺀다. 짝수 개면 가운데 두 값의 평균을 중심으로 쓴다.
// 벗어난 단지가 outlierMaxShare(25%)를 넘으면 이상치가 아니라 시세가 둘로 갈린 것이므로 빼지 않는다.
// 빼고도 outlierMinRemaining(4곳) 이상 남을 때만 뺀다.
export function dropComplexOutliers(adjusted, comparables) {
  const middle = median(adjusted.map((complex) => complex.adjustedUnit));
  const kept = adjusted.filter((complex) => complex.adjustedUnit >= middle * comparables.outlierLow && complex.adjustedUnit <= middle * comparables.outlierHigh);
  const removed = adjusted.length - kept.length;
  if (removed === 0 || removed > Math.floor(adjusted.length * comparables.outlierMaxShare)) return adjusted;
  return kept.length >= comparables.outlierMinRemaining ? kept : adjusted;
}

const meanAgeOf = (complexes) => {
  const ages = complexes.map((complex) => complex.ageYears).filter(Number.isFinite);
  return ages.length > 0 ? Math.round(ages.reduce((sum, age) => sum + age, 0) / ages.length) : null;
};

function estimateFromComparables(model, rows, subject, inputs, context) {
  const { market } = context;
  const scoped = selectComparables(groupComplexes(rows, model.area, context), subject, context);
  if (!scoped) return null;
  const picked = scoped.picked.map((complex) => ({ ...complex, ...inputs.stations.get(complex.key) }));
  const stationLookupFailed = Boolean(inputs.stationLookupFailed);
  const { adjustment } = market;
  const coverage = picked.filter(hasWalk).length / picked.length;
  // 값이 있는 단지만 보정하고 나머지는 그대로 두면 섞이므로, 값이 적으면 전체에서 역 보정을 뺀다.
  let stationState = STATION.USED;
  if (!hasWalk(subject)) stationState = STATION.NO_INPUT;
  else if (coverage < market.comparables.minStationShare) stationState = STATION.NO_DATA;
  const useStation = stationState === STATION.USED;
  const options = { useStation, subjectStation: useStation ? stationFactor(subject.walkMinutes, adjustment.station) : 1, subjectAge: subject.ageYears };
  const subjectFactors = conditionFactors(subject, adjustment, options);
  const all = picked.map((complex) => {
    const factors = conditionFactors(complex, adjustment, options);
    const ratio = boundFactor(factorProduct(subjectFactors) / factorProduct(factors), adjustment);
    return {
      ...complex,
      adjustedUnit: complex.unit * ratio,
      brandRatio: subjectFactors.brand / factors.brand,
      ageRatio: subjectFactors.age / factors.age,
    };
  });
  const adjusted = dropComplexOutliers(all, market.comparables);
  const outliers = all.length - adjusted.length;
  // 신뢰도와 할인율은 이상치를 빼기 전 전체로 계산한다. 뺀 뒤의 단지만 보면 남은 단지끼리 서로를 확인하는 셈이 된다.
  const allValues = all.map((complex) => complex.adjustedUnit);
  const looError = leaveOneOutError(all, adjustment, options);
  const spread = spreadOf(allValues);
  const safe = safeDiscount({ looError, spread, comparables: all.length }, market.safeValue);
  const equal = adjusted.map((complex) => ({ value: complex.adjustedUnit, weight: 1 }));
  // 표본과 단지 수는 실제로 쓴 단지만 센다. 빠진 단지로 신뢰도를 올리지 않는다.
  const samples = adjusted.reduce((sum, complex) => sum + complex.samples, 0);
  const middle = weightedQuantile(equal, 0.5);
  const totals = candidateTotals(model, market, middle, middle * (1 - safe.discount));
  const confidenceInputs = {
    samples,
    comparables: adjusted.length,
    spread,
    looError,
    stationState,
    presaleOk: inputs.presaleOk,
    ageStep: scoped.ageStep,
    lastAgeStep: scoped.lastAgeStep,
    // 구 없는 주소의 시에서 공고 동이 있는 구를 찾지 못해 구 전체를 합친 경우도 위치가 다른 만큼 한 단계 내린다.
    scopePenalty: scoped.scopePenalty || Boolean(inputs.crossWard),
    lastStepMinComplexes: market.safeValue.minComplexesForLoo,
    discountExceeded: safe.exceeded,
    forceLow: scoped.townWide,
  };
  // 근거 약함 게이트. 걸리면 표시 신뢰도와 실효 신뢰도(조회 실패 전 값)를 모두 하로 둔다.
  const gate = evidenceGateOf({ scoped, used: adjusted, subject }, market.evidenceGate);
  const capped = gate.reasons.length > 0;
  const confidence = capped ? CONFIDENCE.LOW : comparableConfidence(confidenceInputs, market.confidence);
  // 분양권·역 정보 조회 실패만 없었을 때의 신뢰도. 달라지면 조회 실패로 내려간 것이다.
  // 비교 단지가 적거나 퍼짐이 크거나 범위를 넓힌 것 같은 자료 문제는 그대로 둔다.
  const lookupFailed = !inputs.presaleOk || (stationLookupFailed && stationState === STATION.NO_DATA);
  const withoutFailure = lookupFailed && !capped
    ? comparableConfidence({ ...confidenceInputs, presaleOk: true, stationState: stationLookupFailed && stationState === STATION.NO_DATA ? STATION.USED : stationState }, market.confidence)
    : confidence;
  return {
    ...totals,
    confidenceBeforeLookupFailure: withoutFailure !== confidence ? withoutFailure : null,
    discount: safe.discount,
    discountMeasured: safe.measured,
    discountExceeded: safe.exceeded,
    outliers,
    confidence,
    basis: {
      kind: 'comparables',
      scope: scoped.scope,
      maxAge: scoped.maxAge,
      ageStep: scoped.ageStep,
      // 근거 약함 게이트에 걸린 까닭(없으면 빈 목록)과 쓴 비교 단지 중 공고 법정동·읍면 소속 단지 수(local/total, 위치를 모르면 local null)
      gate: gate.reasons,
      local: gate.local,
      total: gate.total,
      // 비교 단지의 평균 연식(년, 아는 단지만). 시세 출처 줄에 신축·구축을 적는다.
      meanAge: meanAgeOf(adjusted),
      townWide: scoped.townWide,
      widened: scoped.widened,
      crossWard: Boolean(inputs.crossWard),
      // 스트레스 검사(evidenceSufficient)가 보는 값: 이상치를 빼기 전 단지 수, 퍼짐, 서로 맞혀 본 오차, 공고 위치를 같은 단지 거래에서 가져왔는지, 거래 자료에 없는 동인지.
      measuredComplexes: all.length,
      spread,
      looError,
      adopted: subject.adopted === true,
      umdUnverified: subject.umdUnverified === true,
      // 근거의 금액은 공고 주택형 면적 기준이다. 작은 주택형의 ㎡당 가격을 84㎡로 늘리면 실제보다 비싸 보인다.
      area: model.area,
      outliers,
      stationState,
      walkMinutes: subject.walkMinutes,
      stationLookupFailed: inputs.stationLookupFailed,
      samples,
      comparables: adjusted.map((complex) => ({
        name: complex.aptName,
        samples: complex.samples,
        brandRatio: complex.brandRatio,
        ageRatio: complex.ageRatio,
        // 근거 표시용 84㎡ 환산 보정 단가(만원)
        reference: Math.round(complex.adjustedUnit * model.area),
        walkBand: useStation ? complex.walkBand ?? null : null,
      })),
    },
  };
}

// 공동주택 목록에서 비교 단지를 찾는다. 같은 법정동은 이름이 같거나 고유한 이름을 포함할 때,
// 시군구 전체는 이름이 같을 때만 받는다. 브랜드만 있는 이름은 받지 않고, 후보가 여럿이면 고르지 않는다.
export function matchApartment(complex, directory, market) {
  const name = normalizeComplexName(complex.aptName);
  const brand = market.adjustment.brand;
  if (!name || distinctiveLength(name, brand) === 0) return null;
  const target = compact(complex.umd);
  const inDong = directory.filter((entry) => {
    const dong = compact(entry.dong);
    return Boolean(target) && (dong === target || compact(entry.ri) === target || `${dong}${compact(entry.ri)}` === target);
  });
  const named = (list, allowSubstring) => list.filter((entry) => sameName(complex.aptName, entry.name, {
    allowSubstring,
    minLength: market.sameComplex.minNameLength,
    minDistinctive: market.sameComplex.minDistinctiveLength,
    brand,
  }));
  const exactInDong = named(inDong, false);
  const hits = exactInDong.length > 0 ? exactInDong : named(inDong, true);
  const found = hits.length > 0 ? hits : named(directory, false);
  return found.length === 1 ? found[0] : null;
}

// 역 정보를 조회할 단지 목록. 실제 비교에 쓸 단지만 고르고, 같은 단지 거래로 값이 정해지는 주택형은 뺀다.
export function lookupCandidates({ models, rows, subject, windows = [], lotto, market, today }) {
  const context = { market, lotto, today };
  const seen = new Map();
  for (const model of models) {
    if (!(model.area > 0) || !(model.price > 0)) continue;
    // 기본 창의 같은 단지 추정만 비교 단지를 쓰지 않는다. 넓힌 창의 같은 단지 추정은 비교 단지 추정과 겨루므로(chooseCandidate) 조회한다.
    const same = sameComplexCandidate(model, rows, subject, windows, { market, lotto, presaleOk: true }, context);
    if (same && !(same.basis.windowStep > 0)) continue;
    const scoped = selectComparables(groupComplexes(rows, model.area, context), subject, context);
    for (const complex of scoped?.picked ?? []) {
      const known = seen.get(complex.key);
      if (!known || complex.samples > known.samples) seen.set(complex.key, complex);
    }
  }
  // 주택형마다 쓸 단지를 모두 조회한다. 여기서 줄이면 한 주택형만 값이 모자랄 수 있어 상한은 실행당 호출 수로 둔다.
  return [...seen.values()].sort((a, b) => b.samples - a.samples);
}

// 입주 예정월(청약홈 MVN_PREARNGE_YM, '202812', '2028-12', '2028.12')을 'YYYY-MM'으로 읽는다. 못 읽으면 null이다.
export function normalizeMoveIn(value) {
  const match = /^(\d{4})[-.\s/]?(\d{1,2})/.exec(String(value ?? '').trim());
  if (!match) return null;
  const month = Number(match[2]);
  return month >= 1 && month <= 12 ? `${match[1]}-${String(month).padStart(2, '0')}` : null;
}

// moveIn은 입주 예정월, today는 판정일(YYYY-MM-DD, YYYYMMDD도 읽는다)이다. 둘 다 'YYYY-MM'으로 맞춘 뒤 입주 예정월이 판정일의 달보다 뒤면 입주 전(beforeMoveIn)이다.
// repeatSale은 무순위·재공급·임의공급(이미 지었을 수 있는 단지)인지, umdUnverified는 주소의 동이 거래 자료에 없어 확인하지 못했는지다.
export function buildSubject({ name, builder, umd, village = null, jibun, walkMinutes = null, moveIn = null, today = null, repeatSale = false, umdUnverified = false, market }) {
  const moveInYm = normalizeMoveIn(moveIn);
  const todayYm = today ? normalizeMoveIn(today) : null;
  return {
    name,
    builder,
    umd: umd ?? null,
    ...(umdUnverified && umd ? { umdUnverified: true } : {}),
    repeatSale: repeatSale === true,
    village,
    jibun: jibun ?? null,
    moveIn: moveInYm,
    moveInYear: moveInYm ? Number(moveInYm.slice(0, 4)) : null,
    beforeMoveIn: Boolean(moveInYm && todayYm && moveInYm > todayYm),
    oldBuildingMinAge: oldBuildingMinAge(market),
    brandTier: brandTier({ name, builder }, market.adjustment.brand),
    // 공고 단지는 입주 전이므로 신축으로 본다.
    ageYears: 0,
    // 사용자가 Notion에 입력한 값이다.
    walkMinutes,
  };
}

// 로또 마진 기준. 안전 마진이 lotto.minMarginManwon(1억 원) 이상이면 된다. 마진율 조건은 없다(2026-12 결정, lotto.minMarginRate는 읽지 않는다).
// 기준 설정이 틀렸으면(validLottoConfig) 기준을 넘지 못한 것으로 본다(설정 오류로 로또가 쏟아지지 않게 한다).
export const meetsMarginRule = (candidate, lotto) => validLottoConfig(lotto) && candidate.margin >= lotto.minMarginManwon;

// 로또 마진 기준 설정이 맞는지. minMarginManwon이 0 이상의 유한한 수여야 한다.
export const validLottoConfig = (lotto) => Number.isFinite(lotto?.minMarginManwon) && lotto.minMarginManwon >= 0;

// 안전 마진과 마진율을 함께 보는 기준(근거 약함·큰 마진 알림, src/lotto.js의 weakAlertBar)의 설정이 맞는지. 둘 다 유한한 수이고
// minMarginManwon은 0 이상, minMarginRate는 0 이상 1 미만(비율)이어야 한다. 10%를 10으로 적은 값이 설정 오류로 드러나게 한다.
export const validMarginConfig = (setting) => validLottoConfig(setting)
  && Number.isFinite(setting.minMarginRate) && setting.minMarginRate >= 0 && setting.minMarginRate < 1;

// 안전 마진과 마진율을 모두 넘는지(AND). 마진율을 모르거나 설정이 틀리면 넘지 못한 것이다. 근거 약함·큰 마진 알림이 쓴다.
export const meetsMarginAndRate = (candidate, setting) => validMarginConfig(setting)
  && candidate.margin >= setting.minMarginManwon
  && Number.isFinite(candidate.marginRate) && candidate.marginRate >= setting.minMarginRate;

// 분양권·역 정보 조회 실패로 신뢰도가 내려갔으면 내려가기 전 값으로 본다. 조회 한 번 실패로 판정이 바뀌지 않게 하려는 것이다.
export const effectiveConfidence = (candidate) => candidate.confidenceBeforeLookupFailure ?? candidate.confidence;

// 근거 충분. 비교 단지 경로는 실효 신뢰도(조회 실패로 내려간 값은 되돌려 본다)가 중 이상이어야 한다. 경로를 모르면 신뢰도로 본다.
// 같은 단지 경로는 기본 창(windowStep 0)에서 추정이 났으면(같은 단지 표본이 market.sameComplex.minSamples 이상) 충분하다.
// 넓힌 창(12·24개월)에서만 찾은 추정은 실효 신뢰도가 중 이상일 때만 충분하다. 오래된 거래 몇 건이 근거 충분으로 패스·로또를 만들지 않게 한다.
// 예외: rule.widenedSame(불법행위 재공급)은 넓힌 창 추정도 충분하다(표본 resupplyMinSamples 2건 이상, 24개월까지).
// 위치를 모르는 공고(주소에 동이 없어 같은 단지 거래에서 위치를 가져왔거나, 거래 자료에 없는 동)의 같은 단지 추정은 쓴 거래의 단지명이
// 모두 공고 단지명과 정확히 같거나(basis.nameExact) 실효 신뢰도가 중 이상일 때만 충분하다. 이름 일부 일치만으로는 다른 단지일 수 있다.
// 스트레스 검사(rule.stress, market.stressTest): 신뢰도가 하여도 보수 시세를 더 깎은 뒤의 안전 마진이 minMarginManwon(로또 기준 1억) 이상이면 충분하다.
// 깎는 폭은 cut(15%), 퍼짐의 절반, 서로 맞혀 본 오차 중 큰 값이다(stressCutOf).
// - 비교 단지 경로: 근거 약함 게이트에 걸린 까닭이 없고(공고 동 소속 비율 충족, 연식 기준 안), 범위가 시군구가 아니며, 공고 위치를 주소로 알고
//   (같은 단지 거래에서 가져온 위치·거래 자료에 없는 동은 아님), 할인 상한을 넘지 않았고, 단지가 minComplexesForLoo(4곳) 이상이며,
//   퍼짐과 서로 맞혀 본 오차가 신뢰도 중 기준(market.confidence.mid) 안일 때만(cleanComparables).
// - 같은 단지 넓힌 창 경로(불법행위 재공급이 아닌 유형): 공고 위치를 주소로 알고 12개월 창(windowStep 1)일 때만. 24개월 창은 검사하지 않는다.
export const evidenceSufficient = (candidate, rule = {}) => {
  const confidence = effectiveConfidence(candidate);
  const confident = Boolean(confidence) && confidence !== CONFIDENCE.LOW;
  const basis = candidate?.basis;
  if (basis?.kind === 'comparables') return confident || (cleanComparables(candidate, rule.stress) && stressHolds(candidate, rule.stress));
  if (basis?.kind !== 'same') return confident;
  if (basis.placeKnown === false && basis.nameExact !== true && !confident) return false;
  if (!(basis.windowStep > 0) || rule.widenedSame === true || confident) return true;
  return basis.placeKnown === true && basis.windowStep === 1 && stressHolds(candidate, rule.stress);
};

// 비교 단지 경로가 스트레스 검사를 쓸 수 있는지. 위치로 깨끗하고(게이트 까닭 없음, 시군구 범위 아님, 읍·면을 시군구로 넓히지 않음,
// 공고 위치를 주소로 앎) 잡음이 작아야 한다(할인 상한 안, 단지 수, 퍼짐·오차가 중 기준 안). 값을 모르면 쓰지 않는다.
const cleanComparables = (candidate, stress) => {
  const basis = candidate.basis;
  if (!stress || candidate.discountExceeded === true) return false;
  if (!(Array.isArray(basis.gate) && basis.gate.length === 0)) return false;
  if (basis.scope === '시군구' || basis.townWide || basis.local === null || basis.local === undefined) return false;
  if (basis.adopted === true || basis.umdUnverified === true) return false;
  if (!(Number.isFinite(basis.measuredComplexes) && basis.measuredComplexes >= stress.minComplexes)) return false;
  return Number.isFinite(basis.spread) && basis.spread <= stress.midSpread && Number.isFinite(basis.looError) && basis.looError <= stress.midLooError;
};

// 스트레스 설정. cut은 0 이상 1 미만, minMarginManwon은 0 이상이어야 쓴다. 비교 단지 경로의 잡음 기준(신뢰도 중의 퍼짐·오차,
// 서로 맞혀 볼 최소 단지 수)이 없거나 틀리면 쓰지 않는다.
export function stressSettings(market, lotto) {
  const setting = market?.stressTest;
  if (!isPlainObject(setting) || setting.enabled === false) return null;
  if (!(Number.isFinite(setting.cut) && setting.cut >= 0 && setting.cut < 1) || !validLottoConfig(lotto)) return null;
  const mid = market.confidence?.mid;
  const minComplexes = market.safeValue?.minComplexesForLoo;
  if (!Number.isFinite(mid?.spread) || !Number.isFinite(mid?.looError) || !Number.isInteger(minComplexes)) return null;
  return { cut: setting.cut, minMarginManwon: lotto.minMarginManwon, midSpread: mid.spread, midLooError: mid.looError, minComplexes };
}

// 더 깎을 폭. 설정의 cut(15%)과 측정한 잡음(퍼짐의 절반, 서로 맞혀 본 오차) 중 큰 값이다. 잡음을 모르면 cut이다.
export const stressCutOf = (candidate, stress) => Math.max(
  stress.cut,
  Number.isFinite(candidate?.basis?.spread) ? candidate.basis.spread / 2 : 0,
  Number.isFinite(candidate?.basis?.looError) ? candidate.basis.looError : 0,
);

// 보수 시세를 stressCutOf만큼 더 깎은 안전 마진. 스트레스 설정이 없거나 값을 모르면 null이다.
export const stressedMargin = (candidate, stress) => (stress && Number.isFinite(candidate?.margin) && Number.isFinite(candidate?.safeValue)
  ? candidate.margin - Math.round(candidate.safeValue * stressCutOf(candidate, stress))
  : null);

const stressHolds = (candidate, stress) => {
  const margin = stressedMargin(candidate, stress);
  return margin !== null && margin >= stress.minMarginManwon;
};

// 로또가 될 수 있는 근거인지. rule.sameOnly(임의공급)면 같은 단지 경로만 된다. 비교 단지만으로는 근거가 충분해도 로또가 아니다.
// 같은 단지 경로도 근거 충분(evidenceSufficient, 넓힌 창은 신뢰도 중 이상)이어야 한다.
export const lottoEvidence = (candidate, rule = {}) => (rule.sameOnly ? candidate?.basis?.kind === 'same' && evidenceSufficient(candidate, rule) : evidenceSufficient(candidate, rule));

// 로또 조건 전체: 로또가 될 수 있는 근거(lottoEvidence)이고 안전 마진 기준을 넘는다.
// 주택형을 고를 때도 같은 조건을 써서 근거가 약한 주택형의 큰 마진이 기준을 넘는 다른 주택형을 가리지 않게 한다.
export const qualifiesAsLotto = (candidate, lotto, rule = {}) => lottoEvidence(candidate, rule) && meetsMarginRule(candidate, lotto);

// 신뢰도 중 이상이면서 로또 조건을 모두 넘는 주택형 중 마진이 가장 큰 것을 돌려준다. 없으면 전체에서 마진이 가장 큰 것이다.
// preferConfident이면 그 사이에 신뢰도 중 이상 주택형 중 마진이 가장 큰 것을 둔다. 신뢰도 하인 주택형의 마진이 더 커도
// 근거가 더 단단한 중 이상 주택형을 가리지 않게 한다.
// windows는 같은 단지 표본이 모자랄 때 넓혀 볼 조회 창이다. [{ months, rows, presaleOk }]를 짧은 창부터 준다(rows는 그 창으로 거른 전체 거래).
// 주택형마다 기본 창(rows)의 같은 단지 표본이 market.sameComplex.minSamples 미만이면 다음 창을 보고, 창을 넓힐 때마다 신뢰도를 한 단계 내린다.
// 비교 단지 경로는 늘 기본 창(rows)으로만 계산한다. 넓힌 창에서 찾은 같은 단지 추정은 비교 단지 추정과 겨룬다(chooseCandidate).
function sameComplexCandidate(model, rows, subject, windows, { market, lotto, presaleOk }, context) {
  // 같은 단지 거래에서 가져온 위치(adopted)와 거래 자료에 없는 동(umdUnverified)은 주소로 아는 위치가 아니다.
  const placeKnown = Boolean(finestPlace(subjectLocality(subject))) && subject.adopted !== true && subject.umdUnverified !== true;
  const subjectName = subject.name ?? null;
  const base = estimateFromSameComplex(model, sameComplexRows(rows, subject, model.area, context), { market, presaleOk, windowMonths: lotto.tradeMonths, placeKnown, subjectName }, context);
  if (base) return base;
  for (const [index, window] of windows.entries()) {
    const windowContext = { ...context, lotto: { ...lotto, tradeMonths: window.months } };
    const same = sameComplexRows(window.rows, subject, model.area, windowContext);
    const found = estimateFromSameComplex(model, same, { market, presaleOk: window.presaleOk ?? presaleOk, windowMonths: window.months, windowStep: index + 1, placeKnown, subjectName }, windowContext);
    if (found) return found;
  }
  return null;
}

const CONFIDENCE_RANK = { [CONFIDENCE.LOW]: 0, [CONFIDENCE.MID]: 1, [CONFIDENCE.HIGH]: 2 };
const confidenceRank = (candidate) => CONFIDENCE_RANK[effectiveConfidence(candidate)] ?? -1;

// 주택형 하나의 추정을 같은 단지 경로와 비교 단지 경로 중에서 고른다.
// - 기본 창(lotto.tradeMonths)의 같은 단지 추정은 예전처럼 그대로 쓴다.
// - 넓힌 창(12·24개월)에서만 찾은 같은 단지 추정은 오래된 거래라 지금 시세와 멀 수 있다. 비교 단지 추정도 계산해 실효 신뢰도
//   (조회 실패로만 내려간 값은 되돌린 값)가 높은 쪽을 쓰고, 같으면 같은 단지를 쓴다. 오래된 같은 단지 거래 몇 건이 최근 비교 단지의
//   중 신뢰도 추정을 덮어 로또가 알림 없이 아님으로 바뀌던 것을 막는다.
// 두 경로를 겨뤘으면 고른 쪽의 basis.contest에 이긴 경로와 두 신뢰도를 적는다. 판정에 쓰는 경로(basis.kind)는 이긴 쪽이라
// 시세 출처 줄과 경로 건수(same_path, comparables_path)가 실제로 쓴 경로와 같다.
function chooseCandidate(model, rows, subject, windows, inputs, context) {
  const { market, lotto } = context;
  const same = sameComplexCandidate(model, rows, subject, windows, { market, lotto, presaleOk: inputs.presaleOk }, context);
  if (same && !(same.basis.windowStep > 0)) return same;
  const comparables = estimateFromComparables(model, rows, subject, inputs, context);
  if (!same || !comparables) return same ?? comparables;
  const winner = confidenceRank(comparables) > confidenceRank(same) ? comparables : same;
  const contest = {
    winner: winner.basis.kind,
    same: effectiveConfidence(same),
    comparables: effectiveConfidence(comparables),
    windowMonths: same.basis.windowMonths,
    windowStep: same.basis.windowStep,
  };
  return { ...winner, basis: { ...winner.basis, contest } };
}

// rule은 로또 근거 규칙(lottoEvidence의 rule, 임의공급은 { sameOnly: true }, 불법행위 재공급은 { widenedSame: true })이다.
export function estimateBestMargin({ models, rows, subject, stations = new Map(), stationLookupFailed = false, presaleOk = true, crossWard = false, preferConfident = false, windows = [], rule = {}, lotto, market, today }) {
  const context = { market, lotto, today };
  const inputs = { stations, stationLookupFailed, presaleOk, crossWard };
  let best = null;
  let bestConfident = null;
  let bestQualifying = null;
  for (const model of models) {
    if (!(model.area > 0) || !(model.price > 0)) continue;
    const candidate = chooseCandidate(model, rows, subject, windows, inputs, context);
    if (!candidate) continue;
    if (!best || candidate.margin > best.margin) best = candidate;
    if (evidenceSufficient(candidate, rule) && (!bestConfident || candidate.margin > bestConfident.margin)) bestConfident = candidate;
    if (qualifiesAsLotto(candidate, lotto, rule) && (!bestQualifying || candidate.margin > bestQualifying.margin)) bestQualifying = candidate;
  }
  if (bestQualifying) return bestQualifying;
  if (!preferConfident) return best;
  // 의도한 동작이다. 로또 조건을 넘는 주택형이 없으면 근거가 충분한 주택형(evidenceSufficient)을 근거가 약한 주택형보다 먼저 본다. 그래서 중 주택형의 작은 마진이
  // 하 주택형의 큰 마진을 가려 근거 약함·큰 마진 알림(lotto.weakEvidenceAlert)이 가지 않을 수 있다. 같은 공고에 더 단단한 추정이 있으면
  // 그쪽을 믿는다는 선택이고, 근거가 약한 큰 마진은 그런 추정이 없을 때만 알린다.
  // 신뢰도 중 이상 주택형의 마진이 0 이하인데 다른(신뢰도 하) 주택형의 마진이 양수면 그쪽을 본다. 마진이 양수인 하 추정은 아님이 아니라 확인 필요다.
  if (bestConfident && (bestConfident.margin > 0 || !(best.margin > 0))) return bestConfident;
  return best;
}

// 시세 상향 가능성(market.upsideCheck) 설정. months는 기본 창보다 긴 정수, minSamples는 1 이상 정수, minRatio는 1보다 큰 수여야 쓴다.
export function upsideSettings(market, lotto) {
  const setting = market.upsideCheck;
  if (!isPlainObject(setting) || setting.enabled === false) return null;
  const { months, minSamples, minRatio } = setting;
  if (!Number.isInteger(months) || months < lotto.tradeMonths || !Number.isInteger(minSamples) || minSamples < 1 || !(Number.isFinite(minRatio) && minRatio > 1)) return null;
  return { months, minSamples, minRatio };
}

// 시세 상향 가능성. 같은 시군구의 최근 months개월 분양권·입주권 거래 중 같은 평형(sameSize)인 것의 ㎡당 중위가가
// 추정 ㎡당가의 minRatio(1.3)배 이상이면 flagged다. 비교 단지(구축 위주)가 신축 시세를 못 따라가 시세를 낮게 잡은 경우를 잡으려는 상식 검사다.
// 같은 단지 경로는 자기 단지 거래(분양권·입주권 포함)를 이미 썼으므로 보지 않는다(null). rows는 그 창으로 거른 시군구 거래다.
// 결과: { flagged, ratio, samples, unit } 또는 null(볼 수 없음). 표본이 minSamples 미만이면 flagged false, ratio null이다.
export function upsideCheck({ rows, best, lotto, market }) {
  const setting = upsideSettings(market, lotto);
  if (!setting || !best || best.basis?.kind !== 'comparables' || !(best.area > 0) || !(best.estimate > 0)) return null;
  const units = rows
    .filter((row) => row.presale && row.area > 0 && row.amount > 0 && sameSize(row.area, best.area, lotto))
    .map((row) => row.amount / row.area);
  if (units.length < setting.minSamples) return { flagged: false, ratio: null, samples: units.length, unit: null };
  const unit = median(units);
  const ratio = unit / (best.estimate / best.area);
  return { flagged: ratio >= setting.minRatio, ratio, samples: units.length, unit: Math.round(unit) };
}

// 첫 재개발 참고 마진(검증된 도심 재개발 그룹의 오를 신호, src/grade.js). 같은 법정동(읍·면 주소는 같은 읍·면)에 같은 평형의
// 신축(건축 maxAgeYears년 이내, 분양권만 있는 단지 포함) 비교 단지가 충분하면(표본 lotto.minSamples, 단지 market.comparables.minComplexes 이상)
// 첫 재개발이 아니라 null이다. 인접 동은 자료가 없어 보지 않는다. 충분하지 않으면 첫 재개발(first: true)이고, 같은 시군구의 같은 평형 신축 단지로 참고 마진을 낸다.
// 단지별 ㎡당 중위가의 중위값(보정·차감 없음)으로 시세를 잡고 옵션과 취득세만 뺀다. 주택형 중 참고 마진이 가장 큰 것을 돌려준다.
// 결과:
// - { first: true, margin, marginRate, estimate, houseType, area, complexes, samples }: 첫 재개발이고 같은 구 신축으로 참고 마진을 냈다.
// - { first: true, margin: null, marginRate: null }: 첫 재개발이지만 같은 구 신축도 모자라 참고 마진이 없다.
// - null: 첫 재개발이 아니거나, 볼 수 있는 주택형이 없거나, 공고 주소에 동도 읍·면도 없어 같은 동네를 볼 수 없다(첫 재개발이라고 하지 않는다).
// 이 값은 로또 판정과 알림에 쓰지 않는다. 시세차익형, 첫 재개발 보류(src/grade.js)와 등급 사유에만 쓴다.
export function firstRedevelopmentReference({ models, rows, subject, lotto, market, today, maxAgeYears = 10 }) {
  const context = { market, lotto, today };
  const place = subjectLocality(subject);
  if (!place.dong && !place.town) return null;
  const minComplexes = Number.isInteger(market.comparables?.minComplexes) ? market.comparables.minComplexes : 2;
  const samplesOf = (list) => list.reduce((sum, complex) => sum + complex.samples, 0);
  const enough = (list) => samplesOf(list) >= lotto.minSamples && list.length >= minComplexes;
  const isLocal = (complex) => {
    const other = parseLocality(complex.umd);
    if (place.dong) return other.dong === place.dong;
    return Boolean(place.town) && other.town === place.town;
  };
  let best = null;
  let examined = false;
  for (const model of models ?? []) {
    if (!(model.area > 0) || !(model.price > 0)) continue;
    examined = true;
    const fresh = groupComplexes(rows, model.area, context).filter((complex) => complex.ageYears !== null && complex.ageYears <= maxAgeYears);
    if (enough(fresh.filter(isLocal))) return null;
    if (!enough(fresh)) continue;
    const unit = median(fresh.map((complex) => complex.unit));
    const totals = candidateTotals(model, market, unit, unit);
    if (!best || totals.margin > best.margin) best = { first: true, margin: totals.margin, marginRate: totals.marginRate, estimate: totals.estimate, houseType: totals.houseType, area: totals.area, complexes: fresh.length, samples: samplesOf(fresh) };
  }
  if (best) return best;
  return examined ? { first: true, margin: null, marginRate: null } : null;
}

// 구로 나뉜 시의 주소에 구가 없으면 시군구 코드가 여럿이다(src/sgg-codes.js의 resolveAddress). 코드마다 조회해 거래를 합친다.
// 한 코드라도 실패하면 예외를 그대로 올려 호출한 쪽의 조회 실패 처리로 넘긴다.
// 인천 개편 전후 코드는 그 코드가 쓰이던 달만 읽는다(src/sgg-codes.js의 monthsForCode). 읽을 달이 없으면 부르지 않는다.
export async function readTradesByCodes(getTrades, codes, months) {
  const rows = [];
  for (const code of codes) {
    const valid = monthsForCode(code, months);
    if (valid.length > 0) rows.push(...(await getTrades(code, valid)));
  }
  return rows;
}

// 분양권 전매 거래도 같다. 한 코드라도 읽지 못하면 ok가 false다(신뢰도만 낮춘다).
export async function readPresaleByCodes(getPresale, codes, months) {
  if (!getPresale) return { rows: [], ok: true };
  const lists = [];
  let ok = true;
  for (const code of codes) {
    const valid = monthsForCode(code, months);
    if (valid.length === 0) continue;
    try {
      const result = await getPresale(code, valid);
      lists.push(result.rows);
      ok = ok && result.ok;
    } catch {
      ok = false;
    }
  }
  return { rows: mergeCodeRows(lists), ok };
}

// 공고 주소의 동이 거래 행에 없으면 행정동을 법정동으로 바꿔 본다(광명1동 → 광명동, 간석제1동 → 간석동). 그래도 없으면 null이다(동을 모르는 것으로 본다).
// 행정동 이름이 법정동과 달라 같은 동의 거래를 다른 동으로 보고 빼던 것을 막는다. 동(…동)이 아니거나 행이 없으면 그대로 둔다.
export function repairDong(umd, rows) {
  if (!umd || !/동$/.test(umd) || !(rows?.length > 0)) return umd ?? null;
  const dongs = new Set(rows.map((row) => parseLocality(row.umd).dong).filter(Boolean));
  if (dongs.has(umd)) return umd;
  const legal = umd.replace(/제?\d+동$/, '동');
  return legal !== umd && dongs.has(legal) ? legal : null;
}

// 여러 코드에서 읽은 같은 거래를 한 번만 센다(폐지된 인천 구의 옛 코드와 새 코드가 같은 거래를 돌려줄 때). 한 코드 안의 행은 그대로 둔다.
// 거래일과 금액이 없는 행은 같은 거래인지 알 수 없어 늘 남긴다.
const tradeSignature = (row) => (row?.dealDate && row?.amount ? [row.aptName, row.umd, row.jibun, row.dealDate, row.amount, row.area, row.floor, row.presale ? 1 : 0].join('|') : null);
export function mergeCodeRows(lists) {
  const seen = new Set();
  const rows = [];
  for (const list of lists) {
    const fresh = list.filter((row) => { const signature = tradeSignature(row); return signature === null || !seen.has(signature); });
    for (const row of list) { const signature = tradeSignature(row); if (signature !== null) seen.add(signature); }
    rows.push(...fresh);
  }
  return rows;
}

// 공고 동(또는 읍·면)이 이 거래 행들에 있는지. 공고에 위치가 없으면 알 수 없어 undefined다.
function rowsHaveSubjectPlace(rows, subject) {
  const place = subjectLocality(subject);
  if (!place.dong && !place.town) return undefined;
  return rows.some((row) => {
    const other = parseLocality(row.umd);
    return place.dong ? other.dong === place.dong : other.town === place.town;
  });
}

// 시군구 코드 목록(resolveAddress의 codes, fallbackCode)으로 거래를 읽는다. 결과는 { rows, codes, crossWard }이고 codes는 실제로 쓴 코드다.
// - 코드가 하나면 그대로 읽는다.
// - 구 코드가 여럿(구 없는 주소의 시)이면 구마다 읽고, 공고 법정동이 나오는 구의 거래만 쓴다. 어느 구에도 없으면(구를 알 수 없음)
//   모든 구를 합치고 crossWard를 켜 신뢰도를 한 단계 낮추게 한다. 공고에 위치가 없으면 합치되 낮추지 않는다.
// - 구 코드가 모두 비었고 구 없는 시 코드(fallbackCode)가 있으면 그 코드를 대신 읽는다. 구 코드와 함께 쓰지 않는다.
export async function readTradesFor(getTrades, { codes, fallbackCode = null }, months, given = {}) {
  const byCode = [];
  for (const code of codes) {
    const valid = monthsForCode(code, months);
    byCode.push({ code, rows: valid.length > 0 ? await getTrades(code, valid) : [] });
  }
  const all = mergeCodeRows(byCode.map((item) => item.rows));
  // 행정동 주소(광명1동)는 법정동(광명동)으로 바꿔 구를 고른다. 바꿔도 없으면 원래 이름으로 보아 예전처럼 합친다.
  const subject = { ...given, umd: repairDong(given.umd, all) ?? given.umd };
  if (all.length === 0) {
    if (fallbackCode) {
      const rows = await getTrades(fallbackCode, months);
      if (rows.length > 0) return { rows, codes: [fallbackCode], crossWard: false };
    }
    return { rows: [], codes, crossWard: false };
  }
  if (codes.length === 1) return { rows: all, codes, crossWard: false };
  // 인천 개편 전후 코드(폐지 코드 ↔ 새 코드)는 한 곳의 거래가 달에 따라 나뉜 것이라 한쪽에 공고 동이 나오면 짝 코드도 함께 쓴다.
  // 짝을 빼면 넓힌 창이 짝 코드의 달을 모두 걸러 빈 결과가 된다.
  const hit = new Set(byCode.filter((item) => rowsHaveSubjectPlace(item.rows, subject) === true).map((item) => item.code));
  for (const code of [...hit]) for (const partner of reformPartners(code)) if (codes.includes(partner)) hit.add(partner);
  const matching = byCode.filter((item) => hit.has(item.code));
  if (matching.length > 0) return { rows: mergeCodeRows(matching.map((item) => item.rows)), codes: matching.map((item) => item.code), crossWard: false };
  return { rows: all, codes, crossWard: rowsHaveSubjectPlace(all, subject) === false };
}
