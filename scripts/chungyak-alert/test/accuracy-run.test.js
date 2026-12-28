import assert from 'node:assert/strict';
import {
  mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { parse } from 'yaml';
import {
  MAX_WEEKS, checkHistory, closeWeek, emptyHistory, parseHistory,
} from '../src/accuracy/history.js';
import { MAIN_ARTIFACT, createArtifactStore } from '../src/accuracy/history-store.js';
import { escapeMd, historyNotes } from '../src/accuracy/report.js';
import { originOf, parseArgs, run } from '../src/accuracy/run.js';

const sleep = async () => {};
const REPO = 'owner/repo';
const API = 'https://api.github.com';

const mainRun = (id, extra = {}) => ({
  id, event: 'schedule', head_branch: 'main', conclusion: 'success', created_at: `2027-01-${String(id).padStart(2, '0')}T00:00:00Z`, head_repository: { full_name: REPO }, ...extra,
});
const zipOf = (text, name = 'history.json') => zipSync({ [name]: strToU8(text), 'summary.md': strToU8('x') });

// runs: [{ run, artifact: { expired?, bytes?, status? } | null }]
function github(runs, calls = []) {
  return async (url) => {
    calls.push(url);
    if (url.startsWith(`${API}/repos/${REPO}/actions/workflows/chungyak-accuracy.yml/runs`)) return Response.json({ workflow_runs: runs.map(({ run: item }) => item) });
    const listed = /runs\/(\d+)\/artifacts/.exec(url);
    if (listed) {
      const { artifact } = runs.find(({ run: item }) => item.id === Number(listed[1]));
      return Response.json({ artifacts: artifact ? [{ id: Number(listed[1]), name: MAIN_ARTIFACT, expired: artifact.expired ?? false, size_in_bytes: 100 }] : [] });
    }
    const { artifact } = runs.find(({ run: item }) => item.id === Number(/artifacts\/(\d+)\/zip/.exec(url)[1]));
    return artifact.status ? new Response('', { status: artifact.status }) : new Response(artifact.bytes);
  };
}
const storeOf = (fetch, dir = '.') => createArtifactStore({
  fetch, token: 't', repository: REPO, dir, runId: 99, sleep,
});
const saved = (extra = {}) => JSON.stringify({ ...emptyHistory('2026-12-29', 'main'), ...extra });

test('artifact store: the newest successful main run is used; PR, fork, branch and current runs never are', async () => {
  const other = { bytes: zipOf(saved({ startedAt: '2020-01-01' })) };
  const runs = [
    { run: mainRun(20, { event: 'pull_request' }), artifact: other },
    { run: mainRun(19, { head_repository: { full_name: 'fork/repo' } }), artifact: other },
    { run: mainRun(18, { head_branch: 'feat/x', event: 'workflow_dispatch' }), artifact: other },
    { run: mainRun(17, { conclusion: 'failure' }), artifact: other },
    { run: mainRun(99), artifact: other },
    { run: mainRun(4), artifact: { bytes: zipOf(saved({ startedAt: '2026-12-01' })) } },
    { run: mainRun(5), artifact: { bytes: zipOf(saved()) } },
  ];
  const calls = [];
  const loaded = await storeOf(github(runs, calls)).load();
  assert.deepEqual([loaded.state, loaded.detail, loaded.history.startedAt], ['loaded', null, '2026-12-29']);
  // 목록 한 번, 실패한 실행(17)의 목록과 파일, 쓴 실행(5)의 목록과 파일
  assert.equal(calls.length, 5);
});

test('artifact store: a history written by a PR run is refused even under the main name', async () => {
  const loaded = await storeOf(github([{ run: mainRun(5), artifact: { bytes: zipOf(saved({ origin: 'preview' })) } }])).load();
  assert.deepEqual([loaded.history, loaded.state, loaded.detail], [null, 'malformed', 'history_origin']);
});

test('artifact store: a run that failed on purpose after a long hold is inherited, any other failed run is not', async () => {
  const good = { run: mainRun(5), artifact: { bytes: zipOf(saved()) } };
  const failed = (artifact) => [{ run: mainRun(12, { conclusion: 'failure' }), artifact }, good];
  const week = (extra) => ({ date: '2027-01-11', parts: {}, ...extra });
  const start = async (runs) => {
    const { history, state, detail } = await storeOf(github(runs)).load();
    return [history.startedAt, state, detail];
  };
  assert.deepEqual(await start(failed({ bytes: zipOf(saved({ startedAt: '2026-12-01', weeks: [week({ stalled: ['window'] })] })) })), ['2026-12-01', 'loaded', null]);
  for (const artifact of [null, { expired: true }, { bytes: zipOf('{') }, { bytes: zipOf(saved({ startedAt: '2026-12-01', weeks: [week()] })) }]) {
    assert.deepEqual(await start(failed(artifact)), ['2026-12-29', 'loaded', null]);
  }
});

test('artifact store: a long row of failed runs without an artifact does not hide the good history before them', async () => {
  const failed = Array.from({ length: 20 }, (_, i) => ({ run: mainRun(i + 6, { conclusion: 'failure' }), artifact: null }));
  const loaded = await storeOf(github([...failed, { run: mainRun(5), artifact: { bytes: zipOf(saved()) } }])).load();
  assert.deepEqual([loaded.state, loaded.detail, loaded.history?.startedAt], ['loaded', null, '2026-12-29']);
  // 기록이 있는 실행은 20개까지만 받아 본다
  const calls = [];
  const broken = Array.from({ length: 25 }, (_, i) => ({ run: mainRun(i + 1), artifact: { bytes: zipOf('{') } }));
  assert.equal((await storeOf(github(broken, calls)).load()).state, 'malformed');
  assert.equal(calls.filter((url) => url.endsWith('/zip')).length, 20);
});

test('artifact store: missing, expired and malformed histories start over with a reason', async () => {
  const cases = [
    [[], 'first', null],
    [[{ run: mainRun(5), artifact: null }], 'missing', null],
    [[{ run: mainRun(5), artifact: { expired: true } }], 'expired', null],
    [[{ run: mainRun(5), artifact: { status: 410 } }], 'expired', null],
    [[{ run: mainRun(5), artifact: { bytes: strToU8('not a zip') } }], 'malformed', 'history_zip'],
    [[{ run: mainRun(5), artifact: { bytes: zipOf('{}', 'other.json') } }], 'malformed', 'history_zip'],
    [[{ run: mainRun(5), artifact: { bytes: zipOf('{') } }], 'malformed', 'history_json'],
    [[{ run: mainRun(5), artifact: { bytes: zipOf('{"schema":9}') } }], 'malformed', 'history_version'],
    [[{ run: mainRun(5), artifact: { bytes: zipOf('{"schema":1}') } }], 'malformed', 'history_shape'],
  ];
  for (const [runs, state, detail] of cases) {
    const loaded = await storeOf(github(runs)).load();
    assert.deepEqual([loaded.history, loaded.state, loaded.detail], [null, state, detail], `${state} ${detail}`);
  }
});

test('artifact store: an unusable newest history falls back to the one before and says so', async () => {
  const loaded = await storeOf(github([
    { run: mainRun(5), artifact: { bytes: zipOf('{') } }, { run: mainRun(4), artifact: { bytes: zipOf(saved()) } },
  ])).load();
  assert.deepEqual([loaded.state, loaded.detail], ['loaded', 'history_json']);
});

test('artifact store: not being able to ask GitHub is an error, not an empty history', async () => {
  for (const [fetch, kind] of [
    [async () => new Response('', { status: 503 }), 'history_http_503'],
    [async () => new Response('', { status: 403 }), 'history_http_403'],
    [async () => { throw new TypeError('fetch failed'); }, 'history_network'],
    [async () => Response.json({}), 'history_api'],
    [github([{ run: mainRun(5), artifact: { status: 500 } }]), 'history_http_500'],
  ]) await assert.rejects(storeOf(fetch).load(), { kind });
});

test('history: broken entries are dropped and counted, an unknown shape throws', () => {
  const history = emptyHistory('2026-12-29', 'main');
  history.weeks = [{ date: '2026-12-29', parts: {} }, { date: 'x' }, null];
  history.prices.open = { a: { estimate: 1, area: 1, asOf: '2026-12-29', lastSeen: '2026-12-29' }, b: { estimate: 'x' } };
  history.windows.open = { a: { known: [], entries: [{ since: '2026-12-29', until: '2026-12-29', from: '2027-13', to: '2027-01' }] } };
  const { history: read, dropped } = checkHistory(history);
  assert.deepEqual([read.weeks.length, Object.keys(read.prices.open), Object.keys(read.windows.open), dropped], [1, ['a'], [], 4]);
  for (const text of ['null', '[]', '{"schema":1,"weeks":[]}']) assert.throws(() => parseHistory(text), /history_/);
});

test('history: a section that is missing or unreadable starts empty while the rest is kept', () => {
  const history = emptyHistory('2026-12-29', 'main');
  history.prices.open.a = { estimate: 1, area: 1, asOf: '2026-12-29', lastSeen: '2026-12-29' };
  delete history.chances;
  history.plans = { open: [] };
  const read = checkHistory(history);
  assert.deepEqual([read.reset, Object.keys(read.history.prices.open), read.history.chances], [['plans', 'chances'], ['a'], { open: {}, done: {}, cases: [] }]);
  assert.match(historyNotes({ state: 'loaded', detail: null, ...read }).join(), /보도된 계획, 단계별 비율.*나머지는 이어 갑니다/);
});

test('history: 60 weeks at most, while unresolved predictions stay however old they are', () => {
  let history = emptyHistory('2025-01-06', 'main');
  history.prices.open.old = { estimate: 1, area: 1, asOf: '2025-01-06' };
  history.windows.cases.push({ recordedAt: '2025-01-06', reason: 'x' });
  const start = Date.parse('2025-01-06');
  for (let i = 0; i < 80; i += 1) {
    const today = new Date(start + i * 7 * 86400000).toISOString().slice(0, 10);
    history = closeWeek(history, { today, week: { date: today, parts: {} }, origin: 'main' });
    history = closeWeek(history, { today, week: { date: today, parts: {} }, origin: 'main' });
  }
  assert.deepEqual([history.weeks.length, history.windows.cases.length, Object.keys(history.prices.open)], [MAX_WEEKS, 0, ['old']]);
});

// ---- 전체 실행

const dirs = [];
test.after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const tempDir = () => {
  dirs.push(mkdtempSync(join(tmpdir(), 'accuracy-')));
  return dirs.at(-1);
};

const project = (extra) => ({
  id: 'seoul-1', name: '비밀|<b>구역', region: '서울', kind: '재개발', stage: '착공', stageDates: { 착공: '2026-10-01' }, live: false, notices: [],
  window: { from: '2026-10', to: '2027-10' }, windowStatus: 'estimated', windowRule: '재개발:착공', ...extra,
});
const block = (now) => ({ block: 'A1', rental: false, performance: { representative: { area: 84 }, market: { now } } });
const town = (now) => ({ id: 'town-a', name: '가지구', region: '경기', windowStatus: 'done', blocks: [block(now)] });
const site = (date, projects) => {
  const blocks = projects.flatMap((item) => item.blocks ?? []).length;
  return {
    generatedAt: `${date}T07:10:00+09:00`,
    sources: { notices: { skipped: null, errors: [], linked: projects.filter((item) => item.notices?.length > 0).length }, performance: { blocks, estimated: blocks } },
    projects,
  };
};

async function weekly(today, data, history, extraEnv = {}) {
  const dir = tempDir();
  const lines = [];
  const summaryFile = join(dir, 'step.md');
  const artifact = history === null ? [] : [{ run: mainRun(5), artifact: { bytes: zipOf(history) } }];
  const api = github(artifact);
  const code = await run({
    argv: ['--out', dir],
    env: {
      GITHUB_ACTIONS: 'true', GITHUB_TOKEN: 't', GITHUB_REPOSITORY: REPO, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'schedule', GITHUB_STEP_SUMMARY: summaryFile, ...extraEnv,
    },
    fetch: async (url) => (String(url).startsWith(API) ? api(String(url)) : data()),
    today,
    log: (line) => lines.push(line),
    newtownsFile: 'no-such-file.yaml',
    sleep,
  });
  const read = (name) => readFileSync(join(dir, name), 'utf8');
  return { code, lines, read, summary: () => readFileSync(summaryFile, 'utf8') };
}

test('two runs: the first records predictions, the second scores them from the downloaded history', async () => {
  const first = await weekly('2027-01-04', () => Response.json(site('2027-01-04', [project(), town({ estimate: 90000, scope: '시군구' })])), null);
  assert.equal(first.code, 0);
  assert.match(first.summary(), /첫 실행/);
  assert.match(first.summary(), /임대 메뉴가 아직 없습니다/);
  const second = await weekly('2027-01-11', () => Response.json(site('2027-01-11', [
    project({ windowStatus: 'announced', notices: [{ key: 'n1', name: '가아파트', typeLabel: 'APT', announceDate: '2027-01-07' }] }),
    town({ estimate: 100000, scope: '같은 단지' }),
  ])), first.read('history.json'));
  assert.equal(second.code, 0);
  const report = JSON.parse(second.read('report.json'));
  const part = (id) => report.parts.find((item) => item.id === id);
  assert.deepEqual([part('window').checked, part('window').matched, part('window').waiting], [1, 1, 0]);
  assert.deepEqual([part('price').checked, part('price').matched, part('price').status], [1, 1, '아직 부족']);
  assert.match(second.summary(), /아직 부족합니다: 맞춰 본 것 1/);
  assert.match(second.summary(), /읽은 비율.*정확도가 아닙니다/);
  assert.doesNotMatch(second.summary(), /살펴볼 것\*\* 이전 기록/);
  const history = JSON.parse(second.read('history.json'));
  assert.deepEqual([history.startedAt, history.weeks.length, history.origin], ['2027-01-04', 2, 'main']);
  // 로그에는 이름이 없다
  assert.doesNotMatch([...first.lines, ...second.lines].join('\n'), /[가-힣]/);
});

test('a PR run marks its history as preview', async () => {
  const pr = await weekly('2027-01-04', () => Response.json(site('2027-01-04', [])), null, { GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/1/merge' });
  assert.equal(JSON.parse(pr.read('history.json')).origin, 'preview');
  assert.equal(originOf({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/feat' }), 'preview');
});

test('a malformed history restarts visibly; an unreadable site fails without writing a history', async () => {
  const restarted = await weekly('2027-01-04', () => Response.json(site('2027-01-04', [])), '{');
  assert.equal(restarted.code, 0);
  assert.match(restarted.summary(), /읽을 수 없어 새로 시작/);
  const failed = await weekly('2027-01-04', () => new Response('', { status: 404 }), saved());
  assert.equal(failed.code, 1);
  assert.deepEqual(failed.lines, ['accuracy failed=previous_http_404']);
  assert.match(failed.summary(), /점검을 하지 못했습니다/);
  assert.throws(() => failed.read('history.json'));
});

test('a changed data shape and many vanished predictions are on top of the summary', async () => {
  const many = Array.from({ length: 10 }, (_, i) => project({ id: `seoul-${i}` }));
  const first = await weekly('2027-01-04', () => Response.json(site('2027-01-04', many)), null);
  const renumbered = await weekly('2027-01-11', () => Response.json(site('2027-01-11', many.map((item) => ({ ...item, id: `x${item.id}` })))), first.read('history.json'));
  assert.match(renumbered.summary(), /기록한 예측 20개 중 10개가 사이트에서 사라졌습니다/);
  const moved = site('2027-01-11', many);
  moved.sources.notices.linked = 3;
  const held = await weekly('2027-01-11', () => Response.json(moved), first.read('history.json'));
  assert.equal(held.code, 0);
  assert.match(held.summary(), /살펴볼 것\*\* 공고가 이어진 사업이 지도 빌드로는 3곳/);
  assert.match(held.summary(), /예상 시기와 실제 공고 \|.*채점 보류/);
  assert.deepEqual(JSON.parse(held.read('history.json')).windows, JSON.parse(first.read('history.json')).windows);
});

test('three weeks on hold in a row ask the workflow to fail, after the history is written', async () => {
  const drifted = (date) => {
    const data = site(date, [project()]);
    data.sources.notices.linked = 3;
    return () => Response.json(data);
  };
  const output = join(tempDir(), 'output');
  writeFileSync(output, '');
  const step = (date, data, history, env = {}) => weekly(date, data, history, { GITHUB_OUTPUT: output, ...env });
  let last = await step('2027-01-04', () => Response.json(site('2027-01-04', [project()])), null);
  // 같은 주에 여러 번 돌린 것은 3주가 아니다
  for (const date of ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-18']) last = await step(date, drifted(date), last.read('history.json'));
  assert.equal(readFileSync(output, 'utf8'), '');
  const before = last.read('history.json');
  // PR은 알리기만 한다
  const pr = await step('2027-01-25', drifted('2027-01-25'), before, { GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/1/merge' });
  assert.match(pr.summary(), /3주 넘게 잇달아/);
  assert.equal(readFileSync(output, 'utf8'), '');
  last = await step('2027-01-25', drifted('2027-01-25'), before);
  assert.equal(last.code, 0);
  assert.equal(readFileSync(output, 'utf8'), 'stalled=window\n');
  const history = JSON.parse(last.read('history.json'));
  assert.deepEqual([history.weeks.at(-1).stalled, Object.keys(history.windows.open)], [['window'], ['seoul-1']]);
  // 고쳐지면 바로 풀린다
  const fixed = await step('2027-02-01', () => Response.json(site('2027-02-01', [project()])), last.read('history.json'));
  assert.deepEqual(JSON.parse(fixed.read('report.json')).stalled, []);
});

test('the workflow fails for a long hold only after the upload', () => {
  const { steps } = parse(readFileSync(new URL('../../../.github/workflows/chungyak-accuracy.yml', import.meta.url), 'utf8')).jobs.check;
  const upload = steps.findIndex((step) => step.uses?.startsWith('actions/upload-artifact'));
  const fail = steps.findIndex((step) => step.if?.includes('steps.check.outputs.stalled'));
  assert.ok(steps.some((step) => step.id === 'check') && upload > 0 && fail === steps.length - 1 && fail > upload);
});

test('stage shares (chances) in the site data reach the check', async () => {
  const data = { ...site('2027-01-04', [project({ saleHouseholds: 100 })]), chances: { windowMonths: 12, stages: { 착공: { hit: 12, total: 22, maxAgeMonths: 30 } } } };
  const result = await weekly('2027-01-04', () => Response.json(data), null);
  assert.equal(JSON.parse(result.read('report.json')).parts.find(({ id }) => id === 'chance').waiting, 1);
});

test('an old site snapshot is pointed out', async () => {
  const old = await weekly('2027-01-11', () => Response.json(site('2027-01-04', [])), saved());
  assert.match(old.summary(), /7일 전 것입니다/);
});

test('names from outside cannot break the summary, and arguments are checked', () => {
  assert.equal(escapeMd('a|b\n<img> [x](y)'), 'a\\|b &lt;img&gt; \\[x\\](y)');
  assert.equal(escapeMd('https://a.kr www.b.kr @kim c@d.kr GH-12 mailto:x').replaceAll('\u200B', '^'), 'https:^//a.kr www^.b.kr @^kim c@^d.kr GH^-12 mailto:^x');
  assert.deepEqual(parseArgs(['--out', 'x']), { out: 'x', site: null, history: null });
  assert.throws(() => parseArgs(['--nope', 'x']), /accuracy_args/);
});

test('a local run reads and writes plain files', async () => {
  const dir = tempDir();
  const siteFile = join(dir, 'site.json');
  writeFileSync(siteFile, JSON.stringify(site('2027-01-04', [project()])));
  const options = { env: {}, today: '2027-01-04', log: () => {}, sleep };
  assert.equal(await run({ ...options, argv: ['--site', siteFile, '--out', join(dir, 'a')] }), 0);
  assert.equal(await run({ ...options, argv: ['--site', siteFile, '--history', join(dir, 'a', 'history.json'), '--out', join(dir, 'b')] }), 0);
  assert.equal(JSON.parse(readFileSync(join(dir, 'b', 'report.json'), 'utf8')).history.state, 'loaded');
});
