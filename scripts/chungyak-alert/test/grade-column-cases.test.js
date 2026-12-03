import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gradeFromStored, statusFromStored } from '../src/grade.js';
import { keepPreviousLotto } from '../src/lotto.js';
import { run, selectUrgent, selectWeekly } from '../src/main.js';
import { buildWeeklyMail } from '../src/notify-gmail.js';
import { createNotionStore, parseExistingPage } from '../src/notion-store.js';

// 청약 등급 열의 DB 상태별 동작(#33 핫픽스가 막던 notion_http_400 유형)과 옛 값이 섞인 열 읽기.
// 가짜 Notion은 실제처럼 DB에 없는 속성이나 다른 타입의 속성에 쓰는 행 요청을 400으로 거절하고, 스키마 변경(이름 변경, 추가, 선택지 교체)을 반영한다.
const THU_NOW = '2026-11-04T22:30:00Z';
const THU = '2026-11-05';
const OLD = '로또 여부';
const NEW = '청약 등급';
const GRADES = ['로또', '시세차익형', '실거주형', '패스', '보류'];
// 2026-12 이전 등급 값. 운영 DB의 `청약 등급` 열에 선택지와 저장 값으로 남아 있다.
const PREV_GRADES = ['로또청약', '고려', '안전마진 없음', '패스', '판정 보류'];
const OLD_VALUES = ['로또', '아님', '확인 필요', '판별 불가', '대상 외'];
// 옛 값 선택지만 있는 열에 이번 실행이 더하는 등급(로또는 이미 있다).
const ADDED = GRADES.filter((name) => !OLD_VALUES.includes(name));
const fileConfig = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
// 재공급 시세 확인을 꺼서 시세 자료 없이도 로또로 판정되게 한다(test/notion-columns.test.js와 같다).
const CONFIG = { ...fileConfig, lotto: { ...fileConfig.lotto, triggerPriceCheck: { ...fileConfig.lotto.triggerPriceCheck, resupply: false } } };
const NOTION_CONFIG = { notion: { databaseTitle: '청약 정보', sourcesPageTitle: '청약 수집 소스' } };

const select = (options) => ({ type: 'select', select: options ? { options } : {} });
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
  '등급 사유': { type: 'rich_text', rich_text: {} },
};
// 옛 값 선택지(id와 사용자 색이 있음)만 있는 열. 운영 DB의 `청약 등급`은 이 열의 이름만 바뀐 것이다.
const oldOptions = () => OLD_VALUES.map((name, index) => ({ id: `o${index}`, name, color: 'blue' }));
// 운영 DB처럼 옛 값 선택지, 예전 등급 선택지와 새 등급 선택지가 섞인 열(이번 변경 뒤의 모습).
const mixedOptions = () => [...new Set([...OLD_VALUES, ...PREV_GRADES, ...GRADES])].map((name, index) => ({ id: `g${index}`, name, color: 'purple' }));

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

// 행 쓰기: 데이터베이스에 행을 만들거나 기존 행의 속성을 고치는 요청. 상태 페이지 제목 갱신(title)과 휴지통 이동(속성 없음)은 뺀다.
const isRowWrite = ({ method, path, body }) => (method === 'POST' && path === '/pages' && Boolean(body?.parent?.database_id))
  || (method === 'PATCH' && path.startsWith('/pages/') && Boolean(body?.properties) && !Object.hasOwn(body.properties, 'title'));

function strictNotion({ properties, pages = [], intercept = () => null }) {
  const calls = [];
  const rejected = [];
  const state = { properties: structuredClone(properties) };
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace('/v1', '');
    const body = init.body ? JSON.parse(init.body) : null;
    const call = { method: init.method, path, body };
    calls.push(call);
    const replaced = intercept(call, state);
    if (replaced) return replaced;
    if (isRowWrite(call)) {
      // 실제 Notion: 없는 속성이나 다른 타입 값은 validation_error 400이다.
      const bad = Object.entries(body.properties).some(([name, value]) => state.properties[name]?.type !== Object.keys(value)[0]);
      if (bad) {
        rejected.push(call);
        return Response.json({ object: 'error', code: 'validation_error' }, { status: 400 });
      }
      return Response.json({ id: 'row' });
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
    if (init.method === 'GET' && path === '/databases/db') return Response.json({ id: 'db', properties: state.properties });
    if (init.method === 'PATCH' && path === '/databases/db') {
      for (const [name, change] of Object.entries(body.properties)) {
        if (change.name) {
          if (state.properties[change.name]) return new Response('', { status: 400 });
          state.properties[change.name] = state.properties[name];
          delete state.properties[name];
        } else if (change.select && state.properties[name]) {
          // 선택지 목록은 보낸 것으로 교체된다. 보내지 않은 선택지는 지워진다.
          state.properties[name] = { ...state.properties[name], select: change.select };
        } else {
          state.properties[name] = { type: Object.keys(change)[0], ...change };
        }
      }
      return Response.json({ id: 'db' });
    }
    if (path === '/databases/db/query') return Response.json({ results: pages.map((page) => ({ ...page, archived: false })), has_more: false });
    return Response.json({ id: 'ok' });
  };
  return { calls, rejected, fetch, state };
}

const storeOf = (fake) => createNotionStore({ key: 'k', parentPageId: 'parent', config: NOTION_CONFIG, sources: [], fetch: fake.fetch, minIntervalMs: 0, sleep: async () => {} });
const notice = () => ({ key: 'k1', name: 'n', typeLabel: 'APT', stages: [], overallStart: THU, overallEnd: THU });
const rowWrites = (fake) => fake.calls.filter((call) => isRowWrite(call) && Object.hasOwn(call.body.properties, '고유 키'));
const schemaPatches = (fake) => fake.calls.filter((call) => call.method === 'PATCH' && call.path === '/databases/db').map((call) => call.body.properties);
const optionNames = (fake, name) => fake.state.properties[name].select.options.map((option) => option.name);
const PATCH_DENIED = (call) => (call.method === 'PATCH' && call.path === '/databases/db' ? new Response('', { status: 403 }) : null);
const SCHEMA_UNREADABLE = (call) => (call.method === 'GET' && call.path === '/databases/db' ? new Response('', { status: 403 }) : null);

function harness(fake, argv = []) {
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
  const kakao = [];
  return {
    mails,
    logs,
    kakao,
    go: () => run({
      argv,
      env: { DATA_GO_KR_KEY: 'k', NOTION_KEY: 'k', CHUNGYAK_NOTION_PAGE_ID: 'parent' },
      deps: {
        fetch: async (url, init) => (String(url).includes('api.notion.com') ? fake.fetch(url, init) : base(url)),
        accessToken: 'token',
        sleep: async () => {},
        now: () => new Date(THU_NOW),
        log: (line) => logs.push(line),
        write: () => {},
        sendMail: async (mail) => { mails.push(mail); },
        sendKakao: async (message) => { kakao.push(message); },
        config: CONFIG,
      },
    }),
  };
}
const logLine = (h, prefix) => h.logs.find((line) => line.startsWith(prefix));
const errorMail = (h) => h.mails.find((mail) => mail.subject.includes('배치 오류'));

test('the strict fake rejects a write to a missing column or a column of another type, as Notion does', async () => {
  const fake = strictNotion({ properties: { ...BASE_SCHEMA, [NEW]: { type: 'number', number: {} } } });
  const post = (properties) => fake.fetch('https://api.notion.com/v1/pages', { method: 'POST', body: JSON.stringify({ parent: { database_id: 'db' }, properties }) });
  assert.equal((await post({ [OLD]: { select: { name: '로또' } } })).status, 400);
  assert.equal((await post({ [NEW]: { select: { name: '로또' } } })).status, 400);
  assert.equal((await post({ '판별 근거': { rich_text: [] } })).status, 200);
  assert.equal(fake.rejected.length, 2);
});

// (a) 현재 운영 상태: `청약 등급`만 있고 옛 값과 등급 값 선택지가 섞여 있다.
test('case a, only 청약 등급 (production): no rename, grade values are written there, every old option survives, no 400', async () => {
  const fake = strictNotion({ properties: { ...BASE_SCHEMA, [NEW]: { id: 'p1', ...select(oldOptions()) } } });
  const store = storeOf(fake);
  await store.init();
  // 이름 변경은 없고, 없는 등급 선택지만 더한다. 옛 값 선택지는 id 그대로 모두 보낸다.
  const patches = schemaPatches(fake);
  assert.equal(patches.length, 1);
  assert.equal(patches.some((patch) => Object.values(patch).some((change) => change.name)), false);
  assert.deepEqual(patches[0][NEW].select.options.slice(0, 5), oldOptions());
  assert.deepEqual(optionNames(fake, NEW), [...OLD_VALUES, ...ADDED]);
  assert.deepEqual(store.schemaIssues(), []);
  assert.deepEqual(store.schemaWarnings(), []);
  await store.upsert(notice(), { status: '아님', grade: '실거주형', reason: 'r' }, null, THU);
  const written = rowWrites(fake)[0].body.properties;
  assert.deepEqual(written[NEW], { select: { name: '실거주형' } });
  assert.equal(Object.hasOwn(written, OLD), false);
  assert.deepEqual(fake.rejected, []);

  // 등급 선택지가 이미 모두 있는 운영 상태는 스키마를 건드리지 않는다.
  const settled = strictNotion({ properties: { ...BASE_SCHEMA, [NEW]: select(mixedOptions()) } });
  await storeOf(settled).init();
  assert.deepEqual(schemaPatches(settled), []);
});

test('case a, full run: a 청약 등급-only database with mixed stored values runs without 400 and writes the grade', async () => {
  const fake = strictNotion({ properties: { ...BASE_SCHEMA, [NEW]: select(mixedOptions()) }, pages: [storedPage('7-7', labeled(NEW, '로또'))] });
  const h = harness(fake);
  assert.equal(await h.go(), 0);
  assert.deepEqual(fake.rejected, []);
  assert.equal(errorMail(h), undefined);
  assert.equal(logLine(h, 'errors='), 'errors=none');
  const writes = rowWrites(fake);
  assert.ok(writes.length > 0);
  for (const call of writes) assert.equal(Object.hasOwn(call.body.properties, OLD), false);
  assert.deepEqual(writes[0].body.properties[NEW], { select: { name: '로또' } });
  assert.deepEqual(schemaPatches(fake), []);
});

// (b) `로또 여부`만 있음: 이름을 바꾸고 새 이름에 쓴다. 이름 변경이 실패하면 옛 이름에 등급 값을 쓴다.
test('case b, only 로또 여부: renamed to 청약 등급 keeping old options, and written there', async () => {
  const fake = strictNotion({ properties: { ...BASE_SCHEMA, [OLD]: { id: 'p1', ...select(oldOptions()) } } });
  const store = storeOf(fake);
  await store.init();
  assert.deepEqual(schemaPatches(fake)[0], { [OLD]: { name: NEW } });
  assert.equal(fake.state.properties[OLD], undefined);
  assert.equal(fake.state.properties[NEW].id, 'p1');
  assert.deepEqual(optionNames(fake, NEW), [...OLD_VALUES, ...ADDED]);
  await store.upsert(notice(), { status: '로또', grade: '로또', reason: 'r' }, null, THU);
  assert.deepEqual(rowWrites(fake)[0].body.properties[NEW], { select: { name: '로또' } });
  assert.deepEqual(fake.rejected, []);
});

test('case b, rename refused: grade values are written under 로또 여부, notion_rename_failed is reported, no 400', async () => {
  const fake = strictNotion({ properties: { ...BASE_SCHEMA, [OLD]: select(oldOptions()) }, intercept: PATCH_DENIED });
  const store = storeOf(fake);
  await store.init();
  assert.deepEqual(store.schemaIssues(), ['notion_rename_failed']);
  await store.upsert(notice(), { status: '아님', grade: '패스', reason: 'r' }, null, THU);
  const written = rowWrites(fake)[0].body.properties;
  assert.deepEqual(written[OLD], { select: { name: '패스' } });
  assert.equal(Object.hasOwn(written, NEW), false);
  assert.deepEqual(fake.rejected, []);

  const fullRun = strictNotion({ properties: { ...BASE_SCHEMA, [OLD]: select(oldOptions()) }, intercept: PATCH_DENIED, pages: [storedPage('7-7', labeled(OLD, '아님'))] });
  const h = harness(fullRun);
  await h.go();
  assert.deepEqual(fullRun.rejected, []);
  assert.equal(logLine(h, 'errors='), 'errors=notion_rename_failed:1');
  assert.ok(rowWrites(fullRun).length > 0);
  for (const call of rowWrites(fullRun)) assert.equal(Object.hasOwn(call.body.properties, NEW), false);
});

// (c) 둘 다 있음: `청약 등급`을 쓰고 옛 열은 두며, 오류 메일 없이 건수만 남긴다.
test('case c, both columns: 청약 등급 is used, 로또 여부 is left alone, only a soft count is logged', async () => {
  const fake = strictNotion({
    properties: { ...BASE_SCHEMA, [OLD]: { id: 'old', ...select(oldOptions()) }, [NEW]: select(mixedOptions()) },
    pages: [storedPage('7-7', { ...labeled(OLD, '로또'), ...labeled(NEW, '패스') })],
  });
  const store = storeOf(fake);
  await store.init();
  assert.deepEqual(schemaPatches(fake), []);
  assert.deepEqual(store.schemaIssues(), []);
  assert.deepEqual(store.schemaWarnings(), ['notion_lotto_column_both']);
  // 읽기도 청약 등급이 먼저다.
  assert.equal((await store.loadExisting()).get('7-7').lotto, '아님');
  await store.upsert(notice(), { status: '로또', grade: '로또', reason: 'r' }, null, THU);
  const written = rowWrites(fake)[0].body.properties;
  assert.deepEqual(written[NEW], { select: { name: '로또' } });
  assert.equal(Object.hasOwn(written, OLD), false);
  assert.equal(fake.state.properties[OLD].id, 'old');

  const fullRun = strictNotion({ properties: { ...BASE_SCHEMA, [OLD]: select(oldOptions()), [NEW]: select(mixedOptions()) }, pages: [storedPage('7-7')] });
  const h = harness(fullRun);
  assert.equal(await h.go(), 0);
  assert.deepEqual(fullRun.rejected, []);
  assert.equal(errorMail(h), undefined);
  assert.equal(logLine(h, 'errors='), 'errors=none');
  assert.ok(logLine(h, 'market').includes('notion_lotto_column_both:1'), logLine(h, 'market'));
});

// (d) select인 `청약 등급`이 없고 이름 변경도 할 수 없는 경우. 쓸 수 있는 열이 없으면 이 열만 빼고 저장하고 오류를 남긴다.
for (const [label, extra] of [
  ['청약 등급 is not a select and 로또 여부 is missing', { [NEW]: { type: 'number', number: {} } }],
  ['청약 등급 is not a select and 로또 여부 is a select', { [NEW]: { type: 'rich_text', rich_text: {} }, [OLD]: select(oldOptions()) }],
  ['both exist and neither is a select', { [NEW]: { type: 'number', number: {} }, [OLD]: { type: 'rich_text', rich_text: {} } }],
]) {
  test(`case d, ${label}: the grade column is left out, nothing is rejected and notion_grade_column_missing is reported`, async () => {
    const properties = { ...BASE_SCHEMA, ...extra };
    const fake = strictNotion({ properties });
    const store = storeOf(fake);
    await store.init();
    assert.deepEqual(store.schemaIssues(), ['notion_grade_column_missing']);
    assert.deepEqual(schemaPatches(fake), []);
    await store.upsert(notice(), { status: '로또', grade: '로또', reason: '사유' }, null, THU);
    const written = rowWrites(fake)[0].body.properties;
    assert.equal(Object.hasOwn(written, NEW), false);
    assert.equal(Object.hasOwn(written, OLD), false);
    assert.ok(Object.hasOwn(written, '판별 근거'));
    assert.deepEqual(fake.rejected, []);

    const fullRun = strictNotion({ properties, pages: [storedPage('7-7')] });
    const h = harness(fullRun);
    await h.go();
    assert.deepEqual(fullRun.rejected, []);
    assert.equal(logLine(h, 'errors='), 'errors=notion_grade_column_missing:1');
    assert.ok(errorMail(h).text.includes('notion_grade_column_missing'));
    assert.ok(rowWrites(fullRun).length > 0);
  });
}

test('case d, neither column exists: 청약 등급 is added and written; if adding is refused the column is left out without a 400', async () => {
  for (const extra of [{}, { [OLD]: { type: 'rich_text', rich_text: {} } }]) {
    const fake = strictNotion({ properties: { ...BASE_SCHEMA, ...extra } });
    const store = storeOf(fake);
    await store.init();
    assert.equal(fake.state.properties[NEW].type, 'select');
    await store.upsert(notice(), { status: '로또', grade: '로또', reason: 'r' }, null, THU);
    assert.deepEqual(rowWrites(fake)[0].body.properties[NEW], { select: { name: '로또' } });
    assert.deepEqual(fake.rejected, []);
  }

  const denied = strictNotion({ properties: BASE_SCHEMA, intercept: PATCH_DENIED });
  const store = storeOf(denied);
  await store.init();
  assert.deepEqual(store.schemaIssues(), ['notion_property_add_failed']);
  await store.upsert(notice(), { status: '로또', grade: '로또', reason: 'r' }, null, THU);
  assert.equal(Object.hasOwn(rowWrites(denied)[0].body.properties, NEW), false);
  assert.deepEqual(denied.rejected, []);

  const fullRun = strictNotion({ properties: BASE_SCHEMA, intercept: PATCH_DENIED, pages: [storedPage('7-7')] });
  const h = harness(fullRun);
  await h.go();
  assert.deepEqual(fullRun.rejected, []);
  assert.equal(logLine(h, 'errors='), 'errors=notion_property_add_failed:1');
});

// (e) 스키마 읽기 실패: 이름을 모르므로 이 열만 빼고 저장한다. 읽기는 두 이름을 모두 본다.
test('case e, unreadable schema: the grade column is left out, other values are written, rows under either name are still read', async () => {
  for (const extra of [{ [NEW]: select(mixedOptions()) }, { [OLD]: select(oldOptions()) }]) {
    const fake = strictNotion({
      properties: { ...BASE_SCHEMA, ...extra },
      intercept: SCHEMA_UNREADABLE,
      pages: [storedPage('old', labeled(OLD, '로또')), storedPage('new', labeled(NEW, '로또청약'))],
    });
    const store = storeOf(fake);
    await store.init();
    assert.deepEqual(store.schemaIssues(), ['notion_schema_read_failed']);
    const existing = await store.loadExisting();
    assert.equal(existing.get('old').lotto, '로또');
    assert.equal(existing.get('new').lotto, '로또');
    await store.upsert(notice(), { status: '로또', grade: '로또', reason: '사유' }, null, THU);
    const written = rowWrites(fake)[0].body.properties;
    assert.equal(Object.hasOwn(written, NEW), false);
    assert.equal(Object.hasOwn(written, OLD), false);
    assert.deepEqual(written['판별 근거'], { rich_text: [{ type: 'text', text: { content: '사유' } }] });
    assert.deepEqual(fake.rejected, []);
    assert.deepEqual(schemaPatches(fake), []);
  }

  const fullRun = strictNotion({ properties: { ...BASE_SCHEMA, [NEW]: select(mixedOptions()) }, intercept: SCHEMA_UNREADABLE });
  const h = harness(fullRun);
  await h.go();
  assert.deepEqual(fullRun.rejected, []);
  assert.equal(logLine(h, 'errors='), 'errors=notion_schema_read_failed:1');
});

// 운영 DB의 `청약 등급` 열에는 핫픽스(#33)가 쓴 옛 판정 값과 등급 값이 섞여 있다.
test('mixed values: every old value and every grade in 청약 등급 is read as the right internal status and grade', () => {
  const expected = {
    로또: ['로또', '로또'],
    아님: ['아님', null],
    '확인 필요': ['확인 필요', '보류'],
    '판별 불가': ['판별 불가', '보류'],
    '대상 외': ['대상 외', '보류'],
    로또청약: ['로또', '로또'],
    고려: ['아님', '실거주형'],
    '안전마진 없음': ['아님', '실거주형'],
    패스: ['아님', '패스'],
    '판정 보류': ['판별 불가', '보류'],
    '직접 확인': ['판별 불가', '보류'],
    시세차익형: ['아님', '시세차익형'],
    실거주형: ['아님', '실거주형'],
    보류: ['판별 불가', '보류'],
  };
  for (const [value, [status, grade]] of Object.entries(expected)) {
    assert.equal(statusFromStored(value), status, value);
    assert.equal(gradeFromStored(value), grade, value);
    for (const column of [NEW, OLD]) {
      const row = parseExistingPage({ id: 'p', properties: labeled(column, value) });
      assert.deepEqual([row.lotto, row.grade], [status, grade], `${column} ${value}`);
    }
  }
  assert.equal(statusFromStored(null), null);
  assert.equal(gradeFromStored('엉뚱한 값'), null);
});

test('mixed values: keepPreviousLotto keeps an old 로또 and a 로또청약 alike, and not 패스 or old 아님', () => {
  const stored = (value) => parseExistingPage({ id: 'p', properties: labeled(NEW, value) }).lotto;
  const failed = { status: '판별 불가', lookupFailed: true, reason: '조회 실패' };
  assert.equal(keepPreviousLotto(failed, stored('로또')).status, '로또');
  assert.equal(keepPreviousLotto(failed, stored('로또청약')).status, '로또');
  for (const value of ['패스', '고려', '아님', '판정 보류', '시세차익형', '실거주형', '보류']) assert.equal(keepPreviousLotto(failed, stored(value)).status, '판별 불가', value);
});

test('mixed values: an urgent alert already sent today is not sent again whether the row holds an old value or a grade', async () => {
  const regions = CONFIG.alertRegions ?? ['서울'];
  const record = (urgentDate) => ({ notice: { key: 'k', region: regions[0], stages: [{ name: '1순위', start: THU }] }, status: '로또', urgentDate });
  assert.equal(selectUrgent([record(THU)], THU, regions).length, 0);
  assert.equal(selectUrgent([record(null)], THU, regions).length, 1);

  // 전체 실행: 저장된 행이 옛 값 로또든 등급 로또청약이든 오늘 이미 보냈으면 다시 보내지 않고, 아니면 한 번 보낸다.
  for (const value of ['로또', '로또청약']) {
    const sent = strictNotion({ properties: { ...BASE_SCHEMA, [NEW]: select(mixedOptions()) }, pages: [storedPage('7-7', { ...labeled(NEW, value), '긴급 알림 발송일': { date: { start: THU } } })] });
    const already = harness(sent);
    await already.go();
    assert.equal(already.kakao.length, 0, value);
    assert.deepEqual(sent.rejected, []);

    const fresh = strictNotion({ properties: { ...BASE_SCHEMA, [NEW]: select(mixedOptions()) }, pages: [storedPage('7-7', labeled(NEW, value))] });
    const once = harness(fresh);
    await once.go();
    assert.equal(once.kakao.length, 1, value);
    assert.equal(logLine(once, 'errors='), 'errors=none');
    assert.deepEqual(fresh.rejected, []);
  }
});

test('mixed values: the weekly mail places rows that hold old values or grades, and an old 아님 goes to 보류', () => {
  const regions = ['서울'];
  const week = [{ name: '접수', start: THU, end: THU }];
  const records = ['로또', '아님', '확인 필요', '로또청약', '고려', '패스'].map((value, index) => {
    const row = parseExistingPage({ id: `p${index}`, properties: labeled(NEW, value) });
    return { notice: { key: `k${index}`, name: `합성${index}`, region: '서울', typeLabel: 'APT', stages: week }, status: row.lotto, grade: row.grade };
  });
  const items = selectWeekly(records, '2026-11-02', '2026-11-08', regions);
  assert.equal(items.length, 6);
  const mail = buildWeeklyMail({ items, monday: '2026-11-02', sunday: '2026-11-08' });
  assert.ok(mail.html.includes('<h3>로또 2건</h3>'), mail.html);
  // 옛 고려는 실거주형이다.
  assert.ok(mail.html.includes('<h3>실거주형 1건</h3>'));
  // 옛 아님(등급 모름)과 확인 필요는 보류다. 패스는 싣지 않는다.
  assert.ok(mail.html.includes('<h3>보류 2건</h3>'));
  assert.ok(mail.html.includes('패스 1건은 싣지 않았습니다.'));
  assert.equal(mail.subject, '[청약] 금주 일정 2026-11-02 ~ 2026-11-08 (5건)');
});

// 드라이런은 스키마를 읽지도 바꾸지도 않는다(이름 변경, 선택지 PATCH, 행 쓰기 없음).
test('dry-run never changes the schema: no rename, no option patch and no row write, on a 로또 여부-only or 청약 등급 database', async () => {
  for (const extra of [{ [OLD]: select(oldOptions()) }, { [NEW]: select(oldOptions()) }]) {
    const fake = strictNotion({ properties: { ...BASE_SCHEMA, ...extra }, pages: [storedPage('7-7', labeled(Object.keys(extra)[0], '로또'))] });
    const h = harness(fake, ['--dry-run']);
    assert.equal(await h.go(), 0);
    assert.deepEqual(schemaPatches(fake), []);
    assert.deepEqual(fake.calls.filter((call) => call.method === 'PATCH' || (call.method === 'POST' && !call.path.endsWith('/query'))), []);
    assert.ok(!fake.calls.some((call) => call.method === 'GET' && call.path === '/databases/db'));
    assert.deepEqual(Object.keys(fake.state.properties).filter((name) => name === OLD || name === NEW), Object.keys(extra));
    assert.ok(logLine(h, 'dry-run').includes('grade_lotto=1'), logLine(h, 'dry-run'));
  }
});

// 등급 사유 열(rich_text). 표시용이라 문제가 있어도 soft 경고만 남기고 그 열만 빼고 쓴다(400 없음).
const REASON = '등급 사유';
const withoutReason = () => {
  const properties = { ...BASE_SCHEMA, [NEW]: select(mixedOptions()) };
  delete properties[REASON];
  return properties;
};

test('등급 사유: a missing column is added and written', async () => {
  const fake = strictNotion({ properties: withoutReason() });
  const store = storeOf(fake);
  await store.init();
  assert.deepEqual(schemaPatches(fake), [{ [REASON]: { rich_text: {} } }]);
  assert.deepEqual(store.schemaWarnings(), []);
  await store.upsert(notice(), { status: '아님', grade: '실거주형', gradeReason: '안전 마진 -0.2억, 마진율 -4.6%', reason: 'r' }, null, THU);
  assert.deepEqual(rowWrites(fake)[0].body.properties[REASON], { rich_text: [{ type: 'text', text: { content: '안전 마진 -0.2억, 마진율 -4.6%' } }] });
  assert.deepEqual(fake.rejected, []);
});

test('등급 사유: a mistyped column is left alone and not written (soft warning, no 400)', async () => {
  const fake = strictNotion({ properties: { ...withoutReason(), [REASON]: select() } });
  const store = storeOf(fake);
  await store.init();
  assert.deepEqual(schemaPatches(fake), []);
  assert.deepEqual(store.schemaIssues(), []);
  assert.deepEqual(store.schemaWarnings(), ['notion_grade_reason_mistyped']);
  await store.upsert(notice(), { status: '아님', grade: '패스', gradeReason: '안전 마진 -1억', reason: 'r' }, null, THU);
  const written = rowWrites(fake)[0].body.properties;
  assert.equal(Object.hasOwn(written, REASON), false);
  assert.deepEqual(written[NEW], { select: { name: '패스' } });
  assert.deepEqual(fake.rejected, []);
});

test('등급 사유: a refused add or an unreadable schema skips the column with a soft warning', async () => {
  const refused = strictNotion({ properties: withoutReason(), intercept: PATCH_DENIED });
  const store = storeOf(refused);
  await store.init();
  assert.ok(store.schemaWarnings().includes('notion_grade_reason_add_failed'), JSON.stringify(store.schemaWarnings()));
  await store.upsert(notice(), { status: '아님', grade: '보류', gradeReason: '시세 근거 약함', reason: 'r' }, null, THU);
  assert.equal(Object.hasOwn(rowWrites(refused)[0].body.properties, REASON), false);
  assert.deepEqual(refused.rejected, []);

  const unreadable = strictNotion({ properties: { ...BASE_SCHEMA, [NEW]: select(mixedOptions()) }, intercept: SCHEMA_UNREADABLE });
  const blind = storeOf(unreadable);
  await blind.init();
  assert.ok(blind.schemaWarnings().includes('notion_grade_reason_unavailable'));
  await blind.upsert(notice(), { status: '아님', grade: '보류', gradeReason: '시세 근거 약함', reason: 'r' }, null, THU);
  assert.equal(Object.hasOwn(rowWrites(unreadable)[0].body.properties, REASON), false);
});

test('등급 사유: a mistyped column in a full run is a soft warning, not an error mail', async () => {
  const fake = strictNotion({ properties: { ...withoutReason(), [REASON]: { type: 'number', number: {} } } });
  const h = harness(fake);
  assert.equal(await h.go(), 0);
  assert.deepEqual(fake.rejected, []);
  assert.equal(errorMail(h), undefined);
  assert.equal(logLine(h, 'errors='), 'errors=none');
  assert.ok(h.logs.some((line) => line.includes('notion_grade_reason_mistyped')), h.logs.join('\n'));
  // 드라이런은 열을 더하지 않는다.
  const dry = strictNotion({ properties: withoutReason() });
  const d = harness(dry, ['--dry-run']);
  assert.equal(await d.go(), 0);
  assert.deepEqual(schemaPatches(dry), []);
  assert.deepEqual(rowWrites(dry), []);
});
