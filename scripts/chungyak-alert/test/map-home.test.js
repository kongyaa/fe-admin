import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { buildMap, summaryLines } from '../src/pipeline/build-map.js';
import {
  buildHomeMarket, calendarRange, deadlineFetch, memoFetch, homeLine, rateNotices, rentalEntries, rentalLeft, saleEntry, saleHeld, saleNotices,
} from '../src/pipeline/home-price.js';
import { REASONS } from '../src/pipeline/block-performance.js';
import { REASONS as RENT_REASONS } from '../src/pipeline/rentals/jeonse.js';
import { freshDb, storeOn } from './db-helpers.js';
import { seoulFixture } from './map-fixtures.js';

const today = '2026-12-29'; // 화요일
const noSleep = async () => {};
const dir = mkdtempSync(join(tmpdir(), 'chungyak-home-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const stage = (name, start, end = start) => ({ name, start, end });
const summary = (key, start, end, extra = {}) => ({
  key, name: `가상 ${key}`, typeLabel: 'APT', announceDate: '2026-12-20', end, url: 'https://www.applyhome.co.kr/x', stages: [stage('1순위 해당', start, end)], ...extra,
});

test('calendarRange: five weeks from the Monday of this week', () => {
  assert.deepEqual(calendarRange(today), { from: '2026-12-28', to: '2027-01-31' });
  assert.deepEqual(calendarRange('2026-12-28'), { from: '2026-12-28', to: '2027-01-31' });
  assert.deepEqual(calendarRange('2027-01-03'), { from: '2026-12-28', to: '2027-01-31' });
});

test('saleNotices: open or opening in the window, sale only, once each, earliest closing first', () => {
  const projects = [
    { id: 'a', notices: [summary('late', '2027-01-20', '2027-01-21'), summary('open', '2026-12-28', '2026-12-30'), summary('closed', '2026-12-24', '2026-12-28'), summary('far', '2027-02-01', '2027-02-02')] },
    { id: 'b', notices: [summary('open', '2026-12-28', '2026-12-30'), summary('rent', '2027-01-04', '2027-01-05', { typeLabel: '민간임대' }), summary('pre', '2027-01-04', '2027-01-05', { typeLabel: '민간사전청약' }), { ...summary('none', '2027-01-04', '2027-01-05'), stages: [] }] },
    { id: 'c' },
  ];
  assert.deepEqual(saleNotices(projects, today).map(({ project, notice }) => [project.id, notice.key]), [['a', 'open'], ['a', 'late']]);
});

test('saleEntry: price and estimate with its basis, nothing without an estimate', () => {
  const item = { project: { id: 'seoul-1' }, notice: summary('k', '2027-01-04', '2027-01-05') };
  const now = {
    estimate: 535000, discountRate: 0.35, confidence: '중', scope: '법정동', scopeLabel: '반포동', comparables: ['가', '나'], comparableCount: 6, samples: 41, period: '2026-06~2026-11',
  };
  const entry = saleEntry(item, { representative: { area: 84.97, topPrice: 347710 }, market: { atNotice: null, now } });
  assert.deepEqual([entry.kind, entry.area, entry.price, entry.compare, entry.diffRate, entry.official], ['분양', 85, 347710, 535000, 0.35, null]);
  assert.deepEqual(entry.basis, { scopeLabel: '반포동', complexes: 6, names: ['가', '나'], samples: 41, period: '2026-06~2026-11', confidence: '중' });
  assert.deepEqual(entry.audience, ['신혼부부', '청년', '일반']);
  assert.equal(saleEntry(item, { representative: { area: 84, topPrice: 1 }, market: { now: { estimate: null, reason: 'x' } } }), null);
  assert.equal(saleEntry(item, { representative: null, market: null }), null);
  assert.equal(saleEntry(item, null), null);
  // 서울에서 구 전체로 잰 값은 싣지 않는다. 신도시 블록은 시 전체 비교를 받는다
  const wide = { representative: { area: 84, topPrice: 1 }, market: { now: { ...now, scope: '시군구' } } };
  assert.equal(saleHeld({ project: { region: '서울' } }, wide), 'wide_scope');
  assert.equal(saleHeld({ project: { region: '경기' } }, wide), null);
  const why = (reason) => saleHeld(item, { representative: {}, market: { now: { estimate: null, reason } } });
  assert.deepEqual([why(REASONS.lowConfidence), why(REASONS.tradesFailed), why(REASONS.noEstimate)], ['low_confidence', 'trades_failed', 'no_estimate']);
  assert.equal(saleHeld(item, { representative: {}, market: null, marketReason: '신혼희망타운은 …' }), 'restricted');
});

const jeonse = (median, diffRate, extra = {}) => ({
  median, diffRate, scopeLabel: '마곡동', samples: 3, complexes: ['가', '나'], byComplex: [{ name: '가', trades: 2 }, { name: '나', trades: 1 }], period: '2026-06~2026-11', ...extra,
});
const cap = { share: 0.8, by: '서울시', source: { url: 'https://example.com/cap' } };
const rental = (complexes, extra = {}) => ({
  id: 'sh-1', name: '미리내집 9차', audience: ['신혼부부'], start: '2027-01-04', end: '2027-01-06', url: 'https://example.com/n', depositCap: cap, complexes, ...extra,
});

test('rentalEntries: a shown comparison near 84㎡ first, else the official statement, else nothing', () => {
  const [entry] = rentalEntries(rental([{
    name: '마곡 16단지',
    units: [{ area: 59, deposit: 48360, jeonse: null, jeonseHeld: jeonse(49374, 0.02) }, { area: 51, deposit: 42000, jeonse: jeonse(55000, 0.236) }, { area: 73, deposit: 61932, jeonse: jeonse(81500, 0.24) }],
  }]));
  assert.deepEqual([entry.name, entry.area, entry.price, entry.compare, entry.diffRate, entry.official], ['마곡 16단지, 미리내집 9차', 73, 61932, 81500, 0.24, null]);
  assert.deepEqual([entry.basis.complexes, entry.basis.samples, entry.basis.confidence], [2, 3, null]);
  // 싣지 않기로 한 계산(jeonseHeld)은 쓰지 않고 발표를 적는다
  const [held] = rentalEntries(rental([{ name: '단지', units: [{ area: 44, deposit: 60450, jeonse: null, jeonseHeld: jeonse(69966, 0.136) }] }]));
  assert.deepEqual([held.compare, held.diffRate, held.basis], [null, null, null]);
  assert.deepEqual(held.official, { text: '주변 전세의 80% 이하', by: '서울시', url: 'https://example.com/cap' });
  // 발표도 비교도 없거나, 보증금을 모르거나, 월세가 있으면 줄이 없다
  const unit = { area: 59, deposit: 40000, jeonse: null };
  assert.deepEqual(rentalEntries(rental([{ name: '단지', units: [unit] }], { depositCap: null })), []);
  assert.deepEqual(rentalEntries(rental([{ name: '단지', units: [{ ...unit, deposit: null }] }])), []);
  assert.deepEqual(rentalEntries(rental([{ name: '단지', units: [{ ...unit, rent: 20 }] }])), []);
  assert.deepEqual(rentalEntries({ id: 'x', name: 'x' }), []);
  // 단지 목록이 거래를 다 덮지 못하면 단지 수를 말하지 않는다
  const [many] = rentalEntries(rental([{ name: '단지', units: [{ ...unit, jeonse: jeonse(50000, 0.2, { samples: 174 }) }] }]));
  assert.equal(many.basis.complexes, null);
});

test('rentalLeft: why a rental notice has no comparison', () => {
  const why = (...units) => rentalLeft(rental([{ name: '단지', units }], { depositCap: null }));
  const unit = { area: 59, deposit: 40000, rent: null, jeonse: null };
  assert.equal(rentalLeft({ id: 'x' }), 'no_price');
  assert.equal(why({ ...unit, deposit: null }), 'no_price');
  assert.equal(why({ ...unit, rent: 13.6 }), 'monthly');
  assert.deepEqual(['failed', 'few', 'unconfirmed', 'unmapped', 'noKey'].map((key) => why({ ...unit, jeonseReason: RENT_REASONS[key] })), ['trades_failed', 'few', 'unconfirmed', 'unmapped', 'no_key']);
  assert.equal(why({ ...unit, jeonseReason: null }), 'other');
  // 까닭이 면적마다 다르면 84㎡에 가까운 면적의 것
  assert.equal(why({ ...unit, jeonseReason: RENT_REASONS.few }, { ...unit, area: 84, jeonseReason: RENT_REASONS.failed }), 'trades_failed');
});

const full = (key, extra = {}) => ({
  key, kind: 'apt', houseSecd: '01', houseManageNo: key, pblancNo: key, typeLabel: 'APT', name: `가상 ${key}`, region: '서울', address: '서울특별시 중랑구 중화동 1',
  announceDate: '2026-11-10', stages: [stage('특별공급', '2026-11-20'), stage('1순위 해당', '2026-11-23'), stage('1순위 기타', '2026-11-24')], url: 'https://www.applyhome.co.kr/x', mdlOp: 'getAPTLttotPblancMdl', ...extra,
});

test('rateNotices: recent sale notices whose 1순위 is over, in Seoul or a tracked town', () => {
  const town = { id: 'town-a', kind: '공공주택지구', notices: [{ key: 'town' }] };
  const seoul = { id: 'seoul-1', kind: '재개발', notices: [{ key: 'linked' }] };
  const list = [
    full('linked'), full('town', { region: '경기', announceDate: '2026-12-01' }), full('elsewhere', { region: '경기' }),
    full('old', { announceDate: '2026-09-27' }), full('edge', { announceDate: '2026-09-28' }),
    full('today', { stages: [stage('1순위 해당', today)] }), full('norank', { stages: [stage('접수', '2026-11-23')] }),
    full('pre', { houseSecd: '09' }), full('remainder', { kind: 'remainder' }), full('rent', { name: '가상 임대' }),
  ];
  assert.deepEqual(rateNotices(list, [town, seoul], today).map(({ notice, project }) => [notice.key, project?.id ?? null]), [
    ['town', 'town-a'], ['linked', 'seoul-1'], ['edge', null],
  ]);
});

test('memoFetch answers the same address once, but not a gateway error', async () => {
  let n = 0;
  const memo = memoFetch(async (url) => {
    n += 1;
    if (url.endsWith('gateway')) return new Response('<returnReasonCode>04</returnReasonCode>');
    if (url.endsWith('bad')) return new Response('x', { status: 500 });
    return Response.json({ n });
  });
  assert.deepEqual(await (await memo('https://a/1')).json(), { n: 1 });
  assert.deepEqual(await (await memo('https://a/1')).json(), { n: 1 });
  assert.equal(await (await memo('https://a/1')).text(), '{"n":1}');
  for (const path of ['gateway', 'bad']) for (let i = 0; i < 2; i += 1) await (await memo(`https://a/${path}`)).text();
  assert.equal(memo.network(), 5);
});

test('deadlineFetch stops calling when the time is over and cuts a call in progress', async () => {
  let clock = 0;
  let sent = 0;
  const limited = deadlineFetch(async () => {
    sent += 1;
    return new Response('ok');
  }, 1000, () => clock);
  await limited('https://a');
  clock = 1000;
  await assert.rejects(limited('https://a'), { name: 'TimeoutError' });
  assert.equal(sent, 1);
  // AbortSignal.timeout은 프로세스를 붙잡지 않아 시험에서는 따로 잡아 둔다
  const keep = setInterval(() => {}, 5);
  const hanging = deadlineFetch((_, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  }), 20);
  await assert.rejects(hanging('https://a'), { name: 'TimeoutError' });
  clearInterval(keep);
});

// --- 청약홈·국토부 응답을 흉내 낸 계산 -------------------------------------------------

const xml = (items) => `<response><header><resultCode>000</resultCode></header><body><items>${items.map((item) => `<item>${item}</item>`).join('')}</items><totalCount>${items.length}</totalCount></body></response>`;
function trades(ym) {
  return xml([['미사 가', '망월동', 100000], ['미사 나', '풍산동', 104000], ['감일 다', '감일동', 108000]].flatMap(([name, umd, amount], i) => [0, 1, 2].map((k) => (
    `<aptNm>${name}</aptNm><dealAmount>${(amount + k * 500).toLocaleString('en-US')}</dealAmount><excluUseAr>84.9</excluUseAr><floor>10</floor><umdNm>${umd}</umdNm><jibun>${100 + i}</jibun>`
    + `<buildYear>2020</buildYear><dealingGbn>중개거래</dealingGbn><aptSeq>41450-${i}</aptSeq><dealYear>${ym.slice(0, 4)}</dealYear><dealMonth>${Number(ym.slice(4))}</dealMonth><dealDay>${10 + k}</dealDay>`))));
}
const rank1 = (type, households, applicants) => ({ HOUSE_TY: type, SUBSCRPT_RANK_CODE: 1, RESIDE_SECD: '01', SUPLY_HSHLDCO: households, REQ_CNT: String(applicants) });

function apiFetch({ log = [], rates = {}, models = {}, status = {} } = {}) {
  return async (url) => {
    log.push(url);
    const u = new URL(url);
    if (u.hostname === 'apis.data.go.kr') {
      if (status.molit) return new Response('x', { status: status.molit });
      return new Response(u.pathname.includes('Silv') ? xml([]) : trades(u.searchParams.get('DEAL_YMD')));
    }
    const house = u.searchParams.get('cond[HOUSE_MANAGE_NO::EQ]');
    const competition = u.pathname.endsWith('Cmpet');
    if (competition && status.competition) return new Response('x', { status: status.competition });
    const rows = (competition ? rates : models)[house] ?? [];
    return Response.json({ totalCount: rows.length, data: rows });
  };
}
const mdl = (type, price, households = 100) => ({ HOUSE_TY: type, LTTOT_TOP_AMOUNT: String(price), SUPLY_HSHLDCO: households });

const hanam = (key, extra = {}) => full(key, { region: '경기', address: '경기도 하남시 천현동 일원', ...extra });
const market = (fetch, extra) => buildHomeMarket({
  fetch: memoFetch(fetch), key: 'k', today, sleep: noSleep, projects: [], notices: [], rentals: [], ...extra,
});

test('buildHomeMarket: sale and rental together, cheapest first, the rest only counted', async () => {
  const log = [];
  const projects = [{ id: 'town-hanam', name: '하남교산', district: '하남시', region: '경기', kind: '공공주택지구', blocks: [], notices: [summary('s1', '2027-01-04', '2027-01-05'), summary('s2', '2027-01-04', '2027-01-06')] }];
  const result = await market(apiFetch({ log, models: { s1: [mdl('084.9800A', 64000), mdl('059.9000A', 50000)], s2: [] } }), {
    projects,
    notices: ['s1', 's2'].map((key) => hanam(key, { stages: [stage('1순위 해당', '2027-01-04')] })),
    rentals: [
      rental([{ name: '단지', units: [{ area: 84, deposit: 60000, jeonse: jeonse(80000, 0.25) }] }]),
      rental([], { id: 'sh-2' }), rental([], { id: 'sh-5', type: '사회주택' }), rental([], { id: 'sh-3', start: null, end: null }), rental([], { id: 'sh-4', start: '2027-03-01', end: '2027-03-02' }),
    ],
  });
  assert.deepEqual(result.price.map((entry) => [entry.kind, entry.noticeId, entry.price]), [['분양', 's1', 64000], ['임대', 'sh-1', 60000]]);
  const [sale] = result.price;
  assert.deepEqual([sale.area, sale.basis.scopeLabel, sale.basis.complexes, sale.basis.confidence, sale.basis.period], [85, '하남시', 3, '중', '2026-06~2026-11']);
  assert.equal(sale.diffRate, Math.round((1 - 64000 / sale.compare) * 1000) / 1000);
  // s2(분양가 없음)와 sh-2(비교 없음). 기간을 모르거나 달력 밖인 임대, 사회주택은 세지 않는다
  assert.equal(result.priceSkipped, 2);
  assert.deepEqual(result.priceLeft, [
    { kind: '분양', noticeId: 's2', name: '가상 s2', reason: 'no_price', audience: ['신혼부부', '청년', '일반'] },
    { kind: '임대', noticeId: 'sh-2', name: '미리내집 9차', reason: 'no_price', audience: ['신혼부부'] },
  ]);
  assert.deepEqual(result.stats.rentalsHeld, { no_price: 1 });
  assert.deepEqual(result.stats.salesHeld, { no_price: 1 });
  assert.match(homeLine({ ...result, news: [] }, result.stats), / sales=1\/2 rentals=1\/2 skipped_notices=2 rates=0\/0 calls=14\+0 .* errors=0 sales_held=no_price:1 rentals_held=no_price:1$/);
  // 매매 6달, 분양권 6달, 주택형 2번. 공고일 기준 추정은 하지 않는다
  assert.equal(log.length, 14);
  assert.deepEqual([result.stats.priceCalls, result.stats.ratesCalls, result.stats.errors], [14, 0, []]);
});

test('buildHomeMarket reads and saves months through the shared store, and keeps the price when 국토부 is down', async () => {
  const pg = await freshDb();
  const input = {
    projects: [{ id: 'town-hanam', name: '하남교산', district: '하남시', region: '경기', kind: '공공주택지구', blocks: [], notices: [summary('s1', '2027-01-04', '2027-01-05')] }],
    notices: [hanam('s1', { stages: [stage('1순위 해당', '2027-01-04')] })],
  };
  const run = async (iso, { down = false } = {}) => {
    const log = [];
    const api = apiFetch({ log, models: { s1: [mdl('084.9800A', 64000)] } });
    const fetch = async (url) => {
      if (down && new URL(url).hostname === 'apis.data.go.kr') {
        log.push(url);
        throw new TypeError('fetch failed');
      }
      return api(url);
    };
    const store = storeOn(pg, { now: () => new Date(iso) });
    await store.finish(); // 앞 단계(분양 성과)가 끝나 연결을 닫은 뒤에도 읽고 쓴다
    const result = await market(fetch, { ...input, store });
    return { ...result, line: store.line(), months: log.filter((url) => new URL(url).hostname === 'apis.data.go.kr').length };
  };
  const plain = await market(apiFetch({ models: { s1: [mdl('084.9800A', 64000)] } }), input);
  const first = await run('2026-12-29T03:00:00Z');
  assert.deepEqual([first.price, first.line], [plain.price, 'db=ok hit=0 refreshed=12 stale=0 written=12']);
  const second = await run('2026-12-29T09:00:00Z');
  assert.deepEqual([second.price, second.months, second.line], [plain.price, 0, 'db=ok hit=12 refreshed=0 stale=0 written=0']);
  const kept = await run('2026-12-30T03:00:00Z', { down: true });
  assert.equal(kept.price[0].compare, plain.price[0].compare);
  assert.deepEqual(kept.price[0].basis, { ...plain.price[0].basis, staleTrades: { months: 8, fetchedOn: '2026-12-29' } }); // 매매 두 달과, 0건이라 날마다 확인하는 분양권 여섯 달
  assert.deepEqual(kept.stats.errors, ['presale_network', 'molit_network']);
});

test('buildHomeMarket: rates are 청약홈 1순위 only, highest first, checked against the unit counts', async () => {
  const log = [];
  const notices = [full('a'), full('b'), full('half'), full('off'), full('none'), hanam('t', { name: '하남교산 A2블록 공공분양' })];
  const projects = [{ id: 'town-hanam', name: '하남교산', district: '하남시', region: '경기', kind: '공공주택지구', notices: [{ key: 't' }], blocks: [{ block: 'A2', rental: false, performance: { noticeKey: 't', market: { now: { estimate: 90000, discountRate: 0.2, confidence: '중', scopeLabel: '하남시', period: 'p', staleTrades: { months: 2, fetchedOn: '2026-12-28' } } } } }] }];
  const { rates, stats } = await market(apiFetch({
    log,
    rates: {
      a: [rank1('084.9A', 50, 40)],
      b: [rank1('084.9A', 50, 1000), { ...rank1('084.9A', 50, 9999), SUBSCRPT_RANK_CODE: 2 }],
      half: [rank1('084.9A', 50, 1000), rank1('059.9A', 50, '-')],
      off: [rank1('084.9A', 500, 1000)],
      t: [rank1('084.9A', 50, 5000)],
    },
    models: Object.fromEntries(['a', 'b', 'half', 'off', 't'].map((key) => [key, [mdl('084.9A', 72000), mdl('059.9A', 50000)]])),
  }), { notices, projects });
  assert.deepEqual(rates.map((entry) => [entry.name, entry.district, entry.rate, entry.shortfall, entry.projectId]), [
    ['하남교산 A2', '하남시', 100, false, 'town-hanam'], ['가상 b', '중랑구', 20, false, null], ['가상 a', '중랑구', 0.8, true, null],
  ]);
  assert.deepEqual([rates[0].price, rates[0].area, rates[0].market.estimate, rates[1].market], [72000, 85, 90000, null]);
  assert.deepEqual(rates[0].market.staleTrades, { months: 2, fetchedOn: '2026-12-28' });
  assert.deepEqual([rates[1].applicants, rates[1].households, rates[1].announceDate], [1000, 50, '2026-11-10']);
  assert.deepEqual([stats.rates, stats.ratesFound, stats.ratesHeld], [3, 6, { partial: 1, mismatch: 1, missing: 1 }]);
  assert.equal(log.filter((url) => new URL(url).hostname === 'apis.data.go.kr').length, 0);
});

test('buildHomeMarket keeps the rentals when everything else fails, and says why', async () => {
  const projects = [{ id: 'town-hanam', district: '하남시', region: '경기', kind: '공공주택지구', notices: [summary('s1', '2027-01-04', '2027-01-05')] }];
  const input = { projects, notices: [hanam('s1'), full('a')], rentals: [rental([{ name: '단지', units: [{ area: 84, deposit: 60000, jeonse: jeonse(80000, 0.25) }] }])] };
  const failed = await market(apiFetch({ models: { s1: [mdl('084.9A', 64000)] }, status: { molit: 500, competition: 403 } }), input);
  assert.deepEqual(failed.price.map((entry) => entry.kind), ['임대']);
  assert.equal(failed.priceSkipped, 1);
  assert.deepEqual(failed.priceLeft.map((entry) => entry.reason), ['trades_failed']);
  assert.deepEqual(failed.rates, []);
  assert.deepEqual(failed.stats.errors, ['molit_http_500', 'competition_http_403']);
  const thrown = await market(async () => { throw new TypeError('down'); }, input);
  assert.deepEqual([thrown.price.length, thrown.rates.length], [1, 0]);
  // 주택형 조회 실패와 '분양가 없음'은 다르다. 원래 공고를 못 찾은 것도 실패다
  assert.deepEqual(thrown.priceLeft.map((entry) => entry.reason), ['failed']);
  assert.deepEqual((await market(apiFetch(), { ...input, notices: [] })).priceLeft.map((entry) => entry.reason), ['failed']);
  // 키가 없거나 경쟁률 API가 이미 막혔으면 부르지 않는다
  const log = [];
  const noKey = await market(apiFetch({ log }), { ...input, key: null });
  assert.deepEqual([noKey.price.length, noKey.stats.skipped, log.length], [1, 'no_key', 0]);
  assert.deepEqual([noKey.priceSkipped, noKey.priceLeft.map((entry) => entry.reason)], [1, ['no_key']]);
  await market(apiFetch({ log }), { ...input, projects: [], competitionBlocked: true });
  assert.equal(log.length, 0);
  // 자료 꼴이 이상해도 던지지 않는다
  const odd = await market(apiFetch(), { projects: null, notices: null, rentals: [null] });
  assert.deepEqual([odd.price, odd.rates, odd.stats.errors], [[], [], ['home_failed']]);
});

// --- 지도 빌드 통합 ---------------------------------------------------------------

const seoulFile = join(dir, 'seoul.xlsx');
writeFileSync(seoulFile, seoulFixture());
const plansFile = join(dir, 'plans.yaml');
writeFileSync(plansFile, `asOf: "2026-12-29"
plans:
  - { project: seoul-1441, name: 신영1, expected: "2027-05", source: { outlet: 가상일보, date: "2026-12-28", url: "https://example.com/p" } }
  - { project: seoul-9999, name: 없는곳, expected: "2027-05", source: { outlet: 가상일보, date: "2026-12-28", url: "https://example.com/p" } }
`);
const base = {
  env: { DATA_GO_KR_KEY: 'k' }, today, seoulFile, plansFile, newtownsFile: join(dir, 'no-towns.yaml'), newsFile: null, sleep: noSleep,
};

test('buildMap: plan, storyId, home and log lines', async () => {
  const data = await buildMap({ ...base, fetch: apiFetch() });
  const project = data.projects.find((p) => p.id === 'seoul-1441');
  assert.deepEqual([project.plan.label, project.windowRule, project.bucket, 'expected' in project], ['2027년 5월', 'reported', 'soon', false]);
  assert.deepEqual(data.sources.plans, { asOf: '2026-12-29', plans: 2, shown: 1, late: 0, sold: 0, unmatched: 1, skipped: null });
  assert.deepEqual(data.home, { news: [], price: [], priceSkipped: 0, priceLeft: [], rates: [] });
  assert.ok(data.feed.every((entry) => entry.storyId));
  assert.equal(data.chances, null);
  assert.deepEqual(summaryLines(data).slice(-3), [
    'map plans plans=2 shown=1 late=0 sold=0 unmatched=1', 'map chances skipped',
    'map home news=0 price=0 sales=0/0 rentals=0/0 skipped_notices=0 rates=0/0 calls=0+0 sec=0 errors=0',
  ]);
});

test('buildMap stops on a broken plans file and goes on without one', async () => {
  const broken = join(dir, 'broken.yaml');
  writeFileSync(broken, 'plans: 3');
  await assert.rejects(buildMap({ ...base, plansFile: broken, fetch: apiFetch() }), { kind: 'plans_shape' });
  const data = await buildMap({ ...base, plansFile: join(dir, 'none.yaml'), fetch: apiFetch() });
  assert.equal(data.sources.plans.skipped, 'plans_missing');
});
