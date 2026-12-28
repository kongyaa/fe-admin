// 임대 공고의 분류(먼저 보여 줄지, 접어 둘지, 뺄지), 유형, 신청 대상, 짧은 이름. 모두 공고 제목과 유형 값만 보는 순수 함수다.
// 신청자 개인의 자격은 판단하지 않는다.

export const MAIN = 'main';
export const FOLDED = 'folded';
export const EXCLUDED = 'excluded';

// 이 면적(전용㎡) 이상 주택형이 있으면 sizeOk
export const MIN_AREA = 49;

export const OTHER_TYPE = '기타 임대';

const squash = (value) => String(value ?? '').replace(/\s+/g, '');
const BRACKETED = /[[(【〔<][^\])】〕>]*[\])】〕>]/g;

// 유형 규칙. 앞이 먼저다. 매입임대로 공급하는 미리내집(일반주택형)은 아파트형 장기전세2보다 먼저 본다.
const TYPE_RULES = [
  { test: /일반주택형.*미리내집|미리내집.*(일반주택형|매입임대)/, type: '매입임대(일반주택형 미리내집)', tier: FOLDED },
  { test: /청년안심주택|역세권청년주택/, type: '청년안심주택', tier: FOLDED },
  { test: /사회주택/, type: '사회주택', tier: FOLDED },
  { test: /(매입임대|든든전세).*청년|청년.*(매입임대|든든전세)/, type: '청년 매입임대', tier: FOLDED },
  { test: /(매입임대|든든전세).*(신혼|신생아)|(신혼|신생아).*(매입임대|든든전세)/, type: '신혼 매입임대', tier: FOLDED },
  { test: /매입임대|든든전세/, type: '매입임대', tier: FOLDED },
  { test: /미리내집|장기전세(주택)?(2(?!\d)|Ⅱ|II)/, type: '장기전세2(미리내집)', tier: MAIN },
  { test: /장기전세/, type: '장기전세', tier: MAIN },
  { test: /통합공공임대/, type: '통합공공임대', tier: MAIN },
  { test: /국민임대/, type: '국민임대', tier: MAIN },
  { test: /행복주택/, type: '행복주택', tier: MAIN },
  { test: /(?<!비)분양전환/, type: '분양전환 공공임대', tier: MAIN },
  { test: /10년(공공)?임대|공공임대.*10년/, type: '10년 공공임대', tier: MAIN },
];

// 오래 살 집이 아니거나 직접 집을 구해야 하는 유형, 주택이 아닌 것
const EXCLUDED_TYPE = /전세임대|영구임대|50년|기숙사|희망하우징/;
const NOT_HOUSING = /상가|매각|일자리|채용|용역|공모|지식산업센터|창업/;
// 임대가 아닌 분양(토지임대부 분양, 사전예약 포함). '분양전환'과 '미분양 매입임대'는 임대다
const FOR_SALE = /(?<!미)분양(?!전환)|토지임대부(?!.*사회주택)|사전예약/;
// 일반이 신청할 수 없는 우선공급·지원 대상 한정 공고
const LIMITED_AUDIENCE = /자립준비청년|보호종료|주거취약|노숙인|쪽방|북한이탈|의료안심|(?<!토지)지원주택|우선공급(?!.*포함)/;
// 모집이 아닌 게시글(발표·결과·안내). SH 게시판에만 쓴다. 마이홈 자료는 모집공고만 온다. 괄호 안의 말(당첨자 발표일 변경 등)은 보지 않는다
const NOT_RECRUITING = /발표|결과|경쟁률|당첨/;
const RECRUITING = /모집|선착순/;
// '안내'는 모집·선착순 안내('예비입주자 모집 안내', '잔여세대 선착순 계약 안내', '모집공고 정정 안내')일 때만 모집 글로 본다
const RECRUITING_GUIDE = /모집(?:공고)?(?:문)?(?:일정|내용|기간)?(?:정정|변경|수정|연기|연장)?안내|선착순/;
const HOUSING_POST = /입주자|입주대기자|예비자|임차인|세대|주택/;

function isRecruiting(title) {
  const name = squash(String(title ?? '').replace(BRACKETED, ' '));
  if (NOT_RECRUITING.test(name) || !RECRUITING.test(name) || !HOUSING_POST.test(squash(title))) return false;
  return !name.includes('안내') || RECRUITING_GUIDE.test(name);
}

export function rentalType(value) {
  const text = squash(value);
  return TYPE_RULES.find((rule) => rule.test.test(text)) ?? null;
}

/**
 * 공고 분류. typeName은 자료의 공급유형(마이홈 suplyTyNm). 없으면(SH) 제목만 본다.
 * 반환 { tier, type }. 한 공고가 국민임대와 영구임대를 함께 모집하면 먼저 보여 줄 유형을 따른다.
 */
export function classifyRental({ title, typeName = null }) {
  const name = squash(title);
  if (NOT_HOUSING.test(name) || FOR_SALE.test(name) || LIMITED_AUDIENCE.test(name)) return { tier: EXCLUDED, type: null };
  const given = squash(typeName);
  if (!given && (!isRecruiting(title) || correctionKind(title) === 'cancel')) return { tier: EXCLUDED, type: null };
  let rule = rentalType(given || name);
  // 유형 값이 매입임대면 청년·신혼 구분은 제목에서 읽는다
  if (given && rule?.type === '매입임대') rule = rentalType(`${given}${name}`);
  if (EXCLUDED_TYPE.test(given || name) && rule?.tier !== MAIN) return { tier: EXCLUDED, type: null };
  // 유형 값이 뭉뚱그려져 있으면(공공임대 등) 제목으로 한 번 더 본다
  if (!rule && given) rule = rentalType(name);
  if (!rule) return { tier: FOLDED, type: OTHER_TYPE };
  return { tier: /청년전용/.test(name) ? FOLDED : rule.tier, type: rule.type };
}

// 면적으로 다시 나눈다. 49㎡ 이상이 하나라도 있으면 sizeOk, 아는 면적이 모두 작으면 접고, 면적을 모르면 null로 그대로 둔다.
export function applySize({ tier, complexes = [] }) {
  const areas = complexes.flatMap((complex) => complex.units ?? []).map((unit) => unit.area).filter((area) => area > 0);
  if (areas.length === 0) return { tier, sizeOk: null };
  const sizeOk = areas.some((area) => area >= MIN_AREA);
  return { tier: !sizeOk && tier === MAIN ? FOLDED : tier, sizeOk };
}

// 화면 필터용 대상(신혼부부·청년·일반). 제목과 신청자격 문장에서 읽고, 없으면 유형의 일반적인 대상으로 둔다.
// '일반'은 나이·혼인과 상관없이 무주택세대구성원이면 신청할 수 있는 유형이다. 알 수 없으면 빈 배열.
export function audienceOf({ title, text = null, type }) {
  if (['장기전세', '국민임대', '통합공공임대', '10년 공공임대', '분양전환 공공임대'].includes(type)) return ['신혼부부', '일반'];
  const source = squash(`${title} ${text ?? ''}`);
  const found = [];
  if (/신혼|신생아|미리내집/.test(source)) found.push('신혼부부');
  if (type !== '장기전세2(미리내집)' && /청년|대학생|취업준비/.test(source)) found.push('청년');
  if (found.length) return found;
  if (type === '행복주택') return ['신혼부부', '청년'];
  return type === '매입임대' ? ['일반'] : [];
}

const DATE_BRACKET = /[[(【][^\])】]*\d{2,4}\s*\.\s*\d{1,2}\s*\.[^\])】]*[\])】]/g;
const CORRECTION = /정정|수정|변경|재공고|연기|연장|취소|철회/;
// 모집 자체의 취소. '계약취소 세대 모집', '청약 취소 안내'(신청자가 취소하는 방법), '일부 단지 공급 취소'는 아니다
const CANCELLED = /(?:모집|공고|공고문|공급)(?:의|을|를)?(?:전체|전면)?(?:취소|철회)(?!세대|주택|분|물량|자)|[[(【〔](?:모집|공고|모집공고)?(?:취소|철회)(?:공고|안내)?[\])】〕]|(?<!계약|당첨|청약|신청|접수)(?:취소|철회)(?:공고|안내)/;
const RESULT_POST = /발표|결과|경쟁률|당첨/;
const SCHEDULE_CHANGE = /(?:일정|기간|일자|일시|접수일|발표일|모집|공고|공고문)[^가-힣]?(?:정정|수정|변경|연기|연장|취소)/;

/**
 * 앞 공고를 고치는 글인지: 'change'(정정·변경·연기·재공고), 'cancel'(모집 취소), 아니면 null.
 * 결과·발표 글의 단순 수정('예비 2차 발표(수정)')은 공고를 고친 것이 아니다.
 */
export function correctionKind(title) {
  const name = squash(title);
  if (!CORRECTION.test(name)) return null;
  if (!/일부|부분/.test(name) && CANCELLED.test(name)) return 'cancel';
  if (/(?:취소|철회)(?:세대|주택|분|물량)/.test(name) && !/정정|수정|변경|재공고|연기|연장/.test(name)) return null;
  const outside = squash(String(title ?? '').replace(BRACKETED, ' '));
  return RESULT_POST.test(outside) && !SCHEDULE_CHANGE.test(name) ? null : 'change';
}

export const isCorrection = (title) => correctionKind(title) !== null;

// 정정공고와 원 공고를 견주는 이름: 날짜 괄호, 정정 표시를 빼고 '모집'이나 바뀐 내용을 적은 말부터 자른다. 연도와 차수는 남는다.
export function baseTitle(title) {
  const text = squash(String(title ?? '')
    .replace(DATE_BRACKET, '')
    .replace(BRACKETED, (part) => (CORRECTION.test(part) || /공고|안내/.test(part) ? '' : part)))
    .replace(/^(?:정정|변경|수정|재|연기|취소)+(?:공고|안내)?/, '')
    .replace(/제(?=\d)/g, '')
    .replace(/[_·,.\-:]+/g, '');
  const cut = text.search(/모집|정정|변경|수정|연기|연장|취소|철회|재공고|접수|신청|청약(?!안심)|일정|공고|안내/);
  return (cut > 0 ? text.slice(0, cut) : text).replace(/입주자|입주대기자/g, '');
}

const roundOf = (title) => /(?<!예비)(\d{1,3})차/.exec(squash(String(title ?? '').replace(DATE_BRACKET, '')).replace(/제(?=\d)/g, ''))?.[1] ?? null;
const yearOf = (title) => /(20\d{2})년/.exec(squash(title))?.[1] ?? null;

/**
 * 고치는 글의 제목이 가리키는 공고들. 이름이 같은 것, 없으면 괄호까지 뺀 이름이 같은 것, 없으면 유형과 차수(연도가 둘 다 있으면 연도도)가 같은 것.
 */
export function matchesTitle(title, notices) {
  const plain = (value) => baseTitle(String(value ?? '').replace(BRACKETED, ''));
  const base = baseTitle(title);
  if (base) {
    const same = notices.filter((notice) => baseTitle(notice.title) === base);
    if (same.length) return same;
    const loose = plain(title) ? notices.filter((notice) => plain(notice.title) === plain(title)) : [];
    if (loose.length) return loose;
  }
  const type = rentalType(title)?.type;
  const round = roundOf(title);
  if (!type || !round) return [];
  return notices.filter((notice) => notice.type === type && roundOf(notice.title) === round
    && (!yearOf(title) || !yearOf(notice.title) || yearOf(title) === yearOf(notice.title)));
}

const SHORT_NAMES = {
  '장기전세2(미리내집)': '미리내집',
  '매입임대(일반주택형 미리내집)': '일반주택형 미리내집',
};

export const MAX_NAME = 40;
const clip = (value) => (value.length > MAX_NAME ? `${value.slice(0, MAX_NAME - 1)}…` : value);

function trimmedTitle(title) {
  return String(title ?? '')
    .replace(DATE_BRACKET, ' ')
    .replace(/^\s*(\[[^\]]*\]\s*)+/, '')
    .replace(/^\s*20\d{2}년(도)?\s*/, '')
    .replace(/(예비\s*)?(입주자|입주대기자)?\s*(추가\s*)?모집\s*공고문?.*$/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// SH 공고의 짧은 이름: '제9차 장기전세주택2(미리내집) 입주자 모집 공고' → '미리내집 9차'. 차수가 없으면 제목을 줄여 쓴다.
export function shDisplayName(title, type) {
  const round = /(?<!예비\s?)(?:제\s*)?(\d{1,3})\s*차(?!\d)/.exec(String(title ?? '').replace(DATE_BRACKET, ' '));
  if (round && type !== OTHER_TYPE && type !== '사회주택') return `${SHORT_NAMES[type] ?? type} ${Number(round[1])}차`;
  return clip(trimmedTitle(title) || String(title ?? '').trim() || type);
}

// LH(마이홈) 공고의 짧은 이름: 단지명이나 지역 + 유형. 여러 단지면 '첫 단지 외 n곳'.
export function lhDisplayName({ complexNames = [], districts = [], region, type }) {
  const names = [...new Set(complexNames.filter(Boolean))];
  const places = [...new Set(districts.filter(Boolean))];
  let place = region;
  if (names.length) place = names.length === 1 ? names[0] : `${names[0]} 외 ${names.length - 1}곳`;
  else if (places.length === 1) place = places[0];
  return clip(squash(place).includes(squash(type)) ? place : `${place} ${type}`);
}
