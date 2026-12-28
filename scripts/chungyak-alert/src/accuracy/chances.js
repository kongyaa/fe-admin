import { addDays } from '../util.js';
import { monthsBetween, toMonth } from '../pipeline/expected-window.js';
import { isObject } from './history.js';
import { createPart } from './part.js';
import {
  REASON, hasLeftover, isFinished, isGone, isSeoul, saleNotices,
} from './predictions.js';
import { noticeProblem } from './site-shape.js';

// 단계별 공고 비율(chances: '이 단계에서 1년 안에 공고가 난 비율')이 맞는지. 한 곳씩은 맞고 틀림이 없으므로 묶어서 본다:
// 비율을 더한 기대 수와 그 기간에 실제로 공고가 난 수. 먼저 난 공고만 세면 높게 나오므로 기간이 다 찬 사업만 센다.
// 기록: open[id] = { name, key, p, since, due, lastSeen, hit(공고일 또는 null) }, cases = { name, key, p, hit, recordedAt }

const NO_CHANCES = '사이트 자료에 단계별 공고 비율(chances)이 아직 없습니다';
// 비율을 계산한 대상과 같게: 일반분양 30세대 이상
const MIN_SALE_HOUSEHOLDS = 30;
// 공고가 지도에 늦게 이어지는 만큼 더 기다린다
const GRACE_DAYS = 14;
export const MIN_GROUP = 10;

// 이 사업에 보여 주는 비율 { key, p }. 단계에 들어선 지 몇 달인지로 칸이 갈린다
export function chanceOf(project, chances, date) {
  const age = monthsBetween(project.stageDates?.[project.stage], date);
  const pick = (key) => {
    const item = isObject(chances.stages) ? chances.stages[key] : null;
    return isObject(item) && item.total > 0 && item.hit >= 0 && item.hit <= item.total ? { ...item, key, p: item.hit / item.total } : null;
  };
  const found = pick(project.stage);
  if (!found) return null;
  if ((found.maxAgeMonths || found.minAgeMonths) && age === null) return null;
  if (found.maxAgeMonths && age > found.maxAgeMonths) return null;
  return found.minAgeMonths && age < found.minAgeMonths ? pick(`${project.stage} 1년 미만`) : found;
}

function trackChances(site, state, date) {
  const open = { ...state.open };
  const cases = [...state.cases];
  const drop = (id, reason) => {
    cases.push({ name: open[id].name, recordedAt: date, reason });
    delete open[id];
  };
  const days = Math.round((site.chances.windowMonths * 365.25) / 12);
  for (const project of site.projects) {
    if (!isSeoul(project)) continue;
    const { id } = project;
    const sale = saleNotices(project);
    const soldMonth = toMonth(project.sold?.month);
    if (open[id]) {
      const item = { ...open[id], lastSeen: date };
      open[id] = item;
      const first = sale.find((notice) => notice.announceDate > item.since)?.announceDate ?? (soldMonth > toMonth(item.since) ? `${soldMonth}-01` : null);
      if (first) item.hit ??= first;
      else if (!item.hit && isFinished(project) && (project.sold || sale.length > 0)) drop(id, REASON.before);
      else if (!item.hit && isFinished(project) && hasLeftover(project)) drop(id, REASON.leftover);
    }
    if (open[id] && date >= addDays(open[id].due, GRACE_DAYS)) {
      const { name, key, p, hit, due } = open[id];
      cases.push({
        name, key, p, hit: Boolean(hit) && hit <= due, recordedAt: date,
      });
      delete open[id];
    }
    const chance = !open[id] && sale.length === 0 && !isFinished(project) && project.saleHouseholds >= MIN_SALE_HOUSEHOLDS ? chanceOf(project, site.chances, date) : null;
    if (chance) {
      open[id] = {
        name: project.name, key: chance.key, p: chance.p, since: date, due: addDays(date, days), lastSeen: date, hit: null,
      };
    }
  }
  // 공고가 난 뒤 자료에서 빠진 사업은 답이 나와 있으므로 기간이 차면 센다
  for (const [id, item] of Object.entries(open)) {
    if (item.hit && date >= addDays(item.due, GRACE_DAYS)) {
      cases.push({
        name: item.name, key: item.key, p: item.p, hit: item.hit <= item.due, recordedAt: date,
      });
      delete open[id];
    } else if (!item.hit && isGone(item, date)) drop(id, REASON.gone);
  }
  return { open, done: {}, cases };
}

function groupBy(items) {
  const groups = {};
  for (const item of items) {
    const group = groups[item.key] ??= { count: 0, expected: 0, actual: 0 };
    group.count += 1;
    group.expected += item.p;
    if (item.hit) group.actual += 1;
  }
  return groups;
}

export function checkChances(site, state, date) {
  const { part, skip, finish } = createPart('chance', '단계별 공고 비율과 실제 공고', 'chance');
  const valid = isObject(site.chances?.stages) && site.chances.windowMonths > 0;
  const recorded = Object.keys(state.open).length + state.cases.length > 0;
  if (!valid && !recorded) return { part: finish({ missing: NO_CHANCES }), state, alert: null };
  const alert = noticeProblem(site) ?? (valid ? null : '전에 있던 단계별 공고 비율(chances)을 자료에서 읽지 못했습니다. 꼴이 바뀌었는지 확인하세요. 지난 기록은 그대로 두었습니다.');
  const next = alert ? state : trackChances(site, state, date);
  const settled = next.cases.filter((item) => item.reason === undefined);
  for (const item of next.cases) if (item.reason !== undefined) skip(item.reason);
  const expected = settled.reduce((sum, item) => sum + item.p, 0);
  const actual = settled.filter((item) => item.hit).length;
  // 우연으로 보기 어려울 만큼 다를 때만 살펴볼 것에 올린다(표준편차의 두 배)
  const spread = Math.sqrt(settled.reduce((sum, item) => sum + item.p * (1 - item.p), 0));
  if (settled.length >= MIN_GROUP && Math.abs(actual - expected) > 2 * spread) {
    part.items.push(`기간이 찬 ${settled.length}곳에서 기대 ${expected.toFixed(1)}곳, 실제 ${actual}곳`);
  }
  const waiting = Object.values(next.open);
  return {
    part: finish({
      few: settled.length < MIN_GROUP,
      settled: settled.length,
      expected,
      actual,
      byKey: groupBy(settled),
      waiting: waiting.length,
      waitingByKey: groupBy(waiting),
      firstDue: waiting.map((item) => item.due).sort()[0] ?? null,
      gone: waiting.filter((item) => item.lastSeen < date).length,
    }),
    state: next,
    alert,
  };
}
