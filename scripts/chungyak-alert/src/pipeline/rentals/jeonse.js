import { resolveAddress } from '../../sgg-codes.js';
import { collectTagNames, formatTagNames } from '../../sources/molit.js';
import {
  AppError, completeMonths, defaultSleep, fetchWithRetry, median, parseNumber, safeError,
} from '../../util.js';
import { monthsPeriod } from '../block-performance.js';

// 공고 보증금과 주변 아파트 전세 실거래(국토부 전월세, data.go.kr 15126474)의 비교.
// 공고 단지는 새 아파트라 준공 15년 이내 단지의 거래하고만 견준다(준공연도를 모르는 거래는 쓰지 않는다).
// 최근 완결 6개월, 월세 없는 거래, 전용면적 ±10%, 갱신 계약 제외. 같은 법정동에 2개 단지 10건 이상이면 동,
// 아니면 구 전체 3개 단지 20건 이상의 중간값을 쓰고, 그보다 적으면 비교하지 않는다. 층과 정확한 준공연도는 맞추지 않은 단순 중간값이다.
// 공고 단지 자신의 거래(대개 공공임대 전세)는 비교 거래의 절반을 넘을 때만 뺀다.

export const RENT_URL = 'https://apis.data.go.kr/1613000/RTMSDataSvcAptRent/getRTMSDataSvcAptRent';
export const MONTHS = 6;
export const AREA_TOLERANCE = 0.1;
export const MAX_BUILDING_AGE = 15;
export const MIN_DONG = { trades: 10, complexes: 2 };
export const MIN_DISTRICT = { trades: 20, complexes: 3 };
export const MAX_COMPLEX_NAMES = 5;
export const BUDGET_MS = 90 * 1000;
export const MAX_NETWORK_FAILURES = 2;
const TIMEOUT_MS = 10000;
const NUM_OF_ROWS = 1000;
const MAX_PAGES = 20;

export const REASONS = {
  noKey: '실거래 조회 키가 없어 비교하지 않았습니다',
  unmapped: '단지의 자치구를 찾지 못해 비교하지 않았습니다',
  failed: '전월세 실거래를 조회하지 못해 비교하지 않았습니다',
  few: '비슷한 신축 전세 거래가 부족해 비교하지 않았습니다',
};

function readTag(xml, name) {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return match ? match[1].replace(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim() : '';
}

// 보증금이나 면적이 읽히는 행이 하나도 없으면 aptrent_parse로 올린다(태그 이름이 바뀐 경우).
// 월세 태그가 빠진 행은 전세로 단정하지 않는다(monthlyRent null).
export function parseRentXml(xml) {
  const items = [...String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)].map((match) => match[1]);
  const rows = items.map((item) => ({
    aptName: readTag(item, 'aptNm'),
    umd: readTag(item, 'umdNm'),
    area: parseNumber(readTag(item, 'excluUseAr')),
    deposit: parseNumber(readTag(item, 'deposit')),
    monthlyRent: parseNumber(readTag(item, 'monthlyRent')),
    contractType: readTag(item, 'contractType'),
    buildYear: parseNumber(readTag(item, 'buildYear')) || null,
  })).filter((row) => row.area > 0 && row.deposit !== null && row.monthlyRent !== null);
  return {
    resultCode: readTag(xml, 'resultCode'),
    reason: readTag(xml, 'returnReasonCode').replace(/\W/g, '').slice(0, 10),
    total: parseNumber(readTag(xml, 'totalCount')),
    pageSize: parseNumber(readTag(xml, 'numOfRows')),
    received: items.length,
    rows,
  };
}

/**
 * 전월세 조회(구·달마다 한 번만). 시간 예산(90초)을 넘기거나 연결 실패가 두 번이면 그 뒤로는 부르지 않는다.
 * 남은 예산은 남은 구끼리 고르게 나눠, 앞의 구가 느려도 마지막 구까지 차례가 온다(prefetch).
 * 활용신청 전(401·403, 게이트웨이 20·30)이나 응답 형식이 다르면 바로 멈춘다. 오류는 종류만 남긴다.
 */
export function createRentClient({
  fetch, key, sleep = defaultSleep, now = Date.now, budgetMs = BUDGET_MS,
}) {
  const cache = new Map();
  const errors = new Set();
  const tagNames = new Set();
  let calls = 0;
  let networkFailures = 0;
  let stopped = false;
  let startedAt = null;

  const timeLeft = () => {
    startedAt ??= now();
    return startedAt + budgetMs - now();
  };

  async function fetchPage(lawdCode, dealYm, pageNo, deadline) {
    const left = Math.min(timeLeft(), deadline - now());
    if (left <= 0) throw new AppError('aptrent_budget');
    calls += 1;
    const params = new URLSearchParams({
      serviceKey: key, LAWD_CD: lawdCode, DEAL_YMD: dealYm, numOfRows: String(NUM_OF_ROWS), pageNo: String(pageNo),
    });
    let body;
    try {
      const response = await fetchWithRetry(fetch, `${RENT_URL}?${params}`, {}, {
        kind: 'aptrent', retries: 1, timeoutMs: Math.floor(Math.max(1000, Math.min(TIMEOUT_MS, left))), sleep,
      });
      body = await response.text();
    } catch (error) {
      if (['aptrent_http_401', 'aptrent_http_403'].includes(error?.kind)) throw new AppError('aptrent_not_approved');
      if (error instanceof AppError) throw error;
      throw new AppError(error?.name === 'TimeoutError' ? 'aptrent_timeout' : 'aptrent_network');
    }
    collectTagNames(body, tagNames);
    const page = parseRentXml(body);
    if (!page.resultCode) {
      if (['20', '30'].includes(page.reason)) throw new AppError('aptrent_not_approved');
      throw new AppError(page.reason ? `aptrent_gateway_${page.reason}` : 'aptrent_parse');
    }
    if (/^0*3$/.test(page.resultCode)) return { ...page, received: 0, rows: [] };
    if (!/^0+$/.test(page.resultCode)) throw new AppError(`aptrent_result_${page.resultCode.replace(/\W/g, '').slice(0, 10)}`);
    if (page.received > 0 && page.rows.length === 0) throw new AppError('aptrent_parse');
    return page;
  }

  // 전체 건수(totalCount)만큼 받는다. 건수가 없으면 덜 찬 쪽이나 빈 쪽이 나올 때까지 받는다
  async function fetchMonth(lawdCode, dealYm, deadline) {
    const rows = [];
    let received = 0;
    for (let pageNo = 1; pageNo <= MAX_PAGES; pageNo += 1) {
      const page = await fetchPage(lawdCode, dealYm, pageNo, deadline);
      rows.push(...page.rows);
      received += page.received;
      const size = Math.min(NUM_OF_ROWS, page.pageSize || NUM_OF_ROWS);
      if (page.received === 0 || (page.total === null ? page.received < size : received >= page.total)) return rows;
    }
    throw new AppError('aptrent_page_limit');
  }

  // 여러 달의 거래. 한 달이라도 못 받으면 null(일부 달만으로 중간값을 내지 않는다).
  async function getTrades(lawdCode, months, deadline = Infinity) {
    const all = [];
    for (const dealYm of months) {
      const cacheKey = `${lawdCode}-${dealYm}`;
      if (!cache.has(cacheKey)) {
        if (stopped) return null;
        try {
          cache.set(cacheKey, await fetchMonth(lawdCode, dealYm, deadline));
        } catch (error) {
          const kind = safeError(error);
          errors.add(kind);
          cache.set(cacheKey, null);
          if (kind === 'aptrent_network' || kind === 'aptrent_timeout') networkFailures += 1;
          // 이 구의 몫만 다 썼으면 다음 구는 계속한다
          if (networkFailures >= MAX_NETWORK_FAILURES || ['aptrent_not_approved', 'aptrent_parse'].includes(kind) || timeLeft() <= 0) stopped = true;
        }
      }
      const rows = cache.get(cacheKey);
      if (!rows) return null;
      all.push(...rows);
    }
    return all;
  }

  return {
    getTrades,
    async prefetch(lawdCodes, months) {
      for (const [i, lawdCode] of lawdCodes.entries()) {
        const share = timeLeft() / (lawdCodes.length - i);
        await getTrades(lawdCode, months, now() + share);
      }
    },
    stats: () => ({ calls, seconds: startedAt === null ? 0 : Math.round((now() - startedAt) / 1000), errors: [...errors] }),
    tagNames: () => formatTagNames(tagNames),
  };
}

const squash = (value) => String(value ?? '').replace(/\s+/g, '');

// 비교할 전세 거래: 월세 0, 보증금 있음, 갱신 아님(비어 있으면 남긴다), 전용면적 ±10%
export function jeonseTrades(rows, area) {
  return rows.filter((row) => row.monthlyRent === 0 && row.deposit > 0 && row.contractType !== '갱신'
    && Math.abs(row.area - area) <= area * AREA_TOLERANCE + 1e-9);
}

// 공고 단지와 이름이 같은 단지인지(빈칸·괄호·'아파트'는 무시)
const complexKey = (value) => squash(value).replace(/\([^)]*\)|아파트/g, '');

// 비교할 거래: 공고 단지 자신의 거래가 절반을 넘으면 그 단지를 뺀다. 거래 수나 단지 수가 모자라면 null
function pool(rows, name, minimum) {
  const own = rows.filter((row) => complexKey(row.aptName) === complexKey(name));
  const picked = name && own.length * 2 > rows.length ? rows.filter((row) => !own.includes(row)) : rows;
  const complexes = new Set(picked.map((row) => `${squash(row.umd)}|${complexKey(row.aptName)}`));
  return picked.length >= minimum.trades && complexes.size >= minimum.complexes ? picked : null;
}

// 비교 단지 이름: 거래가 많은 순서로 5곳까지
function complexNames(rows) {
  const counts = new Map();
  for (const row of rows) if (row.aptName) counts.set(row.aptName, (counts.get(row.aptName) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ko')).slice(0, MAX_COMPLEX_NAMES).map(([name]) => name);
}

/**
 * 주택형 하나의 비교. name은 공고 단지 이름. 준공연도의 기준은 가장 최근 달의 연도다. 반환 { jeonse, reason }.
 * diffRate = 1 - 공고 보증금 / 중간값(양수면 공고 보증금이 낮다). 값은 만원.
 */
export function compareJeonse({
  rows, area, deposit, name = null, dong, district, months,
}) {
  const builtFrom = Number([...months].sort().at(-1).slice(0, 4)) - MAX_BUILDING_AGE;
  const near = jeonseTrades(rows, area).filter((row) => row.buildYear >= builtFrom);
  const sameDong = dong ? pool(near.filter((row) => squash(row.umd) === squash(dong)), name, MIN_DONG) : null;
  const useDong = sameDong !== null;
  const picked = sameDong ?? pool(near, name, MIN_DISTRICT);
  if (!picked) return { jeonse: null, reason: REASONS.few };
  const middle = median(picked.map((row) => row.deposit));
  return {
    jeonse: {
      median: Math.round(middle),
      diffRate: Math.round((1 - deposit / middle) * 1000) / 1000,
      scope: useDong ? 'dong' : 'district',
      scopeLabel: useDong ? dong : district,
      samples: picked.length,
      complexes: complexNames(picked),
      period: monthsPeriod(months),
      maxAge: MAX_BUILDING_AGE,
    },
    reason: null,
  };
}

// 비교 대상: 보증금만 내는(전세형) 공고에서 자치구·면적·보증금을 알고 월세가 없는 주택형
const isTarget = (notice, complex, unit) => /전세/.test(notice.type ?? '') && Boolean(complex.district)
  && unit.area > 0 && unit.deposit > 0 && !(unit.rent > 0);

/**
 * 공고들에 주변 전세 비교를 붙인다. 원래 객체는 바꾸지 않는다. 절대 throw하지 않는다(실패는 이유로 남긴다).
 * 반환 { notices, stats: { complexes, compared, calls, seconds, skipped, errors }, tagNames }
 */
export async function attachJeonse(notices, {
  fetch, key, today, sleep, now, budgetMs,
}) {
  const months = completeMonths(today, MONTHS);
  const client = key ? createRentClient({
    fetch, key, sleep, now, budgetMs,
  }) : null;
  let complexCount = 0;
  let compared = 0;

  const codeOf = (notice, complex) => resolveAddress(`${notice.region === '하남' ? '경기' : notice.region} ${complex.district}`).code;
  if (client) {
    const codes = notices.flatMap((notice) => notice.complexes.flatMap((complex) => (
      complex.units.some((unit) => isTarget(notice, complex, unit)) ? [codeOf(notice, complex)] : [])));
    await client.prefetch([...new Set(codes.filter(Boolean))], months);
  }

  async function compareUnit(notice, complex, unit) {
    if (!client) return { jeonse: null, reason: REASONS.noKey };
    const code = codeOf(notice, complex);
    if (!code) return { jeonse: null, reason: REASONS.unmapped };
    const rows = await client.getTrades(code, months);
    if (!rows) return { jeonse: null, reason: REASONS.failed };
    return compareJeonse({
      rows, area: unit.area, deposit: unit.deposit, name: complex.name, dong: complex.dong, district: complex.district, months,
    });
  }

  const result = [];
  for (const notice of notices) {
    const complexes = [];
    for (const complex of notice.complexes) {
      const units = [];
      let targets = 0;
      let hits = 0;
      for (const unit of complex.units) {
        if (!isTarget(notice, complex, unit)) {
          units.push(unit);
          continue;
        }
        targets += 1;
        const { jeonse, reason } = await compareUnit(notice, complex, unit);
        if (jeonse) hits += 1;
        units.push({ ...unit, jeonse, jeonseReason: reason });
      }
      if (targets) complexCount += 1;
      if (hits) compared += 1;
      complexes.push({ ...complex, units });
    }
    result.push({ ...notice, complexes });
  }
  const { calls, seconds, errors } = client ? client.stats() : { calls: 0, seconds: 0, errors: [] };
  return {
    notices: result,
    stats: {
      complexes: complexCount, compared, calls, seconds, skipped: client || complexCount === 0 ? null : 'no_key', errors,
    },
    tagNames: calls > 0 ? client.tagNames() : null,
  };
}
