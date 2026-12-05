// 법정동코드 앞 5자리. 개편 지역과 폐지 코드를 남긴 이유는 docs/sources.md를 참고한다.
const CODES = {
  서울: {
    종로구: '11110', 중구: '11140', 용산구: '11170', 성동구: '11200', 광진구: '11215',
    동대문구: '11230', 중랑구: '11260', 성북구: '11290', 강북구: '11305', 도봉구: '11320',
    노원구: '11350', 은평구: '11380', 서대문구: '11410', 마포구: '11440', 양천구: '11470',
    강서구: '11500', 구로구: '11530', 금천구: '11545', 영등포구: '11560', 동작구: '11590',
    관악구: '11620', 서초구: '11650', 강남구: '11680', 송파구: '11710', 강동구: '11740',
  },
  인천: {
    제물포구: '28125', 영종구: '28155', 미추홀구: '28177', 연수구: '28185', 남동구: '28200',
    부평구: '28237', 계양구: '28245', 서해구: '28275', 검단구: '28290',
    강화군: '28710', 옹진군: '28720',
    // 2026-07-01 폐지. 옛 주소로 나온 공고용으로 남기고, 뒤를 잇는 구 코드와 함께 읽는다(SUCCESSORS).
    중구: '28110', 동구: '28140', 서구: '28260',
  },
  경기: {
    '수원시 장안구': '41111', '수원시 권선구': '41113', '수원시 팔달구': '41115', '수원시 영통구': '41117',
    '성남시 수정구': '41131', '성남시 중원구': '41133', '성남시 분당구': '41135',
    의정부시: '41150',
    '안양시 만안구': '41171', '안양시 동안구': '41173',
    부천시: '41190', '부천시 원미구': '41192', '부천시 소사구': '41194', '부천시 오정구': '41196',
    광명시: '41210', 평택시: '41220', 동두천시: '41250',
    '안산시 상록구': '41271', '안산시 단원구': '41273',
    '고양시 덕양구': '41281', '고양시 일산동구': '41285', '고양시 일산서구': '41287',
    과천시: '41290', 구리시: '41310', 남양주시: '41360', 오산시: '41370', 시흥시: '41390',
    군포시: '41410', 의왕시: '41430', 하남시: '41450',
    '용인시 처인구': '41461', '용인시 기흥구': '41463', '용인시 수지구': '41465',
    파주시: '41480', 이천시: '41500', 안성시: '41550', 김포시: '41570',
    화성시: '41590', '화성시 만세구': '41591', '화성시 효행구': '41593', '화성시 병점구': '41595', '화성시 동탄구': '41597',
    광주시: '41610', 양주시: '41630', 포천시: '41650', 여주시: '41670',
    연천군: '41800', 가평군: '41820', 양평군: '41830',
  },
};

const SIDO_TOKENS = {
  서울: '서울', 서울시: '서울', 서울특별시: '서울',
  인천: '인천', 인천시: '인천', 인천광역시: '인천',
  경기: '경기', 경기도: '경기',
};

// ○○특례시는 국토부 코드표의 ○○시와 같다(화성특례시 → 화성시).
const normalizeToken = (token) => token.replace(/^([가-힣]+)특례시$/, '$1시');

function tokenize(address) {
  return String(address ?? '').replace(/[(),]/g, ' ').trim().split(/\s+/).filter(Boolean).map(normalizeToken);
}

// 괄호 안 첫 낱말. 도로명 주소는 법정동을 끝 괄호에 둔다("천호대로 1077 (천호동)").
function parenHeads(address) {
  return [...String(address ?? '').matchAll(/\(([^)]*)\)/g)]
    .map((match) => match[1].split(/[\s,]+/).filter(Boolean)[0])
    .filter(Boolean);
}

// 2026-07-01 폐지된 인천 구를 잇는 구. 옛 주소로 나온 공고는 옛 코드와 뒤 코드를 모두 읽고, 공고 법정동이 나오는 코드만 쓴다
// (src/market-estimate.js의 readTradesFor). 개편 전 주소의 공고도 새 코드의 거래를 찾는다.
const SUCCESSORS = {
  인천: { 중구: ['28125', '28155'], 동구: ['28125'], 서구: ['28275', '28290'] },
};

// 2026-07-01 새로 생긴 인천 구가 이어받은 폐지 구. 새 주소로 나온 공고도 개편 전 달의 거래를 옛 코드로 찾는다.
const PREDECESSORS = {
  인천: { 제물포구: ['28110', '28140'], 영종구: ['28110'], 서해구: ['28260'], 검단구: ['28260'] },
};

// 개편 기준 달(YYYYMM). 폐지 코드는 이 달 전의 거래만 읽는다(monthsForCode). 새 코드는 모든 달을 읽는다.
// 국토부 실거래 API는 개편 전 달의 거래도 새 코드로 준다(2026-12 백테스트: 새 코드를 개편 달부터만 읽자 2026-07 전 공고의
// 서구·중구 거래가 통째로 사라졌다. 4차 보정의 달 나누기는 개편 전 거래가 옛 코드에만 있다고 본 것이었다).
// 옛 코드와 새 코드에 같은 거래가 있으면 mergeCodeRows가 한 번만 센다.
export const INCHEON_REFORM_MONTH = '202607';
const RETIRED_CODES = new Set(['28110', '28140', '28260']);

// 코드로 읽을 달. 인천 폐지 코드는 개편 전 달만 남긴다. 새 코드와 다른 코드는 그대로다. months는 'YYYYMM' 목록이다.
export function monthsForCode(code, months) {
  if (RETIRED_CODES.has(code)) return months.filter((ym) => String(ym) < INCHEON_REFORM_MONTH);
  return months;
}

// 개편 전후로 이어진 코드 쌍(폐지 코드 ↔ 새 코드). 한 곳의 거래가 두 코드에 걸쳐 있으므로 함께 쓰거나 함께 뺀다
// (src/market-estimate.js의 readTradesFor). 개편과 무관한 코드는 빈 목록이다.
const REFORM_LINKS = new Map();
for (const table of [SUCCESSORS.인천, PREDECESSORS.인천]) {
  for (const [name, linked] of Object.entries(table)) {
    const own = CODES.인천[name];
    for (const code of linked) {
      REFORM_LINKS.set(own, [...new Set([...(REFORM_LINKS.get(own) ?? []), code])]);
      REFORM_LINKS.set(code, [...new Set([...(REFORM_LINKS.get(code) ?? []), own])]);
    }
  }
}
export const reformPartners = (code) => REFORM_LINKS.get(code) ?? [];

const linkedCodes = (region, name) => SUCCESSORS[region]?.[name] ?? PREDECESSORS[region]?.[name] ?? null;

// 시도 없이 시군 이름으로 시작하거나 시군 이름이 낱말 앞에 붙은 주소("김포 풍무역세권…", "파주메디컬클러스터…", "고양창릉 S-5")의 시군.
// 시와 군만 본다(구 이름은 시도마다 겹친다). 구로 나뉜 시(수원, 성남, 안양, 안산, 고양, 용인 등)도 본다.
// 첫 낱말(시도 뒤 첫 낱말)만 본다. 뒤 낱말은 동·도로명(시흥동, 하남대로)일 수 있어서다.
// 이름 줄기(김포, 파주)가 2자 이상이고 낱말이 그 줄기로 시작하면 그 시군이다. 줄기 뒤가 동·리·로·대로·길로 끝나면
// 동이나 도로 이름(양평동, 이천로, 과천대로)이라 받지 않는다(지구 이름 화성동탄2, 용인동백은 받는다). 가장 긴 줄기를 고른다(남양주 > 양주). 결과는 { index, name }이고 없으면 null이다.
function findCityToken(tokens, table, wards) {
  const keys = [
    ...Object.keys(table).filter((key) => !key.includes(' ') && /(시|군)$/.test(key) && key.length >= 3),
    ...[...(wards?.keys() ?? [])].filter((key) => key.length >= 3),
  ];
  const token = tokens[0];
  // 다른 시도 이름(광주광역시)은 시군 줄기로 읽지 않는다.
  if (!token || /(광역시|특별시|특별자치시|특별자치도)$/.test(token)) return null;
  const hits = [...new Set(keys)].filter((key) => {
    if (token === key) return true;
    const stem = key.slice(0, -1);
    return token.startsWith(stem) && !NOT_CITY_TAIL.test(token.slice(stem.length));
  });
  if (hits.length === 0) return null;
  return { index: 0, name: hits.reduce((long, key) => (key.length > long.length ? key : long)) };
}

// 시군 줄기 뒤에 오면 동·리·도로 이름인 말.
// 낱말이 그 말로 끝날 때만 본다(화성동, 용인로). 화성동탄2, 용인동백, 평택동삭 같은 지구 이름은 시군이다.
const NOT_CITY_TAIL = /^(동|리|로|대로|길)(\d+가)?$/;

// 구로 나뉜 시의 구 코드들. 표의 `시 구` 키에서 만든다(예: 부천시 → 원미구, 소사구, 오정구 코드).
const childCodesOf = (table) => {
  const groups = new Map();
  for (const [key, code] of Object.entries(table)) {
    const [city, ward, ...extra] = key.split(' ');
    if (!ward || extra.length > 0) continue;
    groups.set(city, [...(groups.get(city) ?? []), code]);
  }
  return groups;
};

// 실제 구 이름. 대장지구, 교산지구, 동탄2지구 같은 택지지구 이름은 구가 아니다.
const isWard = (token) => /^[가-힣]+구$/.test(token ?? '') && !token.endsWith('지구');

const WARDS = new Map(Object.entries(CODES).map(([name, table]) => [name, childCodesOf(table)]));

// 주소를 시군구 코드로 옮긴다. codes는 조회할 코드 목록이다. 보통 하나이고, 못 찾으면 비어 있다.
// 구로 나뉜 시(수원, 성남, 안양, 부천, 고양, 용인, 안산, 화성)의 주소에 구가 없으면(예: 부천시 대장동 일원) 그 시의 구 코드를 모두 담는다.
// 구 없는 시 코드로는 국토부 실거래가 오지 않을 수 있어(부천 41190은 0건) 시 코드는 쓰지 않는다. 호출한 쪽은 코드마다 조회해 합친다.
// code는 코드가 정확히 하나일 때만 그 값이고, 여럿이거나 없으면 null이다.
// fallbackCode는 구 코드를 모두 담았을 때의 구 없는 시 코드(있으면)다. 구 코드 조회가 모두 비었을 때만 호출한 쪽이 대신 쓴다. 구 코드와 함께 쓰지 않는다.
// 공백 단위 토큰이 키와 정확히 같을 때만 매핑한다. 서구가 강서구에 걸리지 않는다.
// 특례시(화성특례시)는 시로 읽는다. 시도로 시작하지 않아도 표의 시군 이름이 앞에 오거나 낱말 앞에 붙어 있으면 그 시군이다(findCityToken).
// 폐지된 인천 중구·동구·서구는 옛 코드와 뒤를 잇는 코드를 모두 담는다(SUCCESSORS). 새 구(제물포·영종·서해·검단)는 새 코드와 옛 코드를 담는다(PREDECESSORS).
// 옛 코드는 2026-07 전 달만 읽고, 새 코드는 개편 전 달도 읽는다(monthsForCode).
// 법정동·읍·면은 지번 주소 자리에서만 읽는다: 시군구 바로 뒤 낱말, 뒤에 지번(숫자, 산, 일원·일대·번지)이나 리가 오는 낱말, 괄호 안 첫 낱말.
// 단지명·도로명 주소 속 낱말("e편한세상 강동 프레스티지원"의 강동)은 법정동으로 읽지 않는다.
const UMD = /^[가-힣0-9]+(동|읍|면|가)$/;
const JIBUN_NEXT = /^(산|\d|일원|일대|번지)/;

function codesOf(rest, region, table) {
  const twoTokens = `${rest[0]} ${rest[1]}`;
  const wards = WARDS.get(region).get(rest[0]);
  if (table[twoTokens]) return { codes: [table[twoTokens]], used: 2 };
  // 구가 없으면 구 코드를 모두 본다. 시 아래에 모르는 구가 오면(아래 분기) 시 코드로 뭉개지 않고 미매핑으로 둔다.
  if (wards && !isWard(rest[1])) return { codes: wards, used: 1 };
  if (!(rest[0].endsWith('시') && isWard(rest[1])) && table[rest[0]]) {
    return { codes: [table[rest[0]], ...(linkedCodes(region, rest[0]) ?? [])], used: 1 };
  }
  return { codes: [], used: 0 };
}

// 표에 있는 시(구로 나뉜 시 포함)인지. 이 시 아래에 모르는 구가 오면 다른 시군을 찾지 않고 미매핑으로 둔다.
const isKnownCity = (name, region, table) => /시$/.test(name ?? '') && (WARDS.get(region).has(name) || Boolean(table[name]));

function umdOf(tail, address) {
  const heads = new Set(parenHeads(address).map(normalizeToken));
  const index = tail.findIndex((token, at) => UMD.test(token) && (at === 0
    || JIBUN_NEXT.test(tail[at + 1] ?? '')
    || (/(읍|면)$/.test(token) && /^[가-힣0-9]+리$/.test(tail[at + 1] ?? ''))
    || heads.has(token)));
  return index;
}

export function resolveAddress(address, fallbackRegion = null) {
  const tokens = tokenize(address);
  const sido = SIDO_TOKENS[tokens[0]];
  const region = sido ?? fallbackRegion;
  let rest = sido ? tokens.slice(1) : tokens;
  const table = CODES[region];
  if (!table || rest.length === 0) return { region, code: null, codes: [], fallbackCode: null, umd: null, village: null };

  let { codes, used } = codesOf(rest, region, table);
  if (codes.length === 0 && !isKnownCity(rest[0], region, table)) {
    const city = findCityToken(rest, table, WARDS.get(region));
    if (city) {
      rest = [city.name, ...rest.slice(city.index + 1)];
      ({ codes, used } = codesOf(rest, region, table));
    }
  }
  const tail = codes.length > 0 ? rest.slice(used) : [];
  const umdIndex = umdOf(tail, address);
  const umd = umdIndex >= 0 ? tail[umdIndex] : null;
  // 읍·면 주소는 그 아래 리까지 읽는다. 국토부 자료의 법정동 이름이 리 단위로 오기 때문이다.
  // 리는 읍·면 바로 뒤에 올 때만 받는다. 도로명 주소 뒤의 건물명((오남센트럴밸리) 등)을 리로 읽지 않게 한다.
  const next = umdIndex >= 0 ? tail[umdIndex + 1] ?? '' : '';
  const village = umd && /(읍|면)$/.test(umd) && /^[가-힣0-9]+리$/.test(next) ? next : null;
  const wardSplit = codes.length > 1 && !linkedCodes(region, rest[0]);
  const fallbackCode = wardSplit ? table[rest[0]] ?? null : null;
  return { region, code: codes.length === 1 ? codes[0] : null, codes, fallbackCode, umd, village };
}
