import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { carriedRecords, carriedStages, dedupeNotices, parseFlags, run, selectUrgent, selectWeekly, shouldSendWeekly } from '../src/main.js';
import { refreshKakaoToken, runRefresh } from '../src/kakao-refresh.js';
import { buildErrorMail, buildWeeklyMail, createGmailSender } from '../src/notify-gmail.js';
import { buildKakaoText, sendKakaoMemo } from '../src/notify-kakao.js';
import { buildProperties, createNotionStore, parseExistingPage } from '../src/notion-store.js';

const THU = '2026-11-05';
// 이미 이름을 바꾼 청약 등급 열. 등급 선택지가 모두 있어 배치가 스키마를 고치지 않는다.
const GRADE_PROP = { type: 'select', select: { options: ['로또', '시세차익형', '실거주형', '패스', '보류'].map((name) => ({ name })) } };
const MARKET_SCHEMA = { '안전 마진': { type: 'number', number: {} }, 마진율: { type: 'number', number: {} }, '시세 신뢰도': { type: 'select', select: {} }, '역 도보(분)': { type: 'number', number: {} }, '평균 분양가': { type: 'number', number: {} }, '최저 분양가': { type: 'number', number: {} }, '주택형별 분양가': { type: 'rich_text', rich_text: {} }, '판단 주택형(㎡)': { type: 'number', number: {} }, '접수 상태': { type: 'select', select: {} }, '추천 전형': { type: 'select', select: {} }, '추천 접수일': { type: 'date', date: {} }, '청약 등급': GRADE_PROP, '등급 사유': { type: 'rich_text', rich_text: {} } };
const notice = (extra = {}) => ({
  key: '1-1',
  name: '테스트',
  region: '서울',
  typeLabel: 'APT',
  url: 'https://www.applyhome.co.kr/a',
  stages: [{ name: '1순위 해당', start: THU, end: THU }],
  ...extra,
});
const regions = ['서울', '경기', '인천'];

test('urgent selection needs lotto, alert region and a stage starting today', () => {
  const base = { notice: notice(), status: '로또', urgentDate: null, pageId: 'p' };
  assert.equal(selectUrgent([base], THU, regions).length, 1);
  assert.equal(selectUrgent([{ ...base, status: '아님' }], THU, regions).length, 0);
  assert.equal(selectUrgent([{ ...base, notice: notice({ region: '부산' }) }], THU, regions).length, 0);
  assert.equal(selectUrgent([base], '2026-11-06', regions).length, 0);
});

test('a 로또 urgent alert is never blocked by eligibility: no recommended track still alerts (2026-12)', () => {
  const track = { track: '특별(생애최초)', date: THU, end: THU };
  const base = { notice: notice(), status: '로또', urgentDate: null, pageId: 'p' };
  // 추천 전형이 있든 없든(null: 프로필 기준 자격 없음), 아직 모르든 로또면 알림 대상이다.
  for (const recommendation of [track, null, undefined]) assert.equal(selectUrgent([{ ...base, recommendation }], THU, regions).length, 1, String(recommendation));
  // 다른 조건은 그대로다. 로또가 아니거나 지역 밖이거나 오늘 시작이 아니거나 이미 보낸 공고는 추천 전형이 있어도 뺀다.
  assert.equal(selectUrgent([{ ...base, status: '확인 필요', recommendation: track }], THU, regions).length, 0);
  assert.equal(selectUrgent([{ ...base, notice: notice({ region: '부산' }), recommendation: track }], THU, regions).length, 0);
  assert.equal(selectUrgent([{ ...base, recommendation: track }], '2026-11-06', regions).length, 0);
  assert.equal(selectUrgent([{ ...base, urgentDate: THU, recommendation: track }], THU, regions).length, 0);
  // 고른 기록에는 오늘 시작하는 단계가 붙고, 입력은 바뀌지 않는다.
  const records = [{ ...base, recommendation: track }, { ...base, notice: notice({ key: '2-2' }), recommendation: null }];
  const [picked, second] = selectUrgent(records, THU, regions);
  assert.equal(picked.stage.start, THU);
  assert.equal(picked.notice.key, '1-1');
  assert.equal(second.notice.key, '2-2');
  assert.equal(records.length, 2);
  assert.equal(records[0].stage, undefined);
});

test('urgent selection skips a notice already sent today', () => {
  const base = { notice: notice(), status: '로또', pageId: 'p' };
  assert.equal(selectUrgent([{ ...base, urgentDate: THU }], THU, regions).length, 0);
  assert.equal(selectUrgent([{ ...base, urgentDate: '2026-11-04' }], THU, regions).length, 1);
});

test('weekly gate opens Monday to Wednesday until stamped', () => {
  assert.equal(shouldSendWeekly('2026-11-02', null), true);
  assert.equal(shouldSendWeekly('2026-11-03', '2026-10-26'), true);
  assert.equal(shouldSendWeekly('2026-11-04', '2026-10-26'), true);
  assert.equal(shouldSendWeekly('2026-11-05', '2026-10-26'), false);
  assert.equal(shouldSendWeekly('2026-11-01', null), false);
  assert.equal(shouldSendWeekly('2026-11-02', '2026-11-02'), false);
  assert.equal(shouldSendWeekly('2026-11-05', '2026-11-02', true), true);
});

test('weekly selection overlaps the week and sorts by first stage in it', () => {
  const stageNotice = (key, start, end, region = '서울') => ({
    notice: notice({ key, region, stages: [{ name: '접수', start, end }] }),
    status: null,
  });
  const items = selectWeekly([
    stageNotice('later', '2026-11-06', '2026-11-06'),
    stageNotice('spanning', '2026-10-30', '2026-11-02'),
    stageNotice('past', '2026-10-30', '2026-11-01'),
    stageNotice('next', '2026-11-09', '2026-11-10'),
    stageNotice('busan', '2026-11-03', '2026-11-03', '부산'),
  ], '2026-11-02', '2026-11-08', regions);
  assert.deepEqual(items.map((item) => item.notice.key), ['spanning', 'later']);
});

test('weekly mail escapes HTML, marks lotto, carries the disclaimer and drops bad links', () => {
  const mail = buildWeeklyMail({
    items: [{
      notice: notice({ name: '<script>x</script>', url: 'javascript:alert(1)' }),
      status: '로또',
      grade: '로또',
      weekStages: [{ name: '접수', start: THU, end: THU }],
    }],
    monday: '2026-11-02',
    sunday: '2026-11-08',
  });
  assert.ok(!mail.html.includes('<script>'));
  assert.ok(mail.html.includes('&lt;script&gt;'));
  assert.ok(mail.html.includes('<h3>로또 1건</h3>'));
  assert.ok(!mail.html.includes('javascript:'));
  assert.ok(mail.html.includes('추정치'));
});

test('Gmail transport is created with bounded timeouts', async () => {
  let options;
  const send = createGmailSender({
    user: 'u',
    password: 'p',
    to: 't',
    createTransport: (received) => {
      options = received;
      return { sendMail: async () => {} };
    },
  });
  await send({ subject: 's', text: 't', html: 'h' });
  assert.equal(options.connectionTimeout, 15000);
  assert.equal(options.greetingTimeout, 15000);
  assert.equal(options.socketTimeout, 60000);
  assert.equal(options.dnsTimeout, 10000);
});

test('Kakao text is at most 200 characters and keeps the disclaimer', () => {
  const text = buildKakaoText({
    notice: { name: '아주 긴 이름 '.repeat(50) },
    stage: { name: '1순위 해당', start: THU, end: '2026-11-06' },
    reason: '근거 '.repeat(200),
  });
  assert.ok(Array.from(text).length <= 200);
  assert.ok(text.includes('추정치'));
  assert.ok(text.includes('공고문'));
});

test('Kakao send posts the template and rejects a non-zero result', async () => {
  let captured;
  await sendKakaoMemo({
    token: 't',
    text: 'x'.repeat(500),
    url: 'https://www.applyhome.co.kr/a',
    fetch: async (url, init) => {
      captured = { url, init };
      return Response.json({ result_code: 0 });
    },
  });
  const template = JSON.parse(captured.init.body.get('template_object'));
  assert.equal(template.object_type, 'text');
  assert.equal(template.text.length, 200);
  assert.equal(template.link.web_url, 'https://www.applyhome.co.kr/a');
  assert.equal(template.button_title, '공고 보기');
  await assert.rejects(
    sendKakaoMemo({ token: 't', text: 'x', fetch: async () => Response.json({ result_code: 1 }) }),
    { kind: 'kakao_send_rejected' },
  );
  await assert.rejects(sendKakaoMemo({ token: null, text: 'x', fetch: async () => { throw new Error('no'); } }), { kind: 'kakao_token_missing' });
});

test('Kakao refresh retries a connection failure but not a timeout', async () => {
  let calls = 0;
  const flaky = async () => {
    calls += 1;
    if (calls < 3) throw new TypeError('fetch failed');
    return Response.json({ access_token: 'a' });
  };
  const ok = await refreshKakaoToken({ restKey: 'r', refreshToken: 'old', fetch: flaky, sleep: async () => {} });
  assert.equal(ok.accessToken, 'a');
  assert.equal(calls, 3);

  let timeoutCalls = 0;
  const slow = async () => {
    timeoutCalls += 1;
    throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  };
  await assert.rejects(refreshKakaoToken({ restKey: 'r', refreshToken: 'old', fetch: slow, sleep: async () => {} }), { kind: 'kakao_refresh_timeout' });
  assert.equal(timeoutCalls, 1);

  let downCalls = 0;
  const down = async () => {
    downCalls += 1;
    throw new TypeError('fetch failed');
  };
  await assert.rejects(refreshKakaoToken({ restKey: 'r', refreshToken: 'old', fetch: down, sleep: async () => {} }), { kind: 'kakao_refresh_network' });
  assert.equal(downCalls, 3);
});

test('Kakao refresh reports rotation only when a new token is returned', async () => {
  const plain = await refreshKakaoToken({ restKey: 'r', refreshToken: 'old', fetch: async () => Response.json({ access_token: 'a' }) });
  assert.deepEqual(plain, { accessToken: 'a', rotatedRefreshToken: null });

  let form;
  const rotated = await refreshKakaoToken({
    restKey: 'r',
    clientSecret: 's',
    refreshToken: 'old',
    fetch: async (_url, init) => {
      form = init.body;
      return Response.json({ access_token: 'a', refresh_token: 'new' });
    },
  });
  assert.equal(rotated.rotatedRefreshToken, 'new');
  assert.equal(form.get('client_secret'), 's');
  assert.equal(form.get('grant_type'), 'refresh_token');
});

test('runRefresh masks tokens and writes the rotated file only when rotated', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chungyak-'));
  try {
    const env = { GITHUB_ACTIONS: 'true', RUNNER_TEMP: dir, KAKAO_REST_KEY: 'r', KAKAO_REFRESH_TOKEN: 'old' };
    const lines = [];
    await runRefresh({ env, write: (line) => lines.push(line), fetch: async () => Response.json({ access_token: 'acc' }) });
    assert.equal(readFileSync(join(dir, 'kakao_access'), 'utf8'), 'acc');
    assert.equal(existsSync(join(dir, 'kakao_refresh')), false);
    assert.deepEqual(lines, ['::add-mask::acc']);

    await runRefresh({ env, write: (line) => lines.push(line), fetch: async () => Response.json({ access_token: 'acc', refresh_token: 'new' }) });
    assert.equal(readFileSync(join(dir, 'kakao_refresh'), 'utf8'), 'new');
    assert.ok(lines.includes('::add-mask::new'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('modes come from env, invalid mode rejected, --print is ignored in CI', () => {
  assert.equal(parseFlags([], { CHUNGYAK_MODE: 'dry-run' }).dryRun, true);
  assert.equal(parseFlags([], { CHUNGYAK_MODE: 'force-weekly' }).forceWeekly, true);
  assert.equal(parseFlags([], { CHUNGYAK_MODE: '' }).dryRun, false);
  assert.equal(parseFlags([], { CHUNGYAK_MODE: 'evil; rm -rf' }), null);
  assert.equal(parseFlags([], { CHUNGYAK_MODE: 'constructor' }), null);
  assert.equal(parseFlags(['--print'], {}).dryRun, true);
  assert.equal(parseFlags(['--print'], { GITHUB_ACTIONS: 'true' }).print, false);
});

test('dedupe keeps one notice per key', () => {
  assert.equal(dedupeNotices([notice(), notice(), notice({ key: '2' })]).length, 2);
});

test('error mail escapes kinds and Notion properties skip empty values', () => {
  const mail = buildErrorMail(new Map([['<x>', 2]]), THU);
  assert.ok(mail.html.includes('&lt;x&gt; x2'));

  const props = buildProperties(notice({ overallStart: THU, overallEnd: THU, url: 'ftp://x' }), null, THU);
  assert.equal(props['청약 등급'], undefined);
  assert.equal(props['공고 링크'], undefined);
  assert.equal(props['긴급 알림 발송일'], undefined);
  assert.deepEqual(props['1순위 접수일'], { date: { start: THU } });
  assert.deepEqual(props['마지막 수집일'], { date: { start: THU } });

  const select = buildProperties(notice({ typeLabel: 'a,b' }), { status: '로또', marginRate: 0.25 }, THU);
  assert.equal(select['유형'].select.name, 'a b');
  assert.equal(select['마진율'].number, 0.25);

  const parsed = parseExistingPage({
    id: 'p',
    properties: {
      '고유 키': { rich_text: [{ plain_text: '1-1' }] },
      '청약 등급': { select: { name: '로또청약' } },
      '긴급 알림 발송일': { date: { start: THU } },
      '접수 종료일': { date: null },
    },
  });
  assert.deepEqual(parsed, { id: 'p', key: '1-1', lotto: '로또', grade: '로또', gradeReason: null, weakEvidenceAlert: false, urgentDate: THU, end: null, start: null, interest: false, name: '', typeLabel: null, region: null, source: null, link: null, walkMinutes: null, receptionStatus: null, modelPrices: null, judgedArea: null, margin: null, marginRate: null, special: null, rank1: null, rank2: null, recommendTrack: null, recommendDate: null, recommendEnd: null });
});

function notionFake(children = []) {
  const calls = [];
  const fetch = async (url, init) => {
    const path = new URL(url).pathname.replace('/v1', '');
    calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : null, headers: init.headers });
    if (init.method === 'GET' && path.startsWith('/databases/')) return Response.json({ properties: { ...MARKET_SCHEMA, 관심: { type: 'checkbox' } } });
    if (init.method === 'GET') return Response.json({ results: children, has_more: false });
    if (path === '/databases') return Response.json({ id: 'db' });
    if (path.endsWith('/query')) return Response.json({ results: [], has_more: false });
    return Response.json({ id: 'new-page' });
  };
  return { calls, fetch };
}

const notionConfig = { notion: { databaseTitle: '청약 정보', sourcesPageTitle: '소스' } };

test('Notion store creates the database and sources page once', async () => {
  const fresh = notionFake();
  const store = createNotionStore({ key: 'k', parentPageId: 'parent', config: notionConfig, sources: ['a'], fetch: fresh.fetch, minIntervalMs: 0 });
  await store.init();
  assert.ok(fresh.calls.some((call) => call.path === '/databases'));
  assert.ok(fresh.calls.some((call) => call.path === '/pages' && call.body.children?.length === 1));
  assert.equal(fresh.calls[0].headers['Notion-Version'], '2022-06-28');

  const ready = notionFake([
    { id: 'db1', type: 'child_database', child_database: { title: '청약 정보' } },
    { id: 's1', type: 'child_page', child_page: { title: '소스' } },
  ]);
  const again = createNotionStore({ key: 'k', parentPageId: 'parent', config: notionConfig, sources: ['a'], fetch: ready.fetch, minIntervalMs: 0 });
  await again.init();
  assert.ok(!ready.calls.some((call) => call.method === 'POST'));
});

test('weekly state reads the Monday from the title and updates it in place', async () => {
  const fake = notionFake([
    { id: 'db1', type: 'child_database', child_database: { title: '청약 정보' } },
    { id: 's1', type: 'child_page', child_page: { title: '소스' } },
    { id: 'st', type: 'child_page', child_page: { title: '청약 배치 상태 2026-10-26' } },
  ]);
  const store = createNotionStore({ key: 'k', parentPageId: 'parent', config: notionConfig, sources: [], fetch: fake.fetch, minIntervalMs: 0 });
  await store.init();
  assert.equal(await store.getWeeklyState(), '2026-10-26');
  await store.setWeeklyState('2026-11-02');
  assert.equal(await store.getWeeklyState(), '2026-11-02');
  assert.ok(fake.calls.some((call) => call.method === 'PATCH' && call.path === '/pages/st'));
});

const readyChildren = [
  { id: 'db1', type: 'child_database', child_database: { title: '청약 정보' } },
  { id: 's1', type: 'child_page', child_page: { title: '소스' } },
];

test('Notion store HTTP errors do not trip the outage guard', async () => {
  let posts = 0;
  const fake = notionFake(readyChildren);
  const store = createNotionStore({
    key: 'k',
    parentPageId: 'parent',
    config: notionConfig,
    sources: [],
    minIntervalMs: 0,
    sleep: async () => {},
    fetch: async (url, init) => {
      if (init.method === 'POST' && new URL(url).pathname === '/v1/pages') {
        posts += 1;
        return new Response('', { status: 403 });
      }
      return fake.fetch(url, init);
    },
  });
  await store.init();
  const item = notice({ overallStart: THU, overallEnd: THU });
  await assert.rejects(store.upsert(item, null, undefined, THU), { kind: 'notion_http_403' });
  await assert.rejects(store.upsert(item, null, undefined, THU), { kind: 'notion_http_403' });
  assert.equal(posts, 2);
  assert.equal(await store.getWeeklyState(), null);
});

test('Notion outage state belongs to one store, and a stalled response body trips it', async () => {
  const fake = notionFake(readyChildren);
  let calls = 0;
  const options = {
    key: 'k',
    parentPageId: 'parent',
    config: notionConfig,
    sources: [],
    minIntervalMs: 0,
    sleep: async () => {},
    fetch: async (url, init) => {
      if (init.method === 'PATCH') {
        calls += 1;
        return { ok: true, json: async () => { throw Object.assign(new Error('https://api.notion.com'), { name: 'TimeoutError' }); } };
      }
      return fake.fetch(url, init);
    },
  };
  const store = createNotionStore(options);
  await store.init();
  await assert.rejects(store.stampUrgent('p', THU), { kind: 'notion_timeout' });
  assert.equal(calls, 1);
  await assert.rejects(store.stampUrgent('p', THU), { kind: 'notion_timeout' });
  await assert.rejects(store.setWeeklyState('2026-11-02'), { kind: 'notion_timeout' });
  await assert.rejects(store.getWeeklyState(), { kind: 'notion_timeout' });
  assert.equal(calls, 1);

  const nextRun = createNotionStore(options);
  await nextRun.init();
  await assert.rejects(nextRun.stampUrgent('p', THU), { kind: 'notion_timeout' });
  assert.equal(calls, 2);
});

// run() 통합 테스트용 가짜. 기본 공고는 불법행위 재공급(HOUSE_SECD 06)이다. 시세를 보지 않는 조건이라 시세 자료 없이도 로또로 정해진다.
const SECRET = 'SECRET-DATA-KEY';
// 이 파일의 run 테스트는 기본 공고가 불법행위 재공급(HOUSE_SECD 06)이다. 배포 설정은 재공급도 시세를 보므로(추정이 없으면 확인 필요)
// 알림, 기록, 정리 순서를 보려는 이 테스트들은 재공급의 가격 확인만 끈다(triggerPriceCheck.resupply: false). 재공급의 기본 설정 동작은
// test/lotto.test.js와 test/safety-margin.test.js가 따로 본다.
const withoutResupplyCheck = (value) => ({ ...value, lotto: { ...value.lotto, triggerPriceCheck: { ...value.lotto.triggerPriceCheck, resupply: false } } });
const runConfig = withoutResupplyCheck(JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8')));
const resupplyRow = (start, extra = {}) => ({
  HOUSE_MANAGE_NO: '7',
  PBLANC_NO: '7',
  HOUSE_NM: '재공급 단지',
  HOUSE_SECD: '06',
  SUBSCRPT_AREA_CODE_NM: '서울',
  HSSPLY_ADRES: '서울특별시 강남구 역삼동 1',
  RCRIT_PBLANC_DE: '2026-11-01',
  SUBSCRPT_RCEPT_BGNDE: start,
  SUBSCRPT_RCEPT_ENDDE: start,
  PBLANC_URL: 'https://www.applyhome.co.kr/a',
  ...extra,
});

function apiFetch({ rows = [resupplyRow(THU)], fail = false } = {}) {
  return async (url) => {
    const text = String(url);
    if (fail) return new Response(`denied ${text}`, { status: 500 });
    if (text.includes('getRemndrLttotPblancDetail')) return Response.json({ totalCount: rows.length, data: rows });
    if (text.includes('api.odcloud.kr')) return Response.json({ totalCount: 0, data: [] });
    if (text.includes('apis.data.go.kr/1613000')) return new Response('<r><resultCode>000</resultCode><totalCount>0</totalCount></r>');
    return Response.json([{ dsList: [] }]);
  };
}

function fakeStore(existing = new Map(), weekly = null) {
  const state = { upserts: [], stamps: [], weekly, archived: [] };
  return {
    state,
    init: async () => {},
    loadExisting: async () => existing,
    upsert: async (item, evaluation) => {
      state.upserts.push({ key: item.key, evaluation });
      return `page-${item.key}`;
    },
    stampUrgent: async (id, date) => state.stamps.push({ id, date }),
    getWeeklyState: async () => state.weekly,
    setWeeklyState: async (monday) => { state.weekly = monday; },
    archivePage: async (id) => { state.archived.push(id); },
    checkSequenceProperty: () => {},
    setSequenceNumber: async () => {},
  };
}

function harness({ store = fakeStore(), fetch = apiFetch(), sendKakao, sendMail, nowIso = '2026-11-04T22:30:00Z', accessToken = 'token', env = {} } = {}) {
  const mails = [];
  const kakao = [];
  const logs = [];
  const deps = {
    fetch,
    store,
    accessToken,
    sleep: async () => {},
    now: () => new Date(nowIso),
    log: (line) => logs.push(line),
    write: () => {},
    sendMail: sendMail ?? (async (mail) => { mails.push(mail); }),
    sendKakao: sendKakao ?? (async (message) => { kakao.push(message); }),
    config: runConfig,
  };
  const fullEnv = { DATA_GO_KR_KEY: SECRET, NOTION_KEY: 'n', CHUNGYAK_NOTION_PAGE_ID: 'p', ...env };
  return { deps, env: fullEnv, mails, kakao, logs, store };
}

test('run sends one Kakao and stamps; a same-day rerun does not resend', async () => {
  const h = harness();
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  assert.equal(h.kakao.length, 1);
  assert.ok(Array.from(h.kakao[0].text).length <= 200);
  assert.deepEqual(h.store.state.stamps, [{ id: 'page-7-7', date: THU }]);

  const stamped = new Map([['7-7', { id: 'page-7-7', key: '7-7', lotto: '로또', urgentDate: THU, end: THU }]]);
  const rerun = harness({ store: fakeStore(stamped) });
  assert.equal(await run({ env: rerun.env, deps: rerun.deps }), 0);
  assert.equal(rerun.kakao.length, 0);
  assert.equal(rerun.store.state.stamps.length, 0);
});

test('a row that got a weak-evidence alert this morning and is 로또 in the evening gets one [로또 청약] alert', async () => {
  // 이 파일의 재공급 공고는 가격 확인을 꺼 늘 로또다. 저장된 행은 오늘 근거 약함 알림을 보낸 판정 보류 행이다(합성 값).
  const morning = new Map([['7-7', { id: 'page-7-7', key: '7-7', lotto: '판별 불가', grade: '보류', weakEvidenceAlert: true, urgentDate: THU, end: THU }]]);
  const h = harness({ store: fakeStore(morning) });
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  assert.equal(h.kakao.length, 1);
  assert.ok(h.kakao[0].text.startsWith('[로또 청약] 재공급 단지'), h.kakao[0].text);
  assert.deepEqual(h.store.state.stamps, [{ id: 'page-7-7', date: THU }]);
  assert.equal(h.store.state.upserts[0].evaluation.status, '로또');
  // 그 뒤 같은 날 실행은 저장된 행이 로또라 다시 보내지 않는다.
  const evening = new Map([['7-7', { id: 'page-7-7', key: '7-7', lotto: '로또', grade: '로또', weakEvidenceAlert: false, urgentDate: THU, end: THU }]]);
  const later = harness({ store: fakeStore(evening) });
  await run({ env: later.env, deps: later.deps });
  assert.equal(later.kakao.length, 0);
});

test('Kakao failure falls back to mail with the same content and still stamps', async () => {
  const h = harness({ sendKakao: async () => { throw new Error('https://kapi.kakao.com secret'); } });
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  const urgent = h.mails.find((mail) => mail.subject.startsWith('[청약 긴급]'));
  assert.ok(urgent);
  assert.ok(urgent.text.includes('재공급 단지'));
  assert.equal(h.store.state.stamps.length, 1);
  const summary = h.mails.find((mail) => mail.subject.includes('배치 오류'));
  assert.ok(summary.text.includes('unexpected_error'));
  assert.ok(!summary.text.includes('kakao.com'));
});

test('no stamp when both channels fail, and the job fails', async () => {
  const mails = [];
  const h = harness({
    sendKakao: async () => { throw new Error('x'); },
    sendMail: async (mail) => {
      if (mail.subject.startsWith('[청약 긴급]')) throw new Error('x');
      mails.push(mail);
    },
  });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.equal(h.store.state.stamps.length, 0);
  const summary = mails.find((mail) => mail.subject.includes('배치 오류'));
  assert.ok(summary.text.includes('urgent_lost'));
});

test('a stalled MOLIT API costs one retry cycle and flag notices still alert as 로또', async () => {
  const rows = [
    resupplyRow(THU),
    resupplyRow(THU, { HOUSE_MANAGE_NO: '8', HSSPLY_ADRES: '서울특별시 서초구 반포동 1' }),
  ];
  const base = apiFetch({ rows });
  let molitCalls = 0;
  const h = harness({
    fetch: async (url) => {
      if (String(url).includes('1613000')) {
        molitCalls += 1;
        throw new TypeError('fetch failed');
      }
      if (String(url).includes('getRemndrLttotPblancMdl')) {
        return Response.json({ totalCount: 1, data: [{ HOUSE_TY: '084A', LTTOT_TOP_AMOUNT: '100,000' }] });
      }
      return base(url);
    },
  });
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  assert.equal(molitCalls, 3);
  assert.equal(h.kakao.length, 2);
  assert.ok(h.store.state.upserts.every((item) => item.evaluation.status === '로또'));
  assert.ok(h.mails.some((mail) => mail.text.includes('molit_network')));
});

test('a stalled model endpoint costs one retry cycle and flag notices still alert as 로또', async () => {
  const rows = [
    resupplyRow(THU),
    resupplyRow(THU, { HOUSE_MANAGE_NO: '8', HSSPLY_ADRES: '서울특별시 서초구 반포동 1' }),
  ];
  const base = apiFetch({ rows });
  let modelCalls = 0;
  const h = harness({
    fetch: async (url) => {
      if (String(url).includes('getRemndrLttotPblancMdl')) {
        modelCalls += 1;
        throw new TypeError('fetch failed');
      }
      return base(url);
    },
  });
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  assert.equal(modelCalls, 3);
  assert.equal(h.kakao.length, 2);
  assert.ok(h.store.state.upserts.every((item) => item.evaluation.status === '로또'));
  assert.ok(h.mails.some((mail) => mail.text.includes('applyhome_network x2')));
});

test('Applyhome failing fully exits 1 even when LH succeeds', async () => {
  const h = harness({
    fetch: async (url) => (String(url).includes('odcloud')
      ? new Response('', { status: 500 })
      : Response.json([{ dsList: [] }])),
  });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
});

test('weekly mail is sent on Monday and stamped, then skipped once stamped', async () => {
  const monday = '2026-11-01T22:30:00Z';
  const rows = [resupplyRow('2026-11-05')];
  const h = harness({ nowIso: monday, fetch: apiFetch({ rows }) });
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  const weekly = h.mails.filter((mail) => mail.subject.includes('금주 일정'));
  assert.equal(weekly.length, 1);
  assert.ok(weekly[0].html.includes('<h3>로또 1건</h3>'));
  assert.equal(h.store.state.weekly, '2026-11-02');

  const again = harness({ nowIso: monday, fetch: apiFetch({ rows }), store: fakeStore(new Map(), '2026-11-02') });
  await run({ env: again.env, deps: again.deps });
  assert.equal(again.mails.filter((mail) => mail.subject.includes('금주 일정')).length, 0);
});

test('weekly stamp is not written when the mail fails', async () => {
  const store = fakeStore();
  const h = harness({ store, nowIso: '2026-11-01T22:30:00Z', sendMail: async () => { throw new Error('x'); } });
  await run({ env: h.env, deps: h.deps });
  assert.equal(store.state.weekly, null);
});

test('force-weekly bypasses the weekday gate', async () => {
  const h = harness();
  await run({ argv: ['--force-weekly'], env: h.env, deps: h.deps });
  assert.equal(h.mails.filter((mail) => mail.subject.includes('금주 일정')).length, 1);
});

test('all sources failing does not send a weekly mail, mails a clean summary and exits 1', async () => {
  const h = harness({ nowIso: '2026-11-01T22:30:00Z', fetch: apiFetch({ fail: true }) });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.equal(h.mails.filter((mail) => mail.subject.includes('금주 일정')).length, 0);
  assert.equal(h.store.state.weekly, null);
  const combined = JSON.stringify([h.mails, h.logs]);
  assert.ok(combined.includes('applyhome_http_500'));
  assert.ok(!combined.includes(SECRET));
  assert.ok(!combined.includes('odcloud'));
  assert.ok(!combined.includes('data.go.kr'));
});

test('a single source failure does not block the others or fail the job', async () => {
  const base = apiFetch();
  const h = harness({
    fetch: async (url) => (String(url).includes('B552555') ? new Response('', { status: 500 }) : base(url)),
  });
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  assert.equal(h.kakao.length, 1);
  assert.ok(h.mails.some((mail) => mail.text.includes('lh_http_500')));
});

const stalledNotionRows = [
  resupplyRow(THU),
  resupplyRow(THU, { HOUSE_MANAGE_NO: '8', HSSPLY_ADRES: '서울특별시 서초구 반포동 1' }),
];

// 실제 createNotionStore를 쓰고 Notion 호출만 가짜로 돌린다. stall이 true를 돌려주는 호출부터 멈춘다.
function stalledNotionHarness({ rows = stalledNotionRows, pages = [], stall, failure = new TypeError('fetch failed'), nowIso } = {}) {
  const base = apiFetch({ rows });
  const notionCalls = [];
  const fetch = async (url, init) => {
    if (!String(url).includes('api.notion.com')) return base(url);
    const path = new URL(url).pathname.replace('/v1', '');
    notionCalls.push(`${init.method} ${path}`);
    if (stall(init.method, path)) throw failure;
    if (init.method === 'GET' && path.startsWith('/databases/')) return Response.json({ properties: { ...MARKET_SCHEMA, 관심: { type: 'checkbox' } } });
    if (init.method === 'GET') {
      return Response.json({
        has_more: false,
        results: [
          { id: 'db', type: 'child_database', child_database: { title: '청약 정보' } },
          { id: 'src', type: 'child_page', child_page: { title: '청약 수집 소스' } },
        ],
      });
    }
    if (path.endsWith('/query')) return Response.json({ has_more: false, results: pages });
    return Response.json({ id: 'page' });
  };
  const h = harness({ fetch, nowIso });
  h.deps.store = undefined;
  return { ...h, notionCalls };
}

const existingPage = (id, key) => ({
  id,
  properties: {
    '고유 키': { rich_text: [{ plain_text: key }] },
    '접수 종료일': { date: { start: THU } },
  },
});

test('Notion stalling on new-page upserts stops Notion calls and both urgent alerts still go out', async () => {
  const h = stalledNotionHarness({ stall: (method, path) => method === 'POST' && path === '/pages' });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.equal(h.kakao.length, 2);
  assert.deepEqual(h.notionCalls.filter((call) => call === 'POST /pages'), ['POST /pages']);
  const summary = h.mails.find((mail) => mail.subject.includes('배치 오류'));
  assert.ok(summary.text.includes('notion_network'));
  assert.ok(summary.text.includes('urgent_sent_without_stamp x2'));
  assert.ok(!summary.text.includes('api.notion.com'));
});

test('Notion stalling on existing pages costs one retry cycle, then no stamps are attempted', async () => {
  const h = stalledNotionHarness({
    pages: [existingPage('p7', '7-7'), existingPage('p8', '8-7')],
    stall: (method) => method === 'PATCH',
  });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.equal(h.kakao.length, 2);
  assert.equal(h.notionCalls.filter((call) => call.startsWith('PATCH')).length, 6);
  assert.ok(h.mails.some((mail) => mail.text.includes('urgent_sent_without_stamp x2')));
});

test('Notion timeouts trip the guard the same way', async () => {
  const h = stalledNotionHarness({
    failure: Object.assign(new Error('t'), { name: 'TimeoutError' }),
    stall: (method, path) => method === 'POST' && path === '/pages',
  });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.equal(h.kakao.length, 2);
  assert.equal(h.notionCalls.filter((call) => call === 'POST /pages').length, 1);
  assert.ok(h.mails.some((mail) => mail.text.includes('notion_timeout')));
});

test('a Notion stall during upserts blocks the weekly mail and its stamp', async () => {
  const rows = [resupplyRow('2026-11-02')];
  const h = stalledNotionHarness({
    rows,
    nowIso: '2026-11-01T22:30:00Z',
    stall: (method, path) => method === 'POST' && path === '/pages',
  });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.equal(h.mails.filter((mail) => mail.subject.includes('금주 일정')).length, 0);
  assert.equal(h.kakao.length, 1);
  assert.equal(h.notionCalls.filter((call) => call === 'POST /pages').length, 1);
});

test('a Notion stall during init uses the no-store path and still alerts', async () => {
  const h = stalledNotionHarness({ stall: (method) => method === 'GET' });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.equal(h.kakao.length, 2);
  assert.equal(h.notionCalls.length, 6);
});

test('a failed stamp on a sent alert is reported as sent without a stamp', async () => {
  const previous = new Map([['7-7', { id: 'p', key: '7-7', lotto: null, urgentDate: null, end: THU }]]);
  const store = { ...fakeStore(previous), stampUrgent: async () => { throw new Error('x'); } };
  const h = harness({ store });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.equal(h.kakao.length, 1);
  assert.ok(h.mails.some((mail) => mail.text.includes('urgent_sent_without_stamp')));
});

const brokenNotionStore = () => ({
  ...fakeStore(),
  init: async () => { throw Object.assign(new Error('https://api.notion.com'), { code: 'NOTION_DOWN' }); },
});

test('Notion read failure still sends urgent alerts, without a stamp, and exits 1', async () => {
  const store = brokenNotionStore();
  const h = harness({ store });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.equal(h.kakao.length, 1);
  assert.equal(store.state.stamps.length, 0);
  assert.equal(store.state.upserts.length, 0);
  const summary = h.mails.find((mail) => mail.subject.includes('배치 오류'));
  assert.ok(summary.text.includes('urgent_sent_without_stamp'));
  assert.ok(summary.text.includes('error_NOTION_DOWN'));
});

test('Notion read failure uses the mail fallback when Kakao fails', async () => {
  const h = harness({ store: brokenNotionStore(), sendKakao: async () => { throw new Error('x'); } });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.ok(h.mails.some((mail) => mail.subject.startsWith('[청약 긴급]')));
});

test('Notion read failure does not send the weekly mail', async () => {
  const store = brokenNotionStore();
  const h = harness({ store, nowIso: '2026-11-01T22:30:00Z', fetch: apiFetch({ rows: [resupplyRow('2026-11-05')] }) });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.equal(h.mails.filter((mail) => mail.subject.includes('금주 일정')).length, 0);
  assert.equal(store.state.weekly, null);
});

test('upsert failure on a new notice still alerts, skips the stamp and exits 1', async () => {
  const store = { ...fakeStore(), upsert: async () => { throw new Error('x'); } };
  const h = harness({ store });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.equal(h.kakao.length, 1);
  assert.equal(store.state.stamps.length, 0);
  assert.ok(h.mails.some((mail) => mail.text.includes('urgent_sent_without_stamp')));
});

test('upsert failure on an existing page still stamps that page', async () => {
  const previous = new Map([['7-7', { id: 'old-page', key: '7-7', lotto: null, urgentDate: null, end: THU }]]);
  const base = fakeStore(previous);
  const store = { ...base, upsert: async () => { throw new Error('x'); } };
  const h = harness({ store });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.deepEqual(base.state.stamps, [{ id: 'old-page', date: THU }]);
});

test('KAKAO_SECRET_WRITE_OUTCOME failure is mailed and exits 1', async () => {
  const h = harness({ env: { KAKAO_SECRET_WRITE_OUTCOME: 'failure' } });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.ok(h.mails.some((mail) => mail.text.includes('kakao_secret_write_failed')));
  const ok = harness({ env: { KAKAO_SECRET_WRITE_OUTCOME: 'success' } });
  assert.equal(await run({ env: ok.env, deps: ok.deps }), 0);
});

test('a missing Kakao token is reported and the urgent alert goes by mail', async () => {
  const h = harness({
    accessToken: null,
    sendKakao: async ({ text }) => {
      await sendKakaoMemo({ token: null, text, fetch: async () => { throw new Error('no'); } });
    },
  });
  await run({ env: h.env, deps: h.deps });
  assert.ok(h.mails.some((mail) => mail.subject.startsWith('[청약 긴급]')));
  assert.ok(h.mails.some((mail) => mail.text.includes('kakao_access_token_missing')));
});

test('a new notice whose application has ended is skipped entirely', async () => {
  const h = harness({ fetch: apiFetch({ rows: [resupplyRow('2026-11-01')] }), nowIso: '2026-11-01T22:30:00Z' });
  await run({ argv: ['--force-weekly'], env: h.env, deps: h.deps });
  // 2026-11-02 KST 기준으로 11-01은 지났다.
  assert.equal(h.store.state.upserts.length, 0);
  assert.equal(h.kakao.length, 0);
  assert.ok(h.logs.some((line) => line.includes('skipped=1')));
  const weekly = h.mails.find((mail) => mail.subject.includes('금주 일정'));
  assert.ok(!weekly.text.includes('재공급 단지'));
});

test('the end date is compared in KST and the last day is still stored', async () => {
  // 22:30 UTC는 KST로 다음 날이다.
  const ended = harness({ fetch: apiFetch({ rows: [resupplyRow('2026-11-04')] }) });
  await run({ env: ended.env, deps: ended.deps });
  assert.equal(ended.store.state.upserts.length, 0);

  const lastDay = harness({ fetch: apiFetch({ rows: [resupplyRow(THU)] }) });
  await run({ env: lastDay.env, deps: lastDay.deps });
  assert.equal(lastDay.store.state.upserts.length, 1);
});

test('a notice with no dates and no closed status is still stored', async () => {
  const rows = [resupplyRow(null, { SUBSCRPT_RCEPT_BGNDE: '', SUBSCRPT_RCEPT_ENDDE: '' })];
  const h = harness({ fetch: apiFetch({ rows }) });
  await run({ env: h.env, deps: h.deps });
  assert.equal(h.store.state.upserts.length, 1);
});

const lhRow = (id, status, extra = {}) => ({
  PAN_NM: `LH ${id}`,
  CNP_CD_NM: '서울특별시',
  PAN_SS: status,
  ALL_CNT: 1,
  DTL_URL: `https://apply.lh.or.kr/?panId=${id}`,
  ...extra,
});

function lhFetch(rows) {
  const base = apiFetch({ rows: [] });
  return async (url) => {
    if (String(url).includes('B552555')) return Response.json([{ dsList: rows.map((row) => ({ ...row, ALL_CNT: rows.length })) }]);
    return base(url);
  };
}

test('new LH notices with no dates are skipped only when closed', async () => {
  const h = harness({
    fetch: lhFetch([lhRow('1', '접수마감'), lhRow('2', '공고마감'), lhRow('3', '모집종료'), lhRow('4', '공고중'), lhRow('5', '접수중'), lhRow('6', undefined)]),
  });
  await run({ env: h.env, deps: h.deps });
  assert.deepEqual(h.store.state.upserts.map((item) => item.key), ['LH-4', 'LH-5', 'LH-6']);
  assert.ok(h.logs.some((line) => line.includes('skipped=3')));
});

test('LH dates take priority over the status text', async () => {
  const h = harness({
    fetch: lhFetch([
      lhRow('1', '접수마감', { PAN_NT_ST_DT: '2026.11.01', CLSG_DT: '2026.11.20' }),
      lhRow('2', '공고중', { PAN_NT_ST_DT: '2026.10.01', CLSG_DT: '2026.10.20' }),
    ]),
  });
  await run({ env: h.env, deps: h.deps });
  assert.deepEqual(h.store.state.upserts.map((item) => item.key), ['LH-1']);
});

test('existing pages keep their behaviour when the notice has ended', async () => {
  const rows = [resupplyRow('2026-11-01')];
  const stored = new Map([['7-7', { id: 'x', key: '7-7', lotto: '로또', urgentDate: null, end: '2026-11-01' }]]);
  const old = harness({ fetch: apiFetch({ rows }), store: fakeStore(stored) });
  await run({ env: old.env, deps: old.deps });
  assert.equal(old.store.state.upserts.length, 0);

  // 전날까지 진행 중으로 기록된 페이지는 마지막으로 한 번 갱신하되 판별은 하지 않는다.
  const open = new Map([['7-7', { id: 'x', key: '7-7', lotto: '로또', urgentDate: null, end: THU }]]);
  const updated = harness({ fetch: apiFetch({ rows }), store: fakeStore(open) });
  await run({ env: updated.env, deps: updated.deps });
  assert.equal(updated.store.state.upserts.length, 1);
  assert.equal(updated.store.state.upserts[0].evaluation, null);

  const closedLh = new Map([['LH-1', { id: 'y', key: 'LH-1', lotto: null, urgentDate: null, end: null }]]);
  const lh = harness({ fetch: lhFetch([lhRow('1', '접수마감')]), store: fakeStore(closedLh) });
  await run({ env: lh.env, deps: lh.deps });
  assert.deepEqual(lh.store.state.upserts.map((item) => item.key), ['LH-1']);
});

test('undetermined evaluation keeps an existing 로또 and alerts', async () => {
  const row = resupplyRow(THU, { HOUSE_SECD: '01', SPSPLY_RCEPT_BGNDE: THU, SPSPLY_RCEPT_ENDDE: THU });
  const fetchApt = async (url) => {
    const text = String(url);
    if (text.includes('getAPTLttotPblancDetail')) return Response.json({ totalCount: 1, data: [row] });
    if (text.includes('getAPTLttotPblancMdl')) return Response.json({ totalCount: 1, data: [{ HOUSE_TY: '084A', LTTOT_TOP_AMOUNT: '100,000' }] });
    if (text.includes('api.odcloud.kr')) return Response.json({ totalCount: 0, data: [] });
    if (text.includes('1613000')) return new Response('', { status: 500 });
    return Response.json([{ dsList: [] }]);
  };
  const previous = new Map([['7-7', { id: 'x', key: '7-7', lotto: '로또', urgentDate: null, end: THU }]]);
  const h = harness({ fetch: fetchApt, store: fakeStore(previous) });
  await run({ env: h.env, deps: h.deps });
  assert.equal(h.store.state.upserts[0].evaluation.status, '로또');
  assert.equal(h.kakao.length, 1);
  assert.ok(h.mails.some((mail) => mail.text.includes('molit_http_500')));

  // 저장된 근거 약함·큰 마진 알림 표시도 조회 실패로 유지하되, 지금 설정의 기준으로 다시 본다(합성 값).
  const weakRow = (extra = {}) => new Map([['7-7', { id: 'x', key: '7-7', lotto: '판별 불가', weakEvidenceAlert: true, margin: 30000, marginRate: 0.3, urgentDate: null, end: THU, ...extra }]]);
  const withWeak = (setting) => ({ ...runConfig, lotto: { ...runConfig.lotto, weakEvidenceAlert: { ...runConfig.lotto.weakEvidenceAlert, ...setting } } });
  const runWeak = async (rows, config = runConfig) => {
    const w = harness({ fetch: fetchApt, store: fakeStore(rows) });
    w.deps.config = config;
    await run({ env: w.env, deps: w.deps });
    return w;
  };
  const kept = await runWeak(weakRow());
  assert.equal(kept.store.state.upserts[0].evaluation.status, '확인 필요');
  assert.equal(kept.store.state.upserts[0].evaluation.weakEvidenceAlert, true);
  assert.equal(kept.kakao.length, 1);
  assert.ok(kept.kakao[0].text.startsWith('[로또 후보·근거 약함]'), kept.kakao[0].text);
  // 저장된 마진·마진율이 없으면 표시만 본다.
  assert.equal((await runWeak(weakRow({ margin: null, marginRate: null }))).kakao.length, 1);
  // 알림을 끈 설정에서는 저장된 표시로 알리지 않는다.
  const off = await runWeak(weakRow(), withWeak({ enabled: false }));
  assert.equal(off.kakao.length, 0);
  assert.notEqual(off.store.state.upserts[0].evaluation.weakEvidenceAlert, true);
  // 기준을 저장된 안전 마진(3억)이나 마진율(30%)보다 올렸으면 알리지 않는다.
  assert.equal((await runWeak(weakRow(), withWeak({ minMarginManwon: 40000 }))).kakao.length, 0);
  assert.equal((await runWeak(weakRow(), withWeak({ minMarginRate: 0.4 }))).kakao.length, 0);
});

test('dry-run writes and sends nothing and needs only the data key', async () => {
  const h = harness({ store: null, accessToken: null });
  h.deps.store = undefined;
  const code = await run({ argv: ['--dry-run'], env: { DATA_GO_KR_KEY: SECRET }, deps: h.deps });
  assert.equal(code, 0);
  assert.equal(h.mails.length, 0);
  assert.equal(h.kakao.length, 0);
  assert.ok(h.logs.some((line) => line.includes('urgent_candidates=1')));
  assert.ok(!h.logs.some((line) => line.includes('재공급 단지')));
});

test('--print lists notices without writing', async () => {
  const h = harness();
  await run({ argv: ['--print'], env: { DATA_GO_KR_KEY: SECRET }, deps: h.deps });
  assert.ok(h.logs.some((line) => line.includes('재공급 단지')));
  assert.equal(h.store.state.upserts.length, 0);
});

test('test-send sends one marked mail and one Kakao with no Notion use', async () => {
  const store = { init: async () => { throw new Error('must not be called'); } };
  const h = harness({ store });
  assert.equal(await run({ argv: ['--test-send'], env: {}, deps: h.deps }), 0);
  assert.equal(h.mails.length, 1);
  assert.ok(h.mails[0].subject.includes('[테스트]'));
  assert.equal(h.kakao.length, 1);
});

const cleanupPage = (id, end) => ({
  id,
  properties: {
    '고유 키': { rich_text: [{ plain_text: `key-${id}` }] },
    '접수 종료일': { date: end ? { start: end } : null },
  },
});

const cleanupPages = [
  cleanupPage('ended', '2026-11-04'),
  cleanupPage('ended-long-ago', '2020-01-01'),
  cleanupPage('today', THU),
  cleanupPage('future', '2026-12-01'),
  cleanupPage('no-end', null),
];

// 22:30 UTC는 KST로 다음 날이라, 오늘은 THU이고 2026-11-04는 지난 날짜다.
function cleanupHarness({ pages = cleanupPages, patch, children } = {}) {
  const calls = [];
  const other = [];
  const fetch = async (url, init = {}) => {
    if (!String(url).includes('api.notion.com')) {
      other.push(String(url));
      return new Response('', { status: 500 });
    }
    const path = new URL(url).pathname.replace('/v1', '');
    calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : null });
    if (init.method === 'GET' && path.startsWith('/databases/')) return Response.json({ properties: {} });
    if (init.method === 'GET') {
      return Response.json({
        has_more: false,
        results: children ?? [{ id: 'db', type: 'child_database', child_database: { title: '청약 정보' } }],
      });
    }
    if (path.endsWith('/query')) return Response.json({ has_more: false, results: pages });
    if (init.method === 'PATCH' && patch) return patch(path);
    return Response.json({ id: 'page' });
  };
  const h = harness({ fetch });
  h.deps.store = undefined;
  const patches = () => calls.filter((call) => call.method === 'PATCH');
  return { ...h, calls, other, patches };
}

const CLEANUP_ENV = { NOTION_KEY: 'n', CHUNGYAK_NOTION_PAGE_ID: 'p', CHUNGYAK_MODE: 'cleanup-ended' };

test('cleanup archives only ended pages; today and no end date are kept; nothing is sent', async () => {
  const h = cleanupHarness();
  assert.equal(await run({ env: CLEANUP_ENV, deps: h.deps }), 0);
  assert.deepEqual(h.patches().map((call) => call.path).sort(), ['/pages/ended', '/pages/ended-long-ago']);
  assert.ok(h.patches().every((call) => call.body.archived === true && Object.keys(call.body).length === 1));
  assert.deepEqual(h.logs, ['cleanup archived=2 kept=3 failed=0']);
  assert.equal(h.mails.length, 0);
  assert.equal(h.kakao.length, 0);
  assert.equal(h.other.length, 0);
  assert.ok(!h.calls.some((call) => call.path === '/pages' || call.path === '/databases'));
});

test('--cleanup-ended flag works the same as the mode', async () => {
  const h = cleanupHarness();
  assert.equal(await run({ argv: ['--cleanup-ended'], env: { NOTION_KEY: 'n', CHUNGYAK_NOTION_PAGE_ID: 'p' }, deps: h.deps }), 0);
  assert.equal(h.patches().length, 2);
});

test('cleanup exits 1 when an archive fails and continues with the rest', async () => {
  const h = cleanupHarness({
    patch: (path) => (path === '/pages/ended' ? new Response('', { status: 403 }) : Response.json({ id: 'x' })),
  });
  assert.equal(await run({ env: CLEANUP_ENV, deps: h.deps }), 1);
  assert.equal(h.patches().length, 2);
  assert.deepEqual(h.logs, ['cleanup archived=1 kept=3 failed=1']);
  assert.equal(h.mails.length, 0);
});

test('cleanup respects the Notion outage guard', async () => {
  const h = cleanupHarness({ patch: () => { throw new TypeError('fetch failed https://api.notion.com'); } });
  assert.equal(await run({ env: CLEANUP_ENV, deps: h.deps }), 1);
  assert.equal(h.patches().length, 6);
  assert.deepEqual(h.logs, ['cleanup archived=0 kept=3 failed=2']);
});

test('cleanup does not create a missing database and logs only counts', async () => {
  const h = cleanupHarness({ children: [] });
  assert.equal(await run({ env: CLEANUP_ENV, deps: h.deps }), 1);
  assert.ok(!h.calls.some((call) => call.method === 'POST'));
  assert.deepEqual(h.logs, ['cleanup archived=0 kept=0 failed=1']);
});

test('cleanup fails without Notion settings and sends nothing', async () => {
  const h = cleanupHarness();
  assert.equal(await run({ env: { CHUNGYAK_MODE: 'cleanup-ended' }, deps: h.deps }), 1);
  assert.equal(h.calls.length, 0);
  assert.equal(h.mails.length, 0);
});

test('cleanup refuses to run from a scheduled event', async () => {
  const h = cleanupHarness();
  assert.equal(await run({ env: { ...CLEANUP_ENV, GITHUB_EVENT_NAME: 'schedule' }, deps: h.deps }), 1);
  assert.equal(h.calls.length, 0);
});

test('cleanup with --dry-run only counts', async () => {
  const h = cleanupHarness();
  assert.equal(await run({ argv: ['--dry-run'], env: CLEANUP_ENV, deps: h.deps }), 0);
  assert.equal(h.patches().length, 0);
  assert.deepEqual(h.logs, ['cleanup dry-run candidates=2 kept=3']);
});

test('normal and dry-run modes never archive', async () => {
  const pages = [cleanupPage('ended', '2026-11-04')];
  const normal = cleanupHarness({ pages });
  normal.deps.fetch = (base => async (url, init) => {
    if (String(url).includes('api.notion.com')) return base(url, init);
    return apiFetch({ rows: [] })(url);
  })(normal.deps.fetch);
  await run({ env: { DATA_GO_KR_KEY: SECRET, NOTION_KEY: 'n', CHUNGYAK_NOTION_PAGE_ID: 'p' }, deps: normal.deps });
  assert.ok(normal.calls.some((call) => call.path.endsWith('/query')));
  assert.ok(!normal.calls.some((call) => call.body?.archived !== undefined));

  const dry = cleanupHarness({ pages });
  dry.deps.fetch = apiFetch({ rows: [] });
  assert.equal(await run({ argv: ['--dry-run'], env: { DATA_GO_KR_KEY: SECRET }, deps: dry.deps }), 0);
  assert.equal(dry.calls.length, 0);
});

test('the workflow gates cleanup to manual runs and gives it only Notion secrets', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/chungyak-alert.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(workflow.includes('- cleanup-ended'));
  const step = workflow.slice(workflow.indexOf('- name: Clean up ended pages'), workflow.indexOf('- name: Refresh Kakao token'));
  assert.ok(step.includes("if: github.event_name == 'workflow_dispatch' && inputs.mode == 'cleanup-ended'"));
  assert.deepEqual([...step.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]), ['CHUNGYAK_NOTION_KEY', 'CHUNGYAK_NOTION_PAGE_ID']);
  const batch = workflow.slice(workflow.indexOf('- name: Run batch'));
  assert.ok(batch.includes("if: inputs.mode != 'cleanup-ended'"));
});

// 2026-11-02(월) KST 실행 기준의 저장 페이지
const MON_NOW = '2026-11-01T22:30:00Z';
const MON = '2026-11-02';
const weeklyPages = () => new Map([
  ['ended', { id: 'ended', key: 'ended', lotto: null, urgentDate: null, end: '2026-11-01' }],
  ['today', { id: 'today', key: 'today', lotto: null, urgentDate: null, end: MON }],
  ['future', { id: 'future', key: 'future', lotto: null, urgentDate: null, end: '2026-12-01' }],
  ['no-end', { id: 'no-end', key: 'no-end', lotto: null, urgentDate: null, end: null }],
]);
const weeklyMails = (mails) => mails.filter((mail) => mail.subject.includes('금주 일정'));

test('a successful weekly send archives only ended pages and logs the count', async () => {
  const store = fakeStore(weeklyPages());
  const h = harness({ store, nowIso: MON_NOW, fetch: apiFetch({ rows: [] }) });
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  assert.equal(weeklyMails(h.mails).length, 1);
  assert.deepEqual(store.state.archived, ['ended']);
  assert.ok(h.logs.some((line) => line.includes('archived=1')));
});

test('force-weekly also archives on a non-weekly day', async () => {
  const pages = new Map([['old', { id: 'old', key: 'old', lotto: null, urgentDate: null, end: '2026-11-04' }]]);
  const store = fakeStore(pages);
  const h = harness({ store, fetch: apiFetch({ rows: [] }) });
  await run({ argv: ['--force-weekly'], env: h.env, deps: h.deps });
  assert.deepEqual(store.state.archived, ['old']);
});

test('the order is mail, weekly state, then archive, with urgent stamps before the archive', async () => {
  const events = [];
  const base = fakeStore(weeklyPages());
  const store = {
    ...base,
    setWeeklyState: async () => { events.push('state'); },
    stampUrgent: async () => { events.push('stamp'); },
    archivePage: async () => { events.push('archive'); },
  };
  const h = harness({
    store,
    nowIso: MON_NOW,
    fetch: apiFetch({ rows: [resupplyRow(MON)] }),
    sendMail: async () => { events.push('mail'); },
    sendKakao: async () => { events.push('kakao'); },
  });
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  assert.deepEqual(events, ['mail', 'state', 'kakao', 'stamp', 'archive']);
});

test('no archive when the weekly mail fails', async () => {
  const store = fakeStore(weeklyPages());
  const h = harness({
    store,
    nowIso: MON_NOW,
    fetch: apiFetch({ rows: [] }),
    sendMail: async (mail) => {
      if (mail.subject.includes('금주 일정')) throw new Error('x');
    },
  });
  await run({ env: h.env, deps: h.deps });
  assert.deepEqual(store.state.archived, []);
  assert.ok(h.logs.some((line) => line.includes('archived=0')));
});

test('no archive when the weekly mail is deferred', async () => {
  const store = fakeStore(weeklyPages());
  const base = apiFetch({ rows: [] });
  const h = harness({
    store,
    nowIso: MON_NOW,
    fetch: async (url) => (String(url).includes('getOPT') ? new Response('', { status: 500 }) : base(url)),
  });
  await run({ env: h.env, deps: h.deps });
  assert.equal(weeklyMails(h.mails).length, 0);
  assert.ok(h.mails.some((mail) => mail.text.includes('weekly_deferred')));
  assert.deepEqual(store.state.archived, []);
});

test('no archive when the weekly state cannot be saved', async () => {
  const base = fakeStore(weeklyPages());
  const store = { ...base, setWeeklyState: async () => { throw new Error('x'); } };
  const h = harness({ store, nowIso: MON_NOW, fetch: apiFetch({ rows: [] }) });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.equal(weeklyMails(h.mails).length, 1);
  assert.deepEqual(base.state.archived, []);
});

test('no archive on non-weekly runs, an already stamped week, or dry-run and test-send', async () => {
  const thursday = fakeStore(weeklyPages());
  const notWeekly = harness({ store: thursday, fetch: apiFetch({ rows: [] }) });
  await run({ env: notWeekly.env, deps: notWeekly.deps });
  assert.deepEqual(thursday.state.archived, []);

  const stamped = fakeStore(weeklyPages(), MON);
  const again = harness({ store: stamped, nowIso: MON_NOW, fetch: apiFetch({ rows: [] }) });
  await run({ env: again.env, deps: again.deps });
  assert.deepEqual(stamped.state.archived, []);

  const dry = fakeStore(weeklyPages());
  const dryRun = harness({ store: dry, nowIso: MON_NOW, fetch: apiFetch({ rows: [] }) });
  await run({ argv: ['--dry-run', '--force-weekly'], env: dryRun.env, deps: dryRun.deps });
  assert.deepEqual(dry.state.archived, []);

  const send = fakeStore(weeklyPages());
  const testSend = harness({ store: send, nowIso: MON_NOW, fetch: apiFetch({ rows: [] }) });
  await run({ argv: ['--test-send'], env: testSend.env, deps: testSend.deps });
  assert.deepEqual(send.state.archived, []);
});

test('a partial archive failure is reported, sets the exit code and continues', async () => {
  const pages = new Map([
    ['a', { id: 'a', key: 'a', lotto: null, urgentDate: null, end: '2026-11-01' }],
    ['b', { id: 'b', key: 'b', lotto: null, urgentDate: null, end: '2026-11-01' }],
  ]);
  const base = fakeStore(pages);
  const store = {
    ...base,
    archivePage: async (id) => {
      if (id === 'a') throw new Error('https://api.notion.com/v1/pages/a');
      base.state.archived.push(id);
    },
  };
  const h = harness({ store, nowIso: MON_NOW, fetch: apiFetch({ rows: [] }) });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.deepEqual(base.state.archived, ['b']);
  assert.equal(weeklyMails(h.mails).length, 1);
  assert.equal(base.state.weekly, MON);
  assert.ok(h.logs.some((line) => line.includes('archived=1')));
  const summary = h.mails.find((mail) => mail.subject.includes('배치 오류'));
  assert.ok(summary.text.includes('cleanup_failed x1'));
  assert.ok(!summary.text.includes('api.notion.com'));
});

test('urgent alerts go out and stamp normally on a run that archives', async () => {
  const pages = weeklyPages();
  pages.set('7-7', { id: 'p7', key: '7-7', lotto: null, urgentDate: null, end: MON });
  // 저장된 종료일이 지났지만 오늘 다시 접수가 시작된 공고도 알림과 기록이 먼저 끝난다.
  pages.set('8-7', { id: 'p8', key: '8-7', lotto: '로또', urgentDate: null, end: '2026-11-01' });
  const store = fakeStore(pages);
  const rows = [resupplyRow(MON), resupplyRow(MON, { HOUSE_MANAGE_NO: '8' })];
  const h = harness({ store, nowIso: MON_NOW, fetch: apiFetch({ rows }) });
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  assert.equal(h.kakao.length, 2);
  assert.deepEqual(store.state.stamps.map((stamp) => stamp.id).sort(), ['p8', 'page-7-7']);
  assert.deepEqual(store.state.archived.sort(), ['ended', 'p8']);
});

const endedNotionPage = (id) => ({
  id,
  properties: {
    '고유 키': { rich_text: [{ plain_text: id }] },
    '접수 종료일': { date: { start: '2026-11-01' } },
  },
});

test('a Notion stall that starts during archiving stops after one retry cycle and is reported', async () => {
  const h = stalledNotionHarness({
    rows: [],
    nowIso: MON_NOW,
    pages: [endedNotionPage('a'), endedNotionPage('b')],
    stall: (method, path) => method === 'PATCH' && path.startsWith('/pages/'),
  });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.equal(weeklyMails(h.mails).length, 1);
  assert.deepEqual(h.notionCalls.filter((call) => call.startsWith('PATCH')), Array(6).fill('PATCH /pages/a'));
  const summary = h.mails.find((mail) => mail.subject.includes('배치 오류'));
  assert.ok(summary.text.includes('cleanup_failed x2'));
  assert.ok(summary.text.includes('notion_network x2'));
  assert.ok(h.logs.some((line) => line.includes('archived=0')));
});

test('a Notion stall on urgent stamps keeps the alert sent and skips archive calls', async () => {
  const ended = endedNotionPage;
  const h = stalledNotionHarness({
    rows: [resupplyRow(MON)],
    nowIso: MON_NOW,
    pages: [ended('a'), ended('b')],
    stall: (method, path) => method === 'PATCH' && path.startsWith('/pages/'),
  });
  assert.equal(await run({ env: h.env, deps: h.deps }), 1);
  assert.equal(h.kakao.length, 1);
  assert.equal(h.notionCalls.filter((call) => call.startsWith('PATCH')).length, 6);
  const summary = h.mails.find((mail) => mail.subject.includes('배치 오류'));
  assert.ok(summary.text.includes('cleanup_failed x2'));
  assert.ok(summary.text.includes('notion_network'));
});

test('pages already archived are not touched again on the next weekly run', async () => {
  const remaining = new Map([['a', { id: 'a', key: 'a', lotto: null, urgentDate: null, end: '2026-11-01' }]]);
  const first = fakeStore(remaining);
  const one = harness({ store: first, nowIso: MON_NOW, fetch: apiFetch({ rows: [] }) });
  await run({ env: one.env, deps: one.deps });
  assert.deepEqual(first.state.archived, ['a']);

  // Notion 조회는 휴지통 페이지를 돌려주지 않으므로 다음 실행의 목록은 비어 있다.
  const second = fakeStore(new Map());
  const two = harness({ store: second, nowIso: '2026-11-08T22:30:00Z', fetch: apiFetch({ rows: [] }) });
  await run({ env: two.env, deps: two.deps });
  assert.deepEqual(second.state.archived, []);
});

test('invalid mode exits 1 before doing anything', async () => {
  const h = harness();
  assert.equal(await run({ env: { CHUNGYAK_MODE: 'nope' }, deps: h.deps }), 1);
  assert.equal(h.kakao.length, 0);
});

// ---- 확인 필요(시세 근거 약함): 긴급 알림 없음, 주간 메일의 별도 구역 ----

test('urgent selection never includes 확인 필요', () => {
  const base = { notice: notice(), urgentDate: null, pageId: 'p' };
  assert.equal(selectUrgent([{ ...base, status: '확인 필요' }], THU, regions).length, 0);
  assert.equal(selectUrgent([{ ...base, status: '로또' }, { ...base, status: '확인 필요' }], THU, regions).length, 1);
});

test('weekly selection carries the status, grade and grade reason of a 보류 notice, and no unused margin fields', () => {
  const record = {
    notice: notice({ stages: [{ name: '접수', start: THU, end: THU }] }),
    status: '확인 필요',
    grade: '보류',
    gradeDetail: '시세 근거 약함',
    gradeReason: '시세 근거 약함; 안전 마진 0.5억',
  };
  const [item] = selectWeekly([record], '2026-11-02', '2026-11-08', regions);
  assert.equal(item.status, '확인 필요');
  assert.equal(item.grade, '보류');
  assert.equal(item.gradeReason, '시세 근거 약함; 안전 마진 0.5억');
  // 메일이 쓰지 않는 마진율, 신뢰도, 사유는 싣지 않는다. 보류의 까닭은 등급 사유다.
  assert.deepEqual(Object.keys(item).sort(), ['grade', 'gradeDetail', 'gradeReason', 'notice', 'status', 'weekStages']);
  // 판정하지 않은 공고는 근거 요약이 없다.
  const [bare] = selectWeekly([{ notice: record.notice, status: null }], '2026-11-02', '2026-11-08', regions);
  assert.deepEqual([bare.grade, bare.gradeDetail, bare.gradeReason], [null, null, null]);
});

test('weekly mail groups items by grade (로또, 시세차익형, 실거주형, 보류), hides 패스 and shows the grade reason', () => {
  const week = [{ name: '접수', start: THU, end: THU }];
  const mail = buildWeeklyMail({
    items: [
      { notice: notice({ key: 'a', name: '합성로또단지' }), status: '로또', grade: '로또', gradeReason: '안전 마진 1.2억, 마진율 12%', weekStages: week },
      { notice: notice({ key: 'u', name: '합성차익단지' }), status: '아님', grade: '시세차익형', gradeReason: '안전 마진 -0.2억, 마진율 -2%; 신호: 같은 지구 앞 블록 1순위 15:1', weekStages: week },
      { notice: notice({ key: 'd', name: '합성실거주단지' }), status: '아님', grade: '실거주형', gradeReason: '안전 마진 -0.1억, 마진율 -1.2%; 그룹 그 외', weekStages: week },
      {
        notice: notice({ key: 'b', name: '합성<보류>단지', region: '경기' }),
        status: '확인 필요',
        grade: '보류',
        gradeReason: '시세 근거 약함',
        weekStages: week,
      },
      { notice: notice({ key: 'c', name: '합성패스단지' }), status: '아님', grade: '패스', gradeReason: '안전 마진 -2억, 마진율 -20%', weekStages: week },
    ],
    monday: '2026-11-02',
    sunday: '2026-11-08',
  });
  // 구역 순서는 로또, 시세차익형, 실거주형, 보류다. 패스는 싣지 않고 건수만 적는다. HTML은 이스케이프한다.
  const order = ['<h3>로또 1건</h3>', '<h3>시세차익형 1건</h3>', '<h3>실거주형 1건</h3>', '<h3>보류 1건</h3>'].map((head) => mail.html.indexOf(head));
  assert.ok(order.every((index) => index >= 0), mail.html);
  assert.deepEqual([...order].sort((x, y) => x - y), order);
  assert.ok(mail.html.includes('합성&lt;보류&gt;단지'));
  assert.ok(!mail.html.includes('<보류>'));
  assert.ok(mail.html.includes('<th>등급 사유</th>'));
  assert.ok(mail.html.includes('공고문과 시세를 직접 확인하세요'));
  assert.ok(mail.html.includes('<td>안전 마진 -0.1억, 마진율 -1.2%; 그룹 그 외</td>'));
  assert.ok(!mail.html.includes('합성패스단지') && !mail.text.includes('합성패스단지'));
  assert.ok(mail.html.includes('패스 1건은 싣지 않았습니다.') && mail.text.includes('패스 1건은 싣지 않았습니다.'));
  assert.ok(mail.html.indexOf('보류 1건') < mail.html.indexOf('추정치'));
  assert.equal(mail.subject, '[청약] 금주 일정 2026-11-02 ~ 2026-11-08 (4건)');
  // 텍스트판
  assert.ok(mail.text.includes('로또 1건\n- 합성로또단지 (서울) 접수 2026-11-05 / 안전 마진 1.2억, 마진율 12%'), mail.text);
  assert.ok(mail.text.includes('- 합성<보류>단지 (경기) 접수 2026-11-05 / 시세 근거 약함'));

  // 비어 있는 구역은 싣지 않는다. 패스만 있으면 일정이 없다고 적고 패스 건수를 알린다.
  const none = buildWeeklyMail({
    items: [{ notice: notice(), status: '로또', grade: '로또', weekStages: week }],
    monday: '2026-11-02',
    sunday: '2026-11-08',
  });
  assert.ok(none.html.includes('<h3>로또 1건</h3>'));
  for (const title of ['시세차익형', '실거주형', '보류']) assert.ok(!none.html.includes(`<h3>${title}`) && !none.text.includes(`${title} 1건`), title);
  assert.ok(!none.html.includes('싣지 않았습니다'));
  const onlyPass = buildWeeklyMail({ items: [{ notice: notice(), status: '아님', grade: '패스', weekStages: week }], monday: '2026-11-02', sunday: '2026-11-08' });
  assert.ok(!onlyPass.html.includes('<h3>') && onlyPass.html.includes('금주 알릴 접수 일정이 없습니다.') && onlyPass.html.includes('패스 1건은 싣지 않았습니다.'));
  assert.ok(onlyPass.subject.includes('(0건)'));
  const empty = buildWeeklyMail({ items: [], monday: '2026-11-02', sunday: '2026-11-08' });
  assert.ok(!empty.html.includes('<h3>') && empty.html.includes('금주 알릴 접수 일정이 없습니다.'));
  // 등급이 없는 행(판정하지 않았고 옛 아님만 저장된 행)은 근거가 없다는 뜻으로 보류에 둔다. 내부 판정만 있는 행은 거기서 옮긴다.
  const carried = buildWeeklyMail({
    items: [
      { notice: notice({ name: '합성이월' }), status: null, weekStages: week },
      { notice: notice({ key: 'k', name: '합성판별불가' }), status: '판별 불가', weekStages: week },
      { notice: notice({ key: 'l', name: '합성옛로또' }), status: '로또', weekStages: week },
    ],
    monday: '2026-11-02',
    sunday: '2026-11-08',
  });
  assert.ok(carried.html.includes('<h3>보류 2건</h3>') && carried.html.includes('<h3>로또 1건</h3>'), carried.html);
});

test('weekly mail caps long sections with a count note but never cuts 로또', () => {
  const week = [{ name: '접수', start: THU, end: THU }];
  const many = (grade, count) => Array.from({ length: count }, (_, index) => ({ notice: notice({ key: `${grade}-${index}`, name: `합성${grade}${index}` }), grade, weekStages: week }));
  const mail = buildWeeklyMail({ items: [...many('로또', 25), ...many('실거주형', 23)], monday: '2026-11-02', sunday: '2026-11-08' });
  assert.ok(mail.html.includes('<h3>로또 25건</h3>') && mail.html.includes('합성로또24'));
  // 상한에 걸린 구역은 제목에 전체 건수와 싣는 건수를 함께 적는다. 제목의 전체 건수와 메일 제목의 건수는 상한과 무관하게 공고 수다.
  assert.ok(mail.html.includes('<h3>실거주형 23건 (앞 20건만 표시)</h3>') && mail.html.includes('합성실거주형19') && !mail.html.includes('합성실거주형20'));
  assert.ok(mail.text.includes('실거주형 23건 (앞 20건만 표시)\n'));
  assert.ok(mail.html.includes('<h3>로또 25건</h3>'));
  assert.ok(mail.html.includes('외 3건은 Notion 표에서 확인하세요.') && mail.text.includes('외 3건은 Notion 표에서 확인하세요.'));
  assert.equal(mail.subject.includes('(48건)'), true);
});

test('Notion writes 보류 for 확인 필요 and reads old and new column values back as internal statuses', async () => {
  const props = buildProperties(notice(), { status: '확인 필요', reason: '사유' }, THU);
  assert.deepEqual(props['청약 등급'], { select: { name: '보류' } });
  assert.equal(props['로또 여부'], undefined);
  // main이 정한 등급과 등급 사유가 있으면 그 값을 쓴다.
  const graded = buildProperties(notice(), { status: '아님', grade: '실거주형', gradeReason: '안전 마진 -0.1억, 마진율 -1%' }, THU);
  assert.deepEqual(graded['청약 등급'], { select: { name: '실거주형' } });
  assert.deepEqual(graded['등급 사유'], { rich_text: [{ type: 'text', text: { content: '안전 마진 -0.1억, 마진율 -1%' } }] });
  // 옛 등급 값(판정 보류)은 보류로 읽는다.
  const parsed = parseExistingPage({ id: 'p', properties: { '청약 등급': { select: { name: '판정 보류' } }, '등급 사유': { rich_text: [{ plain_text: '시세 근거 약함' }] } } });
  assert.equal(parsed.grade, '보류');
  assert.equal(parsed.gradeReason, '시세 근거 약함');
  // 옛 열의 값도 읽는다. 확인 필요는 내부 판정으로 남고, 등급은 보류다.
  const legacy = parseExistingPage({ id: 'p', properties: { '로또 여부': { select: { name: '확인 필요' } } } });
  assert.deepEqual([legacy.lotto, legacy.grade], ['확인 필요', '보류']);

  const fresh = notionFake();
  const store = createNotionStore({ key: 'k', parentPageId: 'parent', config: notionConfig, sources: ['a'], fetch: fresh.fetch, minIntervalMs: 0 });
  await store.init();
  const created = fresh.calls.find((call) => call.path === '/databases');
  assert.deepEqual(created.body.properties['청약 등급'].select.options, [
    { name: '로또', color: 'green' },
    { name: '시세차익형', color: 'blue' },
    { name: '실거주형', color: 'yellow' },
    { name: '패스', color: 'gray' },
    { name: '보류', color: 'default' },
  ]);
  assert.deepEqual(created.body.properties['등급 사유'], { rich_text: {} });
  assert.equal(created.body.properties['로또 여부'], undefined);
  assert.equal(created.body.properties['할 일'], undefined);
});

test('urgent selection alerts only the internal 로또 status, never 시세차익형, 실거주형, 패스 or 보류', () => {
  const base = { notice: notice(), urgentDate: null, pageId: 'p' };
  for (const grade of ['시세차익형', '실거주형', '패스', '보류', '고려', '안전마진 없음', '판정 보류']) {
    assert.equal(selectUrgent([{ ...base, status: '아님', grade }, { ...base, status: '확인 필요', grade }], THU, regions).length, 0, grade);
  }
  assert.equal(selectUrgent([{ ...base, status: '로또', grade: '로또' }], THU, regions).length, 1);
});

test('weekly selection carries the grade and its detail, derives a grade from a bare status, and keeps 패스 for the mail to count', () => {
  const stages = [{ name: '접수', start: THU, end: THU }];
  const records = [
    { notice: notice({ key: 'a', stages }), status: '아님', grade: '고려', gradeDetail: '마진율 -1.2%' },
    { notice: notice({ key: 'b', stages }), status: '로또' },
    { notice: notice({ key: 'c', stages }), status: '확인 필요' },
    { notice: notice({ key: 'd', stages }), status: '아님' },
    { notice: notice({ key: 'e', stages }), status: '아님', grade: '패스' },
  ];
  const items = selectWeekly(records, '2026-11-02', '2026-11-08', regions);
  assert.deepEqual(items.map((item) => item.grade), ['고려', '로또', '보류', null, '패스']);
  assert.equal(items[0].gradeDetail, '마진율 -1.2%');
  assert.equal(items[1].gradeDetail, null);
  // 패스는 메일(buildWeeklyMail)이 싣지 않고 건수만 적는다. 등급을 모르는 항목은 거기서 보류에 둔다.
  const mail = buildWeeklyMail({ items: items.map((item) => (item.grade === '고려' ? { ...item, grade: '실거주형' } : item)), monday: '2026-11-02', sunday: '2026-11-08' });
  assert.ok(mail.html.includes('<h3>보류 2건</h3>') && mail.html.includes('패스 1건은 싣지 않았습니다.'), mail.html);
});

test('an applyhome kind that stays empty while open stored rows exist defers the weekly mail, archives nothing and is counted', async () => {
  // 오류 없이 빈 수집은 저장된 행을 정리하는 근거가 아니다. 접수 중인 청약홈 APT 행이 있는데 APT가 비면 수집이 빈 것으로 본다.
  const pages = weeklyPages();
  pages.set('open', { id: 'open', key: 'open', source: '청약홈', typeLabel: 'APT', lotto: null, urgentDate: null, end: '2026-12-01' });
  const store = fakeStore(pages);
  const asked = [];
  const base = apiFetch({ rows: [] });
  const h = harness({ store, nowIso: MON_NOW, fetch: async (url) => { if (String(url).includes('getAPTLttotPblancDetail')) asked.push(1); return base(url); } });
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  // 처음 1번과 짧은 재시도 2번(config.applyhome.emptyRetryMs)
  assert.equal(asked.length, 3);
  assert.equal(weeklyMails(h.mails).length, 0);
  assert.deepEqual(store.state.archived, []);
  assert.deepEqual(store.state.upserts, []);
  const line = h.logs.find((entry) => entry.startsWith('collected='));
  assert.ok(line.includes('collect_empty_apt=1'), line);
  assert.ok(line.includes('collect_empty_remainder=1'), line);
  assert.ok(line.includes('collect_empty_suspect=1'), line);
  assert.ok(line.includes('grade_hold_low_confidence=0'), line);
  assert.ok(h.logs.some((entry) => entry.startsWith('valuation same_path=0 ')), h.logs.join('\n'));
  assert.ok(h.logs.some((entry) => entry.startsWith('errors=') && entry.includes('weekly_deferred')), h.logs.join('\n'));
  // 같은 날 저장 행이 없는 종류만 비면(새 DB) 미루지 않는다.
  const fresh = harness({ store: fakeStore(weeklyPages()), nowIso: MON_NOW, fetch: apiFetch({ rows: [] }) });
  await run({ env: fresh.env, deps: fresh.deps });
  assert.equal(weeklyMails(fresh.mails).length, 1);
});

// 무순위 종류가 오류 없이 비었을 때 저장된 행(합성 값). 오늘 접수가 시작되는 로또 행이다.
const storedRemainder = (extra = {}) => ({
  id: 'page-5-5', key: '5-5', source: '청약홈', typeLabel: '무순위', region: '서울', name: '합성무순위단지', link: 'https://www.applyhome.co.kr/r',
  lotto: '로또', grade: '로또청약', weakEvidenceAlert: false, urgentDate: null, start: THU, end: '2026-11-06', ...extra,
});

test('a suspect-empty applyhome kind still sends the start-day alert of a stored 로또 row once, from stored values, without writing the row', async () => {
  const PROFILE = JSON.stringify({ residenceSido: '서울', residenceYears: 3, specialTracks: [] });
  const store = fakeStore(new Map([['5-5', storedRemainder()]]));
  // 모든 종류가 비어 무순위도 빈다. 프로필이 있어도(requireTrack) 추천을 모르는 기록은 막지 않는다.
  const h = harness({ store, fetch: apiFetch({ rows: [] }), env: { CHUNGYAK_PROFILE: PROFILE } });
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  assert.equal(h.kakao.length, 1);
  assert.ok(h.kakao[0].text.startsWith(`[로또 청약] 합성무순위단지\n무순위 접수 오늘 시작 ${THU}~2026-11-06`), h.kakao[0].text);
  assert.ok(h.kakao[0].text.includes('청약홈 수집이 비어 저장된 판별로 알림'), h.kakao[0].text);
  assert.equal(h.kakao[0].url, 'https://www.applyhome.co.kr/r');
  assert.deepEqual(store.state.stamps, [{ id: 'page-5-5', date: THU }]);
  // 다시 판정하거나 저장하지 않는다.
  assert.deepEqual(store.state.upserts, []);
  const line = h.logs.find((entry) => entry.startsWith('collected='));
  assert.ok(line.includes('collect_empty_remainder=1') && line.includes('collect_empty_suspect=1') && line.includes('collect_empty_carried=1') && line.includes('urgent=1'), line);

  // 같은 날 다시 돌면 발송일이 있어 보내지 않는다.
  const again = harness({ store: fakeStore(new Map([['5-5', storedRemainder({ urgentDate: THU })]])), fetch: apiFetch({ rows: [] }) });
  await run({ env: again.env, deps: again.deps });
  assert.equal(again.kakao.length, 0);

  // 근거 약함 알림 표시가 있는 행은 그 머리말로 보낸다.
  const weak = harness({ store: fakeStore(new Map([['5-5', storedRemainder({ lotto: '판별 불가', grade: '판정 보류', weakEvidenceAlert: true, margin: 30000, marginRate: 0.3 })]])), fetch: apiFetch({ rows: [] }) });
  await run({ env: weak.env, deps: weak.deps });
  assert.equal(weak.kakao.length, 1);
  assert.ok(weak.kakao[0].text.startsWith('[로또 후보·근거 약함] 합성무순위단지\n무순위 접수 오늘 시작'), weak.kakao[0].text);

  // 접수가 끝난 행, 로또가 아닌 행, 다른 소스의 행은 알리지 않는다.
  for (const extra of [{ start: '2026-11-01', end: '2026-11-04' }, { lotto: '아님', grade: '패스' }, { source: 'LH' }]) {
    const other = harness({ store: fakeStore(new Map([['5-5', storedRemainder(extra)]])), fetch: apiFetch({ rows: [] }) });
    await run({ env: other.env, deps: other.deps });
    assert.equal(other.kakao.length, 0, JSON.stringify(extra));
  }
});

test('a kind that was collected is unchanged: a stored row missing from it gets no carried alert', async () => {
  // 무순위 수집에 다른 공고(재공급 단지)가 있어 빈 종류가 아니다. 수집되지 않은 저장 행은 예전처럼 다루지 않는다.
  const store = fakeStore(new Map([['5-5', storedRemainder()]]));
  const h = harness({ store, fetch: apiFetch({ rows: [resupplyRow('2026-11-20')] }) });
  assert.equal(await run({ env: h.env, deps: h.deps }), 0);
  assert.equal(h.kakao.length, 0);
  assert.deepEqual(store.state.stamps, []);
  assert.deepEqual(store.state.upserts.map((item) => item.key), ['7-7']);
  const line = h.logs.find((entry) => entry.startsWith('collected='));
  assert.ok(line.includes('collect_empty_remainder=0') && line.includes('collect_empty_carried=0'), line);
});

test('carriedStages builds stages from stored dates with the collector stage names', () => {
  assert.deepEqual(carriedStages({ typeLabel: '무순위', start: THU, end: '2026-11-06' }), [{ name: '무순위 접수', start: THU, end: '2026-11-06' }]);
  assert.deepEqual(carriedStages({ typeLabel: '불법행위 재공급', start: THU, end: null }), [{ name: '재공급 접수', start: THU, end: null }]);
  assert.deepEqual(carriedStages({ typeLabel: '임의공급', start: THU, end: '2026-11-01' }), [{ name: '임의 접수', start: THU, end: null }]);
  // APT는 특별공급·1순위·2순위 이름을 쓰고, 같은 날 시작하는 본 접수는 겹쳐 두지 않는다. 추천 접수일도 단계가 된다.
  assert.deepEqual(carriedStages({ typeLabel: 'APT', start: THU, end: '2026-11-10', special: THU, rank1: '2026-11-06', rank2: '2026-11-07', recommendDate: '2026-11-09', recommendTrack: '특별(신혼부부)', recommendEnd: '2026-11-09' }), [
    { name: '특별공급', start: THU, end: null },
    { name: '1순위', start: '2026-11-06', end: null },
    { name: '2순위', start: '2026-11-07', end: null },
    { name: '특별(신혼부부)', start: '2026-11-09', end: '2026-11-09' },
  ]);
  // 단계 이름을 모르면 `접수`다. 날짜가 없으면 단계도 없다.
  assert.deepEqual(carriedStages({ typeLabel: 'APT', start: THU, end: THU }), [{ name: '접수', start: THU, end: THU }]);
  assert.deepEqual(carriedStages({ typeLabel: '무순위' }), []);
});

test('carried records are alert-only: no weekly mail line and no dry-run lotto or grade counts', async () => {
  // carriedRecords로 만든 기록은 주간 메일 항목에 들지 않는다.
  const rows = [storedRemainder(), storedRemainder({ key: '6-6', id: 'page-6-6', lotto: '판별 불가', grade: '판정 보류', weakEvidenceAlert: true })];
  const carried = carriedRecords(rows, ['remainder'], THU, new Set(), runConfig);
  assert.deepEqual(carried.map((record) => [record.status, record.carried]), [['로또', true], ['확인 필요', true]]);
  assert.deepEqual(selectWeekly(carried, '2026-11-02', '2026-11-08', runConfig.alertRegions), []);
  // 같은 기록이 carried가 아니면 실린다(비교용).
  assert.equal(selectWeekly(carried.map((record) => ({ ...record, carried: false })), '2026-11-02', '2026-11-08', runConfig.alertRegions).length, 2);

  // 수집이 빈 날 force-weekly로 주간 메일을 보내도 저장된 값으로 더한 행은 싣지 않고, 긴급 알림은 간다.
  const forced = harness({ store: fakeStore(new Map([['5-5', storedRemainder()]])), fetch: apiFetch({ rows: [] }) });
  assert.equal(await run({ argv: ['--force-weekly'], env: forced.env, deps: forced.deps }), 0);
  assert.equal(forced.kakao.length, 1);
  assert.equal(weeklyMails(forced.mails).length, 1);
  assert.ok(weeklyMails(forced.mails).every((mail) => !mail.text.includes('합성무순위단지') && !mail.html.includes('합성무순위단지')), JSON.stringify(weeklyMails(forced.mails).map((mail) => mail.text)));

  // dry-run의 lotto=·check_needed=·등급 건수는 이번 실행의 판정만 센다. 긴급 알림 후보에는 든다.
  const dry = harness({ store: fakeStore(new Map([['5-5', storedRemainder()]])), fetch: apiFetch({ rows: [] }) });
  assert.equal(await run({ argv: ['--dry-run'], env: dry.env, deps: dry.deps }), 0);
  const line = dry.logs.find((entry) => entry.startsWith('dry-run lotto='));
  assert.ok(line.startsWith('dry-run lotto=0 check_needed=0 grade_lotto=0 '), line);
  assert.ok(line.includes(' urgent_candidates=1 '), line);
});

test('networkCauseCode reads the fetch cause, nested address errors and falls back to UNKNOWN', async () => {
  const { networkCauseCode } = await import('../src/util.js');
  assert.equal(networkCauseCode(new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } })), 'UND_ERR_CONNECT_TIMEOUT');
  assert.equal(networkCauseCode(new TypeError('fetch failed', { cause: { errors: [{ code: 'ETIMEDOUT' }, { code: 'ENETUNREACH' }] } })), 'ETIMEDOUT+ENETUNREACH');
  assert.equal(networkCauseCode(new TypeError('fetch failed', { cause: { code: 'see https://x' } })), 'UNKNOWN');
  assert.equal(networkCauseCode(new Error('x')), 'UNKNOWN');
});
