import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bucketOf } from '../src/pipeline/expected-window.js';
import { buildChances, chancesLine, stageChances } from '../src/pipeline/chances.js';
import {
  applyPlan, loadPlans, parsePlans, planPeriod, planState, plansLine, resolvePlans,
} from '../src/pipeline/plans.js';
import { AppError } from '../src/util.js';

const SOURCE = '{ outlet: 머니투데이, date: "2026-12-28", url: "https://example.com/a" }';
const doc = (plans, sold = '', asOf = '2026-12-29') => `asOf: "${asOf}"\nplans:\n${plans.map((line) => `  - ${line}\n`).join('')}${sold ? `sold:\n  - ${sold}\n` : ''}`;
const plan = (extra = '') => `{ project: seoul-1146, name: 노량진4, expected: "2027-05"${extra}, source: ${SOURCE} }`;
const kindOf = (make) => {
  try {
    make();
  } catch (error) {
    assert.ok(error instanceof AppError);
    return error.kind;
  }
  return null;
};

test('planPeriod reads a month, a quarter and a half year', () => {
  assert.deepEqual(planPeriod('2027-05'), { label: '2027년 5월', from: '2027-05', to: '2027-05' });
  assert.deepEqual(planPeriod('2027-1분기'), { label: '2027년 1분기', from: '2027-01', to: '2027-03' });
  assert.deepEqual(planPeriod('2027-4분기'), { label: '2027년 4분기', from: '2027-10', to: '2027-12' });
  assert.deepEqual(planPeriod('2027-상반기'), { label: '2027년 상반기', from: '2027-01', to: '2027-06' });
  assert.deepEqual(planPeriod('2027-하반기'), { label: '2027년 하반기', from: '2027-07', to: '2027-12' });
  for (const bad of ['2027', '2027-13', '2027-5분기', '내년', null]) assert.equal(planPeriod(bad), null, String(bad));
});

test('parsePlans: values, and a kind for every mistake', () => {
  const parsed = parsePlans(doc([plan(', saleHouseholds: 266, builder: 현대건설')]));
  assert.deepEqual(parsed.plans, [{
    projectId: 'seoul-1146',
    name: '노량진4',
    plan: {
      label: '2027년 5월', from: '2027-05', to: '2027-05', saleHouseholds: 266, brand: null, builder: '현대건설', outlet: '머니투데이', via: null, date: '2026-12-28', url: 'https://example.com/a',
    },
  }]);
  assert.equal(kindOf(() => parsePlans('a: [')), 'plans_yaml');
  assert.equal(kindOf(() => parsePlans('- 1')), 'plans_shape');
  assert.equal(kindOf(() => parsePlans('asOf: "2026-12-29"\nplans: 3')), 'plans_shape');
  assert.equal(kindOf(() => parsePlans(doc([plan(), plan()]))), 'plans_duplicate');
  assert.equal(kindOf(() => parsePlans(doc([plan(', saleHouseholds: "266"')]))), 'plans_field');
  assert.equal(kindOf(() => parsePlans(doc([plan().replace('2027-05', '내년')]))), 'plans_field');
  assert.equal(kindOf(() => parsePlans(doc([plan().replace('seoul-1146', 'town-x')]))), 'plans_field');
  // asOf보다 6개월 넘게 오래된 기사, 뒤 날짜 기사
  assert.equal(kindOf(() => parsePlans(doc([plan()], '', '2027-06-28'))), null);
  assert.equal(kindOf(() => parsePlans(doc([plan()], '', '2027-06-29'))), 'plans_old');
  assert.equal(kindOf(() => parsePlans(doc([plan()], '', '2026-12-27'))), 'plans_field');
  // 인용하지 않기로 한 곳과 주소가 아닌 값
  for (const url of ['https://m.news.nate.com/view/1', 'https://www.i-sh.co.kr/x', 'javascript:x']) {
    assert.equal(kindOf(() => parsePlans(doc([plan().replace('https://example.com/a', url)]))), 'plans_source', url);
  }
  assert.equal(kindOf(() => parsePlans(doc([plan()], `{ project: seoul-1, name: 가, month: "2027-02", complex: 나, source: ${SOURCE} }`))), 'plans_field');
});

test('data/plans.yaml parses, and a missing file is skipped', () => {
  const parsed = loadPlans(new URL('../data/plans.yaml', import.meta.url));
  assert.ok(parsed.plans.length >= 10 && parsed.sold.length === 3);
  assert.equal(loadPlans('없는 파일'), null);
  assert.equal(plansLine({ skipped: 'plans_missing' }), 'map plans skipped=plans_missing');
});

const project = (extra = {}) => ({
  id: 'seoul-1146', name: '노량진4', region: '서울', kind: '재개발', stage: '이주', stageDates: { 이주: '2023-12-12' }, notices: [], windowStatus: 'overdue', ...extra,
});
const parsedPlan = parsePlans(doc([plan(', saleHouseholds: 266')]));
const entry = { plan: parsedPlan.plans[0].plan };

test('resolvePlans needs the same id and the same name', () => {
  assert.equal(resolvePlans(parsedPlan, [project()]).byId.size, 1);
  assert.deepEqual(resolvePlans(parsedPlan, [project({ name: '다른 구역' })]).unmatched, 1);
  assert.deepEqual(resolvePlans(parsedPlan, []).unmatched, 1);
  assert.equal(resolvePlans(null, [project()]).byId.size, 0);
});

test('a reported plan replaces the rule window', () => {
  const out = applyPlan(project(), entry, '2026-12-29');
  assert.deepEqual(out.window, { from: '2027-05', to: '2027-05' });
  assert.equal(out.windowRule, 'reported');
  assert.equal(out.windowBasis, '알려진 계획: 2027년 5월 분양(머니투데이 2026-12-28 보도). 건설사 계획이라 늦어질 수 있습니다');
  const carried = applyPlan(project(), { plan: { ...entry.plan, via: '서플' } }, '2026-12-29');
  assert.match(carried.windowBasis, /분양\(머니투데이 2026-12-28 보도, 서플 게재\)/);
  assert.equal(carried.plan.via, '서플');
  assert.equal(out.plan.late, false);
  assert.equal(bucketOf(out, '2026-12-29'), 'soon');
  assert.equal(applyPlan(project(), undefined, '2026-12-29').plan, undefined);
});

test('a plan is late for two months after its period, then it is dropped', () => {
  const at = (today) => planState(entry.plan, project(), today);
  assert.equal(at('2027-05-31'), 'upcoming');
  assert.equal(at('2027-06-01'), 'late');
  assert.equal(at('2027-07-31'), 'late');
  assert.equal(at('2027-08-01'), null);
  const late = applyPlan(project(), entry, '2027-06-10');
  assert.equal(late.plan.late, true);
  assert.equal(bucketOf(late, '2027-06-10'), 'overdue');
  // 거둔 뒤에는 규칙 기간으로 돌아간다
  assert.equal(applyPlan(project(), entry, '2027-08-01').plan, undefined);
});

test('a plan is dropped when a notice is linked', () => {
  const today = '2027-04-20';
  assert.equal(planState(entry.plan, project({ live: true }), today), null);
  assert.equal(planState(entry.plan, project({ windowStatus: 'announced' }), today), null);
  assert.equal(planState(entry.plan, project({ notices: [{ announceDate: '2027-04-10' }] }), today), null);
  // 계획 기사보다 먼저 난 예전 공고는 계획을 거두지 않는다
  assert.equal(planState(entry.plan, project({ notices: [{ announceDate: '2024-02-01' }] }), today), 'upcoming');
});

test('a sold project is marked announced with its source, unless a notice already says so', () => {
  const sold = parsePlans(doc([plan()], `{ project: seoul-1230, name: 용답동, month: "2023-12", complex: 청계리버뷰자이, source: ${SOURCE} }`)).sold[0];
  const out = applyPlan(project({ stage: '착공' }), { sold: sold.sold }, '2026-12-29');
  assert.equal(out.windowStatus, 'announced');
  assert.equal(out.windowBasis, '2023년 12월에 분양했습니다(청계리버뷰자이, 머니투데이 2026-12-28 보도)');
  assert.deepEqual([out.sold.month, out.sold.name], ['2023-12', '청계리버뷰자이']);
  assert.equal(applyPlan(project({ windowStatus: 'announced' }), { sold: sold.sold }, '2026-12-29').sold, undefined);
});

// --- 단계별 공고 비율 ---------------------------------------------------------------

const many = (n, make) => Array.from({ length: n }, (_, i) => ({
  id: `s-${i}`, region: '서울', saleHouseholds: 100, notices: [], ...make(i),
}));
const notice = (announceDate, extra = {}) => ({ typeLabel: 'APT', name: '가상', announceDate, ...extra });

test('stageChances counts two separate one-year windows from the stage at each start', () => {
  const today = '2026-12-29';
  // 2024-06 착공: 2024-12에 6개월, 2025-12에 18개월. 앞 3곳은 2025-03에 공고해 첫 창에서만 세고, 다음 2곳은 2026-05에 공고해 두 번째 창에서 센다
  const list = many(10, (i) => ({
    stageDates: { 이주: '2023-01-01', 착공: '2024-06-01' }, notices: i < 3 ? [notice('2025-03-02')] : i < 5 ? [notice('2026-05-02')] : [],
  }));
  assert.deepEqual(stageChances(list, today), {
    asOf: today, windowMonths: 12, stages: { 착공: { hit: 5, total: 17, maxAgeMonths: 30 } },
  });
});

test('stageChances: 30-month limit for 착공, one-year split for 이주, first notice only, small groups left out', () => {
  const today = '2026-12-29';
  assert.equal(stageChances(many(9, () => ({ stageDates: { 관리처분인가: '2026-01-01' } })), today), null);
  // 착공 2022-06은 2024-12에 30개월(센다), 2025-12에 42개월(세지 않는다)
  assert.equal(stageChances(many(10, () => ({ stageDates: { 착공: '2022-06-01' } })), today).stages.착공.total, 10);
  assert.equal(stageChances(many(10, () => ({ stageDates: { 착공: '2022-05-01' } })), today), null);
  // 이주 2024-12: 첫 창에서 0개월, 둘째 창에서 12개월
  const moved = stageChances(many(10, () => ({ stageDates: { 이주: '2024-12-10' } })), today).stages;
  assert.deepEqual([moved['이주 1년 미만'].total, moved.이주.total], [10, 10]);
  // 2차 공고만 이어진 곳은 첫 공고를 몰라 뺀다. 보도로 확인한 분양은 첫 공고로 본다. 30세대 미만과 지구는 대상이 아니다
  const base = { stageDates: { 이주: '2020-01-01' } };
  assert.equal(stageChances(many(10, () => ({ ...base, notices: [notice('2025-03-02', { name: '가상(2차)' })] })), today), null);
  assert.equal(stageChances(many(10, () => ({ ...base, sold: { month: '2023-12' } })), today), null);
  assert.equal(stageChances(many(10, () => ({ ...base, saleHouseholds: 29 })), today), null);
  assert.equal(stageChances(many(10, () => ({ ...base, region: '경기' })), today), null);
});

test('buildChances gives nothing when the notices were not fully read', () => {
  const list = many(10, () => ({ stageDates: { 이주: '2020-01-01' } }));
  assert.equal(buildChances(list, '2026-12-29', { skipped: 'no_key' }), null);
  assert.equal(buildChances(list, '2026-12-29', { errors: ['applyhome_timeout'] }), null);
  assert.equal(buildChances([null], '2026-12-29'), null);
  assert.equal(chancesLine(buildChances(list, '2026-12-29')), 'map chances 이주=0/20');
  assert.equal(chancesLine(null), 'map chances skipped');
});
