import { resolveAddress } from '../../sgg-codes.js';
import { collectTagNames, formatTagNames } from '../../sources/molit.js';
import {
  AppError, addDays, completeMonths, defaultSleep, fetchWithRetry, median, normalizeDate, parseNumber, safeError,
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
// 비교 규칙(기간·면적·준공·건수 기준, 중간값 계산)과 남기는 값의 판. 바꾸면 올린다: 다른 판으로 계산한 이전 비교는 이어 쓰지 않는다
// 2: 단지별 거래(byComplex)와 사분위(p25, p75)를 함께 남긴다
export const RULE_VERSION = 2;
export const MAX_DETAIL_COMPLEXES = 12;
// 못 받은 구를 한 번 더 받으려면 전체 예산이 이만큼 남아 있어야 한다
export const RETRY_LEFT_MS = 15 * 1000;
// 서비스가 멈춘 것 같으면 이만큼 남았을 때만, 조금 쉬었다가 한 번 확인한다. 확인(10초)이 끝나도 다시 받을 시간이 남게 쉰다
export const PROBE_LEFT_MS = 30 * 1000;
export const PROBE_WAIT_MS = 10 * 1000;
// 이번에 조회하지 못한 구는 이전 배포의 비교를 이만큼까지 이어 쓴다(처음 계산한 날부터)
export const MAX_CARRY_DAYS = 31;
export const CONCURRENCY = 3;
// 마지막 성공(없으면 시작) 뒤로 실패만 이만큼(재시도 포함) 두 구 이상에서 이어졌고 10초가 넘었으면 서비스가 멈춘 것으로 본다.
// 바로 끊기는 실패는 시간을 쓰지 않으므로, 잠깐 끊긴 것 때문에 나머지 구를 포기하지 않는다
export const DOWN_FAILURES = 6;
export const DOWN_MS = 10000;
const RETRIES = 1;
const BACKOFF_MS = 500;
const TIMEOUT_MS = 10000;
// 남은 시간이 이보다 짧으면 부르지 않는다
const MIN_TIMEOUT_MS = 1000;
// 잠깐의 연결 문제로 볼 수 있는 실패
const TRANSIENT = /^aptrent_(?:network|timeout|http_(?:429|5\d\d))$/;
const NUM_OF_ROWS = 1000;
const MAX_PAGES = 20;

export const REASONS = {
  noKey: '실거래 조회 키가 없어 비교하지 않았습니다',
  unmapped: '단지의 자치구를 찾지 못해 비교하지 않았습니다',
  failed: '전월세 실거래를 조회하지 못해 비교하지 않았습니다',
  few: '비슷한 신축 전세 거래가 부족해 비교하지 않았습니다',
  official: '계산한 주변 전세 중간값이 공식 발표와 맞지 않아 싣지 않았습니다',
  unconfirmed: '계산한 주변 전세를 확인할 공식 발표가 없어 아직 비교하지 않습니다',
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
 * 전월세 조회(구·달마다 한 번만). 구는 차례로, 한 구의 달은 3개까지 함께 받는다. 시간 예산(90초)을 넘기지 않는다.
 * 남은 예산은 남은 구끼리 고르게 나눠, 앞의 구가 느려도 마지막 구까지 차례가 온다(prefetch).
 * 응답 본문이 멈추거나 끊겨도 요청 실패와 똑같이 한 번 다시 받는다. 한 달을 못 받으면 그 구만 비우고,
 * 성공 없이 실패만 이어지면(서비스가 멈춤) 그 뒤로는 부르지 않는다(30초 이상 남으면 쉬었다가 한 번만 확인한다). 모두 돌고 시간이 남으면 못 받은 구를 한 번 더 받는다. calls는 다시 받은 것까지 센 실제 요청 수다.
 * 활용신청 전(401·403, 게이트웨이 20·30)이나 응답 형식이 다르면 바로 멈춘다. 오류는 종류만 남긴다.
 */
export function createRentClient({
  fetch, key, sleep = defaultSleep, now = Date.now, budgetMs = BUDGET_MS,
}) {
  const cache = new Map();
  const errors = new Map(); // 구 코드 → 오류 종류. 다시 받아 채운 구의 오류는 지운다
  const tagNames = new Set();
  let calls = 0;
  let failures = 0;
  let answeredAt = null;
  const failedCodes = new Set();
  let down = false; // 서비스가 멈춘 것으로 봄. 확인 요청이 답을 받으면 풀린다
  let stopped = false; // 시간이 끝났거나 다시 불러도 같을 오류
  let retries = RETRIES;
  let startedAt = null;

  const timeLeft = () => {
    startedAt ??= now();
    return startedAt + budgetMs - now();
  };

  // 성공 없이 두 구 이상에서 실패만 이어지고 있는지
  const failing = () => failures >= DOWN_FAILURES && failedCodes.size > 1;

  // 요청 하나를 본문까지 받는다(실패하면 한 번 더)
  async function request(url, lawdCode, deadline) {
    let failed = null;
    for (let attempt = 0; ; attempt += 1) {
      const left = Math.min(timeLeft(), deadline - now());
      if (left < MIN_TIMEOUT_MS) throw new AppError(failed ?? 'aptrent_budget');
      const timeoutMs = Math.floor(Math.min(TIMEOUT_MS, left));
      let retryAfter = 0;
      calls += 1;
      try {
        const response = await fetchWithRetry(async (...args) => {
          const answer = await fetch(...args);
          retryAfter = Number(answer.headers?.get?.('retry-after')) || 0;
          if (!answer.ok) return answer;
          const body = await answer.text();
          return { ok: true, status: answer.status, text: async () => body };
        }, url, {}, {
          kind: 'aptrent', retries: 0, timeoutMs, sleep,
        });
        failures = 0;
        answeredAt = now();
        failedCodes.clear();
        return await response.text();
      } catch (error) {
        const kind = safeError(error);
        if (['aptrent_http_401', 'aptrent_http_403'].includes(kind)) throw new AppError('aptrent_not_approved');
        if (!TRANSIENT.test(kind)) throw error;
        // 남은 시간에 맞춰 줄인 제한에 걸린 첫 시도는 서비스 탓인지 알 수 없다
        if (kind === 'aptrent_timeout' && attempt === 0 && timeoutMs < TIMEOUT_MS) throw new AppError('aptrent_budget');
        failed = kind;
        failures += 1;
        failedCodes.add(lawdCode);
        if (failing() && now() - (answeredAt ?? startedAt) >= DOWN_MS) down = true;
        if (down || attempt >= retries) throw error;
      }
      await sleep(Math.max(BACKOFF_MS * 2 ** attempt, Math.min(retryAfter * 1000, TIMEOUT_MS)));
    }
  }

  async function fetchPage(lawdCode, dealYm, pageNo, deadline) {
    const params = new URLSearchParams({
      serviceKey: key, LAWD_CD: lawdCode, DEAL_YMD: dealYm, numOfRows: String(NUM_OF_ROWS), pageNo: String(pageNo),
    });
    const body = await request(`${RENT_URL}?${params}`, lawdCode, deadline);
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

  // 여러 달의 거래. 한 달이라도 못 받으면 null(일부 달만으로 중간값을 내지 않는다). 못 받은 달이 나오면 그 구의 나머지 달은 부르지 않는다
  async function getTrades(lawdCode, months, deadline = Infinity) {
    const keyOf = (dealYm) => `${lawdCode}-${dealYm}`;
    const failed = () => months.some((dealYm) => cache.get(keyOf(dealYm)) === null);
    const queue = months.filter((dealYm) => !cache.has(keyOf(dealYm)));
    const worker = async () => {
      while (queue.length > 0 && !stopped && !down && !failed()) {
        const dealYm = queue.shift();
        try {
          cache.set(keyOf(dealYm), await fetchMonth(lawdCode, dealYm, deadline));
        } catch (error) {
          const kind = safeError(error);
          errors.set(lawdCode, (errors.get(lawdCode) ?? new Set()).add(kind));
          cache.set(keyOf(dealYm), null);
          // 이 구의 몫만 다 썼으면 다음 구는 계속한다
          if (['aptrent_not_approved', 'aptrent_parse'].includes(kind) || timeLeft() <= 0) stopped = true;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
    const rows = months.map((dealYm) => cache.get(keyOf(dealYm)));
    if (!rows.every(Boolean)) return null;
    errors.delete(lawdCode);
    return rows.flat();
  }

  const cacheKey = (lawdCode, dealYm) => `${lawdCode}-${dealYm}`;

  // 조금 쉬었다가 못 받은 달 하나를 한 번만 불러 본다. 반환: 답을 받았는지
  async function probe(lawdCodes, months) {
    if (timeLeft() < PROBE_LEFT_MS) return false;
    await sleep(Math.min(PROBE_WAIT_MS, timeLeft() - TIMEOUT_MS - RETRY_LEFT_MS));
    const [lawdCode] = lawdCodes;
    const dealYm = months.find((month) => !cache.get(cacheKey(lawdCode, month)));
    const before = answeredAt;
    retries = 0;
    try {
      cache.set(cacheKey(lawdCode, dealYm), await fetchMonth(lawdCode, dealYm, Infinity));
    } catch (error) {
      errors.set(lawdCode, (errors.get(lawdCode) ?? new Set()).add(safeError(error)));
    }
    retries = RETRIES;
    if (answeredAt === before) return false;
    down = false;
    return true;
  }

  // 못 받은 구를 남은 시간으로 한 번만 더 받는다(받아 둔 달은 다시 받지 않는다). 다시 받아도 같을 오류면 하지 않는다
  async function retryFailed(lawdCodes, months) {
    const missing = () => lawdCodes.filter((code) => months.some((dealYm) => !cache.get(cacheKey(code, dealYm)))
      && [...(errors.get(code) ?? [])].every((kind) => TRANSIENT.test(kind) || kind === 'aptrent_budget'));
    let again = missing();
    if (stopped || again.length === 0) return;
    // 아직 한 번도 답을 못 받았거나 실패만 이어지는 중이면 먼저 확인한다
    if (down || failing() || answeredAt === null) {
      if (!await probe(again, months)) return;
      again = missing();
    }
    for (const [i, lawdCode] of again.entries()) {
      if (stopped || down || failing() || timeLeft() < RETRY_LEFT_MS) return;
      for (const dealYm of months) if (cache.get(cacheKey(lawdCode, dealYm)) === null) cache.delete(cacheKey(lawdCode, dealYm));
      await getTrades(lawdCode, months, now() + timeLeft() / (again.length - i));
    }
  }

  return {
    getTrades,
    async prefetch(lawdCodes, months) {
      for (const [i, lawdCode] of lawdCodes.entries()) {
        const share = timeLeft() / (lawdCodes.length - i);
        await getTrades(lawdCode, months, now() + share);
      }
      await retryFailed(lawdCodes, months);
      // 이 뒤로는 받아 둔 것만 쓴다
      stopped = true;
    },
    stats: () => ({ calls, seconds: startedAt === null ? 0 : Math.round((now() - startedAt) / 1000), errors: [...new Set([...errors.values()].flatMap((kinds) => [...kinds]))] }),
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

// 사분위(사이 값은 비례로)
function quantile(values, share) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * share;
  const low = Math.floor(at);
  return sorted[low] + ((sorted[low + 1] ?? sorted[low]) - sorted[low]) * (at - low);
}

// 원인을 찾기 위한 단지별 거래 { name, dong, buildYear, trades, median }: 거래가 많은 순서로 12곳까지. 신고된 이름 그대로 나눈다
function complexDetail(rows) {
  const groups = new Map();
  for (const row of rows) {
    const id = JSON.stringify([row.aptName, row.umd, row.buildYear]);
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  return [...groups.values()].map((group) => ({
    name: group[0].aptName, dong: group[0].umd, buildYear: group[0].buildYear, trades: group.length, median: Math.round(median(group.map((row) => row.deposit))),
  })).sort((a, b) => b.trades - a.trades || a.name.localeCompare(b.name, 'ko')).slice(0, MAX_DETAIL_COMPLEXES);
}

const diffRateOf = (deposit, middle) => Math.round((1 - deposit / middle) * 1000) / 1000;

/**
 * 주택형 하나의 비교. name은 공고 단지 이름. 준공연도의 기준은 가장 최근 달의 연도다. 반환 { jeonse, reason }.
 * diffRate = 1 - 공고 보증금 / 중간값(양수면 공고 보증금이 낮다). 값은 만원.
 */
export function compareJeonse({
  rows, area, deposit, name = null, dong, district, months, today = null,
}) {
  const builtFrom = Number([...months].sort().at(-1).slice(0, 4)) - MAX_BUILDING_AGE;
  const near = jeonseTrades(rows, area).filter((row) => row.buildYear >= builtFrom);
  const sameDong = dong ? pool(near.filter((row) => squash(row.umd) === squash(dong)), name, MIN_DONG) : null;
  const useDong = sameDong !== null;
  const picked = sameDong ?? pool(near, name, MIN_DISTRICT);
  if (!picked) return { jeonse: null, reason: REASONS.few };
  const deposits = picked.map((row) => row.deposit);
  const middle = median(deposits);
  return {
    jeonse: {
      median: Math.round(middle),
      p25: Math.round(quantile(deposits, 0.25)),
      p75: Math.round(quantile(deposits, 0.75)),
      diffRate: diffRateOf(deposit, middle),
      scope: useDong ? 'dong' : 'district',
      scopeLabel: useDong ? dong : district,
      samples: picked.length,
      complexes: complexNames(picked),
      byComplex: complexDetail(picked),
      period: monthsPeriod(months),
      maxAge: MAX_BUILDING_AGE,
      rule: RULE_VERSION,
      asOf: today,
    },
    reason: null,
  };
}

// 비교 대상: 보증금만 내는(전세형) 공고에서 자치구·면적·보증금을 알고 월세가 없는 주택형
const isTarget = (notice, complex, unit) => /전세/.test(notice.type ?? '') && Boolean(complex.district)
  && unit.area > 0 && unit.deposit > 0 && !(unit.rent > 0);

// 공식 발표(보증금은 주변 전세의 share 이하)와 맞는지. 발표대로면 주변 전세는 보증금 / share 이상이다. 발표가 없으면 null
export function agreesWithCap(cap, deposit, middle) {
  return cap ? middle * cap.share >= deposit - 1e-6 : null;
}

/**
 * 계산한 비교를 화면에 실을지 정하는 한 곳. 화면은 jeonse만 보여 주고, 싣지 않는 계산은 jeonseHeld에 check와 함께 남긴다.
 * 공식 발표(depositCap)가 있고 그와 맞을 때만 싣는다. 발표가 없으면 확인하지 못한 값(unconfirmed), 어긋나면 contradict.
 * 기준을 풀려면 여기만 고친다.
 */
export function placeJeonse(unit, cap, found) {
  const { jeonseHeld, ...rest } = unit;
  const agrees = agreesWithCap(cap, unit.deposit, found.median);
  if (agrees) return { ...rest, jeonse: found, jeonseReason: null };
  const check = agrees === null ? 'unconfirmed' : 'contradict';
  return {
    ...rest, jeonse: null, jeonseReason: agrees === null ? REASONS.unconfirmed : REASONS.official, jeonseHeld: { ...found, check },
  };
}

const listOf = (value) => (Array.isArray(value) ? value : []);

// 이전 배포의 비교를 이어 쓸 수 있으면 그 값(계산한 날 asOf는 그대로), 아니면 null. 규칙이 같고 계산한 지 31일 안일 때만
function carriedJeonse(old, today, deposit) {
  const asOf = typeof old?.asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(old.asOf) ? normalizeDate(old.asOf) : null;
  if (!asOf || old.rule !== RULE_VERSION || asOf > today || asOf < addDays(today, -MAX_CARRY_DAYS)) return null;
  if (!(old.median > 0) || !(deposit > 0) || ![old.median, old.p25, old.p75].every(Number.isFinite) || !Number.isInteger(old.samples)
    || !['dong', 'district'].includes(old.scope) || typeof old.scopeLabel !== 'string' || !/^\d{4}-\d{2}~\d{4}-\d{2}$/.test(old.period)) return null;
  return {
    median: old.median,
    p25: old.p25,
    p75: old.p75,
    diffRate: diffRateOf(deposit, old.median), // 저장된 비율은 믿지 않는다
    scope: old.scope,
    scopeLabel: old.scopeLabel,
    samples: old.samples,
    complexes: listOf(old.complexes).filter((name) => typeof name === 'string').slice(0, MAX_COMPLEX_NAMES),
    byComplex: listOf(old.byComplex).filter((row) => typeof row?.name === 'string' && typeof row.dong === 'string' && [row.buildYear, row.trades, row.median].every(Number.isFinite))
      .slice(0, MAX_DETAIL_COMPLEXES).map(({
        name, dong, buildYear, trades, median: middle,
      }) => ({
        name, dong, buildYear, trades, median: middle,
      })),
    period: old.period,
    maxAge: MAX_BUILDING_AGE,
    rule: RULE_VERSION,
    asOf,
    carried: true,
  };
}

// 같은 공고·단지·면적·보증금
const unitKey = (notice, complex, unit) => JSON.stringify([notice.id, complex.name, complex.district ?? null, complex.dong ?? null, unit.area, unit.deposit]);

function previousJeonse(previous, today) {
  const found = new Map();
  for (const notice of listOf(previous)) {
    for (const complex of listOf(notice?.complexes)) {
      for (const unit of listOf(complex?.units)) {
        const jeonse = carriedJeonse(unit?.jeonse ?? unit?.jeonseHeld, today, unit?.deposit);
        if (jeonse) found.set(unitKey(notice, complex, unit), jeonse);
      }
    }
  }
  return found;
}

/**
 * 이전 배포의 공고를 통째로 남길 때(임대 자료를 만들지 못한 빌드) 비교도 같은 기준으로 거른다. 실패한 빌드가 31일을 늘리지 않게 한다.
 * 반환 { notices, carried(비교를 이어 쓴 단지 수) }
 */
export function keepJeonse(notices, today) {
  let carried = 0;
  const kept = notices.map((notice) => (Array.isArray(notice.complexes) ? {
    ...notice,
    complexes: notice.complexes.map((complex) => {
      if (!Array.isArray(complex?.units)) return complex;
      const units = complex.units.map((unit) => {
        if (!unit?.jeonse && !unit?.jeonseHeld) return unit;
        const found = carriedJeonse(unit.jeonse ?? unit.jeonseHeld, today, unit.deposit);
        if (found) return placeJeonse(unit, notice.depositCap, found);
        const { jeonseHeld, ...rest } = unit;
        return { ...rest, jeonse: null, jeonseReason: REASONS.failed };
      });
      if (units.some((unit) => unit?.jeonse || unit?.jeonseHeld)) carried += 1;
      return { ...complex, units };
    }),
  } : notice));
  return { notices: kept, carried };
}

/**
 * 공고들에 주변 전세 비교를 붙인다. 원래 객체는 바꾸지 않는다. 절대 throw하지 않는다(실패는 이유로 남긴다).
 * previous: 이전 배포의 공고들. 이번에 조회하지 못한 주택형만 그때의 비교를 이어 쓴다(carried, asOf). 거래가 부족하면 이어 쓰지 않는다.
 * 공식 발표로 확인한 비교만 jeonse에, 나머지 계산은 jeonseHeld에 싣는다(placeJeonse).
 * 반환 { notices, stats: { complexes, compared, carried, official: { agree, contradict }(주택형 수), calls, seconds, skipped, errors }, tagNames }. compared는 이번에 계산한 단지만 센다
 */
export async function attachJeonse(notices, {
  fetch, key, today, sleep, now, budgetMs, previous = [],
}) {
  const before = previousJeonse(previous, today);
  const months = completeMonths(today, MONTHS);
  const client = key ? createRentClient({
    fetch, key, sleep, now, budgetMs,
  }) : null;
  let complexCount = 0;
  let compared = 0;
  let carried = 0;
  const official = { agree: 0, contradict: 0 };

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
      rows, area: unit.area, deposit: unit.deposit, name: complex.name, dong: complex.dong, district: complex.district, months, today,
    });
  }

  const result = [];
  for (const notice of notices) {
    const complexes = [];
    for (const complex of notice.complexes) {
      const units = [];
      let targets = 0;
      let hits = 0;
      let kept = 0;
      for (const unit of complex.units) {
        if (!isTarget(notice, complex, unit)) {
          units.push(unit);
          continue;
        }
        targets += 1;
        const { jeonse, reason } = await compareUnit(notice, complex, unit);
        const old = [REASONS.failed, REASONS.noKey].includes(reason) ? before.get(unitKey(notice, complex, unit)) : null;
        if (jeonse) hits += 1;
        if (old) kept += 1;
        const found = jeonse ?? old ?? null;
        if (!found) {
          units.push({ ...unit, jeonse: null, jeonseReason: reason });
          continue;
        }
        const placed = placeJeonse(unit, notice.depositCap, found);
        if (placed.jeonse) official.agree += 1;
        else if (placed.jeonseHeld.check === 'contradict') official.contradict += 1;
        units.push(placed);
      }
      if (targets) complexCount += 1;
      if (hits) compared += 1;
      if (kept) carried += 1;
      complexes.push({ ...complex, units });
    }
    result.push({ ...notice, complexes });
  }
  const { calls, seconds, errors } = client ? client.stats() : { calls: 0, seconds: 0, errors: [] };
  return {
    notices: result,
    stats: {
      complexes: complexCount, compared, carried, official, calls, seconds, skipped: client || complexCount === 0 ? null : 'no_key', errors,
    },
    tagNames: calls > 0 ? client.tagNames() : null,
  };
}
