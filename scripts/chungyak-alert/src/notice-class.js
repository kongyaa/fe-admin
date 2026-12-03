// 청약 등급이 쓰는 공고 분류: 등급 유형, APT 그룹, 지구 이름. 외부 호출과 파일 입출력이 없는 순수 함수만 둔다.
// 기준은 docs/SETUP.md의 9장을 참고한다.
import { restrictedKeywords } from './market-estimate.js';

// 등급 유형. APT 계열(apt)은 다섯 등급, 나머지는 세 등급(로또, 패스, 보류)이다.
export const GRADE_TYPE = {
  APT: 'apt',
  RESUPPLY: 'resupply',
  REMAINDER: 'remainder',
  ARBITRARY: 'arbitrary',
  NEWLYWED: 'newlywed',
  SHARED: 'shared',
  EXCLUDED: 'excluded',
  OTHER: 'other',
};

// 공고의 등급 유형.
// - 청약홈 잔여세대 엔드포인트: 06은 불법행위 재공급, 그 밖(04 무순위·잔여세대)은 무순위
// - 청약홈 임의공급
// - 이름·유형에 토지임대·지분적립이 있으면 제외 유형(표에서 뺀다, 관심 행만 남는다)
// - 나눔형(LH 뉴홈 나눔형), 신혼희망타운(청약홈 HOUSE_SECD 10과 LH): 차익 공유 계수(market.sharedGain)를 쓴 뒤 무순위와 같은 근거 규칙
// - 청약홈 APT(민영·국민, 민간사전청약)와 LH 분양(공공분양, 분양주택, 뉴홈 일반형): APT 계열
// - 그 밖(오피스텔·도시형 등, 보통은 표에서 빠진다): 세 등급
export function gradeTypeOf(notice, config) {
  if (notice.kind === 'remainder') return notice.houseSecd === '06' ? GRADE_TYPE.RESUPPLY : GRADE_TYPE.REMAINDER;
  if (notice.kind === 'arbitrary') return GRADE_TYPE.ARBITRARY;
  const found = config?.market ? restrictedKeywords(notice, config.market) : [];
  if (found.some((keyword) => (config.excludeTypeKeywords ?? ['토지임대', '지분적립']).some((word) => keyword.includes(word) || word.includes(keyword)))) return GRADE_TYPE.EXCLUDED;
  if (found.includes('나눔형')) return GRADE_TYPE.SHARED;
  if (found.includes('신혼희망')) return GRADE_TYPE.NEWLYWED;
  if (notice.kind === 'apt' || notice.kind === 'lh') return GRADE_TYPE.APT;
  return GRADE_TYPE.OTHER;
}

export const isAptFamily = (notice, config) => gradeTypeOf(notice, config) === GRADE_TYPE.APT;

// APT 계열의 그룹. 등급 사유에 적고 오를 신호의 종류를 가른다.
export const GROUP = {
  REDEVELOPMENT: '검증된 도심 재개발',
  NEWTOWN: '신도시·공공택지',
  OTHER: '그 외',
};

// APT 계열 공고의 그룹. APT 계열이 아니면 null이다.
// - 검증된 도심 재개발: 정비사업 Y이고 투기과열지구 Y(청약홈 APT 상세의 IMPRMN_BSNS_AT, SPECLT_RDN_EARTH_AT)
// - 신도시·공공택지: 공공주택지구 Y이거나 대규모 택지 Y(PUBLIC_HOUSE_EARTH_AT, LRSCL_BLDLND_AT). LH 공공분양도 여기다.
// - 그 외
export function groupOf(notice, config) {
  if (!isAptFamily(notice, config)) return null;
  if (notice.kind === 'lh') return GROUP.NEWTOWN;
  const flags = notice.flags ?? {};
  if (flags.redevelopment && flags.speculative) return GROUP.REDEVELOPMENT;
  if (flags.publicDistrict || flags.largeSite) return GROUP.NEWTOWN;
  return GROUP.OTHER;
}

const squash = (value) => String(value ?? '').normalize('NFKC').replace(/\s+/g, '');

// 블록 표시: 'A-12BL', 'A12블록', 'S-1 BL', 'B-3블럭'. 앞의 글자는 영문 1~2자다.
const BLOCK_MARK = /[A-Za-z]{1,2}\s*-?\s*\d{1,3}\s*(?:BL|bl|Bl|블록|블럭)/;

// 공고명의 지구 이름. 같은 지구 판단에만 쓰고 아니면 null이다(신호 없음).
// 1) config.grade.districts의 keywords 중 하나가 이름(공백 무시)에 있으면 그 지구의 name이다. 목록 순서대로 본다.
// 2) 없으면 블록 표시 바로 앞 낱말(공백·괄호로 나눈 마지막 덩이에서 한글·숫자만)이 한글 2자 이상이면 그 낱말이다.
//    '고양창릉 A-4블록' → '고양창릉', '인천가정2A1BL' → '인천가정2'. 'LH', '공공분양' 같은 말이 붙어 있으면 지구로 보지 않는다.
// 같은 지구인지는 두 공고의 지구 이름이 같은지로만 본다. 모르면 신호를 내지 않는 쪽이다.
const GENERIC_WORDS = ['공공분양', '분양주택', '신혼희망타운', '신혼희망', '뉴홈', '나눔형', '일반형', '선택형', '입주자모집', '모집공고', '정정공고', '공고'];
export function districtKeyOf(name, config) {
  const text = squash(name);
  if (!text) return null;
  for (const district of config?.grade?.districts ?? []) {
    if ((district.keywords ?? []).some((keyword) => squash(keyword) && text.includes(squash(keyword)))) return district.name;
  }
  const raw = String(name ?? '').normalize('NFKC');
  const mark = BLOCK_MARK.exec(raw);
  if (!mark) return null;
  const before = raw.slice(0, mark.index).split(/[\s()[\]{}<>「」『』【】:·,]+/).filter(Boolean).at(-1) ?? '';
  const word = before.replace(/[^가-힣0-9]/g, '');
  if ((word.match(/[가-힣]/g) ?? []).length < 2) return null;
  if (GENERIC_WORDS.some((generic) => word.includes(generic))) return null;
  return word;
}
