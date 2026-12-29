// 실거래 저장소: 스키마, 왕복, 다시 받는 주기, 0건 보호, 실패할 때의 동작(SQL은 PGlite로 실제로 돌린다)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  createMolitClient, createPresaleClient, parseMolitXml, parsePresaleXml,
} from '../src/sources/molit.js';
import {
  dbConfig, dbErrorKind, openDb, parseDbUrl,
} from '../src/store/db.js';
import { isFresh, monthAge, refreshDays } from '../src/store/freshness.js';
import { migrate, readSchema } from '../src/store/migrate.js';
import { KINDS, encodeRows } from '../src/store/trade-rows.js';
import { createTradeStore, openTradeStore } from '../src/store/trade-store.js';
import {
  READ_ENV, WRITE_ENV, bodyXml, connectTo, emptyDb, freshDb, itemXml, molitFetch, storeOn,
} from './db-helpers.js';

const noSleep = async () => {};
const at = (iso) => () => new Date(iso);
const NOW = '2026-11-10T03:00:00Z'; // KST 2026-11-10 12:00
const saleClient = (fetch) => createMolitClient({ fetch, key: 'k', sleep: noSleep });
const presaleClient = (fetch, onSoft = () => {}) => createPresaleClient({
  fetch, key: 'k', sleep: noSleep, budgetMs: 120000, onSoft,
});

// 한 실행: 매매와 분양권을 읽고 저장까지 끝낸다. direct는 저장소 없이 조회기만 쓴 결과.
async function runOnce(pg, { now = NOW, fetch, codes = ['41450'], months, ...options }) {
  const store = storeOn(pg, { now: at(now), ...options });
  let soft = null;
  const sale = store.wrapSale(saleClient(fetch));
  const presale = store.wrapPresale(presaleClient(fetch, (kind) => { soft = kind; }), () => soft);
  const result = { sale: [], presale: [] };
  try {
    for (const code of codes) {
      result.sale.push(await sale.getTrades(code, months).catch((error) => error.kind));
      result.presale.push(await presale.getTrades(code, months));
    }
  } finally {
    await store.finish();
  }
  return { ...result, line: store.line() };
}
async function direct({ fetch, codes = ['41450'], months }) {
  const sale = saleClient(fetch);
  const presale = presaleClient(fetch);
  const result = { sale: [], presale: [] };
  for (const code of codes) {
    result.sale.push(await sale.getTrades(code, months).catch((error) => error.kind));
    result.presale.push(await presale.getTrades(code, months));
  }
  return result;
}
const ledger = async (pg, kind, scope) => (await pg.query('select * from chungyak.fetch_ledger where kind = $1 and scope = $2', [kind, scope])).rows[0];
const countTrades = async (pg) => (await pg.query('select count(*)::int as n from chungyak.trades')).rows[0].n;

// 비어 있는 값, 지하층, 소수 금액·면적, 따옴표·역슬래시·이모지, 똑같은 거래 두 건, 입주권
const TRICKY = [
  itemXml(),
  itemXml({ aptNm: "따옴표' \" \\ & {괄호} 🏠", excluUseAr: '59.99999999999999', dealAmount: '1,234,567.5' }),
  itemXml({
    buildYear: null, floor: null, dealingGbn: null, dealDay: null, jibun: null, aptSeq: null, umdNm: null, landLeaseholdGbn: null, aptNm: null,
  }),
  itemXml({ floor: '-1', buildYear: '0', landLeaseholdGbn: 'Y', dealDay: '31', dealMonth: '2' }),
  itemXml({ ownershipGbn: '입' }),
  itemXml({ ownershipGbn: '분' }),
  itemXml(),
];

// --- 해석 결과의 모양 -----------------------------------------------------------

test('the parser output still matches the stored columns (바뀌면 parserVersion을 올린다)', () => {
  const xml = bodyXml([itemXml({ ownershipGbn: '입' })]);
  const base = {
    aptName: '가나 1단지', umd: '망월동', buildYear: 2020, amount: 82500, area: 84.9871, floor: 12, dealingGbn: '중개거래',
    dealDate: '2026-09-03', jibun: '12-3', aptSeq: '41450-1', landLease: false,
  };
  assert.deepEqual(parseMolitXml(xml).rows, [base]);
  assert.deepEqual(parsePresaleXml(xml).rows, [{ ...base, presale: true, ownership: '입', ipju: true }]);
  assert.deepEqual([KINDS.sale.parserVersion, KINDS.presale.parserVersion], [1, 1]);
  // 열이 없는 새 필드가 생기면 조용히 잃지 않고 저장하지 않는다
  assert.equal(encodeRows('sale', [{ ...base, brandNew: 1 }]), null);
  assert.equal(encodeRows('sale', [{ ...base, jibun: 'a\u0000b' }]), null);
  assert.equal(typeof encodeRows('sale', [base]), 'string');
});

// --- 왕복 -----------------------------------------------------------------------

test('rows read back from the DB equal the API rows in fields, types, nulls and order', async () => {
  const pg = await freshDb();
  const calls = [];
  const fetch = molitFetch(({ ym }) => (ym === '202608' ? [...TRICKY].reverse() : TRICKY), calls);
  const months = ['202609', '202608', '202503'];
  const api = await direct({ fetch, months });
  assert.equal(api.sale[0].length, TRICKY.length * 3);
  assert.equal(api.presale[0].rows.filter((row) => row.ipju).length, 3);

  const first = await runOnce(pg, { fetch, months });
  assert.equal(first.line, 'db=ok hit=0 refreshed=6 stale=0 written=6');
  calls.length = 0;
  const second = await runOnce(pg, { fetch, months });
  assert.equal(second.line, 'db=ok hit=6 refreshed=0 stale=0 written=0');
  assert.deepEqual(calls, []);
  for (const run of [first, second]) {
    assert.deepEqual(run.sale, api.sale);
    assert.deepEqual(run.presale, api.presale);
    assert.equal(JSON.stringify([run.sale, run.presale]), JSON.stringify([api.sale, api.presale]));
  }
});

test('a month over one API page keeps its order', async () => {
  const pg = await freshDb();
  const items = Array.from({ length: 2300 }, (_, i) => itemXml({ jibun: String(i), dealAmount: String(50000 + (i % 7)) }));
  const fetch = async (address) => {
    const page = Number(new URL(address).searchParams.get('pageNo'));
    return new Response(`<r><resultCode>000</resultCode>${items.slice((page - 1) * 1000, page * 1000).join('')}<totalCount>${items.length}</totalCount></r>`);
  };
  const api = await saleClient(fetch).getTrades('41450', ['202609']);
  for (let i = 0; i < 2; i += 1) {
    const store = storeOn(pg, { now: at(NOW) });
    assert.deepEqual(await store.wrapSale(saleClient(fetch)).getTrades('41450', ['202609']), api);
    await store.finish();
  }
  assert.equal(await countTrades(pg), 2300);
});

// --- 주기 -----------------------------------------------------------------------

test('refresh periods follow KST months and spread 30 and 180 days deterministically', () => {
  assert.equal(monthAge('202701', '2027-01-01'), 0);
  assert.equal(monthAge('202612', '2027-01-01'), 1);
  assert.equal(monthAge('202511', '2027-01-01'), 14);
  const days = (ym, today, code = '41450') => refreshDays({ kind: 'sale', scope: `${code}-${ym}`, today });
  for (const ym of ['202701', '202612', '202611']) assert.equal(days(ym, '2027-01-31'), 1, ym);
  const codes = Array.from({ length: 200 }, (_, i) => String(41000 + i));
  for (const [ym, base] of [['202610', 30], ['202601', 30], ['202512', 180], ['201901', 180]]) {
    const values = codes.map((code) => days(ym, '2027-01-31', code));
    assert.ok(Math.min(...values) >= base * 0.8 && Math.max(...values) <= base * 1.2, ym);
    assert.ok(new Set(values).size > 8, ym);
    assert.deepEqual(values, codes.map((code) => days(ym, '2027-01-31', code)));
  }
});

test('isFresh: a daily month expires at KST midnight, old months after their period, any month on a parser change', () => {
  const rows = [{}];
  const fresh = (stored, scope, today, parserVersion = 1) => isFresh(
    { parserVersion: 1, rows, emptyDays: 0, ...stored },
    { kind: 'sale', scope, today, parserVersion },
  );
  assert.equal(fresh({ fetchedOn: '2026-12-31' }, '41450-202612', '2026-12-31'), true);
  assert.equal(fresh({ fetchedOn: '2026-12-31' }, '41450-202612', '2027-01-01'), false);
  // 해가 바뀌어 석 달 전이 되면 30일 주기로 넘어간다
  assert.equal(fresh({ fetchedOn: '2026-12-31' }, '41450-202610', '2026-12-31'), true);
  assert.equal(fresh({ fetchedOn: '2026-12-31' }, '41450-202610', '2027-01-01'), true);
  assert.equal(fresh({ fetchedOn: '2026-12-31' }, '41450-202610', '2027-01-01', 2), false);
  const scope = '41450-202608';
  const period = refreshDays({ kind: 'sale', scope, today: '2027-01-31' });
  const day = (n) => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
  assert.equal(fresh({ fetchedOn: day(0) }, scope, day(period - 1)), true);
  assert.equal(fresh({ fetchedOn: day(0) }, scope, day(period)), false);
  // 사흘 확인하지 못한 0건은 오래된 달이어도 날마다 본다
  assert.equal(fresh({ fetchedOn: day(0), rows: [], emptyDays: 1 }, '41450-202001', day(1)), false);
  assert.equal(fresh({ fetchedOn: day(0), rows: [], emptyDays: 3 }, '41450-202001', day(1)), true);
});

test('the next day only the three recent months are fetched again', async () => {
  const pg = await freshDb();
  const calls = [];
  const fetch = molitFetch(() => [itemXml()], calls);
  const months = ['202611', '202610', '202609', '202608', '202607', '202606', '202512', '202503', '202409'];
  // UTC로는 같은 날이지만 KST로는 11-10 23:59와 11-11 00:01
  await runOnce(pg, { fetch, months, now: '2026-11-10T14:59:00Z' });
  assert.equal(calls.length, 18);
  calls.length = 0;
  const next = await runOnce(pg, { fetch, months, now: '2026-11-10T15:01:00Z' });
  assert.deepEqual(calls.sort(), ['presale', 'sale'].flatMap((kind) => ['202609', '202610', '202611'].map((ym) => `${kind}:41450-${ym}`)));
  assert.equal(next.line, 'db=ok hit=12 refreshed=6 stale=0 written=6');
  calls.length = 0;
  await runOnce(pg, { fetch, months, now: '2026-11-11T10:00:00Z' });
  assert.deepEqual(calls, []);
  // 해석 버전이 바뀐 달은 다시 받는다
  await pg.query("update chungyak.fetch_ledger set parser_version = 0 where scope = '41450-202409'");
  await runOnce(pg, { fetch, months, now: '2026-11-11T10:00:00Z' });
  assert.deepEqual(calls.sort(), ['presale:41450-202409', 'sale:41450-202409']);
});

// --- 0건과 실패 -------------------------------------------------------------------

test('an empty answer does not replace stored rows until three separate days agree', async () => {
  const pg = await freshDb();
  let items = [itemXml()];
  const fetch = molitFetch(() => items);
  const months = ['202609'];
  const first = await runOnce(pg, { fetch, months, now: '2026-11-10T03:00:00Z' });
  items = [];
  const day = (iso) => runOnce(pg, { fetch, months, now: iso });
  for (const iso of ['2026-11-11T01:00:00Z', '2026-11-11T10:00:00Z', '2026-11-12T01:00:00Z']) {
    const run = await day(iso);
    assert.deepEqual(run.sale, first.sale, iso);
    assert.deepEqual(run.presale, first.presale, iso);
    assert.equal(run.line, 'db=ok hit=0 refreshed=0 stale=2 written=0 empty=2', iso);
  }
  const held = await ledger(pg, 'sale', '41450-202609');
  assert.deepEqual([held.empty_days, held.empty_on, held.last_error, held.row_count], [2, '2026-11-12', 'empty_response', 1]);
  const third = await day('2026-11-13T01:00:00Z');
  assert.deepEqual([third.sale, third.presale], [[[]], [{ rows: [], ok: true }]]);
  assert.equal(await countTrades(pg), 0);

  // 중간에 거래가 다시 나오면 처음부터 센다
  items = [itemXml()];
  await day('2026-11-14T01:00:00Z');
  assert.equal((await ledger(pg, 'sale', '41450-202609')).empty_days, 0);
});

test('an API failure uses the stored month however old, and keeps the old contract without one', async () => {
  const pg = await freshDb();
  let broken = null;
  const fetch = molitFetch(({ ym }) => broken?.(ym) ?? [itemXml({ jibun: ym })]);
  const months = ['202609', '202608'];
  const first = await runOnce(pg, { fetch, months, now: '2025-01-01T03:00:00Z' });
  broken = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENETUNREACH' } });
  const stale = await runOnce(pg, { fetch, months });
  assert.deepEqual([stale.sale, stale.presale], [first.sale, first.presale]);
  assert.equal(stale.line, 'db=ok hit=0 refreshed=0 stale=4 written=0 api_errors=molit_network,presale_network');
  const entry = await ledger(pg, 'presale', '41450-202609');
  assert.equal(entry.last_error, 'presale_network');
  assert.ok(entry.last_attempt_at > entry.fetched_at);

  // 저장된 값이 없는 달이 섞이면 매매는 같은 종류로 실패하고 분양권은 { rows: [], ok: false }
  const mixed = { fetch, months: ['202609', '202607'] };
  const failed = await runOnce(pg, mixed);
  const api = await direct(mixed);
  assert.deepEqual([failed.sale, failed.presale], [api.sale, api.presale]);
  assert.deepEqual([failed.sale, failed.presale], [['molit_network'], [{ rows: [], ok: false }]]);
  assert.equal((await ledger(pg, 'sale', '41450-202607')).fetched_at, null);
  // 한 번도 성공하지 못한 달은 저장된 0건으로 보지 않는다
  broken = null;
  const recovered = await runOnce(pg, mixed);
  assert.equal(recovered.sale[0].length, 2);
  assert.equal((await ledger(pg, 'sale', '41450-202607')).last_error, null);
});

test('refreshing stored months stops at the refresh budget; missing months are still fetched', async () => {
  const pg = await freshDb();
  const calls = [];
  let clockMs = 0;
  const slow = molitFetch(() => { clockMs += 400; return [itemXml()]; }, calls);
  const months = ['202611', '202610', '202609', '202608'];
  await runOnce(pg, { fetch: slow, months: months.slice(0, 3) });
  calls.length = 0;
  const store = storeOn(pg, { now: at('2026-11-12T03:00:00Z'), clock: () => clockMs, refreshBudgetMs: 700 });
  const rows = await store.wrapSale(saleClient(slow)).getTrades('41450', months);
  await store.finish();
  assert.equal(rows.length, 4);
  assert.deepEqual(calls, ['sale:41450-202611', 'sale:41450-202610', 'sale:41450-202608']);
  assert.equal(store.line(), 'db=ok hit=0 refreshed=3 stale=1 written=3');
});

test('nothing is written before finish, and writing stops at the DB time budget', async () => {
  const pg = await freshDb();
  let clockMs = 0;
  const calls = [];
  const store = storeOn(pg, {
    now: at(NOW), clock: () => clockMs, dbBudgetMs: 50, calls, fail: (text) => { if (text.includes('save_month')) clockMs += 30; return null; },
  });
  await store.wrapSale(saleClient(molitFetch(() => [itemXml()]))).getTrades('41450', ['202609', '202608', '202607', '202606']);
  assert.equal(calls.some((text) => /save_month|insert/.test(text)), false);
  await store.finish();
  await store.finish();
  assert.equal(store.line(), 'db=ok hit=0 refreshed=4 stale=0 written=2 unsaved=2');
});

test('two steps share one run: known months are not read or fetched again, and a dead API is not asked again for stored months', async () => {
  const pg = await freshDb();
  const calls = [];
  let down = false;
  const fetch = molitFetch(() => (down ? new TypeError('fetch failed') : [itemXml()]), calls);
  await runOnce(pg, { fetch, months: ['202611', '202610', '202609'] });
  down = true;
  const sql = [];
  const store = storeOn(pg, { now: at('2026-11-11T03:00:00Z'), calls: sql });
  const reads = () => sql.filter((text) => text.includes('from chungyak.fetch_ledger')).length;
  const step = async (months) => {
    const rows = await store.wrapSale(saleClient(fetch)).getTrades('41450', months);
    await store.finish();
    return rows.length;
  };
  calls.length = 0;
  assert.equal(await step(['202611', '202610']), 2);
  const asked = calls.length;
  assert.ok(asked > 0);
  assert.deepEqual([await step(['202611', '202610']), reads(), calls.length], [2, 1, asked]);
  assert.deepEqual([await step(['202609']), reads(), calls.length], [1, 2, asked]);
  // 저장된 값이 없는 달은 새 조회기로 한 번 더 묻는다
  await assert.rejects(step(['202501']), { kind: 'molit_network' });
  assert.ok(calls.length > asked);
  assert.equal(store.line(), 'db=ok hit=0 refreshed=0 stale=3 written=0 api_errors=molit_network');
  await store.finish();
  assert.equal((await ledger(pg, 'sale', '41450-202609')).last_error, 'molit_network');
});

test('each step sets its own refresh budget', async () => {
  const pg = await freshDb();
  let clockMs = 0;
  const calls = [];
  const fetch = molitFetch(() => { clockMs += 100; return [itemXml()]; }, calls);
  await runOnce(pg, { fetch, months: ['202611', '202610'], codes: ['41450', '41310'] });
  const store = storeOn(pg, { now: at('2026-11-11T03:00:00Z'), clock: () => clockMs });
  store.wrapSale(saleClient(fetch));
  calls.length = 0;
  await store.refreshOldest([{ code: '41450', months: ['202611', '202610'] }], { budgetMs: 100 });
  assert.equal(calls.length, 1);
  await store.refreshOldest([{ code: '41310', months: ['202611', '202610'] }], { budgetMs: 200 });
  assert.equal(calls.length, 3);
  await store.finish();
});

test('the DB time budget covers the whole run: reads and earlier steps count, and notes wait for the next run', async () => {
  const pg = await freshDb();
  let clockMs = 0;
  const calls = [];
  const store = storeOn(pg, { now: at(NOW), clock: () => clockMs, dbBudgetMs: 100, calls, fail: (text) => { if (/save_month|from chungyak/.test(text)) clockMs += 30; return null; } });
  const sale = store.wrapSale(saleClient(molitFetch(({ ym }) => (ym === '202501' ? new Error('x') : [itemXml()]))));
  await sale.getTrades('41450', ['202609']); // 읽기 30
  await store.finish(); // 쓰기 30
  await sale.getTrades('41450', ['202608', '202607']); // 읽기 30
  await assert.rejects(sale.getTrades('41450', ['202501'])); // 읽기 30, 합쳐 120
  await store.finish();
  await store.wrapSale(saleClient(molitFetch(() => [itemXml()]))).getTrades('41310', ['202609']); // 더 읽지도 않는다
  await store.finish();
  assert.match(store.line(), /^db=ok hit=0 refreshed=4 stale=0 written=1 unsaved=3 /);
  assert.equal(calls.filter((text) => text.includes('from chungyak.fetch_ledger')).length, 3);
  assert.equal(calls.some((text) => text.includes('insert into chungyak.fetch_ledger as l')), false);
});

test('refreshes start from the month tried longest ago, so a short budget reaches every month and a failing one cannot block', async () => {
  const pg = await freshDb();
  const calls = [];
  let clockMs = 0;
  let broken = null;
  const fetch = molitFetch(({ kind, ym }) => {
    clockMs += 100;
    return kind === 'sale' && ym === broken ? new Response('<r><resultCode>30</resultCode></r>') : [itemXml()];
  }, calls);
  const months = ['202611', '202610', '202609'];
  const needs = [{ code: '41450', months: months.slice(0, 2) }, { code: '41310', months }, { code: '41450', months }];
  const run = async (iso) => {
    calls.length = 0;
    const store = storeOn(pg, { now: at(iso), clock: () => clockMs, refreshBudgetMs: 400 });
    const sale = store.wrapSale(saleClient(fetch));
    const presale = store.wrapPresale(presaleClient(fetch));
    await store.refreshOldest(needs);
    const refreshed = [...calls];
    for (const { code } of needs) {
      await sale.getTrades(code, months);
      await presale.getTrades(code, months);
    }
    await store.finish();
    return { refreshed, all: [...calls], stale: store.staleSummary() };
  };
  // 저장된 것이 없으면 미리 받지 않고 쓰는 순서대로 받는다
  const fill = await run('2026-11-10T01:00:00Z');
  assert.deepEqual([fill.refreshed.length, fill.all.length, fill.stale], [0, 12, null]);
  broken = '202609';
  const days = ['11', '12', '13'];
  const seen = [];
  for (const day of days) {
    const { refreshed, all, stale } = await run(`2026-11-${day}T01:00:00Z`);
    assert.equal(refreshed.length, 4, day);
    assert.deepEqual(all, refreshed, day); // 예산을 다 쓴 뒤에는 저장된 값만 쓴다
    assert.equal(stale.fetchedOn, '2026-11-10', day);
    seen.push(...refreshed);
  }
  // 12달을 네 달씩 사흘이면 한 번씩 돌아간다. 늘 실패하는 달도 한 번만 차례를 쓴다.
  assert.equal(new Set(seen).size, 12);
});

test('stale months are reported per calculation, also when the month was already in memory', async () => {
  const pg = await freshDb();
  let broken = false;
  const fetch = molitFetch(() => (broken ? new Response('<r><resultCode>30</resultCode></r>') : [itemXml()]));
  await runOnce(pg, { fetch, months: ['202608'], now: '2026-10-01T03:00:00Z' });
  await runOnce(pg, { fetch, months: ['202609'], now: '2026-11-05T03:00:00Z' });
  broken = true;
  const store = storeOn(pg, { now: at(NOW) });
  const sale = store.wrapSale(saleClient(fetch));
  const used = async (months) => {
    const stop = store.watchStale();
    await sale.getTrades('41450', months);
    return stop();
  };
  assert.deepEqual(await used(['202609']), { months: 1, fetchedOn: '2026-11-05' });
  assert.deepEqual(await used(['202609', '202608']), { months: 2, fetchedOn: '2026-10-01' });
  assert.deepEqual(await used([]), null);
  await store.finish();
  assert.deepEqual([store.staleSummary(), store.apiErrors()], [{ months: 2, fetchedOn: '2026-10-01' }, ['molit_result_30']]);
});

// --- DB 오류 ---------------------------------------------------------------------

const SECRET = /db\.invalid|s3cret|writer|reader|select|insert|망월동/;
const driverError = (code) => Object.assign(new Error('write CONNECT db.invalid:5432 user writer s3cret-pw'), { code, address: 'db.invalid' });

test('when the DB cannot be reached the results equal the API results and the DB is asked once', async () => {
  const fetch = molitFetch(({ ym }) => [itemXml({ jibun: ym })]);
  const input = { fetch, months: ['202609', '202608'], codes: ['41450', '41310'] };
  const api = await direct(input);
  for (const [code, kind] of [['ECONNREFUSED', 'db_connect'], ['CONNECT_TIMEOUT', 'db_timeout'], ['28P01', 'db_auth'], ['42P01', 'db_schema']]) {
    let opened = 0;
    const store = openTradeStore({ env: WRITE_ENV, connect: async () => { opened += 1; throw driverError(code); } });
    const sale = store.wrapSale(saleClient(fetch));
    const presale = store.wrapPresale(presaleClient(fetch));
    const got = { sale: [], presale: [] };
    for (const lawd of input.codes) {
      got.sale.push(await sale.getTrades(lawd, input.months));
      got.presale.push(await presale.getTrades(lawd, input.months));
    }
    await store.finish();
    assert.deepEqual(got, api);
    assert.equal(opened, 1);
    assert.equal(store.line(), `db=down kind=${kind} hit=0 refreshed=8 stale=0 written=0`);
    assert.doesNotMatch(store.line(), SECRET);
  }
});

test('a connection lost midway (reading or writing) never changes the results', async () => {
  const fetch = molitFetch(({ ym }) => [itemXml({ jibun: ym })]);
  const input = { fetch, months: ['202609', '202608'], codes: ['41450', '41310'] };
  const api = await direct(input);
  for (const [pattern, after, line] of [
    [/from chungyak\.fetch_ledger/, 1, /^db=down kind=db_connect hit=0 refreshed=8 stale=0 written=0$/],
    [/save_month/, 3, /^db=down kind=db_connect hit=0 refreshed=8 stale=0 written=3 unsaved=5$/],
  ]) {
    const pg = await freshDb();
    let seen = 0;
    const run = await runOnce(pg, { ...input, fail: (text) => (pattern.test(text) && (seen += 1) > after ? driverError('CONNECTION_CLOSED') : null) });
    assert.deepEqual([run.sale, run.presale], [api.sale, api.presale]);
    assert.match(run.line, line);
  }
  // 권한·용량 문제로 쓰지 못해도 읽기는 정상이다
  const pg = await freshDb();
  const run = await runOnce(pg, { ...input, fail: (text) => (/save_month/.test(text) ? driverError('25006') : null) });
  assert.equal(run.line, 'db=ok hit=0 refreshed=8 stale=0 written=0 unsaved=8 write_error=db_read_only');
});

test('a DB that reads too slowly is turned off; what it already returned is still used', async () => {
  const pg = await freshDb();
  const calls = [];
  const fetch = molitFetch(() => [itemXml()], calls);
  await runOnce(pg, { fetch, months: ['202609', '202608'] });
  calls.length = 0;
  let clockMs = 0;
  const store = storeOn(pg, { now: at(NOW), clock: () => clockMs, readBudgetMs: 100, fail: () => { clockMs += 101; return null; } });
  const sale = store.wrapSale(saleClient(fetch));
  await sale.getTrades('41450', ['202609']);
  assert.equal((await sale.getTrades('41450', ['202608'])).length, 1);
  await store.finish();
  assert.deepEqual(calls, ['sale:41450-202608']);
  assert.equal(store.line(), 'db=down kind=db_slow hit=1 refreshed=1 stale=0 written=0');
});

test('driver errors become kinds without their text', () => {
  const kinds = {
    ECONNRESET: 'db_connect', EPIPE: 'db_connect', ENOTFOUND: 'db_connect', ETIMEDOUT: 'db_timeout', '57014': 'db_timeout', '57P01': 'db_connect',
    53300: 'db_connect', 53100: 'db_full', 42501: 'db_permission', SELF_SIGNED_CERT_IN_CHAIN: 'db_tls', UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'db_tls', ERR_TLS_CERT_ALTNAME_INVALID: 'db_tls', XX000: 'db_sql_XX000',
  };
  for (const [code, kind] of Object.entries(kinds)) assert.equal(dbErrorKind(driverError(code)), kind, code);
  assert.equal(dbErrorKind(new Error('postgresql://writer:s3cret-pw@db.invalid')), 'db_unexpected');
});

test('dbConfig prefers the writer, and a malformed address is only db_url', async () => {
  assert.equal(dbConfig({}), null);
  assert.equal(dbConfig({ CHUNGYAK_DB_URL: ' ', CHUNGYAK_DB_URL_RO: '' }), null);
  assert.equal(dbConfig({ ...WRITE_ENV, ...READ_ENV }).readOnly, false);
  assert.equal(dbConfig(READ_ENV).readOnly, true);
  assert.equal(openTradeStore({ env: {} }), null);
  assert.deepEqual(parseDbUrl('postgresql://a.ref:p%40w@h.example:5432/postgres?sslmode=disable'), {
    host: 'h.example', port: 5432, user: 'a.ref', password: 'p@w', database: 'postgres',
  });
  // 트랜잭션 풀러는 받지 않는다
  assert.throws(() => parseDbUrl('postgresql://a.ref:p@h.example:6543/postgres'), { kind: 'db_port' });
  for (const bad of ['', 'nope', 'https://a:b@h/x', 'postgresql://h/x', 'postgresql://a:%zz@h/x']) {
    assert.throws(() => parseDbUrl(bad), { kind: 'db_url', message: 'db_url' }, bad);
  }
  const db = openDb({ url: 'postgresql://a:%zz@db.invalid/x' });
  await assert.rejects(db.query('select 1'), { kind: 'db_url' });
  await db.close();
});

test('the writer leaves the platform read-only protection on; only saving stops', async () => {
  const pg = await freshDb();
  const months = ['202609'];
  await runOnce(pg, { fetch: molitFetch(() => [itemXml()]), months });
  // Supabase가 디스크가 찼을 때 켜는 설정
  await pg.exec('set default_transaction_read_only = on');
  const calls = [];
  const run = await runOnce(pg, { fetch: molitFetch(() => [itemXml({ jibun: 'new' })]), months, now: '2026-11-11T03:00:00Z', calls });
  assert.equal(run.line, 'db=ok hit=0 refreshed=2 stale=0 written=0 unsaved=2 write_error=db_read_only');
  assert.equal(calls.some((text) => text.includes('read_only')), false);
  assert.equal((await pg.query('select count(*)::int as n from chungyak.trades where jibun = $1', ['new'])).rows[0].n, 0);
});

// --- 동시 쓰기 --------------------------------------------------------------------

test('two runs saving the same month keep one copy, and an older fetch never overwrites a newer one', async () => {
  const pg = await freshDb();
  const months = ['202609'];
  const start = async (iso, jibun) => {
    const store = storeOn(pg, { now: at(iso) });
    await store.wrapSale(saleClient(molitFetch(() => [itemXml({ jibun })]))).getTrades('41450', months);
    return store;
  };
  const stores = await Promise.all([start(NOW, 'same'), start(NOW, 'same')]);
  await Promise.all(stores.map((store) => store.finish()));
  assert.deepEqual(stores.map((store) => store.line()).sort(), [
    'db=ok hit=0 refreshed=1 stale=0 written=0 unsaved=1', 'db=ok hit=0 refreshed=1 stale=0 written=1',
  ]);
  assert.equal(await countTrades(pg), 1);

  const older = await start('2026-11-11T01:00:00Z', 'older');
  const newer = await start('2026-11-11T01:00:05Z', 'newer');
  await newer.finish();
  await older.finish();
  assert.match(older.line(), /written=0 unsaved=1$/);
  assert.deepEqual((await pg.query('select jibun from chungyak.trades')).rows, [{ jibun: 'newer' }]);
});

test('a month another run is writing (busy) is left to that run', async () => {
  const db = {
    readOnly: false, close: async () => {}, query: async (text) => (text.includes('save_month') ? [{ result: 'busy' }] : []),
  };
  const store = createTradeStore({ db, now: at(NOW) });
  await store.wrapSale(saleClient(molitFetch(() => [itemXml()]))).getTrades('41450', ['202609']);
  await store.finish();
  assert.equal(store.line(), 'db=ok hit=0 refreshed=1 stale=0 written=0 unsaved=1');
});

// --- 스키마와 권한 -----------------------------------------------------------------

test('the migration runs twice without losing data and shuts out other roles', async () => {
  const pg = emptyDb();
  await pg.exec('create role anon; create role authenticated; grant anon, authenticated to postgres;');
  const lines = [];
  const run = () => migrate({ env: WRITE_ENV, connect: connectTo(pg), log: (line) => lines.push(line) });
  assert.equal(await run(), 0);
  await runOnce(pg, { fetch: molitFetch(() => [itemXml()]), months: ['202609'] });
  assert.equal(await run(), 0);
  assert.deepEqual(lines, ['migrate=ok', 'migrate=ok']);
  assert.equal(await countTrades(pg), 2);
  const tables = (await pg.query(`select c.relname, c.relrowsecurity as rls, (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'chungyak' and c.relkind = 'r' order by 1`)).rows;
  assert.deepEqual(tables, [{ relname: 'fetch_ledger', rls: true, policies: 0 }, { relname: 'trades', rls: true, policies: 0 }]);
  for (const role of ['anon', 'authenticated']) {
    const [granted] = (await pg.query(`select has_schema_privilege($1, 'chungyak', 'usage') as usage,
      has_table_privilege($1, 'chungyak.trades', 'select') as read, has_table_privilege($1, 'chungyak.fetch_ledger', 'insert') as write`, [role])).rows;
    assert.deepEqual(granted, { usage: false, read: false, write: false }, role);
  }
});

test('a failed migration is reported as a kind and changes nothing', async () => {
  const lines = [];
  const log = (line) => lines.push(line);
  assert.equal(await migrate({ env: {}, log }), 0);
  assert.equal(await migrate({ env: READ_ENV, log, connect: async () => assert.fail('연결하지 않는다') }), 0);
  assert.equal(await migrate({ env: WRITE_ENV, log, connect: async () => { throw driverError('ENOTFOUND'); } }), 1);
  assert.deepEqual(lines, ['migrate=skipped db=off', 'migrate=skipped db=read_only', 'migrate=failed kind=db_connect']);
  const pg = emptyDb();
  await assert.rejects(pg.exec(`${readSchema()}\nselect 1 / 0;`));
  assert.equal((await pg.query("select count(*)::int as n from pg_namespace where nspname = 'chungyak'")).rows[0].n, 0);
});

test('the read-only role from docs/DB.md can read but not write, and a read-only store never tries', async () => {
  const pg = await freshDb();
  const fetch = molitFetch(({ ym }) => [itemXml({ jibun: ym })]);
  await runOnce(pg, { fetch, months: ['202609'] });
  const doc = readFileSync(new URL('../docs/DB.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const sql = /```sql\n(create role chungyak_ro[\s\S]*?)```/.exec(doc)[1];
  assert.match(sql, /<비밀번호>/);
  assert.doesNotMatch(sql, /bypassrls/);
  await pg.exec(sql);
  // 마이그레이션을 다시 돌려도 권한과 정책이 남는다
  assert.equal(await migrate({ env: WRITE_ENV, connect: connectTo(pg), log: () => {} }), 0);
  assert.equal((await pg.query("select rolbypassrls as bypass from pg_roles where rolname = 'chungyak_ro'")).rows[0].bypass, false);
  await pg.exec('set role chungyak_ro');

  const calls = [];
  const next = '2026-11-12T03:00:00Z';
  const run = await runOnce(pg, {
    fetch, months: ['202609', '202608'], now: next, readOnly: true, calls,
  });
  assert.equal(run.line, 'db=ok hit=0 refreshed=4 stale=0 written=0 mode=read_only');
  assert.equal(calls.some((text) => /save_month|insert|update|delete/.test(text)), false);
  const same = await runOnce(pg, { fetch, months: ['202609'], readOnly: true });
  assert.equal(same.line, 'db=ok hit=2 refreshed=0 stale=0 written=0 mode=read_only');
  await pg.exec('set default_transaction_read_only = off');
  for (const text of ['delete from chungyak.trades', "insert into chungyak.fetch_ledger (kind, scope) values ('x', 'y')",
    "select chungyak.save_month('sale', '41450', '202609', '[]', 1, 9e12, 0, null)"]) {
    await assert.rejects(pg.query(text), { code: '42501' }, text);
  }
  await pg.exec('reset role');
  assert.equal(await countTrades(pg), 2);
});
