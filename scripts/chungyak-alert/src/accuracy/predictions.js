import { addDays, median } from '../util.js';
import { MAIN_SUBSCRIPTION, noticeStage } from '../pipeline/blocks.js';
import {
  addMonths, isRentalNotice, monthsBetween, toMonth,
} from '../pipeline/expected-window.js';
import { isDay } from './history.js';
import { MIN_CASES, createPart, objectsOf } from './part.js';

// '언제 분양한다'는 예측을 실제 공고로 채점하는 공통 부분. 규칙으로 잡은 예상 시기(windows.js)와 보도된 계획(plans.js)이 함께 쓴다.
// 공고가 이어진 뒤에는 기간이 다시 계산되므로, 이어지기 전에 보여 주던 것을 기록해 두었다가 공고일에 보여 주던 예측으로 채점한다.
//
// 기록: open[id] = { name, lastSeen, known(이미 본 분양 공고 번호), entries(보여 준 예측, 오래된 것부터) }
//   보도된 계획은 처음 보도된 기간(firstFrom, firstTo)도 적는다. 미뤄진 계획을 마지막 보도로 채점하면 늘 맞기 때문이다.
//   entry = { since, until, stage, rule, from, to, rolling? } 또는 { …, far: true }
// done[id] = { at, late? }. 서울 사업은 첫 분양 공고 한 번만 채점한다. 공공주택지구는 '다음 블록'이라 공고가 날 때마다 채점하고 새로 시작한다.

// 아파트가 아닌 청약홈 공고. 사이트의 NON_APT_NOTICE_TYPES와 같은 값
const NON_APT = ['도시형생활주택', '오피스텔', '생활숙박시설'];
// 유형은 본청약과 같지만 남은 세대를 다시 뽑는 공고(신혼희망타운 '잔여세대 추가입주자모집공고')
const LEFTOVER = /잔여|추가\s*입주자|무순위|임의공급|재공급|보류지/;
// 보도된 블록 계획이 모두 지났을 때의 규칙(expected-window.js): 이번 달부터 12개월
export const PLAN_LATE = 'town-plan-late';
// 'far'의 뜻: 36개월 밖(expected-window.js의 근거 문구)
const FAR_MONTHS = 36;
// 한 사업에 남기는 예측 수. 기간이 바뀔 때만 하나씩 늘어난다
const MAX_ENTRIES = 12;
// 사이트에서 이만큼 보이지 않으면 닫는다
export const GONE_DAYS = 56;

export const REASON = {
  before: '예측을 기록하기 전에 난 공고',
  sold: '예측을 기록하기 전에 분양한 것으로 보도된 사업',
  leftover: '무순위 등 남은 세대 공고만 이어짐(첫 공고를 모름)',
  sameWeek: '한 지구에서 같은 때 난 다른 블록(첫 공고로만 채점)',
  rolling: '매주 오늘부터 다시 잡는 기간이라 늘 맞음',
  gone: '8주 넘게 사이트에 없어 닫은 예측',
  late: '예측을 기록하기 전에 이미 분양한 사업',
};

export const isSeoul = (project) => project.region === '서울';
const isLeftover = (notice) => LEFTOVER.test(`${notice.typeLabel ?? ''} ${notice.name ?? ''}`);

// 첫 분양 공고로 보는 공고: 아파트 본청약
export const isSaleNotice = (notice) => typeof notice.key === 'string' && isDay(notice.announceDate) && noticeStage(notice) === MAIN_SUBSCRIPTION
  && !isRentalNotice(notice) && !NON_APT.includes(notice.typeLabel) && !isLeftover(notice);
export const saleNotices = (project) => objectsOf(project.notices).filter(isSaleNotice).sort((a, b) => a.announceDate.localeCompare(b.announceDate));
export const hasLeftover = (project) => objectsOf(project.notices).some(isLeftover);
// 사이트가 분양했다고(또는 접수 중이라고) 하는 서울 사업
export const isFinished = (project) => isSeoul(project) && (project.windowStatus === 'announced' || project.live === true || Boolean(project.sold));

export const isGone = (item, date) => item.lastSeen < addDays(date, -GONE_DAYS);

// 오늘부터 잡는 기간은 달마다 밀리므로 기간이 달라도 같은 예측으로 본다(목록이 그것으로 차지 않게)
const signature = (entry) => JSON.stringify([entry.stage, entry.rule, entry.far ?? false, ...(entry.rolling ? ['rolling'] : [entry.from ?? null, entry.to ?? null])]);

function addEntry(entries, entry) {
  const last = entries.at(-1);
  if (last.until > entry.until) return entries;
  if (signature(last) === signature(entry)) return [...entries.slice(0, -1), { ...entry, since: last.since }];
  return [...entries, { ...entry, since: entry.since > last.until ? entry.since : last.until }].slice(-MAX_ENTRIES);
}

// 그날 보여 주던 예측. 보도된 계획이 지나 '오늘부터 1년'으로 바뀐 뒤면, 지키지 못한 그 계획을 돌려준다(빗나간 예측이 숨지 않게)
function shownAt(entries, day) {
  const shown = entries.filter((item) => item.since <= day);
  const last = shown.at(-1);
  return last?.rule === PLAN_LATE ? shown.findLast((item) => !item.rolling) ?? last : last;
}

// 채점할 기간: 처음 보도된 계획이 있으면 그것, 아니면 그날 보여 주던 예측
const promised = (open, entry) => (open.firstFrom ? { from: open.firstFrom, to: open.firstTo } : { from: entry.from, to: entry.to });
const missOf = ({ from, to }, day) => Math.min(monthsBetween(from, day), 0) || Math.max(monthsBetween(to, day), 0);

// missMonths: 음수면 예측보다 이르게, 양수면 늦게, 0이면 기간 안. day: 공고일(달만 알면 그달 말일로 넘긴다)
function judge(open, { name, day, shownDay = day }, date) {
  const entry = shownAt(open.entries, day);
  const base = {
    name: open.name, notice: name, noticeDate: shownDay, recordedAt: date, stage: entry.stage, rule: entry.rule, predictedAt: entry.until,
    from: entry.from ?? null, to: entry.to ?? null,
  };
  if (entry.rolling) return { ...base, reason: REASON.rolling };
  if (entry.far) return { ...base, far: true, missMonths: Math.min(monthsBetween(addMonths(entry.until, FAR_MONTHS), day), 0) };
  const missMonths = missOf(promised(open, entry), day);
  // from·to는 마지막으로 보여 준 기간이고, 맞음은 처음 약속으로 정한다
  const first = open.firstFrom ? { firstFrom: open.firstFrom, firstTo: open.firstTo, latestMissMonths: missOf(entry, day) } : {};
  return { ...base, ...first, inside: missMonths === 0, missMonths };
}

const closedCase = (open, reason, date, notice = null) => ({
  name: open.name, stage: open.entries.at(-1).stage, notice: notice?.name ?? null, noticeDate: notice?.announceDate ?? null, recordedAt: date, reason,
});

/**
 * 한 주 치를 채점하고 다음 기록을 만든다(넘겨받은 state는 바꾸지 않는다).
 * predict(project): 지금 보여 주는 예측(entry) 또는 null.
 * dated: 예측한 날(보도일)을 따로 아는 예측이면 true. 처음 볼 때 이미 난 서울 공고도 보도일 뒤의 것이면 채점한다.
 */
export function track({
  site, state, date, predict, dated = false,
}) {
  const open = { ...state.open };
  const done = { ...state.done };
  const cases = [...state.cases];
  const promise = (entry) => (dated ? { firstFrom: entry.from, firstTo: entry.to } : {});
  for (const project of site.projects) {
    const { id } = project;
    if (done[id]) continue;
    const entry = predict(project);
    const seoul = isSeoul(project);
    const finished = isFinished(project);
    const sale = saleNotices(project);
    const known = sale.map((notice) => notice.key);
    let item = open[id];
    if (!item) {
      if (finished && !(dated && entry)) {
        if (!dated) done[id] = { at: date, late: true };
        continue;
      }
      if (!entry) continue;
      item = {
        name: project.name,
        lastSeen: date,
        ...promise(entry),
        entries: [entry],
        known: dated && seoul ? sale.filter((notice) => notice.announceDate < entry.since).map((notice) => notice.key) : known,
      };
    }
    const { since } = item.entries[0];
    const fresh = sale.filter((notice) => !item.known.includes(notice.key));
    const first = fresh.find((notice) => notice.announceDate >= since);
    const close = (result) => {
      cases.push(result);
      delete open[id];
      if (seoul) done[id] = { at: date };
    };
    if (!seoul) {
      for (const notice of fresh) if (notice !== first) cases.push(closedCase(item, notice.announceDate < since ? REASON.before : REASON.sameWeek, date, notice));
    }
    const soldMonth = toMonth(project.sold?.month);
    if (first) {
      close(judge(item, { name: first.name, day: first.announceDate }, date));
      if (!seoul && entry) {
        open[id] = {
          name: project.name, lastSeen: date, ...promise(entry), known, entries: [entry],
        };
      }
    } else if (finished && soldMonth && soldMonth >= toMonth(since)) {
      close(judge(item, { name: project.sold.name ?? '보도된 분양', day: `${soldMonth}-31`, shownDay: soldMonth }, date));
    } else if (finished && (project.sold || sale.length > 0 || hasLeftover(project))) {
      close(closedCase(item, sale.length > 0 ? REASON.before : project.sold ? REASON.sold : REASON.leftover, date, sale.at(-1)));
    } else {
      // 사업시행인가를 지나며 한꺼번에 이어진 예전 공고(이웃 단지 등)는 이미 본 것으로만 적는다.
      // 오피스텔 공고만 난 서울 사업은 아파트 공고가 날 때까지 마지막 예측을 그대로 둔다
      open[id] = {
        ...item,
        name: project.name,
        lastSeen: item.lastSeen > date ? item.lastSeen : date,
        known: [...new Set([...item.known, ...known])],
        entries: entry && !finished ? addEntry(item.entries, entry) : item.entries,
      };
    }
  }
  for (const [id, item] of Object.entries(open)) {
    if (!isGone(item, date)) continue;
    cases.push(closedCase(item, REASON.gone, date));
    delete open[id];
  }
  return { open, done, cases };
}

const tally = (values) => values.reduce((counts, value) => ({ ...counts, [value]: (counts[value] ?? 0) + 1 }), {});
const middle = (months) => (months.length >= MIN_CASES ? median(months.map(Math.abs)) : null);

/**
 * 기록 → 항목 하나. 채점(checked)은 공고가 난 예측만이다. 기간이 끝났는데 공고가 없는 예측은 overdue로 따로 세고 살펴볼 것에 올린다
 * (공고가 난 것만 보면 늦어지는 사업이 빠져 좋게 나온다). '36개월 밖'은 빗나갈 수만 있어 맞음/맞춰 봄에 넣지 않는다.
 */
export function summarize({
  id, title, state, date, notes = [], extra = {},
}) {
  const { check, skip, finish, part } = createPart(id, title);
  const stages = {};
  const farEarly = [];
  const latest = { checked: 0, matched: 0 };
  for (const item of state.cases) {
    if (item.reason !== undefined) skip(item.reason);
    else if (item.far) farEarly.push(`${item.name} ${Math.abs(item.missMonths)}개월`);
    else {
      const moved = item.firstFrom && (item.firstFrom !== item.from || item.firstTo !== item.to);
      check(item.inside, `${item.name}(${item.stage}): 예상 ${item.firstFrom ?? item.from}~${item.firstTo ?? item.to}${moved ? `(마지막 보도 ${item.from}~${item.to})` : ''}, 실제 공고 ${item.noticeDate} ${item.notice}, `
        + `${Math.abs(item.missMonths)}개월 ${item.missMonths < 0 ? '이르게' : '늦게'} 나옴`);
      if (item.firstFrom) {
        latest.checked += 1;
        if (item.latestMissMonths === 0) latest.matched += 1;
      }
      const stage = stages[item.stage] ??= { checked: 0, matched: 0, missMonths: [] };
      stage.checked += 1;
      if (item.inside) stage.matched += 1;
      else stage.missMonths.push(item.missMonths);
    }
  }
  skip(REASON.late, Object.values(state.done).filter((item) => item.late).length);

  const standing = Object.values(state.open).map((item) => ({ item, entry: shownAt(item.entries, date) ?? item.entries.at(-1) }));
  const fixed = standing.filter(({ entry }) => !entry.far && !entry.rolling);
  const lateBy = ({ item, entry }) => monthsBetween(promised(item, entry).to, date);
  const ended = fixed.map(({ item, entry }) => ({ item, entry, months: lateBy({ item, entry }) })).filter(({ months }) => months > 0)
    .sort((a, b) => b.months - a.months);
  part.items.push(...ended.map(({ item, entry, months }) => `${item.name}(${entry.stage}): 예상 ${promised(item, entry).from}~${promised(item, entry).to}`
    + `${promised(item, entry).to === entry.to ? '' : `(마지막 보도 ${entry.from}~${entry.to})`}, ${months}개월 지났는데 이어진 공고 없음`));
  const late = {};
  for (const { entry, months } of ended) (late[entry.stage] ??= []).push(months);
  return finish({
    waiting: fixed.length - ended.length,
    waitingByStage: tally(fixed.filter((standingItem) => lateBy(standingItem) <= 0).map(({ entry }) => entry.stage)),
    overdue: ended.length,
    overdueMedian: middle(ended.map(({ months }) => months)),
    overdueByStage: Object.fromEntries(Object.entries(late).map(([stage, months]) => [stage, { count: months.length, months, medianMonths: middle(months) }])),
    far: { waiting: standing.filter(({ entry }) => entry.far).length, early: farEarly },
    rolling: standing.filter(({ entry }) => entry.rolling).length,
    gone: Object.values(state.open).filter((item) => item.lastSeen < date).length,
    byStage: Object.fromEntries(Object.entries(stages).map(([stage, item]) => [stage, { ...item, medianMiss: middle(item.missMonths) }])),
    ...(latest.checked ? { latest } : {}),
    notes,
    ...extra,
  });
}
