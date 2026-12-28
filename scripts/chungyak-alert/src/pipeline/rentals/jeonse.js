import { resolveAddress } from '../../sgg-codes.js';
import { collectTagNames, formatTagNames } from '../../sources/molit.js';
import {
  AppError, completeMonths, defaultSleep, fetchWithRetry, median, parseNumber, safeError,
} from '../../util.js';
import { monthsPeriod } from '../block-performance.js';

// 공고 보증금과 주변 아파트 전세 실거래(국토부 전월세, data.go.kr 15126474)의 비교.
// 최근 완결 6개월, 월세 없는 거래, 전용면적 ±10%, 갱신 계약 제외. 같은 법정동 5건 이상이면 동, 아니면 구 전체 10건 이상의 중간값을 쓴다.
// 공고 단지 자신의 거래도 빼지 않는다(비교 단지 이름에 그대로 보인다). 층·연식·신축 여부는 맞추지 않은 단순 중간값이다.

export const RENT_URL = 'https://apis.data.go.kr/1613000/RTMSDataSvcAptRent/getRTMSDataSvcAptRent';
export const MONTHS = 6;
export const AREA_TOLERANCE = 0.1;
export const MIN_DONG_TRADES = 5;
export const MIN_DISTRICT_TRADES = 10;
export const MAX_COMPLEX_NAMES = 5;
export const BUDGET_MS = 90 * 1000;
export const MAX_NETWORK_FAILURES = 2;
const NUM_OF_ROWS = 1000;
const MAX_PAGES = 20;

export const REASONS = {
  noKey: '실거래 조회 키가 없어 비교하지 않았습니다',
  unmapped: '단지의 자치구를 찾지 못해 비교하지 않았습니다',
  failed: '전월세 실거래를 조회하지 못해 비교하지 않았습니다',
  few: (dong, district) => `비교할 전세 거래가 부족합니다(${dong === null ? '' : `같은 동 ${dong}건, `}구 전체 ${district}건)`,
};

function readTag(xml, name) {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return match ? match[1].replace(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim() : '';
}

// 응답 태그는 실호출로 확인하지 못했다. 보증금이나 면적이 읽히는 행이 하나도 없으면 aptrent_parse로 올린다(태그 이름이 바뀐 경우).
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
  })).filter((row) => row.area > 0 && row.deposit !== null && row.monthlyRent !== null);
  return {
    resultCode: readTag(xml, 'resultCode'),
    reason: readTag(xml, 'returnReasonCode').replace(/\W/g, '').slice(0, 10),
    total: parseNumber(readTag(xml, 'totalCount')),
    received: items.length,
    rows,
  };
}

/**
 * 전월세 조회(구·달마다 한 번만). 시간 예산(90초)을 넘기거나 연결 실패가 두 번이면 그 뒤로는 부르지 않는다.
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

  async function fetchPage(lawdCode, dealYm, pageNo) {
    startedAt ??= now();
    if (now() - startedAt >= budgetMs) throw new AppError('aptrent_budget');
    calls += 1;
    const params = new URLSearchParams({
      serviceKey: key, LAWD_CD: lawdCode, DEAL_YMD: dealYm, numOfRows: String(NUM_OF_ROWS), pageNo: String(pageNo),
    });
    let body;
    try {
      const response = await fetchWithRetry(fetch, `${RENT_URL}?${params}`, {}, {
        kind: 'aptrent', retries: 1, timeoutMs: 10000, sleep,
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

  async function fetchMonth(lawdCode, dealYm) {
    const rows = [];
    let received = 0;
    for (let pageNo = 1; pageNo <= MAX_PAGES; pageNo += 1) {
      const page = await fetchPage(lawdCode, dealYm, pageNo);
      rows.push(...page.rows);
      received += page.received;
      if (page.received === 0 || received >= (page.total ?? 0)) return rows;
    }
    throw new AppError('aptrent_page_limit');
  }

  return {
    // 여러 달의 거래. 한 달이라도 못 받으면 null(일부 달만으로 중간값을 내지 않는다).
    async getTrades(lawdCode, months) {
      const all = [];
      for (const dealYm of months) {
        const cacheKey = `${lawdCode}-${dealYm}`;
        if (!cache.has(cacheKey)) {
          if (stopped) return null;
          try {
            cache.set(cacheKey, await fetchMonth(lawdCode, dealYm));
          } catch (error) {
            const kind = safeError(error);
            errors.add(kind);
            cache.set(cacheKey, null);
            if (kind === 'aptrent_network' || kind === 'aptrent_timeout') networkFailures += 1;
            if (networkFailures >= MAX_NETWORK_FAILURES || ['aptrent_budget', 'aptrent_not_approved', 'aptrent_parse'].includes(kind)) stopped = true;
          }
        }
        const rows = cache.get(cacheKey);
        if (!rows) return null;
        all.push(...rows);
      }
      return all;
    },
    stats: () => ({ calls, errors: [...errors] }),
    tagNames: () => formatTagNames(tagNames),
  };
}

const squash = (value) => String(value ?? '').replace(/\s+/g, '');

// 비교할 전세 거래: 월세 0, 보증금 있음, 갱신 아님(비어 있으면 남긴다), 전용면적 ±10%
export function jeonseTrades(rows, area) {
  return rows.filter((row) => row.monthlyRent === 0 && row.deposit > 0 && row.contractType !== '갱신'
    && Math.abs(row.area - area) <= area * AREA_TOLERANCE + 1e-9);
}

// 비교 단지 이름: 거래가 많은 순서로 5곳까지
function complexNames(rows) {
  const counts = new Map();
  for (const row of rows) if (row.aptName) counts.set(row.aptName, (counts.get(row.aptName) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ko')).slice(0, MAX_COMPLEX_NAMES).map(([name]) => name);
}

/**
 * 주택형 하나의 비교. 반환 { jeonse, reason }.
 * diffRate = 1 - 공고 보증금 / 중간값(양수면 공고 보증금이 낮다). 값은 만원.
 */
export function compareJeonse({
  rows, area, deposit, dong, district, months,
}) {
  const near = jeonseTrades(rows, area);
  const sameDong = dong ? near.filter((row) => squash(row.umd) === squash(dong)) : null;
  const useDong = sameDong !== null && sameDong.length >= MIN_DONG_TRADES;
  if (!useDong && near.length < MIN_DISTRICT_TRADES) {
    return { jeonse: null, reason: REASONS.few(sameDong?.length ?? null, near.length) };
  }
  const picked = useDong ? sameDong : near;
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
    },
    reason: null,
  };
}

// 비교 대상: 보증금만 내는(전세형) 공고에서 자치구·면적·보증금을 알고 월세가 없는 주택형
const isTarget = (notice, complex, unit) => /전세/.test(notice.type ?? '') && Boolean(complex.district)
  && unit.area > 0 && unit.deposit > 0 && !(unit.rent > 0);

/**
 * 공고들에 주변 전세 비교를 붙인다. 원래 객체는 바꾸지 않는다. 절대 throw하지 않는다(실패는 이유로 남긴다).
 * 반환 { notices, stats: { complexes, compared, calls, skipped, errors }, tagNames }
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

  async function compareUnit(notice, complex, unit) {
    if (!client) return { jeonse: null, reason: REASONS.noKey };
    const { code } = resolveAddress(`${notice.region === '하남' ? '경기' : notice.region} ${complex.district}`);
    if (!code) return { jeonse: null, reason: REASONS.unmapped };
    const rows = await client.getTrades(code, months);
    if (!rows) return { jeonse: null, reason: REASONS.failed };
    return compareJeonse({
      rows, area: unit.area, deposit: unit.deposit, dong: complex.dong, district: complex.district, months,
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
  const { calls, errors } = client ? client.stats() : { calls: 0, errors: [] };
  return {
    notices: result,
    stats: {
      complexes: complexCount, compared, calls, skipped: client || complexCount === 0 ? null : 'no_key', errors,
    },
    tagNames: calls > 0 ? client.tagNames() : null,
  };
}
