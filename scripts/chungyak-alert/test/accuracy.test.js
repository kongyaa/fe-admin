import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkChances, chanceOf } from '../src/accuracy/chances.js';
import { checkCompetition } from '../src/accuracy/competition.js';
import { checkHistory, emptyHistory } from '../src/accuracy/history.js';
import { checkPlans } from '../src/accuracy/plans.js';
import { isSaleNotice } from '../src/accuracy/predictions.js';
import { checkPrices } from '../src/accuracy/prices.js';
import {
  checkAudienceKnown, checkAudienceText, checkDates, checkDeposits,
} from '../src/accuracy/rentals.js';
import { statusOf } from '../src/accuracy/report.js';
import { checkWindows, predictionOf } from '../src/accuracy/windows.js';
import { REASONS } from '../src/pipeline/rentals/jeonse.js';

// 지도 빌드처럼 사업과 블록의 수를 sources에 함께 센다
const sourcesOf = (projects) => {
  const rows = projects.flatMap((project) => (Array.isArray(project.blocks) ? project.blocks : [])).map((row) => row?.performance).filter(Boolean);
  return {
    notices: { skipped: null, errors: [], linked: projects.filter((project) => Array.isArray(project.notices) && project.notices.length > 0).length },
    performance: { blocks: rows.length, estimated: rows.filter(({ market }) => market?.now?.estimate > 0 || market?.atNotice?.estimate > 0).length },
  };
};
const siteOf = (projects = [], extra = {}) => ({
  generatedAt: '2027-01-04T07:10:00+09:00', projects, rentals: null, chances: null, sources: sourcesOf(projects), ...extra,
});
const rentalsOf = (...notices) => siteOf([], { rentals: { notices } });
const fresh = () => emptyHistory('2027-01-04');

// ---- 1. 전세 비교와 공식 발표

const unit = (deposit, median, extra = {}) => ({
  area: 59, deposit, jeonse: median ? { median, samples: 20, scopeLabel: '마곡동' } : null, jeonseReason: null, ...extra,
});
const capped = (units, extra = {}) => ({
  name: '미리내집 9차', depositCap: { share: 0.8 }, complexes: [{ name: '가단지', units }], ...extra,
});

test('deposit: values the map hides for contradicting the city still count as contradictions', () => {
  const part = checkDeposits(rentalsOf(capped([
    unit(40000, 50000),
    unit(40000, null, { jeonseReason: REASONS.official, jeonseHeld: { check: 'contradict', median: 45000, samples: 289, scopeLabel: '마곡동' } }),
    unit(40000, null, { jeonseReason: REASONS.official }),
    unit(40000, null, { jeonseReason: REASONS.few }),
  ])));
  assert.deepEqual([part.checked, part.matched, part.notCheckable.total], [3, 1, 1]);
  assert.match(part.items[0], /45,000만원.*50,000만원 이상/);
});

test('deposit: the verdict is the one the map build uses, and a few matches are not called fine', () => {
  // 반올림 여유 없이 지도가 숨기는 값(59,999 < 48,000 / 0.8)은 여기서도 어긋남이다
  const near = checkDeposits(rentalsOf(capped([unit(48000, 59999), unit(48000, 60000)])));
  assert.deepEqual([near.checked, near.matched], [2, 1]);
  const three = checkDeposits(rentalsOf(capped([unit(40000, 50000), unit(40000, 50000), unit(40000, 50000)])));
  assert.deepEqual([three.checked, three.matched, statusOf(three)], [3, 3, '아직 부족']);
});

test('deposit: a different count from the map build is pointed out', () => {
  const site = rentalsOf(capped([unit(40000, 50000)]));
  const count = (official) => checkDeposits({ ...site, rentals: { ...site.rentals, sources: { jeonse: { official } } } }).notes.length;
  assert.equal(count({ agree: 1, contradict: 3 }), count({ agree: 1, contradict: 0 }) + 1);
});

test('deposit: no official figure is not checkable, and monthly-rent units are not targets', () => {
  const part = checkDeposits(rentalsOf(
    capped([unit(40000, 50000)], { depositCap: undefined }),
    capped([unit(3400, null)]),
  ));
  assert.deepEqual([part.checked, part.notCheckable.reasons], [0, { '공식 발표가 없음': 1 }]);
});

test('rental checks: a site without rentals, with none, or with odd fields does not look like a perfect score', () => {
  for (const check of [checkDeposits, checkDates, checkAudienceKnown, checkAudienceText]) {
    assert.ok(check(siteOf()).missing, check.name);
    assert.ok(check(siteOf([], { rentals: { notices: 'x' } })).missing, check.name);
    const none = check(rentalsOf());
    assert.deepEqual([none.missing, none.checked], [undefined, 0], check.name);
    assert.equal(check(rentalsOf(null, 3, {}, { complexes: [null, { units: [null, {}] }], periods: 'x', audience: 'y' })).matched, 0, check.name);
  }
});

// ---- 5. 임대 공고

test('dates: unread periods, impossible ranges and corrected notices are listed', () => {
  const good = { name: '가', noticeDate: '2026-12-21', periods: [{ start: '2027-01-04', end: '2027-01-06' }] };
  const part = checkDates(rentalsOf(
    good,
    { ...good, name: '나', periods: [] },
    { ...good, name: '다', periods: [{ start: '2027-01-06', end: '2027-01-04' }] },
    { ...good, name: '라', periods: [{ start: '2026-01-04', end: '2026-01-06' }] },
    { ...good, name: '마', periods: [], correction: { title: '정정' } },
  ));
  assert.deepEqual([part.checked, part.matched, part.items.length], [5, 1, 4]);
  assert.match(part.items[3], /정정/);
  assert.equal(part.kind, 'coverage');
});

test('audienceText: tags read from the same text are left out, tags set by type or title are compared', () => {
  const notice = (type, title, audience, audienceText) => ({ name: title, type, title, audience, audienceText });
  const part = checkAudienceText(rentalsOf(
    notice('장기전세', '제52차 장기전세주택', ['신혼부부', '일반'], '서울 거주 무주택세대구성원'),
    notice('장기전세2(미리내집)', '장기전세주택2(미리내집)', ['신혼부부'], '신혼부부·예비신혼부부'),
    // 두 대상을 모두 자격 글에서 읽었다
    notice('행복주택', '3차 행복주택', ['신혼부부', '청년'], '대학생, 청년, 신혼부부'),
    notice('사회주택', '사회주택', [], '무주택세대구성원'),
    notice('행복주택', '행복주택', ['신혼부부', '청년'], null),
  ));
  assert.deepEqual([part.checked, part.matched, part.notCheckable.total], [2, 2, 3]);

  const wrong = checkAudienceText(rentalsOf(
    notice('장기전세', '장기전세', ['신혼부부', '일반'], '만 19세 이상 청년'),
    notice('청년 매입임대', '청년 매입임대', ['청년'], '청년 및 신혼부부'),
  ));
  assert.deepEqual([wrong.checked, wrong.matched], [2, 0]);
  assert.match(wrong.items[1], /신혼부부 대상이 표시에 없음/);
});

// ---- 2. 시세

const point = (estimate, scope = '시군구') => ({ estimate, scope, scopeLabel: scope, samples: 10, confidence: '중' });
const block = (name, now, area = 84, extra = {}) => ({
  block: name, rental: false, performance: { representative: { area }, market: { atNotice: null, now } }, ...extra,
});
const town = (blocks, extra = {}) => ({ id: 'town-a', name: '가지구', region: '경기', blocks, ...extra });
const OWN = '같은 단지';

test('price: the last estimate before the block has its own trades is what gets scored, once', () => {
  let state = fresh().prices;
  const week = (now, date) => {
    const result = checkPrices('now', siteOf([town([block('A-1', now)])]), state, date);
    state = result.state;
    return result.part;
  };
  assert.deepEqual([week(point(70000), '2027-01-04').waiting, week(point(80000), '2027-01-11').checked], [1, 0]);
  // 숨은 주에는 지난 추정을 그대로 둔다
  assert.equal(week({ estimate: null, reason: 'x' }, '2027-01-18').waiting, 1);
  const scored = week(point(100000, OWN), '2027-01-25');
  assert.deepEqual([scored.checked, scored.matched, scored.waiting, state.cases[0].error, state.cases[0].asOf], [1, 0, 0, -0.2, '2027-01-11']);
  assert.match(scored.items[0], /-20%/);
  // 다시 주변 추정으로 돌아갔다가 또 자기 거래가 나와도 두 번 세지 않는다
  week(point(90000), '2027-02-01');
  assert.equal(week(point(100000, OWN), '2027-02-08').checked, 1);
});

test('price: no median or share below 5 cases', () => {
  const run = (count) => {
    const names = Array.from({ length: count }, (_, i) => `A-${i + 1}`);
    const first = checkPrices('now', siteOf([town(names.map((name, i) => block(name, point(100000 + i * 5000))))]), fresh().prices, '2027-01-04');
    return checkPrices('now', siteOf([town(names.map((name) => block(name, point(100000, OWN))))]), first.state, '2027-01-11').part;
  };
  const four = run(4);
  assert.deepEqual([four.checked, four.few, four.medianError, four.withinShare], [4, true, undefined, undefined]);
  const five = run(5);
  assert.deepEqual([five.few, five.medianError, five.withinShare], [false, 0.1, 0.6]);
});

test('price: blocks first seen with own trades, a changed area, and older shapes are not checkable', () => {
  const first = checkPrices('now', siteOf([
    town([block('A1', point(100000, OWN)), block('A2', point(90000), 59), { block: 'A3', performance: { market: null } }, { block: 'A4' }, null]),
    { id: 'seoul-1', name: '나' },
  ]), fresh().prices, '2027-01-04');
  assert.deepEqual([first.part.checked, first.part.waiting, first.part.notCheckable.total], [0, 1, 2]);
  const next = checkPrices('now', siteOf([town([block('A-2', point(100000, OWN), 84)])]), first.state, '2027-01-11');
  assert.equal(next.part.checked, 0);
  assert.equal(next.part.notCheckable.reasons['대표 면적이 바뀌어 견줄 수 없음'], 1);
});

test('price: the estimate behind the shown discount (atNotice) is scored on its own', () => {
  const row = (now, atNotice) => block('A1', now, 84, { performance: { noticeDate: '2026-05-01', representative: { area: 84 }, market: { now, atNotice } } });
  const shown = { ...point(80000), asOf: '2026-05-01' };
  const own = siteOf([town([row(point(100000, OWN), shown)])]);
  // 처음 보는 블록이라도 공고 당시 추정은 자료에 남아 있어 채점한다
  const first = checkPrices('atNotice', own, fresh().noticePrices, '2027-01-04');
  assert.deepEqual([first.part.id, first.part.checked, first.state.cases[0].error, first.state.cases[0].asOf], ['priceNotice', 1, -0.2, '2026-05-01']);
  assert.equal(checkPrices('now', own, fresh().prices, '2027-01-04').part.checked, 0);
  const waiting = checkPrices('atNotice', siteOf([town([row(point(95000), shown)])]), fresh().noticePrices, '2027-01-04');
  assert.equal(waiting.part.waiting, 1);
  assert.equal(checkPrices('atNotice', own, waiting.state, '2027-01-11').part.checked, 1);
});

test('price: a vanished block is reported then closed, and a changed shape leaves the record alone', () => {
  const site = siteOf([town([block('A1', point(70000)), block('A2', point(70000))])]);
  const { state } = checkPrices('now', site, fresh().prices, '2027-01-04');
  const one = siteOf([town([block('A1', point(70000))])]);
  assert.equal(checkPrices('now', one, state, '2027-01-11').part.gone, 1);
  const closed = checkPrices('now', one, state, '2027-03-08');
  assert.deepEqual([closed.part.gone, closed.part.waiting, closed.part.notCheckable.total], [0, 1, 1]);
  const moved = { ...site, projects: [town([])] };
  const held = checkPrices('now', moved, state, '2027-01-11');
  assert.equal(held.state, state);
  assert.match(held.alert, /그대로 두었습니다/);
});

// ---- 3. 예상 시기

const seoul = (extra = {}) => ({
  id: 'seoul-1', name: '가구역', region: '서울', kind: '재개발', stage: '관리처분인가', stageDates: { 관리처분인가: '2025-06-01' }, live: false,
  notices: [], window: { from: '2026-12', to: '2028-06' }, windowStatus: 'estimated', windowRule: '재개발:관리처분인가', ...extra,
});
const sale = (announceDate, extra = {}) => ({ key: `n-${announceDate}`, name: '가아파트', typeLabel: 'APT', announceDate, ...extra });
const newtown = (window, windowRule, notices = [], extra = {}) => ({
  id: 'town-a', name: '가지구', region: '경기', kind: '공공주택지구', stage: '블록별 분양', stageDates: { '블록별 분양': '2025-01-01' },
  live: false, notices, window, windowStatus: 'estimated', windowRule, ...extra,
});

function weeks(steps, check = checkWindows, section = 'windows') {
  let state = fresh()[section];
  let part;
  for (const [date, projects, sources] of steps) ({ part, state } = check(siteOf(projects, sources ? { sources } : {}), state, date));
  return { part, state };
}

test('window: a linked notice is scored against the window shown before it, with the stage at that time', () => {
  const { part, state } = weeks([
    ['2027-01-04', [seoul()]],
    ['2027-01-11', [seoul({ stage: '착공', windowStatus: 'announced', window: { from: '2027-01', to: '2028-01' }, notices: [sale('2027-01-08')] })]],
    ['2027-01-18', [seoul({ windowStatus: 'announced', notices: [sale('2027-01-08'), sale('2027-01-15')] })]],
  ]);
  assert.deepEqual([part.checked, part.matched, part.waiting], [1, 1, 0]);
  assert.deepEqual(part.byStage, {
    관리처분인가: {
      checked: 1, matched: 1, missMonths: [], medianMiss: null,
    },
  });
  assert.equal(state.cases[0].predictedAt, '2027-01-04');
});

test('window: misses carry their sign in months', () => {
  const run = (project, notice) => weeks([['2027-01-04', [project]], ['2027-02-01', [{ ...project, windowStatus: 'announced', notices: [notice] }]]]).state.cases[0].missMonths;
  assert.equal(run(seoul({ window: { from: '2027-04', to: '2028-04' } }), sale('2027-01-20')), -3);
  assert.equal(run(seoul({ window: { from: '2025-01', to: '2026-10' }, windowStatus: 'overdue' }), sale('2027-01-20')), 3);
});

test('window: far predictions can only fail, so they are listed apart and never counted', () => {
  const far = seoul({ window: null, windowStatus: 'far', stage: '조합설립' });
  const { part } = weeks([['2027-01-04', [far, { ...far, id: 'seoul-2' }]], ['2027-02-01', [{ ...far, windowStatus: 'announced', notices: [sale('2027-01-20')] }, { ...far, id: 'seoul-2' }]]]);
  assert.deepEqual([part.checked, part.waiting, part.far, statusOf(part)], [0, 0, { waiting: 1, early: ['가구역 36개월'] }, '맞춰 볼 것 없음']);
});

test('window: a window that ended without a notice is a miss so far, by stage and months late', () => {
  const ended = (id, to, stage = '관리처분인가') => seoul({ id, stage, windowStatus: 'overdue', window: { from: '2024-01', to } });
  const run = (projects) => weeks([['2027-01-04', projects]]).part;
  const part = run([ended('a', '2026-12'), ended('b', '2026-01', '이주'), ended('c', '2027-01')]);
  assert.deepEqual([part.checked, part.overdue, part.waiting, part.overdueMedian, statusOf(part)], [0, 2, 1, null, '살펴볼 것']);
  assert.deepEqual(part.overdueByStage, { 이주: { count: 1, months: [12], medianMonths: null }, 관리처분인가: { count: 1, months: [1], medianMonths: null } });
  assert.match(part.items[0], /이주.*12개월 지났는데/);
  assert.equal(run(['2026-12', '2026-11', '2026-10', '2026-09', '2026-08'].map((to, i) => ended(`s${i}`, to))).overdueMedian, 3);
});

test('window: a project gone from the site is reported, kept for 8 weeks, then closed with a reason', () => {
  const both = [seoul(), seoul({ id: 'seoul-2' })];
  const kept = weeks([['2027-01-04', both], ['2027-01-11', [both[0]]], ['2027-03-01', [both[0]]]]);
  assert.deepEqual([kept.part.gone, kept.part.waiting, kept.state.open['seoul-2'].lastSeen], [1, 2, '2027-01-04']);
  const { part, state } = weeks([['2027-01-04', both], ['2027-03-08', [both[0]]]]);
  assert.deepEqual([part.gone, part.waiting, Object.keys(state.open)], [0, 1, ['seoul-1']]);
  assert.deepEqual(part.notCheckable.reasons, { '8주 넘게 사이트에 없어 닫은 예측': 1 });
});

test('window: a Seoul project announced only through a 무순위 notice is closed, 오피스텔 alone is not', () => {
  const run = (extra) => weeks([['2027-01-04', [seoul()]], ['2027-01-11', [seoul({ windowStatus: 'announced', notices: [sale('2027-01-08', extra)] })]]]);
  const { part, state } = run({ typeLabel: '무순위' });
  assert.deepEqual([part.waiting, part.checked, part.notCheckable.total, Object.keys(state.done)], [0, 0, 1, ['seoul-1']]);
  assert.equal(run({ typeLabel: '오피스텔' }).part.waiting, 1);
});

test('window: town notices from before the first prediction are not checkable, with a reason', () => {
  const plan = { from: '2027-01', to: '2027-06' };
  const { part } = weeks([
    ['2027-01-04', [newtown(plan, 'town-plan')]],
    ['2027-01-11', [newtown(plan, 'town-plan', [sale('2026-05-01'), sale('2026-11-20')])]],
  ]);
  assert.deepEqual([part.checked, part.waiting, part.notCheckable.reasons], [0, 1, { '예측을 기록하기 전에 난 공고': 2 }]);
});

test('window: a changed data shape leaves the record untouched and says so', () => {
  const first = checkWindows(siteOf([seoul(), seoul({ id: 'seoul-2', windowStatus: 'announced', notices: [sale('2026-05-01')] })]), fresh().windows, '2027-01-04').state;
  const strip = (key) => {
    const site = siteOf([seoul(), seoul({ id: 'seoul-2', windowStatus: 'announced', notices: [sale('2026-05-01')] })]);
    return { ...site, projects: site.projects.map(({ [key]: dropped, ...rest }) => rest) };
  };
  for (const site of [
    strip('notices'), strip('windowStatus'), strip('window'),
    siteOf([seoul()], { sources: {} }),
    // 모두 '시기 모름'이 되면 조용히 멈추지 않는다
    siteOf([seoul({ windowStatus: 'unknown', window: null })]),
  ]) {
    const { state, alert } = checkWindows(site, first, '2027-01-11');
    assert.equal(state, first);
    assert.match(alert, /그대로 두었습니다/);
  }
  assert.equal(checkWindows(siteOf([seoul()]), first, '2027-01-11').alert, null);
});

test('window: rentals, leftovers, 오피스텔 and pre-subscription are not the predicted sale', () => {
  assert.equal(isSaleNotice(sale('2027-01-08')), true);
  for (const extra of [
    { typeLabel: '무순위' }, { typeLabel: '오피스텔' }, { typeLabel: '민간사전청약' }, { typeLabel: '민간임대' }, { name: 'A-1블록 행복주택' },
    { typeLabel: '신혼희망타운', name: 'A-2블록 신혼희망타운 잔여세대 추가입주자모집공고' }, { announceDate: null }, { key: undefined },
  ]) assert.equal(isSaleNotice(sale('2027-01-08', extra)), false, JSON.stringify(extra));
});

test('window: a window that restarts from today every week is not scored as a hit', () => {
  const rolling = newtown({ from: '2027-01', to: '2029-01' }, '공공주택지구:블록별 분양');
  assert.equal(predictionOf(rolling, '2027-01-04').rolling, true);
  const { part } = weeks([['2027-01-04', [rolling]], ['2027-01-11', [{ ...rolling, notices: [sale('2027-01-08')] }]]]);
  assert.deepEqual([part.checked, part.notCheckable.total, part.waiting, part.rolling], [0, 1, 0, 1]);
});

test('window: a press plan that lapsed is scored as missed even after the site moved on to a rolling window', () => {
  const { part, state } = weeks([
    ['2027-01-04', [newtown({ from: '2027-01', to: '2027-01' }, 'town-plan')]],
    ['2027-02-01', [newtown({ from: '2027-02', to: '2028-02' }, 'town-plan-late')]],
    ['2027-03-01', [newtown({ from: '2027-03', to: '2028-03' }, 'town-plan-late')]],
    ['2027-04-05', [newtown({ from: '2027-04', to: '2028-04' }, 'town-plan-late', [sale('2027-03-30')])]],
  ]);
  assert.deepEqual([part.checked, part.matched, state.cases[0].missMonths], [1, 0, 2]);
});

test('window: a town is scored again for its next block', () => {
  const plan = { from: '2027-01', to: '2027-06' };
  const { part, state } = weeks([
    ['2027-01-04', [newtown(plan, 'town-plan', [sale('2026-10-23')])]],
    ['2027-02-01', [newtown(plan, 'town-plan', [sale('2026-10-23'), sale('2027-01-29')])]],
    ['2027-08-02', [newtown(plan, 'town-plan', [sale('2026-10-23'), sale('2027-01-29'), sale('2027-07-30')])]],
  ]);
  // 8월에도 6월까지의 계획을 보여 주면 다음 블록은 이미 지난 예측이다
  assert.deepEqual([part.checked, part.matched, part.overdue], [2, 1, 1]);
  assert.equal(state.cases[1].missMonths, 1);
});

test('window: a failed notice collection neither scores nor reopens anything', () => {
  const failed = { notices: { skipped: 'applyhome_timeout', errors: [] } };
  const { part, state } = weeks([
    ['2027-01-04', [seoul({ windowStatus: 'announced', notices: [sale('2026-05-01')] }), seoul({ id: 'seoul-2' })]],
    ['2027-01-11', [seoul(), seoul({ id: 'seoul-2', stage: '착공' }), seoul({ id: 'seoul-3' })], failed],
  ]);
  assert.deepEqual([part.waiting, part.checked], [1, 0]);
  assert.equal(state.open['seoul-2'].entries.length, 1);
});

test('window: old neighbour notices linked late are not scored, and missing fields are tolerated', () => {
  const { part, state } = weeks([
    ['2027-01-04', [seoul({ windowStatus: 'far', window: null, stage: '건축심의' }), ...Array.from({ length: 20 }, (_, i) => ({ id: `d${i}`, windowStatus: 'done' })), { id: 'x' }, { id: 'y', windowStatus: 'estimated', notices: 'z' }]],
    ['2027-01-11', [seoul({ stage: '사업시행인가', notices: [sale('2025-06-26')] })]],
  ]);
  assert.deepEqual([part.checked, part.waiting, state.open['seoul-1'].known], [0, 1, ['n-2025-06-26']]);
  assert.equal(weeks([['2027-01-04', []]]).part.waiting, 0);
});

// ---- 4. 경쟁률

const press = (competition, extra = {}) => ({ block: 'A-1', noticeDate: '2026-10-23', competition, ...extra });
const townsOf = (...history) => ({ projects: [{ id: 'town-a', name: '가지구', history }] });
const applyhome = (rate, scope = '1순위') => siteOf([town([{
  block: 'A1', rental: false, performance: { noticeDate: '2026-10-23', competition: { source: '청약홈', scope, rate, applicants: 1, households: 1 } },
}])]);

test('competition: press and 청약홈 are compared only for the same scope and notice', () => {
  const cross = (entry, rate = 5) => checkCompetition(applyhome(rate), townsOf(entry));
  assert.deepEqual([cross(press({ rate: 5, scope: '1순위' })).matched, cross(press({ rate: 9, scope: '1 순위' })).items.length], [1, 1]);
  assert.equal(cross(press({ rate: 5, scope: '1·2순위' })).checked, 0);
  assert.equal(cross(press({ rate: 5, scope: null })).checked, 0);
  assert.equal(cross(press({ rate: 5, scope: '1순위' }, { noticeDate: '2025-01-01' })).checked, 0);
});

test('competition: empty input and a missing newtowns.yaml', () => {
  for (const towns of [null, townsOf(), townsOf(null, { block: 'A' })]) {
    assert.equal(checkCompetition(siteOf([{ id: 'x', blocks: [null, {}] }]), towns).checked, 0);
  }
});

// ---- 5. 보도된 계획

const plan = (from, to = from, date = '2026-12-01') => ({
  label: from, from, to, outlet: '가일보', date, url: 'https://example.com/a',
});
const planWeeks = (steps) => weeks(steps, checkPlans, 'plans');

test('plan: absent is 자료 없음, and plans that disappear later are pointed out', () => {
  const none = checkPlans(siteOf([seoul()]), fresh().plans, '2027-01-04');
  assert.deepEqual([statusOf(none.part), none.alert], ['자료 없음', null]);
  const { state } = checkPlans(siteOf([seoul({ plan: plan('2027-05') })]), fresh().plans, '2027-01-04');
  const lost = checkPlans(siteOf([seoul()]), state, '2027-01-11');
  assert.equal(lost.state, state);
  assert.match(lost.alert, /plan/);
});

test('plan: scored by month against the first report, and postponed plans are counted', () => {
  const announced = { windowStatus: 'announced', notices: [sale('2027-06-10')] };
  const { part, state } = planWeeks([
    ['2027-01-04', [seoul({ plan: plan('2027-03') }), seoul({ id: 'seoul-2', plan: plan('2027-03') })]],
    ['2027-03-29', [seoul({ plan: plan('2027-05', '2027-05', '2027-03-20') }), seoul({ id: 'seoul-2', plan: plan('2027-12', '2027-12', '2027-03-20') })]],
    ['2027-06-14', [seoul({ plan: plan('2027-05', '2027-05', '2027-03-20'), ...announced }), seoul({ id: 'seoul-2', plan: plan('2027-12', '2027-12', '2027-03-20') })]],
  ]);
  assert.deepEqual([part.checked, part.matched, part.postponed, state.cases[0].missMonths, state.cases[0].latestMissMonths], [1, 0, 1, 3, 1]);
});

test('plan: a sale already out when the plan first appears counts only if it came after the report', () => {
  const run = (date) => planWeeks([['2027-01-04', [seoul({ plan: plan('2026-12'), windowStatus: 'announced', notices: [sale(date)] })]]]).part;
  assert.deepEqual([run('2026-12-20').checked, run('2026-12-20').matched], [1, 1]);
  assert.deepEqual([run('2026-10-20').checked, run('2026-10-20').notCheckable.total], [0, 1]);
});

test('plan: a sale known only from the press (sold) is scored by its month', () => {
  const { state } = planWeeks([['2027-01-04', [seoul({ plan: plan('2027-01') })]], ['2027-03-01', [seoul({ plan: plan('2027-01'), sold: { month: '2027-02', name: '가자이' } })]]]);
  assert.deepEqual([state.cases[0].missMonths, state.cases[0].noticeDate], [1, '2027-02']);
});

// 새 홈의 지도 빌드(2026-12-29)가 실제로 내보낸 값에서 이 점검이 읽는 필드만 옮겼다(기사 주소만 바꿈)
const BUILT_PLAN = {
  id: 'seoul-1146', name: '노량진4', region: '서울', kind: '재개발', stage: '이주', stageDates: { 이주: '2023-12-12' }, live: false, notices: [],
  window: { from: '2027-05', to: '2027-05' }, windowStatus: 'estimated', windowRule: 'reported',
  plan: {
    label: '2027년 5월', from: '2027-05', to: '2027-05', saleHouseholds: 266, brand: null, builder: '현대건설', outlet: '머니투데이', date: '2026-12-28', url: 'https://example.com/a', late: false,
  },
};
// 계획(plan) 없이 같은 규칙 이름을 쓰는 지구
const BUILT_TOWN = {
  id: 'town-gwangmyeong-siheung', name: '광명시흥', region: '경기', kind: '공공주택지구', stage: '지구계획승인', live: false, notices: [],
  window: { from: '2029-01', to: '2029-12' }, windowStatus: 'estimated', windowRule: 'reported',
};

test('plan: a project is scored by its plan only, while a town with the same rule name but no plan stays in windows', () => {
  const site = siteOf([BUILT_PLAN, BUILT_TOWN]);
  assert.deepEqual(Object.keys(checkWindows(site, fresh().windows, '2027-01-04').state.open), ['town-gwangmyeong-siheung']);
  assert.deepEqual(Object.keys(checkPlans(site, fresh().plans, '2027-01-04').state.open), ['seoul-1146']);
});

test('plan: a postponed plan is judged by its first promise, and the latest report is a separate line', () => {
  const later = { ...BUILT_PLAN, plan: { ...BUILT_PLAN.plan, from: '2027-10', to: '2027-10', date: '2027-03-30' } };
  const steps = [['2027-01-04', [BUILT_PLAN]], ['2027-04-05', [later]], ['2027-06-07', [later]]];
  const mid = planWeeks(steps).part;
  assert.deepEqual([mid.overdue, mid.waiting, mid.postponed], [1, 0, 1]);
  assert.match(mid.items[0], /예상 2027-05~2027-05\(마지막 보도 2027-10~2027-10\), 1개월 지났는데/);
  const { part, state } = planWeeks([...steps, ['2027-10-11', [{ ...later, plan: undefined, windowStatus: 'announced', notices: [sale('2027-10-08')] }]]]);
  assert.deepEqual([part.checked, part.matched, part.latest], [1, 0, { checked: 1, matched: 1 }]);
  const { firstFrom, firstTo, from, missMonths, latestMissMonths } = state.cases[0];
  assert.deepEqual([firstFrom, firstTo, from, missMonths, latestMissMonths], ['2027-05', '2027-05', '2027-10', 5, 0]);
});

test('plan: the stage rule prediction recorded before a plan appeared is kept as it was', () => {
  const { state } = weeks([
    ['2027-01-04', [seoul()]],
    ['2027-01-11', [seoul({ id: 'x' }), seoul({ windowRule: 'reported', window: { from: '2027-05', to: '2027-05' }, plan: plan('2027-05') })]],
  ]);
  assert.deepEqual([state.open['seoul-1'].entries.length, state.open['seoul-1'].entries[0].to], [1, '2028-06']);
});

// ---- 6. 단계별 공고 비율

const CHANCES = {
  windowMonths: 12,
  stages: {
    착공: { hit: 12, total: 24, maxAgeMonths: 30 }, 이주: { hit: 8, total: 80, minAgeMonths: 12 }, '이주 1년 미만': { hit: 0, total: 23 }, 관리처분인가: { hit: 3, total: 30 },
  },
};
const chanceWeeks = (steps) => {
  let state = fresh().chances;
  let result;
  for (const [date, projects, chances = CHANCES] of steps) {
    result = checkChances(siteOf(projects, { chances }), state, date);
    state = result.state;
  }
  return result;
};
const candidate = (i, extra = {}) => seoul({ id: `seoul-${i}`, saleHouseholds: 100, ...extra });

test('chance: the share follows the stage and how long ago it began', () => {
  const at = (stage, since) => chanceOf({ stage, stageDates: { [stage]: since } }, CHANCES, '2027-01-04')?.p ?? null;
  assert.deepEqual([at('착공', '2026-01-01'), at('착공', '2023-01-01'), at('착공'), at('이주', '2025-01-01'), at('이주', '2026-10-01'), at('조합설립', '2026-01-01')], [0.5, null, null, 0.1, 0, null]);
});

test('chance: nothing counts until the year has passed, then expected and actual are compared as a group', () => {
  const start = Array.from({ length: 10 }, (_, i) => candidate(i, { stage: '착공', stageDates: { 착공: '2026-10-01' } }));
  const small = candidate(99, { saleHouseholds: 10 });
  const later = (hits, extra = {}) => start.map((item, i) => (i < hits ? { ...item, windowStatus: 'announced', notices: [sale('2027-05-01')], ...extra } : { ...item, stage: '준공', windowStatus: 'done' }));
  const early = chanceWeeks([['2027-01-04', [...start, small]], ['2027-06-07', later(5)]]).part;
  assert.deepEqual([early.settled, early.waiting, statusOf(early)], [0, 10, '기록 쌓는 중']);
  const run = (hits) => chanceWeeks([['2027-01-04', start], ['2027-06-07', later(hits)], ['2028-01-24', later(hits)]]).part;
  const good = run(5);
  assert.deepEqual([good.settled, good.expected, good.actual, statusOf(good)], [10, 5, 5, '괜찮음']);
  assert.equal(statusOf(run(9)), '살펴볼 것');
});

test('chance: a notice after the year is not a hit, and absent or lost data is said', () => {
  const start = [candidate(1)];
  const { state } = chanceWeeks([['2027-01-04', start], ['2028-01-24', [candidate(1, { windowStatus: 'announced', notices: [sale('2028-01-10')] })]]]);
  assert.deepEqual([state.cases.length, state.cases[0].hit], [1, false]);
  const none = checkChances(siteOf(start), fresh().chances, '2027-01-04');
  assert.deepEqual([statusOf(none.part), none.alert], ['자료 없음', null]);
  const before = chanceWeeks([['2027-01-04', start]]).state;
  const lost = checkChances(siteOf(start), before, '2027-01-11');
  assert.equal(lost.state, before);
  assert.match(lost.alert, /chances/);
});

test('every recorded section survives being written and read back', () => {
  const history = fresh();
  const site = siteOf([seoul({ saleHouseholds: 100 }), seoul({ id: 'seoul-2', plan: plan('2027-05') }), town([block('A1', point(70000))], { windowStatus: 'done' })], { chances: CHANCES });
  history.windows = checkWindows(site, history.windows, '2027-01-04').state;
  history.plans = checkPlans(site, history.plans, '2027-01-04').state;
  history.chances = checkChances(site, history.chances, '2027-01-04').state;
  history.prices = checkPrices('now', site, history.prices, '2027-01-04').state;
  const { history: read, dropped } = checkHistory(JSON.parse(JSON.stringify(history)));
  assert.equal(dropped, 0);
  assert.deepEqual(read, JSON.parse(JSON.stringify(history)));
  for (const key of ['windows', 'plans', 'chances', 'prices']) assert.equal(Object.keys(read[key].open).length, 1, key);
});
