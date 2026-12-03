import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { keepPreviousLotto } from '../src/lotto.js';
import { run } from '../src/main.js';
import { buildProperties, createNotionStore, parseExistingPage } from '../src/notion-store.js';

// 로또 여부 열이 청약 등급으로 바뀐 DB(미머지 등급 브랜치의 실행이 바꿈)에서도 main이 저장하고 읽는지 가짜 fetch로 확인한다.
const THU_NOW = '2026-11-04T22:30:00Z';
const THU = '2026-11-05';
const OLD = '로또 여부';
const NEW = '청약 등급';
const fileConfig = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
// 재공급 시세 확인을 꺼서 시세 자료 없이도 로또로 판정되게 한다(test/notion-columns.test.js와 같다).
const CONFIG = { ...fileConfig, lotto: { ...fileConfig.lotto, triggerPriceCheck: { ...fileConfig.lotto.triggerPriceCheck, resupply: false } } };
const NOTION_CONFIG = { notion: { databaseTitle: '청약 정보', sourcesPageTitle: '청약 수집 소스' } };

const select = () => ({ type: 'select', select: {} });
const BASE_SCHEMA = {
  주택명: { type: 'title', title: {} },
  '고유 키': { type: 'rich_text', rich_text: {} },
  유형: select(),
  공급지역: select(),
  주소: { type: 'rich_text', rich_text: {} },
  '접수 시작일': { type: 'date', date: {} },
  '접수 종료일': { type: 'date', date: {} },
  '특별공급 접수일': { type: 'date', date: {} },
  '1순위 접수일': { type: 'date', date: {} },
  '2순위 접수일': { type: 'date', date: {} },
  당첨자발표일: { type: 'date', date: {} },
  '최고 분양가': { type: 'number', number: {} },
  '평균 분양가': { type: 'number', number: {} },
  '최저 분양가': { type: 'number', number: {} },
  '주택형별 분양가': { type: 'rich_text', rich_text: {} },
  '판단 주택형(㎡)': { type: 'number', number: {} },
  '접수 상태': select(),
  '추정 시세': { type: 'number', number: {} },
  '안전 마진': { type: 'number', number: {} },
  마진율: { type: 'number', number: {} },
  '시세 신뢰도': select(),
  '역 도보(분)': { type: 'number', number: {} },
  '추천 전형': select(),
  '추천 접수일': { type: 'date', date: {} },
  '판별 근거': { type: 'rich_text', rich_text: {} },
  '공고 링크': { type: 'url', url: {} },
  소스: select(),
  '마지막 수집일': { type: 'date', date: {} },
  '긴급 알림 발송일': { type: 'date', date: {} },
  관심: { type: 'checkbox', checkbox: {} },
};
const withColumns = (...names) => ({ ...BASE_SCHEMA, ...Object.fromEntries(names.map((name) => [name, select()])) });

// HOUSE_SECD 06(불법행위 재공급)은 시세 없이도 로또다.
const resupplyRow = {
  HOUSE_MANAGE_NO: '7',
  PBLANC_NO: '7',
  HOUSE_NM: '재공급 단지',
  HOUSE_SECD: '06',
  SUBSCRPT_AREA_CODE_NM: '서울',
  HSSPLY_ADRES: '서울특별시 강남구 역삼동 1',
  RCRIT_PBLANC_DE: '2026-11-01',
  SUBSCRPT_RCEPT_BGNDE: THU,
  SUBSCRPT_RCEPT_ENDDE: THU,
  PBLANC_URL: 'https://www.applyhome.co.kr/a',
};

const storedPage = (key, extra = {}) => ({
  id: `id-${key}`,
  properties: {
    '고유 키': { rich_text: [{ plain_text: key }] },
    '접수 시작일': { date: { start: THU } },
    '접수 종료일': { date: { start: THU } },
    ...extra,
  },
});
const labeled = (name, value) => ({ [name]: { select: { name: value } } });

// 실제 Notion처럼 DB에 없는 속성을 쓰는 행 요청은 400(notion_http_400)이다.
function notionFake({ properties, pages = [], intercept = () => null }) {
  const calls = [];
  const rejected = [];
  const fetch = async (url, init) => {
    const path = new URL(url).pathname.replace('/v1', '');
    const body = init.body ? JSON.parse(init.body) : null;
    const call = { method: init.method, path, body };
    calls.push(call);
    const replaced = intercept(call);
    if (replaced) return replaced;
    const rowWrite = (init.method === 'POST' && path === '/pages' && body.parent?.database_id) || (init.method === 'PATCH' && path.startsWith('/pages/'));
    if (rowWrite && Object.keys(body.properties ?? {}).some((name) => name !== 'title' && !properties[name])) {
      rejected.push(call);
      return Response.json({ object: 'error', code: 'validation_error' }, { status: 400 });
    }
    if (init.method === 'GET' && path.startsWith('/blocks/')) {
      return Response.json({
        results: [
          { id: 'db', type: 'child_database', child_database: { title: '청약 정보' } },
          { id: 'src', type: 'child_page', child_page: { title: '청약 수집 소스' } },
        ],
        has_more: false,
      });
    }
    if (init.method === 'GET' && path.startsWith('/databases/')) return Response.json({ id: 'db', properties });
    if (path.endsWith('/query')) return Response.json({ results: pages.map((page) => ({ ...page, archived: false })), has_more: false });
    return Response.json({ id: 'ok' });
  };
  return { calls, rejected, fetch };
}

const realStore = (fake) => createNotionStore({ key: 'k', parentPageId: 'parent', config: NOTION_CONFIG, sources: [], fetch: fake.fetch, minIntervalMs: 0, sleep: async () => {} });
const notice = () => ({ key: 'k1', name: 'n', typeLabel: 'APT', stages: [], overallStart: THU, overallEnd: THU });
// 공고 저장 요청만 본다(긴급 알림 발송일 같은 한 열짜리 갱신은 제외).
const rowWrites = (fake) => fake.calls.filter((call) => ((call.method === 'POST' && call.path === '/pages') || (call.method === 'PATCH' && call.path.startsWith('/pages/'))) && Object.hasOwn(call.body?.properties ?? {}, '고유 키'));
const schemaPatches = (fake) => fake.calls.filter((call) => call.method === 'PATCH' && call.path.startsWith('/databases/'));

function harness(fake) {
  const base = async (url) => {
    const text = String(url);
    if (text.includes('getRemndrLttotPblancDetail')) return Response.json({ totalCount: 1, data: [resupplyRow] });
    if (text.includes('getPblPvtRentLttotPblancDetail')) return Response.json({ totalCount: 0, data: [] });
    if (text.includes('api.odcloud.kr')) return Response.json({ totalCount: 0, data: [] });
    if (text.includes('apis.data.go.kr/1613000')) return new Response('<r><resultCode>000</resultCode><totalCount>0</totalCount></r>');
    return Response.json([{ dsList: [] }]);
  };
  const mails = [];
  const logs = [];
  return {
    mails,
    logs,
    env: { DATA_GO_KR_KEY: 'k', NOTION_KEY: 'k', CHUNGYAK_NOTION_PAGE_ID: 'parent' },
    deps: {
      fetch: async (url, init) => (String(url).includes('api.notion.com') ? fake.fetch(url, init) : base(url)),
      accessToken: 'token',
      sleep: async () => {},
      now: () => new Date(THU_NOW),
      log: (line) => logs.push(line),
      write: () => {},
      sendMail: async (mail) => { mails.push(mail); },
      sendKakao: async () => {},
      config: CONFIG,
    },
  };
}
const logLine = (h, prefix) => h.logs.find((line) => line.startsWith(prefix));
const errorMail = (h) => h.mails.find((mail) => mail.subject.includes('배치 오류'));

test('a database with only 청약 등급 is written and read under that name, without a 400', async () => {
  const fake = notionFake({ properties: withColumns(NEW), pages: [storedPage('7-7', labeled(NEW, '패스'))] });
  const h = harness(fake);
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  assert.deepEqual(fake.rejected, []);
  assert.equal(errorMail(h), undefined);
  assert.equal(logLine(h, 'errors='), 'errors=none');
  const written = rowWrites(fake).map((call) => call.body.properties);
  assert.ok(written.length > 0);
  for (const properties of written) {
    assert.ok(Object.hasOwn(properties, NEW));
    assert.equal(Object.hasOwn(properties, OLD), false);
  }
  // 값은 항상 기존 이름이다.
  assert.deepEqual(written[0][NEW], { select: { name: '로또' } });
  assert.equal(schemaPatches(fake).length, 0);
});

test('writing under the old name to a 청약 등급-only database is what produced notion_http_400', async () => {
  // 사고 재현: 가짜 Notion은 DB에 없는 속성을 쓰면 실제처럼 400을 돌려준다. 고친 스토어는 이 요청을 보내지 않는다.
  const fake = notionFake({ properties: withColumns(NEW) });
  const stale = buildProperties(notice(), { status: '아님' }, THU, { lotto: OLD });
  const response = await fake.fetch('https://api.notion.com/v1/pages', { method: 'POST', body: JSON.stringify({ parent: { database_id: 'db' }, properties: stale }) });
  assert.equal(response.status, 400);
  const store = realStore(fake);
  await store.init();
  await store.upsert(notice(), { status: '아님' }, null, THU);
  // 거절은 위에서 손으로 보낸 요청 한 건뿐이다. 스토어의 저장은 거절되지 않았다.
  assert.equal(fake.rejected.length, 1);
});

test('a database with only 로또 여부 behaves as before', async () => {
  const fake = notionFake({ properties: withColumns(OLD), pages: [storedPage('7-7', labeled(OLD, '아님'))] });
  const h = harness(fake);
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  assert.deepEqual(fake.rejected, []);
  assert.equal(logLine(h, 'errors='), 'errors=none');
  for (const call of rowWrites(fake)) {
    assert.deepEqual(call.body.properties[OLD], { select: { name: '로또' } });
    assert.equal(Object.hasOwn(call.body.properties, NEW), false);
  }
  assert.equal(schemaPatches(fake).length, 0);
});

test('when both columns exist 로또 여부 is used, 청약 등급 is left alone and only a count is logged', async () => {
  const fake = notionFake({
    properties: withColumns(OLD, NEW),
    pages: [storedPage('7-7', { ...labeled(OLD, '아님'), ...labeled(NEW, '로또청약') })],
  });
  const store = realStore(fake);
  await store.init();
  assert.deepEqual(store.schemaIssues(), []);
  assert.deepEqual(store.schemaWarnings(), ['notion_lotto_column_both']);
  // 읽기도 로또 여부 값이다(청약 등급의 로또청약이 아니다).
  assert.equal((await store.loadExisting()).get('7-7').lotto, '아님');
  await store.upsert(notice(), { status: '로또' }, null, THU);
  const written = rowWrites(fake)[0].body.properties;
  assert.deepEqual(written[OLD], { select: { name: '로또' } });
  assert.equal(Object.hasOwn(written, NEW), false);

  const fullRun = notionFake({ properties: withColumns(OLD, NEW), pages: [storedPage('7-7')] });
  const h = harness(fullRun);
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  assert.equal(errorMail(h), undefined);
  assert.equal(logLine(h, 'errors='), 'errors=none');
  assert.ok(logLine(h, 'market').includes(' soft=notion_lotto_column_both:1'), logLine(h, 'market'));
});

test('when the schema cannot be read only the lotto column is left out, other values are still written', async () => {
  const fake = notionFake({
    properties: withColumns(NEW),
    intercept: (call) => (call.method === 'GET' && call.path.startsWith('/databases/') ? new Response('', { status: 403 }) : null),
    pages: [storedPage('old', labeled(OLD, '로또')), storedPage('new', labeled(NEW, '로또청약'))],
  });
  const store = realStore(fake);
  await store.init();
  assert.deepEqual(store.schemaIssues(), ['notion_schema_read_failed']);
  // 이름을 모르므로 읽을 때는 두 이름을 모두 본다.
  const existing = await store.loadExisting();
  assert.equal(existing.get('old').lotto, '로또');
  assert.equal(existing.get('new').lotto, '로또');
  await store.upsert(notice(), { status: '로또', reason: '사유' }, null, THU);
  const written = rowWrites(fake)[0].body.properties;
  assert.equal(Object.hasOwn(written, OLD), false);
  assert.equal(Object.hasOwn(written, NEW), false);
  assert.deepEqual(written['판별 근거'], { rich_text: [{ type: 'text', text: { content: '사유' } }] });

  // 전체 실행도 400 없이 끝나고 스키마 읽기 실패만 보고한다.
  const fullRun = notionFake({
    properties: withColumns(NEW),
    intercept: (call) => (call.method === 'GET' && call.path.startsWith('/databases/') ? new Response('', { status: 403 }) : null),
  });
  const h = harness(fullRun);
  await run({ env: h.env, deps: h.deps });
  assert.deepEqual(fullRun.rejected, []);
  assert.equal(logLine(h, 'errors='), 'errors=notion_schema_read_failed:1');
});

test('new grade names are read as the internal status, and only the old values are ever written', async () => {
  const read = (name, value) => parseExistingPage({ id: 'p', properties: { '고유 키': { rich_text: [{ plain_text: 'k' }] }, ...labeled(name, value) } }, { lotto: NEW }).lotto;
  assert.equal(read(NEW, '로또청약'), '로또');
  for (const value of ['고려', '안전마진 없음', '패스']) assert.equal(read(NEW, value), '아님', value);
  assert.equal(read(NEW, '판정 보류'), '판별 불가');
  // 옛 값은 그대로다.
  for (const value of ['로또', '아님', '판별 불가', '대상 외', '확인 필요']) assert.equal(read(NEW, value), value, value);
  assert.equal(parseExistingPage({ id: 'p', properties: {} }, { lotto: NEW }).lotto, null);
  // 두 열이 있는 행도 고른 열만 본다.
  const both = { id: 'p', properties: { ...labeled(OLD, '아님'), ...labeled(NEW, '로또청약') } };
  assert.equal(parseExistingPage(both, { lotto: OLD }).lotto, '아님');
  assert.equal(parseExistingPage(both, { lotto: NEW }).lotto, '로또');
  // 열을 모르면(columns 없음) 로또 여부를 먼저 본다.
  assert.equal(parseExistingPage(both).lotto, '아님');
  assert.equal(parseExistingPage({ id: 'p', properties: labeled(NEW, '패스') }).lotto, '아님');

  // 기존 로직이 같은 값을 받는다: 판별 불가로 바뀌어도 저장된 로또(로또청약)는 유지된다.
  const previous = read(NEW, '로또청약');
  assert.equal(keepPreviousLotto({ status: '판별 불가', lookupFailed: true }, previous).status, '로또');
  assert.equal(keepPreviousLotto({ status: '판별 불가', lookupFailed: true }, read(NEW, '고려')).status, '판별 불가');

  // 쓰기는 등급 이름이 아니라 내부 판정이다.
  for (const status of ['로또', '아님', '판별 불가', '대상 외', '확인 필요']) {
    assert.deepEqual(buildProperties(notice(), { status }, THU, { lotto: NEW })[NEW], { select: { name: status } });
  }
  assert.equal(Object.hasOwn(buildProperties(notice(), { status: '로또' }, THU, { lotto: null }), OLD), false);
  // lotto가 없는 옛 호출은 기본 이름으로 쓴다.
  assert.deepEqual(buildProperties(notice(), { status: '로또' }, THU)[OLD], { select: { name: '로또' } });
});

test('a stored 로또청약 row is loaded as 로또 by the store', async () => {
  const fake = notionFake({ properties: withColumns(NEW), pages: [storedPage('7-7', labeled(NEW, '로또청약'))] });
  const store = realStore(fake);
  await store.init();
  const existing = await store.loadExisting();
  assert.equal(existing.get('7-7').lotto, '로또');
});

test('the dry-run reader (no schema read) sees stored values under either name', async () => {
  const fake = notionFake({ properties: {}, pages: [storedPage('a', labeled(NEW, '고려')), storedPage('b', labeled(OLD, '로또'))] });
  const store = realStore(fake);
  await store.init({ createMissing: false });
  const existing = await store.loadExisting();
  assert.equal(existing.get('a').lotto, '아님');
  assert.equal(existing.get('b').lotto, '로또');
  assert.ok(!fake.calls.some((call) => call.method === 'GET' && call.path === '/databases/db'));
  assert.ok(!fake.calls.some((call) => call.method === 'PATCH'));
});

test('a new database still creates 로또 여부 and not 청약 등급', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    const path = new URL(url).pathname.replace('/v1', '');
    calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : null });
    if (init.method === 'GET') return Response.json({ results: [], has_more: false });
    return Response.json({ id: 'db' });
  };
  await createNotionStore({ key: 'k', parentPageId: 'parent', config: NOTION_CONFIG, sources: [], fetch, minIntervalMs: 0, sleep: async () => {} }).init();
  const created = calls.find((call) => call.method === 'POST' && call.path === '/databases');
  assert.ok(Object.hasOwn(created.body.properties, OLD));
  assert.equal(Object.hasOwn(created.body.properties, NEW), false);
  assert.deepEqual(created.body.properties[OLD].select.options.map((option) => option.name), ['로또', '아님', '판별 불가', '대상 외', '확인 필요']);
});

// select가 아닌 속성이나 아예 없는 열에 쓰면 모든 행이 400이다. 이 열만 빼고 저장하고 오류 메일로 알린다.
for (const [label, extra] of [
  ['neither column exists', {}],
  ['로또 여부 is not a select and 청약 등급 is missing', { [OLD]: { type: 'rich_text', rich_text: {} } }],
  ['청약 등급 is not a select and 로또 여부 is missing', { [NEW]: { type: 'number', number: {} } }],
  ['both exist but neither is a select', { [OLD]: { type: 'rich_text', rich_text: {} }, [NEW]: { type: 'number', number: {} } }],
]) {
  test(`${label}: the lotto column is left out, nothing is rejected and notion_lotto_column_missing is reported`, async () => {
    const properties = { ...BASE_SCHEMA, ...extra };
    const fake = notionFake({ properties });
    const store = realStore(fake);
    await store.init();
    assert.deepEqual(store.schemaIssues(), ['notion_lotto_column_missing']);
    assert.deepEqual(store.schemaWarnings(), []);
    await store.upsert(notice(), { status: '로또', reason: '사유' }, null, THU);
    const written = rowWrites(fake)[0].body.properties;
    assert.equal(Object.hasOwn(written, OLD), false);
    assert.equal(Object.hasOwn(written, NEW), false);
    assert.ok(Object.hasOwn(written, '판별 근거'));
    assert.equal(schemaPatches(fake).length, 0);
    assert.deepEqual(fake.rejected, []);

    const fullRun = notionFake({ properties, pages: [storedPage('7-7', labeled(OLD, '로또'))] });
    const h = harness(fullRun);
    await run({ env: h.env, deps: h.deps });
    assert.deepEqual(fullRun.rejected, []);
    assert.equal(logLine(h, 'errors='), 'errors=notion_lotto_column_missing:1');
    assert.ok(errorMail(h).text.includes('notion_lotto_column_missing'));
    assert.ok(rowWrites(fullRun).length > 0);
  });
}

test('a row whose chosen column is empty still shows the status stored under the other name', () => {
  const row = (properties) => ({ id: 'p', properties });
  assert.equal(parseExistingPage(row(labeled(NEW, '로또청약')), { lotto: OLD }).lotto, '로또');
  assert.equal(parseExistingPage(row(labeled(OLD, '로또')), { lotto: NEW }).lotto, '로또');
  assert.equal(parseExistingPage(row({}), { lotto: OLD }).lotto, null);
  // 고른 열에 값이 있으면 그 값이 먼저다.
  assert.equal(parseExistingPage(row({ ...labeled(OLD, '아님'), ...labeled(NEW, '로또청약') }), { lotto: OLD }).lotto, '아님');
});
