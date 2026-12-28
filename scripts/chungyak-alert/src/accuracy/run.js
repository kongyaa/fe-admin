import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AppError, kstToday, safeError } from '../util.js';
import { DEFAULT_NEWTOWNS } from '../pipeline/build-map.js';
import { loadNewtowns } from '../pipeline/newtowns.js';
import { DEFAULT_PREVIOUS_URL, loadPrevious } from '../pipeline/previous.js';
import { checkChances } from './chances.js';
import { checkCompetition } from './competition.js';
import {
  MAIN_ORIGIN, PREVIEW_ORIGIN, closeWeek, emptyHistory, isDay, isObject,
} from './history.js';
import { createArtifactStore, createFileStore } from './history-store.js';
import { checkPlans } from './plans.js';
import { checkPrices } from './prices.js';
import {
  checkAudienceKnown, checkAudienceText, checkDates, checkDeposits,
} from './rentals.js';
import { historyNotes, renderMarkdown, statusOf } from './report.js';
import { checkWindows } from './windows.js';

// 지금 배포된 지도 자료와 지난 기록으로 정확도를 점검한다. 자료를 고치지 않고, 공공 API도 부르지 않는다.
// 점검 자체를 못 하면(자료나 기록을 확인하지 못함, 코드 오류) 1로 끝난다. 정확도가 낮은 것은 '살펴볼 것'이지 실패가 아니다.
// 한 항목을 3주 잇달아 채점하지 못하면 기록을 올린 뒤 워크플로가 실패로 끝난다(GITHUB_OUTPUT의 stalled).

// 사이트는 하루 두 번 다시 만든다. 이보다 오래된 자료면 알린다
const MAX_SITE_AGE_DAYS = 3;
// 한 항목을 이만큼 잇달아 채점하지 못하면(매주 돌면 14일) 작업을 실패로 끝내 사람이 보게 한다
const STALL_WEEKS = 3;
const STALL_DAYS = 14;
const MIN_GONE = 5;
const MANY_GONE = 0.1;

/**
 * 사이트 자료 읽기. 받기와 꼴 검사는 previous.js가 하고, 그것이 돌려주지 않는 값(rentals, sources, chances)은 같은 글을 한 번 더 읽어 얻는다.
 * 못 읽으면 던진다.
 */
export async function loadSite({ fetch, url = DEFAULT_PREVIOUS_URL, file = null, sleep }) {
  let raw = null;
  const { data, skipped } = await loadPrevious({
    url,
    file,
    sleep,
    fetch: async (...args) => {
      const response = await fetch(...args);
      const text = response.text.bind(response);
      response.text = async () => {
        raw = await text();
        return raw;
      };
      return response;
    },
    readFile: (path) => {
      raw = readFileSync(path);
      return raw;
    },
  });
  if (!data) throw new AppError(skipped);
  const { rentals, sources, chances } = JSON.parse(String(raw));
  return {
    generatedAt: data.generatedAt,
    projects: data.projects,
    rentals: isObject(rentals) ? rentals : null,
    sources: isObject(sources) ? sources : {},
    chances: isObject(chances) ? chances : null,
  };
}

// 기사에서 옮긴 경쟁률이 있는 newtowns.yaml. 없으면 null
export const loadPress = (path = DEFAULT_NEWTOWNS) => loadNewtowns(path);

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

// 한 항목의 코드 오류는 어느 항목인지 알 수 있게 이름을 붙여 던진다
function named(id, check) {
  try {
    return check();
  } catch {
    throw new AppError(`accuracy_check_${id}`);
  }
}

// 이번까지 잇달아 채점을 보류한 항목들. weeks: 이번 주를 뺀 지난 결과(오래된 것부터). 같은 주에 여러 번 돌린 것만으로는 걸리지 않는다
function stalledParts(parts, weeks, today) {
  return parts.filter((part) => {
    if (!part.held) return false;
    const broken = weeks.findLastIndex((week) => !week.parts[part.id]?.held);
    const streak = weeks.slice(broken + 1);
    return streak.length + 1 >= STALL_WEEKS && daysBetween(streak[0].date, today) >= STALL_DAYS;
  });
}

// 순수 함수: 사이트 자료 + 기록 → 보고서와 다음 기록
export function buildReport({
  site, press, loaded, today, origin,
}) {
  const before = loaded.history ?? emptyHistory(today, origin);
  const siteDate = isDay(site.generatedAt?.slice(0, 10)) ? site.generatedAt.slice(0, 10) : null;
  // 예측은 사이트가 만들어진 날의 것으로 적는다
  const date = siteDate ?? today;
  const tracked = {
    prices: named('price', () => checkPrices('now', site, before.prices, date)),
    noticePrices: named('price_notice', () => checkPrices('atNotice', site, before.noticePrices, date)),
    windows: named('window', () => checkWindows(site, before.windows, date)),
    plans: named('plan', () => checkPlans(site, before.plans, date)),
    chances: named('chance', () => checkChances(site, before.chances, date)),
  };
  // 자료의 꼴이 달라 채점하지 않은 항목. 그 주에는 '사라진 예측'도 셀 수 없다
  const trackedPart = ({ part, alert }) => (alert ? { ...part, held: true, gone: 0 } : part);
  const parts = [
    named('deposit', () => checkDeposits(site)),
    ...Object.values(tracked).map(trackedPart),
    named('rate', () => checkCompetition(site, press)),
    ...named('rental', () => [checkDates(site), checkAudienceKnown(site), checkAudienceText(site)]),
  ];
  const earlier = before.weeks.filter((item) => item.date !== today);
  const stalled = stalledParts(parts, earlier, today);
  const week = {
    date: today,
    siteDate,
    ...(stalled.length ? { stalled: stalled.map((part) => part.id) } : {}),
    parts: Object.fromEntries(parts.filter((part) => !part.missing).map((part) => [part.id, {
      checked: part.checked, matched: part.matched, notCheckable: part.notCheckable.total, waiting: part.waiting, ...(part.overdue ? { overdue: part.overdue } : {}), ...(part.held ? { held: true } : {}),
    }])),
  };
  const history = closeWeek({ ...before, ...Object.fromEntries(Object.entries(tracked).map(([key, { state }]) => [key, state])) }, { today, week, origin });
  const ageDays = siteDate ? daysBetween(siteDate, today) : null;
  const notes = [...historyNotes(loaded), ...new Set(Object.values(tracked).map(({ alert }) => alert).filter(Boolean))];
  if (stalled.length) notes.unshift(`${stalled.map((part) => part.title).join(', ')}: ${STALL_WEEKS}주 넘게 잇달아 채점하지 못했습니다. 아래 까닭을 보고 자료의 꼴이나 점검 코드를 고쳐야 합니다.`);
  // 한꺼번에 많이 사라지면 사업이 끝난 것이 아니라 번호나 꼴이 바뀐 것일 수 있다
  for (const part of parts) {
    const open = part.waiting + (part.overdue ?? 0) + (part.rolling ?? 0) + (part.far?.waiting ?? 0);
    if (part.gone >= MIN_GONE && part.gone / open > MANY_GONE) notes.push(`${part.title}: 기록한 예측 ${open}개 중 ${part.gone}개가 사이트에서 사라졌습니다. 사업 번호(id)나 자료의 꼴이 바뀌었는지 확인하세요.`);
  }
  if (ageDays === null) notes.push('사이트 자료에 만든 시각이 없습니다.');
  else if (ageDays > MAX_SITE_AGE_DAYS) notes.push(`사이트 자료가 ${ageDays}일 전 것입니다. 지도 빌드가 멈췄는지 확인하세요.`);
  const report = {
    today,
    site: { generatedAt: site.generatedAt, ageDays },
    history: {
      state: loaded.state, detail: loaded.detail, dropped: loaded.dropped, startedAt: history.startedAt, weeks: history.weeks.length,
    },
    previous: earlier.at(-1) ?? null,
    stalled: stalled.map((part) => part.id),
    notes,
    parts: parts.map((part) => ({ ...part, status: statusOf(part) })),
  };
  return { report, history };
}

// 로그에는 건수와 상태 종류만 남긴다
export function logLines({ report }) {
  return [
    `accuracy history=${report.history.state}${report.history.detail ? `:${report.history.detail}` : ''} dropped=${report.history.dropped} weeks=${report.history.weeks} site_age_days=${report.site.ageDays ?? 'unknown'}${report.stalled.length ? ` stalled=${report.stalled.join(',')}` : ''}`,
    ...report.parts.map((part) => `accuracy ${part.id} ${part.missing ? 'missing'
      : `checked=${part.checked} matched=${part.matched} not_checkable=${part.notCheckable.total} waiting=${part.waiting} overdue=${part.overdue ?? 0} gone=${part.gone ?? 0} look=${part.items.length}${part.held ? ' held' : ''}`}`),
  ];
}

export function parseArgs(argv) {
  const args = { out: 'accuracy-out', site: null, history: null };
  for (let i = 0; i < argv.length; i += 2) {
    const key = { '--out': 'out', '--site': 'site', '--history': 'history' }[argv[i]];
    if (!key || !argv[i + 1] || argv[i + 1].startsWith('--')) throw new AppError('accuracy_args');
    args[key] = argv[i + 1];
  }
  return args;
}

// GitHub에서 돌면 지난 main 실행의 아티팩트, 아니면 --history 파일(없으면 기록 없이)
function storeFor(args, env, { fetch, sleep }) {
  if (args.history || !env.GITHUB_ACTIONS) return createFileStore({ from: args.history, dir: args.out });
  if (!env.GITHUB_TOKEN || !/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY ?? '')) throw new AppError('history_env');
  return createArtifactStore({
    fetch, sleep, token: env.GITHUB_TOKEN, repository: env.GITHUB_REPOSITORY, runId: env.GITHUB_RUN_ID, dir: args.out, ...(env.GITHUB_API_URL ? { apiUrl: env.GITHUB_API_URL } : {}),
  });
}

export const originOf = (env) => (env.GITHUB_REF === 'refs/heads/main' && ['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME)
  ? MAIN_ORIGIN : PREVIEW_ORIGIN);

export async function run({
  argv = [], env = process.env, fetch = globalThis.fetch, log = console.log, today = kstToday(), newtownsFile = DEFAULT_NEWTOWNS, sleep, store = null,
} = {}) {
  const summary = (text) => {
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  };
  try {
    const args = parseArgs(argv);
    const from = store ?? storeFor(args, env, { fetch, sleep });
    const site = await loadSite({ fetch, sleep, file: args.site });
    const loaded = await from.load();
    const result = buildReport({
      site, press: loadPress(newtownsFile), loaded, today, origin: originOf(env),
    });
    const markdown = renderMarkdown(result.report);
    mkdirSync(args.out, { recursive: true });
    writeFileSync(join(args.out, 'report.json'), `${JSON.stringify(result.report, null, 2)}\n`);
    writeFileSync(join(args.out, 'summary.md'), markdown);
    await from.save(result.history);
    summary(markdown);
    // 기록을 올린 뒤에 실패로 끝내는 일은 워크플로의 마지막 단계가 한다. PR은 배포된 자료를 고칠 수 없으므로 알리기만 한다
    if (result.report.stalled.length && originOf(env) === MAIN_ORIGIN && env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `stalled=${result.report.stalled.join(',')}\n`);
    for (const line of logLines(result)) log(line);
    return 0;
  } catch (error) {
    const kind = safeError(error);
    log(`accuracy failed=${kind}`);
    summary(`# 청약 지도 정확도 점검\n\n점검을 하지 못했습니다(${kind}). 지난 기록은 그대로 두었고 다음 실행이 이어받습니다.\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run({ argv: process.argv.slice(2) }).then((code) => {
    process.exitCode = code;
  });
}
