import { AppError, addDays, safeError, safeHttpUrl, weekRange } from '../util.js';
import {
  REASONS, allTradeNeeds, apiCompetition, blockPerformance, competitionMismatches, loadConfig, pickRepresentative, priceRows,
} from './block-performance.js';
import { createCompetitionClient } from './applyhome-competition.js';
import { NOTICE_PRE_SUBSCRIPTION, isRentalNotice } from './expected-window.js';
import { noticeBlock } from './feed.js';
import { REASONS as RENT_REASONS } from './rentals/jeonse.js';
import { createModelLookup } from '../sources/applyhome.js';
import { createMolitClient, createPresaleClient } from '../sources/molit.js';

// 새 홈의 '얼마나 싼가'(home.price)와 '얼마나 몰렸나'(home.rates).
// - 분양: 달력 기간 안에 접수하는 공고의 대표 주택형 최고 분양가와 주변 시세 추정(block-performance.js와 같은 계산). 신뢰도 중 이상만.
// - 임대: 임대 메뉴가 이미 계산한 전세 비교 중 화면에 싣기로 한 것(jeonse)만. 없고 기관 발표가 있으면 발표를 그대로 적는다.
// - 경쟁률: 청약홈 1순위 집계만. 보도된 수치, 1·2순위를 더한 값은 쓰지 않는다.
// 비교할 근거가 없는 공고는 이름과 까닭(priceLeft), 수(priceSkipped)만 남긴다. 어떤 실패도 지도 빌드를 멈추지 않는다.

export const CALENDAR_WEEKS = 5;
export const PRICE_MAX_NOTICES = 6; // 국토부 조회를 새로 할 수 있는 분양 공고 수
export const PRICE_BUDGET_MS = 60 * 1000;
// 그중 이미 저장된 달을 다시 받는 데 쓸 수 있는 시간(docs/DB.md). 나머지는 주택형과 저장된 값이 없는 달의 몫
export const REFRESH_BUDGET_MS = PRICE_BUDGET_MS / 2;
export const RATES_DAYS = 92; // 최근 약 3개월에 공고한 단지
export const RATES_MAX = 30;
export const RATES_CHECK_MAX = 45;
export const RATES_BUDGET_MS = 45 * 1000;
export const MAIN_AREA = 84;
// 집 한 채짜리 사회주택 공고는 홈 달력에 없으므로 여기서도 세지 않는다
const SINGLE_HOUSE = '사회주택';
const EVERYONE = ['신혼부부', '청년', '일반'];

// 홈 달력이 보여 주는 기간: 이번 주 월요일부터 5주
export function calendarRange(today) {
  const { monday } = weekRange(today);
  return { from: monday, to: addDays(monday, CALENDAR_WEEKS * 7 - 1) };
}

// 이 기간에 접수할 수 있는 공고인지(이미 마감한 것은 아니다)
const openIn = (start, end, { today, to }) => Boolean(start && end) && end >= today && start <= to;

/**
 * 같은 빌드에서 같은 주소를 두 번 받지 않게 응답 글을 기억하는 fetch. 분양 성과가 받은 시군구·달의 실거래와 경쟁률을 홈이 다시 쓴다.
 * 공공데이터 게이트웨이 오류 응답(returnReasonCode)은 기억하지 않는다(다시 받아야 하므로). network()는 실제로 나간 요청 수.
 */
export function memoFetch(fetch) {
  const bodies = new Map();
  let sent = 0;
  const memo = async (url, init) => {
    const key = String(url);
    if (bodies.has(key)) return new Response(bodies.get(key));
    sent += 1;
    const response = await fetch(url, init);
    if (!response?.ok || typeof response.text !== 'function') return response;
    const read = response.text.bind(response);
    response.text = async () => {
      const body = await read();
      if (!body.includes('returnReasonCode')) bodies.set(key, body);
      return body;
    };
    response.json = async () => JSON.parse(await response.text());
    return response;
  };
  memo.network = () => sent;
  return memo;
}

// 남은 시간 안에 끝나게 하는 fetch. 시간이 다 되면 진행 중인 요청도 시간 초과로 끊는다
export function deadlineFetch(fetch, budgetMs, now = Date.now) {
  const until = now() + budgetMs;
  const limited = async (url, init = {}) => {
    const left = Math.floor(until - now());
    if (left <= 0) throw new DOMException('budget', 'TimeoutError');
    const signals = [init.signal, AbortSignal.timeout(left)].filter(Boolean);
    return fetch(url, { ...init, signal: AbortSignal.any(signals) });
  };
  limited.left = () => until - now();
  return limited;
}

const unique = (values) => [...new Set(values)];
const tally = (kinds) => kinds.reduce((sum, kind) => ({ ...sum, [kind]: (sum[kind] ?? 0) + 1 }), {});

// 달력 기간 안에 접수하는 분양 공고(사업에 이어진 것). 같은 공고가 두 사업에 이어졌으면 한 번만. 마감이 빠른 순
export function saleNotices(projects, today) {
  const range = { today, ...calendarRange(today) };
  const seen = new Set();
  return projects.flatMap((project) => (project.notices ?? []).map((notice) => ({ project, notice })))
    .filter(({ notice }) => !isRentalNotice(notice) && notice.typeLabel !== NOTICE_PRE_SUBSCRIPTION
      && openIn((notice.stages ?? []).map((stage) => stage.start).sort()[0], notice.end, range))
    .filter(({ notice }) => (seen.has(notice.key) ? false : seen.add(notice.key)))
    .sort((a, b) => a.notice.end.localeCompare(b.notice.end) || a.notice.key.localeCompare(b.notice.key));
}

/**
 * 분양 비교를 싣지 않는 까닭(priceLeft의 reason, 로그의 종류). 실을 수 있으면 null.
 * failed: 청약홈 주택형을 조회하지 못해 분양가를 모른다. no_price: 조회했지만 분양가가 없다. restricted: 시세 차익을 나누는 유형이라 견주지 않는다.
 * wide_scope: 서울인데 같은 동 비교 단지가 없어 구 전체로 잰 값. 분양 성과가 신도시 블록에 구·시 전체 비교를 허용하는 것은
 * 새로 짓는 지구라 같은 동 거래가 없기 때문이고, 구 안에서도 동마다 값이 크게 다른 서울에는 맞지 않는다.
 */
export function saleHeld({ project }, performance) {
  if (!performance?.representative) return performance?.pricesReason === REASONS.modelsFailed ? 'failed' : 'no_price';
  const now = performance.market?.now;
  if (!now) return performance.marketReason === REASONS.unmapped ? 'unmapped' : 'restricted';
  if (!(now.estimate > 0)) return { [REASONS.lowConfidence]: 'low_confidence', [REASONS.tradesFailed]: 'trades_failed' }[now.reason] ?? 'no_estimate';
  if (project.region === '서울' && now.scope === '시군구') return 'wide_scope';
  return null;
}

// 오래된 저장 거래로 잰 값이면 그 표시를 그대로 옮긴다(docs/DB.md)
const staleOf = (now) => (now.staleTrades ? { staleTrades: now.staleTrades } : {});

// 분양 성과 하나 → 홈의 비교 한 줄. 대표 주택형의 최고 분양가와 오늘 기준 추정이 모두 있을 때만
export function saleEntry(item, performance) {
  if (saleHeld(item, performance)) return null;
  const { project, notice } = item;
  const rep = performance.representative;
  const market = performance.market.now;
  return {
    kind: '분양',
    noticeId: notice.key,
    projectId: project.id,
    name: notice.name,
    area: Math.round(rep.area),
    price: rep.topPrice,
    priceLabel: '분양가 최고',
    compare: market.estimate,
    diffRate: market.discountRate,
    official: null,
    basis: {
      scopeLabel: market.scopeLabel,
      complexes: market.scope === '같은 단지' ? 1 : market.comparableCount,
      names: market.comparables,
      samples: market.samples,
      period: market.period,
      confidence: market.confidence,
      ...staleOf(market),
    },
    audience: EVERYONE,
    url: safeHttpUrl(notice.url),
  };
}

const byMainArea = (a, b) => Math.abs(a.area - MAIN_AREA) - Math.abs(b.area - MAIN_AREA);

// 단지별 거래가 거래 전체를 덮을 때만 단지 수를 말한다(목록은 12곳까지라 더 많으면 모른다)
const complexCount = (jeonse) => {
  const rows = Array.isArray(jeonse.byComplex) ? jeonse.byComplex : [];
  return rows.length && rows.reduce((sum, row) => sum + row.trades, 0) === jeonse.samples ? rows.length : null;
};

/**
 * 임대 공고 → 단지마다 한 줄. 전세 비교를 실은 면적이 있으면 그중 84㎡에 가장 가까운 것,
 * 없으면 기관 발표(depositCap)와 보증금을 아는 면적(역시 84㎡에 가까운 것). 둘 다 아니면 줄이 없다.
 */
export function rentalEntries(notice) {
  return (notice.complexes ?? []).flatMap((complex) => {
    const units = (complex.units ?? []).filter((unit) => unit.area > 0 && unit.deposit > 0 && !(unit.rent > 0)).sort(byMainArea);
    const compared = units.find((unit) => unit.jeonse?.median > 0);
    const cap = notice.depositCap;
    const unit = compared ?? (cap ? units[0] : null);
    if (!unit) return [];
    const { jeonse } = unit;
    return [{
      kind: '임대',
      noticeId: notice.id,
      projectId: null,
      name: `${complex.name}, ${notice.name}`,
      area: unit.area,
      price: unit.deposit,
      priceLabel: '보증금',
      compare: compared ? jeonse.median : null,
      diffRate: compared ? jeonse.diffRate : null,
      official: compared ? null : { text: `주변 전세의 ${Math.round(cap.share * 100)}% 이하`, by: cap.by, url: safeHttpUrl(cap.source?.url) },
      basis: compared ? {
        scopeLabel: jeonse.scopeLabel, complexes: complexCount(jeonse), names: jeonse.complexes ?? [], samples: jeonse.samples, period: jeonse.period, confidence: null,
        ...(jeonse.carried ? { asOf: jeonse.asOf } : {}),
      } : null,
      audience: notice.audience ?? [],
      url: safeHttpUrl(notice.url),
    }];
  });
}

const RENT_LEFT = {
  [RENT_REASONS.noKey]: 'no_key',
  [RENT_REASONS.unmapped]: 'unmapped',
  [RENT_REASONS.failed]: 'trades_failed',
  [RENT_REASONS.few]: 'few',
  [RENT_REASONS.unconfirmed]: 'unconfirmed',
};

/**
 * 임대 공고에 비교 줄이 하나도 없는 까닭. no_price: 보증금을 모른다, monthly: 월세가 붙어 전세와 견줄 수 없다,
 * 나머지는 84㎡에 가장 가까운 면적의 까닭(jeonseReason).
 */
export function rentalLeft(notice) {
  const priced = (notice.complexes ?? []).flatMap((complex) => complex.units ?? []).filter((unit) => unit.deposit > 0);
  if (!priced.length) return 'no_price';
  const plain = priced.filter((unit) => !(unit.rent > 0));
  if (!plain.length) return 'monthly';
  const main = plain.filter((unit) => unit.area > 0).sort(byMainArea)[0];
  return RENT_LEFT[main?.jeonseReason] ?? 'other';
}

// 많이 싼 순서. 비교 값이 없고 발표만 있는 곳은 뒤
const byDiff = (a, b) => (b.diffRate ?? -Infinity) - (a.diffRate ?? -Infinity) || a.name.localeCompare(b.name, 'ko') || a.area - b.area;

/**
 * 분양 공고들의 시세 비교를 계산한다. 분양 성과와 같은 함수(blockPerformance)에 경쟁률 없이 넘긴다.
 * 공고일을 비워 넘기므로 공고일 기준 추정은 하지 않고(국토부 조회를 늘리지 않는다) 오늘 기준만 낸다.
 * store가 있으면 분양 성과가 쓴 저장소에서 실거래를 읽고, 새로 받은 달을 저장한다.
 */
async function salePrices(found, {
  fetch, key, today, sleep, config, fullByKey, errors, held, store,
}) {
  let presaleError = null;
  const molit = createMolitClient({ fetch, key, sleep });
  const presale = createPresaleClient({
    fetch,
    key,
    sleep,
    budgetMs: PRICE_BUDGET_MS,
    onSoft: (kind) => {
      presaleError = kind;
      errors.push(kind);
    },
  });
  const deps = {
    getModels: createModelLookup({ fetch, key, sleep }),
    molit: store ? store.wrapSale(molit) : molit,
    presale: store ? store.wrapPresale(presale, () => presaleError) : presale,
    competition: null,
    ...(store ? { watchStale: store.watchStale } : {}),
  };
  const targetOf = (item) => {
    const full = fullByKey.get(item.notice.key);
    if (!full) return null;
    const block = noticeBlock(item.notice, item.project);
    const row = (item.project.blocks ?? []).find((entry) => entry.block === block && !entry.rental);
    return {
      id: item.notice.key, district: item.project.district ?? null, block, rowType: row?.type ?? null, notice: { ...full, announceDate: null }, history: null,
    };
  };
  const targets = found.slice(0, PRICE_MAX_NOTICES).map((item) => ({ item, target: targetOf(item) })).filter(({ target }) => target);
  if (store) await store.refreshOldest(allTradeNeeds(targets.map(({ target }) => target), { config, today }), { budgetMs: REFRESH_BUDGET_MS });
  const entries = [];
  // 조회를 못 끝낸 공고(예외, 한도 초과)는 held에 없고, 부르는 쪽이 failed로 센다
  for (const { item, target } of targets) {
    try {
      const performance = await blockPerformance(target, {
        config, today, ...deps, errors,
      });
      // 저장된 값으로 버텼으면 그 까닭일 수 있는 API 실패를 남긴다
      if (performance.market?.now?.staleTrades) errors.push(...store.apiErrors());
      const entry = saleEntry(item, performance);
      if (entry) entries.push(entry);
      else held.set(item.notice.key, saleHeld(item, performance));
    } catch (error) {
      errors.push(safeError(error));
    }
  }
  return entries;
}

// 1순위 접수가 끝난 최근 APT 분양 공고: 서울이거나 추적 중인 공공주택지구에 이어진 것. 최신순
export function rateNotices(notices, projects, today) {
  const linked = new Map();
  for (const project of projects) for (const notice of project.notices ?? []) if (!linked.has(notice.key)) linked.set(notice.key, project);
  const from = addDays(today, -RATES_DAYS);
  return notices.filter((notice) => notice.kind === 'apt' && notice.houseSecd !== '09' && !isRentalNotice(notice) && notice.announceDate >= from)
    .map((notice) => ({ notice, project: linked.get(notice.key) ?? null }))
    .filter(({ notice, project }) => {
      const ends = (notice.stages ?? []).filter((stage) => stage.name.startsWith('1순위')).map((stage) => stage.end ?? stage.start).sort();
      return ends.length > 0 && ends.at(-1) < today && (notice.region === '서울' || project?.kind === '공공주택지구');
    })
    .sort((a, b) => b.notice.announceDate.localeCompare(a.notice.announceDate) || a.notice.key.localeCompare(b.notice.key));
}

const guOf = (address) => /(?:^|\s)([가-힣]+구)(?=\s)/.exec(String(address ?? ''))?.[1] ?? null;

// 블록별 현황에 이미 계산해 둔 오늘 기준 시세(지구 블록만). 없으면 null
function knownMarket(project, key) {
  const row = (project?.blocks ?? []).find((entry) => entry.performance?.noticeKey === key);
  const now = row?.performance?.market?.now;
  if (!(now?.estimate > 0)) return null;
  return {
    estimate: now.estimate, discountRate: now.discountRate, confidence: now.confidence, scopeLabel: now.scopeLabel, period: now.period, ...staleOf(now),
  };
}

export function rateEntry({ notice, project }, competition, models) {
  const rep = pickRepresentative(priceRows(models));
  const block = project ? noticeBlock(notice, project) : null;
  const town = project?.kind === '공공주택지구';
  return {
    noticeId: notice.key,
    name: town && block ? `${project.name} ${block}` : notice.name,
    district: town ? project.district : guOf(notice.address) ?? project?.district ?? null,
    announceDate: notice.announceDate,
    rate: competition.rate,
    applicants: competition.applicants,
    households: competition.households,
    shortfall: competition.shortfall,
    projectId: project?.id ?? null,
    url: safeHttpUrl(notice.url),
    area: rep ? Math.round(rep.area) : null,
    price: rep ? rep.topPrice : null,
    market: town ? knownMarket(project, notice.key) : null,
  };
}

async function recentRates(found, {
  fetch, key, sleep, errors, held,
}) {
  const client = createCompetitionClient({ fetch, key, sleep });
  const getModels = createModelLookup({ fetch, key, sleep });
  const entries = [];
  for (const item of found.slice(0, RATES_CHECK_MAX)) {
    const got = await client.get(item.notice);
    if (got.error) errors.push(got.error);
    if (client.stopped()) break;
    // 일부 주택형을 못 읽었으면(rate null) 단지 경쟁률을 내지 않는다
    if (typeof got.result?.rate !== 'number') {
      held.push(got.result ? 'partial' : got.rows > 0 ? 'unreadable' : 'missing');
      continue;
    }
    let models = null;
    try {
      models = await getModels(item.notice);
    } catch (error) {
      errors.push(safeError(error));
    }
    // 공급세대수를 주택형 정보와 맞춰 보지 못했으면 싣지 않는다
    if (!models || competitionMismatches(got.result, models).length) {
      held.push(models ? 'mismatch' : 'no_models');
      continue;
    }
    entries.push(rateEntry(item, apiCompetition(got.result), models));
  }
  return entries.sort((a, b) => b.rate - a.rate || a.name.localeCompare(b.name, 'ko')).slice(0, RATES_MAX);
}

/**
 * 반환 { price, priceSkipped, priceLeft, rates, stats }. priceLeft는 비교를 못 실은 공고(분양 먼저, 접수 마감이 빠른 순)이고 priceSkipped는 그 수다. fetch는 분양 성과와 함께 쓰는 memoFetch.
 * projects: 분양 성과까지 붙은 내부 사업, notices: 수집한 원래 공고, rentals: 임대 메뉴의 공고.
 * competitionBlocked: 이번 빌드에서 경쟁률 API가 이미 막혔으면(401·403) 다시 부르지 않는다.
 * store: 분양 성과와 함께 쓰는 실거래 저장소(src/store/trade-store.js). 없으면 DB 없이 지금처럼 돈다.
 * 키가 없으면 분양 비교와 경쟁률은 비우고 임대 비교만 낸다. 시간은 합쳐서 105초를 넘지 않는다.
 */
export async function buildHomeMarket({
  fetch, key = null, today, sleep, projects, notices, rentals = [], config = null, now = Date.now, competitionBlocked = false, store = null,
}) {
  const errors = [];
  const salesHeld = new Map();
  const ratesHeld = [];
  const startedAt = now();
  const sentBefore = fetch?.network?.() ?? 0;
  const range = { today, ...calendarRange(today) };
  const attempt = async (make, fallback) => {
    try {
      return await make();
    } catch (error) {
      errors.push(error instanceof AppError ? error.kind : 'home_failed');
      return fallback;
    }
  };
  const sales = await attempt(() => saleNotices(projects, today), []);
  const rentalFound = await attempt(() => rentals.filter((notice) => notice.type !== SINGLE_HOUSE && openIn(notice.start, notice.end, range)), []);
  const fullByKey = new Map((notices ?? []).map((notice) => [notice.key, notice]));
  const salesPriced = key && sales.length ? await attempt(() => salePrices(sales, {
    fetch: deadlineFetch(fetch, PRICE_BUDGET_MS, now), key, today, sleep, config: config ?? loadConfig(), fullByKey, errors, held: salesHeld, store,
  }), []) : [];
  await store?.finish();
  const priceCalls = (fetch?.network?.() ?? 0) - sentBefore;
  const rentalPriced = [];
  const rentalsHeld = new Map();
  for (const notice of rentalFound) {
    const rows = await attempt(() => rentalEntries(notice), null);
    if (rows?.length) rentalPriced.push(...rows);
    else rentalsHeld.set(notice.id, rows ? rentalLeft(notice) : 'failed');
  }
  const price = [...salesPriced, ...rentalPriced].sort(byDiff);
  const priced = new Set(salesPriced.map((entry) => entry.noticeId));
  const priceLeft = [
    ...sales.filter(({ notice }) => !priced.has(notice.key)).map(({ notice }) => ({
      kind: '분양', noticeId: notice.key, name: notice.name, reason: key ? salesHeld.get(notice.key) ?? 'failed' : 'no_key', audience: EVERYONE,
    })),
    ...rentalFound.filter((notice) => rentalsHeld.has(notice.id)).sort((a, b) => a.end.localeCompare(b.end)).map((notice) => ({
      kind: '임대', noticeId: notice.id, name: notice.name, reason: rentalsHeld.get(notice.id), audience: notice.audience ?? [],
    })),
  ];
  const left = (kind) => tally(priceLeft.filter((entry) => entry.kind === kind).map((entry) => entry.reason));
  const candidates = key ? await attempt(() => rateNotices(notices ?? [], projects, today), []) : [];
  const rates = candidates.length && !competitionBlocked ? await attempt(() => recentRates(candidates, {
    fetch: deadlineFetch(fetch, RATES_BUDGET_MS, now), key, sleep, errors, held: ratesHeld,
  }), []) : [];
  return {
    price,
    priceSkipped: priceLeft.length,
    priceLeft,
    rates,
    stats: {
      sales: salesPriced.length, salesFound: sales.length, rentals: new Set(rentalPriced.map((entry) => entry.noticeId)).size, rentalsFound: rentalFound.length,
      rates: rates.length, ratesFound: candidates.length, priceCalls, ratesCalls: (fetch?.network?.() ?? 0) - sentBefore - priceCalls,
      seconds: Math.round((now() - startedAt) / 1000), salesHeld: left('분양'), rentalsHeld: left('임대'), ratesHeld: tally(ratesHeld), skipped: key ? null : 'no_key', errors: unique(errors),
    },
  };
}

// 로그 한 줄(건수와 오류 종류만)
export function homeLine(home, stats) {
  const kinds = stats.errors ?? [];
  const held = (label, counts) => (Object.keys(counts ?? {}).length ? ` ${label}=${Object.entries(counts).map(([kind, count]) => `${kind}:${count}`).join(',')}` : '');
  return `map home news=${home.news.length} price=${home.price.length} sales=${stats.sales}/${stats.salesFound} rentals=${stats.rentals}/${stats.rentalsFound} skipped_notices=${home.priceSkipped}`
    + ` rates=${stats.rates}/${stats.ratesFound} calls=${stats.priceCalls}+${stats.ratesCalls} sec=${stats.seconds} errors=${kinds.length}${kinds.length ? ` kinds=${kinds.join(',')}` : ''}${held('sales_held', stats.salesHeld)}${held('rentals_held', stats.rentalsHeld)}${held('rates_held', stats.ratesHeld)}${stats.skipped ? ` skipped=${stats.skipped}` : ''}`;
}
