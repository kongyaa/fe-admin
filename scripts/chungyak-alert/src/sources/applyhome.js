import {
  AppError,
  addDays,
  fetchWithRetry,
  normalizeDate,
  normalizeRegion,
  parseNumber,
  safeError,
  withOverall,
} from '../util.js';

const BASE_URL = 'https://api.odcloud.kr/api/ApplyhomeInfoDetailSvc/v1';
export const PER_PAGE = 500;
const MAX_PAGES = 200;

// 스웨거에 값의 접두어가 명시되어 있지 않다. odcloud 관례를 따른 값으로 실연동 때 확인한다.
const authorizationHeader = (key) => `Infuser ${key}`;

// 모집공고일 조건 형식은 스웨거의 엔드포인트별 설명을 따른다.
export const ENDPOINTS = [
  { op: 'getAPTLttotPblancDetail', mdlOp: 'getAPTLttotPblancMdl', kind: 'apt', dateFormat: 'dash' },
  { op: 'getRemndrLttotPblancDetail', mdlOp: 'getRemndrLttotPblancMdl', kind: 'remainder', dateFormat: 'dash' },
  { op: 'getOPTLttotPblancDetail', mdlOp: 'getOPTLttotPblancMdl', kind: 'arbitrary', dateFormat: 'compact' },
  { op: 'getUrbtyOfctlLttotPblancDetail', mdlOp: 'getUrbtyOfctlLttotPblancMdl', kind: 'urbty', dateFormat: 'dash' },
  { op: 'getPblPvtRentLttotPblancDetail', mdlOp: 'getPblPvtRentLttotPblancMdl', kind: 'pblrent', dateFormat: 'compact' },
];

const HOUSE_LABELS = {
  '01': 'APT',
  '04': '무순위',
  '06': '불법행위 재공급',
  '09': '민간사전청약',
  10: '신혼희망타운',
  '0201': '도시형생활주택',
  '0202': '오피스텔',
  '0203': '민간임대',
  '0204': '생활숙박시설',
  '0303': '공공지원민간임대',
};

const APT_STAGES = [
  ['특별공급', 'SPSPLY_RCEPT_BGNDE', 'SPSPLY_RCEPT_ENDDE'],
  ['1순위 해당', 'GNRL_RNK1_CRSPAREA_RCPTDE', 'GNRL_RNK1_CRSPAREA_ENDDE'],
  ['1순위 경기', 'GNRL_RNK1_ETC_GG_RCPTDE', 'GNRL_RNK1_ETC_GG_ENDDE'],
  ['1순위 기타', 'GNRL_RNK1_ETC_AREA_RCPTDE', 'GNRL_RNK1_ETC_AREA_ENDDE'],
  ['2순위 해당', 'GNRL_RNK2_CRSPAREA_RCPTDE', 'GNRL_RNK2_CRSPAREA_ENDDE'],
  ['2순위 경기', 'GNRL_RNK2_ETC_GG_RCPTDE', 'GNRL_RNK2_ETC_GG_ENDDE'],
  ['2순위 기타', 'GNRL_RNK2_ETC_AREA_RCPTDE', 'GNRL_RNK2_ETC_AREA_ENDDE'],
];

function stage(name, row, startField, endField) {
  const start = normalizeDate(row[startField]);
  return start ? { name, start, end: normalizeDate(row[endField]) } : null;
}

function buildStages(kind, row) {
  if (kind === 'apt') {
    const stages = APT_STAGES.map(([name, start, end]) => stage(name, row, start, end)).filter(Boolean);
    if (stages.length > 0) return stages;
    const overall = stage('접수', row, 'RCEPT_BGNDE', 'RCEPT_ENDDE');
    return overall ? [overall] : [];
  }
  const names = { remainder: row.HOUSE_SECD === '06' ? '재공급 접수' : '무순위 접수', arbitrary: '임의 접수' };
  const main = stage(names[kind] ?? '접수', row, 'SUBSCRPT_RCEPT_BGNDE', 'SUBSCRPT_RCEPT_ENDDE');
  const details = [
    stage('특별공급', row, 'SPSPLY_RCEPT_BGNDE', 'SPSPLY_RCEPT_ENDDE'),
    stage('일반공급', row, 'GNRL_RCEPT_BGNDE', 'GNRL_RCEPT_ENDDE'),
  ].filter((item) => item && !(main && item.start === main.start && item.end === main.end));
  return [main, ...details].filter(Boolean);
}

// 민영·국민 구분. 스웨거상 APT 상세의 HOUSE_DTL_SECD(주택상세구분코드)와 HOUSE_DTL_SECD_NM(코드명)이다.
// 스웨거에는 코드 값이 없다. 이름에 '민영'·'국민'이 있으면 그것을 쓰고, 이름이 없으면 01=민영, 03=국민으로 본다(가정).
// 그 밖의 값이나 필드가 없으면 null(모름)이고, 모르면 예치금으로 막지 않는다.
export function supplySector(row) {
  const name = String(row.HOUSE_DTL_SECD_NM ?? '');
  if (name.includes('민영')) return '민영';
  if (name.includes('국민')) return '국민';
  if (name.trim() !== '') return null;
  const code = String(row.HOUSE_DTL_SECD ?? '').trim();
  if (code === '01') return '민영';
  if (code === '03') return '국민';
  return null;
}

// 이 공고의 공급 세대수(공급규모). 스웨거상 APT·잔여세대·오피스텔/도시형 상세의 TOT_SUPLY_HSHLDCO다(data.go.kr 15098547). 임의공급 상세는 확인하지 못했다.
// 청약홈은 이 값을 공급규모라 부르며 이 모집공고가 내놓는 일반+특별공급 세대수로 보인다. 단지 전체 규모가 아니다(재건축은 단지 3,000세대에 공급 224세대일 수 있다). 실응답으로 확인하지 않았다.
// 필드가 없거나 양수가 아니면 null(모름)이다. 청약 등급의 규모·환금성이 자료 없음으로 본다.
export function supplyUnitsOf(row) {
  const units = parseNumber(row.TOT_SUPLY_HSHLDCO);
  return units !== null && units > 0 ? Math.round(units) : null;
}

export function normalizeDetail(endpoint, row) {
  if (!row.HOUSE_MANAGE_NO || !row.PBLANC_NO) return null;
  const secd = String(row.SEARCH_HOUSE_SECD ?? row.HOUSE_SECD ?? '');
  const typeLabel = endpoint.kind === 'arbitrary'
    ? '임의공급'
    : HOUSE_LABELS[secd] ?? row.HOUSE_SECD_NM ?? '기타';
  return withOverall({
    key: `${row.HOUSE_MANAGE_NO}-${row.PBLANC_NO}`,
    source: '청약홈',
    kind: endpoint.kind,
    mdlOp: endpoint.mdlOp,
    houseSecd: secd,
    sector: supplySector(row),
    houseManageNo: String(row.HOUSE_MANAGE_NO),
    pblancNo: String(row.PBLANC_NO),
    typeLabel,
    name: row.HOUSE_NM ?? '',
    // 건설업체명(시공사). 스웨거상 APT 상세에만 있다. 다른 유형은 단지명으로 브랜드를 본다.
    builder: row.CNSTRCT_ENTRPS_NM ?? '',
    region: normalizeRegion(row.SUBSCRPT_AREA_CODE_NM ?? row.HSSPLY_ADRES),
    address: row.HSSPLY_ADRES ?? '',
    // 이 공고의 공급 세대수(단지 전체 규모가 아님). 청약 등급의 규모·환금성에 쓴다.
    supplyUnits: supplyUnitsOf(row),
    // 입주 예정월(MVN_PREARNGE_YM, 예: '202812'). 입주 전 공고의 같은 지번 옛 건물 매매를 같은 단지 시세에서 빼는 데 쓴다(src/market-estimate.js). 없으면 null이다.
    moveIn: row.MVN_PREARNGE_YM ? String(row.MVN_PREARNGE_YM).trim() || null : null,
    announceDate: normalizeDate(row.RCRIT_PBLANC_DE),
    winnerDate: normalizeDate(row.PRZWNER_PRESNATN_DE),
    url: row.PBLANC_URL ?? null,
    // APT 상세의 Y/N 값(실응답에서 확인). 청약 등급의 그룹(src/notice-class.js의 groupOf)에도 쓴다. 필드가 없으면 false다.
    flags: {
      priceCap: row.PARCPRC_ULS_AT === 'Y',
      publicDistrict: row.PUBLIC_HOUSE_EARTH_AT === 'Y',
      // 정비사업(IMPRMN_BSNS_AT), 대규모 택지개발지구(LRSCL_BLDLND_AT), 투기과열지구(SPECLT_RDN_EARTH_AT), 조정대상지역(MDAT_TRGET_AREA_SECD)
      redevelopment: row.IMPRMN_BSNS_AT === 'Y',
      largeSite: row.LRSCL_BLDLND_AT === 'Y',
      speculative: row.SPECLT_RDN_EARTH_AT === 'Y',
      adjusted: row.MDAT_TRGET_AREA_SECD === 'Y',
    },
    stages: buildStages(endpoint.kind, row),
  });
}

// "084.9810A" -> 84.981. 앞의 숫자가 전용면적이다.
export function parseHouseType(houseType) {
  const match = /^\s*(\d+(?:\.\d+)?)/.exec(String(houseType ?? ''));
  return match ? Number(match[1]) : null;
}

// 공급 세대수는 스웨거상 SUPLY_HSHLDCO(APT·잔여세대는 일반공급, 그 밖은 전체)와 SPSPLY_HSHLDCO(특별공급)다.
// 둘 다 없으면 null이다.
function households(row) {
  const general = parseNumber(row.SUPLY_HSHLDCO);
  const special = parseNumber(row.SPSPLY_HSHLDCO);
  if (general === null && special === null) return null;
  return (general ?? 0) + (special ?? 0);
}

export function normalizeModel(row) {
  return {
    houseType: row.HOUSE_TY ?? [row.GP, row.TP].filter(Boolean).join(' '),
    area: parseNumber(row.EXCLUSE_AR) ?? parseHouseType(row.HOUSE_TY),
    price: parseNumber(row.LTTOT_TOP_AMOUNT) ?? parseNumber(row.SUPLY_AMOUNT),
    households: households(row),
    // 특별공급 유형별 세대수. 스웨거상 APT 주택형에만 있다(신생아 NWBB, 신혼부부 NWWDS, 생애최초 LFE_FRST).
    specials: {
      신생아: parseNumber(row.NWBB_HSHLDCO),
      신혼부부: parseNumber(row.NWWDS_HSHLDCO),
      생애최초: parseNumber(row.LFE_FRST_HSHLDCO),
    },
  };
}

// fetchOptions는 fetchWithRetry의 옵션(retries, timeoutMs 등)을 덮는다. 판정과 무관한 조회에서 짧은 시간 제한과 재시도 없음을 쓴다.
// beforePage는 페이지마다 부르기 전에 부른다(예산을 넘으면 던져 멈춘다). fetchOptions를 돌려주면 그 페이지에 덮어 쓴다.
export async function fetchOdcloudAll({ fetch, key, op, params = {}, sleep, fetchOptions = {}, beforePage = null }) {
  const rows = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const pageOptions = beforePage ? beforePage(page) ?? {} : {};
    const query = new URLSearchParams({
      page: String(page),
      perPage: String(PER_PAGE),
      returnType: 'JSON',
      ...params,
    });
    const response = await fetchWithRetry(
      fetch,
      `${BASE_URL}/${op}?${query}`,
      { headers: { Authorization: authorizationHeader(key), Accept: 'application/json' } },
      { kind: 'applyhome', sleep, ...fetchOptions, ...pageOptions },
    );
    let body;
    try {
      body = await response.json();
    } catch {
      throw new AppError('applyhome_parse');
    }
    if (!Array.isArray(body?.data)) throw new AppError('applyhome_parse');
    rows.push(...body.data);
    // 서버가 perPage를 더 작게 제한할 수 있어, 건수를 알면 짧은 페이지로 멈추지 않는다.
    const target = Number(body.matchCount ?? body.totalCount);
    if (body.data.length === 0 || rows.length >= target) return rows;
    if (Number.isNaN(target) && body.data.length < PER_PAGE) return rows;
  }
  throw new AppError('applyhome_page_limit');
}

// 재시도 대기 목록(밀리초). 배열의 길이가 재시도 횟수다. 형식이 틀리면 재시도하지 않는다.
const retryDelays = (value) => (Array.isArray(value) && value.every((ms) => Number.isFinite(ms) && ms >= 0) ? value : []);

// emptyRetry({ kinds, delaysMs })가 있으면 그 종류(apt, remainder, arbitrary 등)의 조회가 오류 없이 0건일 때 delaysMs만큼 쉬고 다시 읽는다.
// 청약홈이 오류 없이 한 종류를 통째로 비워 돌려준 때가 있었다(감사 하네스에서 잔여세대 71건이 0건). 그래도 비면 emptyKinds에 담는다.
// 빈 종류는 오류가 아니라 errors에는 넣지 않는다. 부르는 쪽(main)이 건수(collect_empty_*)를 남기고 주간 메일을 미룬다.
export async function collectApplyhome({ fetch, key, today, lookbackDays, sleep, endpoints = ENDPOINTS, emptyRetry = null }) {
  const from = addDays(today, -lookbackDays);
  const notices = [];
  const errors = [];
  const emptyKinds = [];
  const retryKinds = new Set(Array.isArray(emptyRetry?.kinds) ? emptyRetry.kinds : []);
  const delays = retryDelays(emptyRetry?.delaysMs);
  for (const endpoint of endpoints) {
    try {
      const value = endpoint.dateFormat === 'compact' ? from.replace(/-/g, '') : from;
      const read = () => fetchOdcloudAll({
        fetch,
        key,
        op: endpoint.op,
        params: { 'cond[RCRIT_PBLANC_DE::GTE]': value },
        sleep,
      });
      let rows = await read();
      if (retryKinds.has(endpoint.kind)) {
        for (const delay of delays) {
          if (rows.length > 0) break;
          await sleep(delay);
          rows = await read();
        }
        if (rows.length === 0) emptyKinds.push(endpoint.kind);
      }
      for (const row of rows) {
        const notice = normalizeDetail(endpoint, row);
        // 서버 필터 형식이 어긋나도 결과가 같도록 클라이언트에서도 거른다.
        if (notice && (!notice.announceDate || notice.announceDate >= from)) notices.push(notice);
      }
    } catch (error) {
      errors.push(safeError(error));
    }
  }
  return { notices, errors, failedAll: errors.length === endpoints.length, emptyKinds };
}

// 주택형 행의 공고 관리번호가 있으면 요청한 공고의 것이어야 한다. 서버 필터가 어긋나도 다른 공고의 주택형이 섞이지 않게 한다.
// 번호 필드가 없는 행은 그대로 둔다.
const sameNumber = (a, b) => String(a).trim() === String(b).trim() || (Number.isFinite(Number(a)) && Number(a) === Number(b));
const ownModel = (notice) => (row) => row.HOUSE_MANAGE_NO === undefined || row.HOUSE_MANAGE_NO === null || sameNumber(row.HOUSE_MANAGE_NO, notice.houseManageNo);

export async function fetchModels(notice, { fetch, key, sleep, fetchOptions }) {
  const rows = await fetchOdcloudAll({
    fetch,
    key,
    op: notice.mdlOp,
    params: {
      'cond[HOUSE_MANAGE_NO::EQ]': notice.houseManageNo,
      'cond[PBLANC_NO::EQ]': notice.pblancNo,
    },
    sleep,
    fetchOptions,
  });
  return rows.filter(ownModel(notice)).map(normalizeModel);
}

const hasPricedModel = (models) => models.some((model) => model.area > 0 && model.price > 0);

// 실행마다 하나씩 만든다. 첫 시간 초과나 네트워크 실패 뒤에는 잡 제한 시간을 아끼려고 호출하지 않는다.
// fetchOptions는 이 조회기의 모든 호출에 쓴다. 판정용과 분양가 사실용은 조회기를 따로 만들어 장애 상태를 나눈다.
// emptyRetryMs(밀리초 목록)가 있으면 분양가가 있는 주택형이 하나도 없을 때 그만큼 쉬고 다시 읽는다(빈 응답이 이어진 때가 있었다).
// 재시도 뒤에도 행이 하나도 없으면 applyhome_models_empty를 던진다. 행은 있지만 분양가가 없으면 그대로 돌려준다.
// 빈 응답을 조회 실패로 볼지(저장된 값과 이전 로또를 둠) 자료 없음으로 볼지는 부르는 쪽이 저장된 분양가로 가른다(src/lotto.js의 evaluateLotto).
// emptyBreaker(기본 3)번 연이어 비면 이번 실행의 나머지 조회는 쉬며 다시 읽지 않고 한 번만 읽는다. 그 뒤의 빈 응답은 error.breaker가 true이고
// 장애로 본다(조회 실패). 철회된 공고마다 대기(2초+5초)와 호출 3번이 쌓이지 않게 한다. 빈 응답이 아닌 응답은 연속 횟수를 0으로 되돌린다.
export function createModelLookup({ fetch, key, sleep, fetchOptions, emptyRetryMs = null, emptyBreaker = 3 }) {
  let outage = null;
  const delays = retryDelays(emptyRetryMs);
  const breakerAt = Number.isInteger(emptyBreaker) && emptyBreaker > 0 ? emptyBreaker : null;
  let emptyStreak = 0;
  let tripped = false;
  return async (notice) => {
    if (outage) throw outage;
    try {
      let models = await fetchModels(notice, { fetch, key, sleep, fetchOptions });
      if (emptyRetryMs === null) return models;
      const breaker = tripped;
      for (const delay of breaker ? [] : delays) {
        if (hasPricedModel(models)) break;
        await sleep(delay);
        models = await fetchModels(notice, { fetch, key, sleep, fetchOptions });
      }
      if (models.length === 0) {
        emptyStreak += 1;
        if (breakerAt !== null && emptyStreak >= breakerAt) tripped = true;
        throw Object.assign(new AppError('applyhome_models_empty'), { breaker });
      }
      emptyStreak = 0;
      return models;
    } catch (error) {
      if (error.kind === 'applyhome_timeout' || error.kind === 'applyhome_network') outage = error;
      throw error;
    }
  };
}
