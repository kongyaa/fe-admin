import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCompetition } from '../src/accuracy/competition.js';
import { emptyHistory } from '../src/accuracy/history.js';
import { checkPrices } from '../src/accuracy/prices.js';
import {
  checkAudienceKnown, checkAudienceText, checkDates, checkDeposits,
} from '../src/accuracy/rentals.js';
import { checkWindows, isSaleNotice, predictionOf } from '../src/accuracy/windows.js';
import { REASONS } from '../src/pipeline/rentals/jeonse.js';

const siteOf = (projects = [], extra = {}) => ({
  generatedAt: '2027-01-04T07:10:00+09:00', projects, rentals: null, sources: { notices: { skipped: null, errors: [] } }, ...extra,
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
    const result = checkPrices(siteOf([town([block('A-1', now)])]), state, date);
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
    const first = checkPrices(siteOf([town(names.map((name, i) => block(name, point(100000 + i * 5000))))]), fresh().prices, '2027-01-04');
    return checkPrices(siteOf([town(names.map((name) => block(name, point(100000, OWN))))]), first.state, '2027-01-11').part;
  };
  const four = run(4);
  assert.deepEqual([four.checked, four.few, four.medianError, four.withinShare], [4, true, undefined, undefined]);
  const five = run(5);
  assert.deepEqual([five.few, five.medianError, five.withinShare], [false, 0.1, 0.6]);
});

test('price: blocks first seen with own trades, a changed area, and older shapes are not checkable', () => {
  const first = checkPrices(siteOf([
    town([block('A1', point(100000, OWN)), block('A2', point(90000), 59), { block: 'A3', performance: { market: null } }, { block: 'A4' }, null]),
    { id: 'seoul-1', name: '나' },
  ]), fresh().prices, '2027-01-04');
  assert.deepEqual([first.part.checked, first.part.waiting, first.part.notCheckable.total], [0, 1, 2]);
  const next = checkPrices(siteOf([town([block('A-2', point(100000, OWN), 84)])]), first.state, '2027-01-11');
  assert.equal(next.part.checked, 0);
  assert.equal(next.part.notCheckable.reasons['대표 면적이 바뀌어 견줄 수 없음'], 1);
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

function weeks(steps) {
  let state = fresh().windows;
  let part;
  for (const [date, projects, sources] of steps) ({ part, state } = checkWindows(siteOf(projects, sources ? { sources } : {}), state, date));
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

test('window: misses carry their sign in months, and far predictions can be wrong too', () => {
  const run = (project, notice) => weeks([['2027-01-04', [project]], ['2027-02-01', [{ ...project, windowStatus: 'announced', notices: [notice] }]]]).state.cases[0].missMonths;
  assert.equal(run(seoul({ window: { from: '2027-04', to: '2028-04' } }), sale('2027-01-20')), -3);
  assert.equal(run(seoul({ window: { from: '2025-01', to: '2026-10' }, windowStatus: 'overdue' }), sale('2027-01-20')), 3);
  assert.equal(run(seoul({ window: null, windowStatus: 'far', stage: '조합설립' }), sale('2027-01-20')), -36);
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
  assert.deepEqual([part.checked, part.notCheckable.total, part.waiting], [0, 1, 1]);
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
  assert.deepEqual([part.checked, part.matched, part.waiting], [2, 1, 1]);
  assert.equal(state.cases[1].missMonths, 1);
});

test('window: a failed notice collection neither scores nor reopens anything', () => {
  const failed = { notices: { skipped: 'applyhome_timeout', errors: [] } };
  const { part, state } = weeks([
    ['2027-01-04', [seoul({ windowStatus: 'announced', notices: [sale('2026-05-01')] }), seoul({ id: 'seoul-2' })]],
    ['2027-01-11', [seoul(), seoul({ id: 'seoul-2', stage: '착공' }), seoul({ id: 'seoul-3' })], failed],
  ]);
  assert.deepEqual([part.waiting, part.checked, part.notes.length], [1, 0, 1]);
  assert.equal(state.open['seoul-2'].entries.length, 1);
});

test('window: old neighbour notices linked late are not scored, and missing fields are tolerated', () => {
  const { part, state } = weeks([
    ['2027-01-04', [seoul({ windowStatus: 'far', window: null, stage: '건축심의' }), { id: 'x' }, { id: 'y', windowStatus: 'estimated', notices: 'z' }]],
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

test('competition: a hand-copied rate must fit its own numbers; rounding and cutting off both pass', () => {
  const check = (rate, applicants, households) => checkCompetition(siteOf(), townsOf(press({ rate, applicants, households })))[0];
  assert.equal(check(3.14, 721, 229).matched, 1);
  assert.equal(check(63, 7290, 116).matched, 1);
  const wrong = check(55.5, 9871, 194);
  assert.deepEqual([wrong.checked, wrong.matched, wrong.items.length], [1, 0, 1]);
  assert.equal(check(20, null, null).notCheckable.total, 1);
});

test('competition: rates our own code divided are never counted as evidence', () => {
  const [maths] = checkCompetition(applyhome(5), townsOf(press({ rate: 2, applicants: 20, households: 10 })), new Set(['town-a|A-1|2026-10-23']));
  assert.deepEqual([maths.checked, maths.notCheckable.total], [0, 2]);
});

test('competition: press and 청약홈 are compared only for the same scope and notice', () => {
  const cross = (entry, rate = 5) => checkCompetition(applyhome(rate), townsOf(entry))[1];
  assert.deepEqual([cross(press({ rate: 5, scope: '1순위' })).matched, cross(press({ rate: 9, scope: '1 순위' })).items.length], [1, 1]);
  assert.equal(cross(press({ rate: 5, scope: '1·2순위' })).checked, 0);
  assert.equal(cross(press({ rate: 5, scope: null })).checked, 0);
  assert.equal(cross(press({ rate: 5, scope: '1순위' }, { noticeDate: '2025-01-01' })).checked, 0);
});

test('competition: empty input and a missing newtowns.yaml', () => {
  for (const towns of [null, townsOf(), townsOf(null, { block: 'A' })]) {
    assert.deepEqual(checkCompetition(siteOf([{ id: 'x', blocks: [null, {}] }]), towns).map((part) => part.checked), [0, 0]);
  }
});
