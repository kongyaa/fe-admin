// 임대 공고를 가린다. 수집한 공고와 Notion에 저장된 행에 같은 규칙을 쓴다.
// 소스의 유형 값을 먼저 보고, 유형으로 정할 수 없을 때만 공고 이름을 본다. 분양 유형은 이름에 임대 단어가 있어도 남긴다.
// 예외: 청약홈 APT 라벨은 이름이 임대 공고임이 분명하면(strongRentalName) 임대다.

// 청약홈 분양 유형(src/sources/applyhome.js의 라벨). 이 유형은 이름을 보지 않는다.
const APPLYHOME_SALE_LABELS = new Set([
  'APT', '무순위', '불법행위 재공급', '임의공급', '민간사전청약', '신혼희망타운', '도시형생활주택', '오피스텔', '생활숙박시설',
]);
// LH 등에서 분양을 뜻하는 유형 단어. 임대 단어가 없고 이 단어가 있으면 이름을 보지 않고 남긴다.
const SALE_TYPE_WORDS = ['분양주택', '공공분양', '민간분양', '신혼희망타운'];

// 청약홈 APT 라벨로 올라온 임대 공고(공공임대 임차인모집 등)를 이름으로 거르는 말. config의 같은 이름 키가 목록이면 그 값을 쓴다.
// - rentalNameKeywords: 이것만 있어도 임대다(임차인모집). 거부어보다 먼저 본다(잔여세대 임차인모집, 일반공급 임차인모집도 임대).
// - rentalNameConditionalKeywords: 임대 표시(rentalNameMarkers: 임차인, 임대 입주자, 임대주택 입주자모집)가 함께 있을 때만 임대다
//   (공공임대, 분양전환, 임대주택). 분양전환 공공임대 세대를 일반에 파는 분양 공고를 임대로 지우지 않으려는 것이다.
// - rentalNameHousingKeywords + rentalNameHousingMarkers: 공공임대·임대주택과 입주자모집(추가·예비 입주자 모집 포함)이 함께 있으면 임대다.
//   분양전환만으로는 이 짝이 성립하지 않는다.
// - rentalNameVetoKeywords: 이 말이 있으면 조건어 규칙(위 두 짝)으로는 임대로 보지 않는다(잔여, 일반분양, 일반공급, 부지, 분양전환가능).
export const RENTAL_NAME_KEYWORDS = ['임차인모집'];
export const RENTAL_NAME_CONDITIONAL_KEYWORDS = ['공공임대', '분양전환', '임대주택'];
export const RENTAL_NAME_MARKERS = ['임차인', '임대 입주자', '임대주택 입주자모집'];
export const RENTAL_NAME_HOUSING_KEYWORDS = ['공공임대', '임대주택'];
export const RENTAL_NAME_HOUSING_MARKERS = ['입주자모집'];
export const RENTAL_NAME_VETO_KEYWORDS = ['잔여', '일반분양', '일반공급', '부지', '분양전환가능'];

// 임대로 본 근거를 돌려준다. 임대가 아니거나 기능이 꺼져 있으면 null이다.
// item은 { kind, typeLabel, name }이다. 저장된 행에는 kind가 없어 유형 값으로 정한다.
export function rentalRule(item, config) {
  if (!config.excludeRental) return null;
  const keywords = config.rentalKeywords ?? [];
  // 토지임대부 분양처럼 임대 단어가 들어 있어도 분양인 말(rentalExceptKeywords)은 지우고 본다.
  const strip = (value) => (config.rentalExceptKeywords ?? []).reduce((text, word) => (word ? text.split(word).join(' ') : text), String(value ?? ''));
  const label = strip(item.typeLabel).trim();
  // 청약홈 공공지원민간임대 엔드포인트
  if (item.kind === 'pblrent') return 'kind';
  // LH 상위 유형(UPP_AIS_TP_NM)이 임대주택인 공고. typeLabel은 '상위 유형 세부 유형'이다.
  if (label.startsWith('임대주택')) return 'lh_upper_type';
  // 유형 값에 임대 단어가 있다(국민임대, 행복주택, 민간임대, 공공지원민간임대, 분양전환 등).
  if (keywords.some((word) => label.includes(word))) return 'type_keyword';
  // 청약홈 APT 라벨이어도 이름이 임대 공고임이 분명하면 임대다(strongRentalName).
  // 무순위·재공급·임의공급 등 다른 분양 라벨은 예전처럼 이름을 보지 않는다.
  if (label === 'APT' && strongRentalName(strip(item.name), config)) return 'name_strong';
  if (APPLYHOME_SALE_LABELS.has(label)) return null;
  if (SALE_TYPE_WORDS.some((word) => label.includes(word))) return null;
  // 유형으로 정할 수 없을 때만 이름을 본다.
  if (keywords.some((word) => strip(item.name).includes(word))) return 'name_keyword';
  return null;
}

const listOf = (value, fallback) => (Array.isArray(value) ? value : fallback);

// 띄어쓰기를 빼고 본다. 단독어가 있으면 임대다. 그다음 거부어가 있으면 임대가 아니고, 조건어와 임대 표시가 함께 있으면 임대다.
function strongRentalName(name, config) {
  const text = name.replace(/\s+/g, '');
  const has = (words) => words.some((word) => word && text.includes(String(word).replace(/\s+/g, '')));
  if (has(listOf(config.rentalNameKeywords, RENTAL_NAME_KEYWORDS))) return true;
  if (has(listOf(config.rentalNameVetoKeywords, RENTAL_NAME_VETO_KEYWORDS))) return false;
  if (has(listOf(config.rentalNameHousingKeywords, RENTAL_NAME_HOUSING_KEYWORDS)) && has(listOf(config.rentalNameHousingMarkers, RENTAL_NAME_HOUSING_MARKERS))) return true;
  return has(listOf(config.rentalNameConditionalKeywords, RENTAL_NAME_CONDITIONAL_KEYWORDS)) && has(listOf(config.rentalNameMarkers, RENTAL_NAME_MARKERS));
}

export const isRental =(item, config) => rentalRule(item, config) !== null;
