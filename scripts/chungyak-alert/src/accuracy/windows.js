import { median } from '../util.js';
import { MAIN_SUBSCRIPTION, noticeStage } from '../pipeline/blocks.js';
import {
  WINDOW_RULES, addMonths, isRentalNotice, monthsBetween, toMonth,
} from '../pipeline/expected-window.js';
import { isDay } from './history.js';
import { MIN_CASES, createPart, objectsOf } from './part.js';

// 예상 시기와 실제 공고. 공고가 이어진 뒤에는 지구의 기간이 다시 계산되므로, 이어지기 전에 보여 주던 기간을 기록해 두었다가 견준다.
// 공고일에 사이트가 보여 주던 예측으로 채점한다: 기록한 예측 중 공고일과 같거나 앞선 마지막 것.

// 아파트가 아닌 청약홈 공고. site/app.js의 NON_APT_NOTICE_TYPES와 같은 값
const NON_APT = ['도시형생활주택', '오피스텔', '생활숙박시설'];
// 유형은 본청약과 같지만 남은 세대를 다시 뽑는 공고(신혼희망타운 '잔여세대 추가입주자모집공고')
const LEFTOVER = /잔여|추가\s*입주자|무순위|임의공급|재공급/;
// 보도된 블록 계획이 모두 지났을 때의 규칙(expected-window.js): 이번 달부터 12개월
const PLAN_LATE = 'town-plan-late';
const PREDICTING = ['estimated', 'overdue', 'likely_sold', 'far'];
// 'far'의 뜻: 36개월 밖(expected-window.js의 근거 문구)
const FAR_MONTHS = 36;
// 한 사업에 남기는 예측 수. 기간이 바뀔 때만 하나씩 늘어난다
const MAX_ENTRIES = 12;

const isSeoul = (project) => project.region === '서울';

// 첫 분양 공고로 보는 공고: 아파트 본청약
export const isSaleNotice = (notice) => typeof notice.key === 'string' && isDay(notice.announceDate) && noticeStage(notice) === MAIN_SUBSCRIPTION
  && !isRentalNotice(notice) && !NON_APT.includes(notice.typeLabel) && !LEFTOVER.test(notice.name ?? '');

// 오늘부터 다시 잡는 기간인지. 매주 밀려서 어떤 공고든 '맞음'이 되므로 채점하지 않는다
function isRolling(project, date) {
  if (project.windowRule === PLAN_LATE) return true;
  const rule = WINDOW_RULES[project.kind]?.[project.stage];
  if (!rule || project.windowRule !== `${project.kind}:${project.stage}`) return false;
  return (rule.fromToday === true || !toMonth(project.stageDates?.[project.stage])) && project.window?.from === addMonths(date, rule.from);
}

// 지금 사이트가 보여 주는 예측. 예측이 아니면(이미 공고, 접수 중, 준공, 단계 모름) null
export function predictionOf(project, date) {
  if (!PREDICTING.includes(project.windowStatus) || (isSeoul(project) && project.live)) return null;
  const base = { since: date, until: date, stage: project.stage ?? null, rule: project.windowRule ?? null };
  if (project.windowStatus === 'far') return { ...base, far: true };
  const from = toMonth(project.window?.from);
  const to = toMonth(project.window?.to);
  if (!from || !to) return null;
  return { ...base, from, to, ...(isRolling(project, date) ? { rolling: true } : {}) };
}

// 오늘부터 잡는 기간은 달마다 밀리므로 기간이 달라도 같은 예측으로 본다(목록이 그것으로 차지 않게)
const signature = (entry) => JSON.stringify([entry.stage, entry.rule, entry.far ?? false, ...(entry.rolling ? ['rolling'] : [entry.from ?? null, entry.to ?? null])]);

function addEntry(entries, entry) {
  const last = entries.at(-1);
  if (last && last.until > entry.since) return entries;
  if (last && signature(last) === signature(entry)) return [...entries.slice(0, -1), { ...entry, since: last.since }];
  return [...entries, entry].slice(-MAX_ENTRIES);
}

// 공고일에 보여 주던 예측. 보도된 계획이 지나 '오늘부터 1년'으로 바뀐 뒤면, 지키지 못한 그 계획으로 채점한다(빗나간 예측이 숨지 않게)
function shownAt(entries, day) {
  const shown = entries.filter((item) => item.since <= day);
  const last = shown.at(-1);
  return last?.rule === PLAN_LATE ? shown.findLast((item) => !item.rolling) ?? last : last;
}

// missMonths: 음수면 예측보다 이르게, 양수면 늦게, 0이면 기간 안
function judge(open, notice, date) {
  const entry = shownAt(open.entries, notice.announceDate);
  const base = {
    name: open.name, notice: notice.name, noticeDate: notice.announceDate, recordedAt: date,
  };
  if (!entry) return { ...base, stage: open.entries[0].stage, reason: '예측을 기록하기 전에 난 공고' };
  const shown = { ...base, stage: entry.stage, rule: entry.rule, predictedAt: entry.until, from: entry.from ?? null, to: entry.to ?? null };
  if (entry.rolling) return { ...shown, reason: '매주 오늘부터 다시 잡는 기간이라 늘 맞음' };
  if (entry.far) {
    const early = monthsBetween(addMonths(entry.until, FAR_MONTHS), notice.announceDate);
    return { ...shown, far: true, inside: early >= 0, missMonths: Math.min(early, 0) };
  }
  const early = Math.min(monthsBetween(entry.from, notice.announceDate), 0);
  const late = Math.max(monthsBetween(entry.to, notice.announceDate), 0);
  return { ...shown, inside: early === 0 && late === 0, missMonths: early || late };
}

/**
 * state: 기록의 windows. date: 사이트 자료의 날짜. 반환 { part, state }.
 * open[id] = { name, known(이미 본 분양 공고 번호), entries(보여 준 예측, 오래된 것부터) }.
 * 서울 사업은 첫 분양 공고 한 번만 채점한다(done). 공공주택지구는 '다음 블록 예상'이라 공고가 날 때마다 채점하고 새로 시작한다.
 * 공고 수집에 실패한 자료에서는 공고가 난 사업이 예측 중으로 돌아가 보이므로 기록을 건드리지 않는다.
 */
export function checkWindows(site, state, date) {
  const { check, skip, finish } = createPart('window', '예상 시기와 실제 공고');
  const open = { ...state.open };
  const done = { ...state.done };
  const cases = [...state.cases];
  const notices = site.sources?.notices;
  const collected = !notices?.skipped && !(notices?.errors?.length > 0);
  if (collected) {
    for (const project of site.projects) {
      const { id } = project;
      if (done[id]) continue;
      const sale = objectsOf(project.notices).filter(isSaleNotice);
      const known = sale.map((notice) => notice.key);
      const entry = predictionOf(project, date);
      const before = open[id];
      if (!before) {
        if (entry) open[id] = { name: project.name, known, entries: [entry] };
        else if (project.windowStatus === 'announced' || project.live) done[id] = { at: date, late: true };
        continue;
      }
      const fresh = sale.filter((notice) => !before.known.includes(notice.key)).sort((a, b) => a.announceDate.localeCompare(b.announceDate));
      const first = fresh.find((notice) => notice.announceDate >= before.entries[0].since);
      const closed = isSeoul(project) && !entry;
      if (first || (fresh.length > 0 && closed)) {
        cases.push(judge(before, first ?? fresh.at(-1), date));
        delete open[id];
        if (isSeoul(project)) done[id] = { at: date };
        else if (entry) open[id] = { name: project.name, known, entries: [entry] };
      } else {
        // 사업시행인가를 지나며 한꺼번에 이어진 예전 공고(이웃 단지 등)는 이미 본 것으로만 적는다
        open[id] = {
          name: project.name, known: [...new Set([...before.known, ...known])], entries: entry ? addEntry(before.entries, entry) : before.entries,
        };
      }
    }
  }

  const judged = cases.filter((item) => item.reason === undefined);
  const stages = {};
  for (const item of judged) {
    const months = Math.abs(item.missMonths);
    const shown = item.far ? '36개월 밖' : `${item.from}~${item.to}`;
    check(item.inside, `${item.name}(${item.stage}): 예상 ${shown}, 실제 공고 ${item.noticeDate} ${item.notice}, ${months}개월 ${item.missMonths < 0 ? '이르게' : '늦게'} 나옴`);
    const stage = stages[item.stage] ??= { checked: 0, matched: 0, misses: [] };
    stage.checked += 1;
    if (item.inside) stage.matched += 1;
    else stage.misses.push(item.missMonths);
  }
  for (const item of cases) if (item.reason !== undefined) skip(item.reason);
  skip('처음 볼 때 이미 공고가 이어져 있던 사업', Object.values(done).filter((item) => item.late).length);
  const byStage = Object.fromEntries(Object.entries(stages).map(([stage, { misses, ...counts }]) => [stage, {
    ...counts, missMonths: misses, medianMiss: misses.length >= MIN_CASES ? median(misses.map(Math.abs)) : null,
  }]));
  const waiting = {};
  for (const item of Object.values(open)) {
    const { stage } = item.entries.at(-1);
    waiting[stage] = (waiting[stage] ?? 0) + 1;
  }
  return {
    part: finish({
      waiting: Object.keys(open).length,
      few: judged.length < MIN_CASES,
      byStage,
      waitingByStage: waiting,
      notes: collected ? [] : ['사이트가 청약홈 공고를 모으지 못한 날의 자료라 이번에는 예측을 채점하거나 새로 적지 않았습니다. 지난 기록은 그대로 이어 갑니다.'],
    }),
    state: { open, done, cases },
  };
}
