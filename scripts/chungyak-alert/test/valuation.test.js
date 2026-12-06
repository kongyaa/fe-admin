import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { GRADE, HOLD, HOLD_COUNT_NAMES, HOLD_LOW, gradeNotice, lowConfidenceCauses } from '../src/grade.js';
import { STATUS, alertPriceCheck, evaluateLotto, jibunState, keepPreviousLotto, sourceLine, subjectJibun } from '../src/lotto.js';
import { CONFIDENCE, buildSubject, estimateBestMargin, evidenceGateOf, groupComplexes, sameComplexRows, sameComplexWindows, upsideCheck } from '../src/market-estimate.js';
import { evaluationOrder, suspectEmptyKinds } from '../src/main.js';
import { collectApplyhome, createModelLookup } from '../src/sources/applyhome.js';
import { createWindowReader } from '../src/window-reader.js';

// 합성 값만 쓴다. 공고 이름과 주소는 공개 공고의 형식을 본뜬 것이고 금액은 지어낸 값이다.
const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const { market, lotto } = config;
const today = '2026-11-05';
const context = { market, lotto, today };
const ungated = { ...market, evidenceGate: { ...market.evidenceGate, enabled: false } };

// month는 'YYYYMM'. 그 달 15일 거래.
const dateOf = (month) => `${month.slice(0, 4)}-${month.slice(4)}-15`;
const ymOf = (row) => row.dealDate.slice(0, 7).replace('-', '');
const sale = (count, { month = '202610', unit = 2000, area = 84, ...extra } = {}) => Array.from({ length: count }, () => ({
  amount: Math.round(unit * area), area, umd: '역삼동', buildYear: 2024, dealDate: dateOf(month), ...extra,
}));
const ipju = (count, options = {}) => sale(count, { buildYear: null, presale: true, ipju: true, ownership: '입', ...options });
const bunyang = (count, options = {}) => sale(count, { buildYear: null, presale: true, ownership: '', ...options });

// 거래 목록 하나로 기본 창 조회(getTrades, getPresale)와 추가 조회(window reader)를 함께 흉내 낸다. 요청한 달의 행만 준다.
function world(rows, { presaleOk = true } = {}) {
  const asked = { trades: [], presale: [] };
  const getTrades = async (code, months) => { asked.trades.push(...months); return rows.filter((row) => !row.presale && months.includes(ymOf(row))); };
  const getPresale = async (code, months) => { asked.presale.push(...months); return presaleOk ? { rows: rows.filter((row) => row.presale && months.includes(ymOf(row))), ok: true } : { rows: [], ok: false }; };
  return { asked, getTrades, getPresale };
}

const evaluateIn = async (notice, rows, { models = [{ houseType: '084A', area: 84, price: 100000 }], settings = config, maxCalls = 300 } = {}) => {
  const base = world(rows);
  const wide = world(rows);
  const soft = [];
  const valuation = [];
  const windowReader = createWindowReader({ getTrades: wide.getTrades, getPresale: wide.getPresale, maxCalls, budgetMs: 60000, onSoft: (kind) => soft.push(kind) });
  const result = await evaluateLotto(notice, {
    config: settings,
    today,
    getModels: async () => models,
    getTrades: base.getTrades,
    getPresale: base.getPresale,
    windowReader,
    onSoft: (kind) => soft.push(kind),
    onValuation: (name) => valuation.push(name),
  });
  return { result, soft, valuation, wide: wide.asked, reader: windowReader.stats() };
};

const apt = (extra = {}) => ({
  key: '1-1', kind: 'apt', houseSecd: '01', region: '서울', name: '합성공고단지', address: '서울특별시 강남구 역삼동 1', flags: { priceCap: false, publicDistrict: false }, stages: [], ...extra,
});

// ---- 지번 ----

test('subjectJibun reads 본번-부번 before 번지, 일대, 일원, 외 N필지 and keeps the plain forms', () => {
  const cases = [
    ['서울특별시 송파구 신천동 20-4번지 일대(잠실진주주택재건축정비사업)', '신천동', null, '20-4'],
    ['서울특별시 송파구 신천동 20-4번지 일대', '신천동', null, '20-4'],
    ['서울특별시 강남구 역삼동 123번지', '역삼동', null, '123'],
    ['경기도 광명시 철산동 65-1 외 3필지', '철산동', null, '65-1'],
    ['경기도 광명시 철산동 65-1외 3필지', '철산동', null, '65-1'],
    ['경기도 오산시 내삼미동 100일원', '내삼미동', null, '100'],
    ['경기도 오산시 내삼미동 100 일원', '내삼미동', null, '100'],
    ['서울특별시 서초구 방배동 1018-1번지 외 1필지', '방배동', null, '1018-1'],
    ['경기도 남양주시 오남읍 양지리 12-3', '오남읍', '양지리', '12-3'],
    ['서울특별시 강남구 역삼동 1', '역삼동', null, '1'],
    // 전각·특수 대시도 같은 지번이다.
    ['서울특별시 송파구 신천동 20－4번지', '신천동', null, '20-4'],
    ['서울특별시 송파구 신천동 20–4', '신천동', null, '20-4'],
    // 산 지번, 블록, 도로명은 국토부 지번과 맞출 수 없어 읽지 않는다.
    ['경기도 하남시 교산동 산 12', '교산동', null, null],
    ['경기도 하남시 교산동 A-2BL', '교산동', null, null],
    ['경기도 화성시 동탄면 동탄대로 100', '동탄면', null, null],
    ['서울특별시 강남구 역삼동', '역삼동', null, null],
  ];
  for (const [address, umd, village, expected] of cases) assert.equal(subjectJibun(address, umd, village), expected, address);
  assert.equal(subjectJibun('서울특별시 강남구 1', null, null), null);
});

test('jibunState separates a missing place, a missing number and an unreadable number', () => {
  assert.equal(jibunState('서울특별시 송파구 신천동 20-4번지 일대', '신천동', null), 'ok');
  assert.equal(jibunState('서울특별시 강남구 어딘가', null, null), 'noPlace');
  assert.equal(jibunState('경기도 하남시 교산동 A-2BL', '교산동', null), 'missing');
  assert.equal(jibunState('경기도 화성시 동탄면 동탄대로 100', '동탄면', null), 'missing');
  assert.equal(jibunState('경기도 하남시 교산동 산 12', '교산동', null), 'unparsed');
  assert.equal(jibunState('경기도 하남시 교산동 산12', '교산동', null), 'unparsed');
});

// ---- 입주권 ----

test('입주권 rows are used for the same complex only, never as comparables', () => {
  const subject = buildSubject({ name: '합성공고단지', builder: '', umd: '역삼동', jibun: '1', market });
  const rows = [...ipju(5, { aptName: '옛단지', jibun: '1' }), ...ipju(5, { aptName: '남의입주권단지', jibun: '9' }), ...sale(5, { aptName: '비교단지', jibun: '7' })];
  // 같은 단지 행은 지번이 같은 입주권을 포함한다.
  assert.equal(sameComplexRows(rows, subject, 84, context).filter((row) => row.ipju).length, 5);
  // 비교 단지 묶음에는 입주권이 없다(남의 입주권 단지도 비교 단지가 되지 않는다).
  const groups = groupComplexes(rows, 84, context);
  assert.deepEqual(groups.map((group) => [group.aptName, group.samples]), [['비교단지', 5]]);
  // 입주권을 빼기 전(분양권으로 표시만 바꾼 행)이면 두 입주권 단지도 비교 단지가 된다.
  assert.equal(groupComplexes(rows.map(({ ipju: _, ...row }) => row), 84, context).length, 3);
});

test('a same-complex estimate from 입주권 says 입주권 포함 in the reason and counts them in the source line', async () => {
  const rows = [...ipju(5, { aptName: '옛단지', jibun: '1', unit: 2500 }), ...sale(5, { aptName: '비교단지', jibun: '7' })];
  const { result, valuation, reader } = await evaluateIn(apt(), rows);
  assert.equal(result.evidence.path, 'same');
  assert.equal(result.evidence.ipjuSamples, 5);
  assert.ok(result.reason.includes('같은 단지 거래 5건(분양권 0건, 입주권 포함 5건)'), result.reason);
  assert.ok(result.reason.includes('\n시세 출처: 같은 단지 입주권 5건(6개월 창)'), result.reason);
  // 기본 창에서 채웠으니 추가 조회가 없다.
  assert.deepEqual(valuation, []);
  assert.equal(reader.calls, 0);
});

// ---- 같은 단지 창 확대 ----

test('sameComplexWindows only accepts increasing windows longer than the base window', () => {
  assert.deepEqual(sameComplexWindows(market, lotto), [12, 24]);
  assert.deepEqual(sameComplexWindows({ sameComplex: { windowMonths: [24, 12] } }, lotto), []);
  assert.deepEqual(sameComplexWindows({ sameComplex: { windowMonths: [6, 12] } }, lotto), []);
  assert.deepEqual(sameComplexWindows({ sameComplex: {} }, lotto), []);
});

test('a short same complex widens to 12 then 24 months, lowering the confidence one level per step', async () => {
  // 기본 창(6개월)에 같은 단지 거래가 없고 7~12개월 전에 4건(12개월 창이면 중 → 한 단계 낮춰 하).
  const twelve = [...ipju(4, { aptName: '옛단지', jibun: '1', month: '202603', unit: 2500 }), ...sale(5, { aptName: '비교단지', jibun: '7' })];
  const at12 = await evaluateIn(apt(), twelve);
  assert.equal(at12.result.evidence.path, 'same');
  assert.equal(at12.result.evidence.windowMonths, 12);
  assert.equal(at12.result.evidence.windowStep, 1);
  assert.equal(at12.result.confidence, CONFIDENCE.LOW);
  assert.ok(at12.result.reason.includes('입주권 포함 4건, 12개월 창으로 넓혀 신뢰도 1단계 낮춤'), at12.result.reason);
  assert.ok(at12.result.reason.includes('시세 출처: 같은 단지 입주권 4건(12개월 창)'), at12.result.reason);
  assert.deepEqual(at12.valuation, ['same_window_read_12']);
  // 12개월 창은 기본 창 밖의 6개월만 부른다(매매·분양권 각 6건).
  assert.deepEqual([...new Set(at12.wide.trades)], ['202604', '202603', '202602', '202601', '202512', '202511']);
  assert.equal(at12.reader.calls, 12);

  // 상 표본(5건, 퍼짐 0)이 13~24개월 전에만 있으면 24개월 창으로 넓혀 두 단계(상 → 하) 낮춘다.
  const old = [...sale(5, { aptName: '합성공고단지', jibun: '1', month: '202501', unit: 2500 }), ...sale(5, { aptName: '비교단지', jibun: '7' })];
  const at24 = await evaluateIn(apt(), old);
  assert.equal(at24.result.evidence.windowMonths, 24);
  assert.equal(at24.result.evidence.windowStep, 2);
  assert.equal(at24.result.confidence, CONFIDENCE.LOW);
  assert.deepEqual(at24.valuation, ['same_window_read_12', 'same_window_read_24']);
  assert.equal(at24.reader.calls, 36);
  // 넓힌 창에서만 찾은 같은 단지 추정은 실효 신뢰도가 중 이상이거나, 12개월 창에서 보수 시세를 15% 더 깎아도 안전 마진이 1억 이상일 때
  // (스트레스 검사)만 근거 충분이다(불법행위 재공급 제외). 24개월 창은 스트레스 검사를 하지 않아(4차 보정) 분양가 10억이어도 로또가 아니다.
  assert.equal(at24.result.evidenceSufficient, false);
  assert.notEqual(at24.result.status, STATUS.LOTTO);
  const held24 = gradeNotice({ evaluation: at24.result, notice: apt(), config });
  assert.equal(held24.holdSub, HOLD_LOW.SAME_WINDOW);
  assert.ok(held24.gradeReason.includes('같은 단지 거래가 24개월 창에만 있음'), held24.gradeReason);
  assert.ok(!held24.gradeReason.includes('같은 단지 표본 부족'), held24.gradeReason);
  assert.equal(at12.result.evidenceSufficient, true);
  assert.equal(at12.result.status, STATUS.LOTTO);
  // 분양가 18억이면 마진(약 2.3억)은 양수지만 24개월 창의 하는 근거 약함이다. 로또가 아니고 등급은 보류(같은 단지 거래가 24개월 창에만 있음)다.
  const dear = [{ houseType: '084A', area: 84, price: 180000 }];
  const at24dear = await evaluateIn(apt(), old, { models: dear });
  assert.equal(at24dear.result.evidence.windowStep, 2);
  assert.ok(at24dear.result.margin > 0, String(at24dear.result.margin));
  assert.equal(at24dear.result.evidenceSufficient, false);
  assert.notEqual(at24dear.result.status, STATUS.LOTTO);
  const graded = gradeNotice({ evaluation: at24dear.result, notice: apt(), config });
  assert.equal(graded.grade, GRADE.HOLD);
  assert.equal(graded.holdSub, HOLD_LOW.SAME_WINDOW);
  assert.ok(graded.gradeReason.includes('같은 단지 거래가 24개월 창에만 있음'), graded.gradeReason);
  assert.ok(graded.gradeReason.includes('같은 단지 매매 5건, 24개월'), graded.gradeReason);
  // 12개월 창의 하도 스트레스 검사를 넘지 못하면 근거 약함이고 사유는 12개월 창이다(APT).
  const dear12 = (await evaluateIn(apt(), twelve, { models: dear })).result;
  assert.equal(dear12.evidenceSufficient, false);
  assert.ok(gradeNotice({ evaluation: dear12, notice: apt(), config }).gradeReason.includes('같은 단지 거래가 12개월 창에만 있음'));
  // 불법행위 재공급은 24개월 창까지 넓힌 같은 단지 추정(2건 이상)도 근거 충분이고 로또가 된다.
  const resupplyNotice = apt({ key: '2-1', kind: 'remainder', houseSecd: '06', name: '합성공고단지 재공급' });
  const resupplied = await evaluateIn(resupplyNotice, [...sale(2, { aptName: '합성공고단지', jibun: '1', month: '202501', unit: 2500 }), ...sale(5, { aptName: '비교단지', jibun: '7' })]);
  assert.equal(resupplied.result.evidence.path, 'same');
  assert.equal(resupplied.result.evidence.windowStep, 2);
  assert.equal(resupplied.result.evidenceSufficient, true);
  assert.equal(resupplied.result.status, STATUS.LOTTO);
  assert.equal(gradeNotice({ evaluation: resupplied.result, notice: resupplyNotice, config }).grade, GRADE.LOTTO);
  // 무순위(04)는 넓힌 창의 하가 스트레스 검사를 넘을 때만 근거 충분이다. 분양가 18억이면 넘지 못해 로또가 아니다.
  const remainderNotice = { ...resupplyNotice, houseSecd: '04', name: '합성공고단지 무순위' };
  const stale3 = [...sale(3, { aptName: '합성공고단지', jibun: '1', month: '202501', unit: 2500 }), ...sale(5, { aptName: '비교단지', jibun: '7' })];
  const plain = await evaluateIn(remainderNotice, stale3, { models: dear });
  if (plain.result.evidence?.path === 'same') assert.equal(plain.result.evidenceSufficient, false);
  assert.notEqual(plain.result.status, STATUS.LOTTO);
  // 분양가 10억이어도 24개월 창이라 스트레스 검사를 하지 않아 로또가 아니다(4차 보정, 예전에는 오래된 3건이 로또를 만들었다).
  const stale = (await evaluateIn(remainderNotice, stale3)).result;
  if (stale.evidence?.path === 'same') {
    assert.equal(stale.evidence.windowStep, 2);
    assert.equal(stale.evidenceSufficient, false);
  }
  assert.notEqual(stale.status, STATUS.LOTTO);
  // 표본이 3건 미만이면 근거 부족이고 등급은 보류(같은 단지 표본 부족)다.
  const thin = [...sale(2, { aptName: '합성공고단지', jibun: '1', month: '202501', unit: 2500 }), ...sale(1, { aptName: '비교단지', jibun: '7' })];
  const few = await evaluateIn(apt(), thin);
  if (few.result.evidence?.path === 'same') {
    assert.equal(few.result.evidenceSufficient, false);
    const held = gradeNotice({ evaluation: few.result, notice: apt(), config });
    assert.equal(held.grade, GRADE.HOLD);
    assert.equal(held.holdSub, HOLD_LOW.SAME_SAMPLES);
  }
});

test('a stale same-complex hit from a widened window does not override a firmer comparables estimate', async () => {
  // 같은 단지 거래는 20개월 전 3건(㎡당 1100, 24개월 창이라 하)뿐이고, 같은 동 최근 비교 단지 3곳 15건은 ㎡당 2000이다.
  const stale = sale(3, { aptName: '합성공고단지', jibun: '1', month: '202503', unit: 1100 });
  const recent = [...sale(5, { aptName: '비교단지가', jibun: '7' }), ...sale(5, { aptName: '비교단지나', jibun: '8' }), ...sale(5, { aptName: '비교단지다', jibun: '9' })];
  const { result } = await evaluateIn(apt(), [...stale, ...recent]);
  // 예전에는 넓힌 창의 같은 단지 추정이 그대로 이겨 아님(마진 음수)이었다. 이제 신뢰도가 높은 비교 단지 추정을 쓴다.
  assert.equal(result.evidence.path, 'comparables');
  assert.notEqual(result.confidence, CONFIDENCE.LOW);
  assert.ok(result.margin > 60000, String(result.margin));
  assert.equal(result.status, STATUS.LOTTO);
  assert.deepEqual(result.evidence.contest, { winner: 'comparables', same: CONFIDENCE.LOW, comparables: result.confidence, windowMonths: 24, windowStep: 2 });
  assert.ok(result.reason.includes(`시세 출처: 대체(비교 단지) 법정동 3곳 15건`), result.reason);
  assert.ok(result.reason.includes('; 같은 단지 24개월 창 추정(신뢰도 하)보다 신뢰도가 높아 대체 사용'), result.reason);
  assert.ok(!result.reason.includes('24개월 창으로 넓혀'), result.reason);

  // 신뢰도가 같으면(비교 단지가 다른 동뿐이라 게이트로 하) 같은 단지 추정을 쓴다.
  const outside = [...sale(5, { aptName: '도곡단지', umd: '도곡동', jibun: '7' }), ...sale(5, { aptName: '개포단지', umd: '개포동', jibun: '8' })];
  const tie = await evaluateIn(apt(), [...stale, ...outside]);
  assert.equal(tie.result.evidence.path, 'same');
  assert.equal(tie.result.evidence.windowMonths, 24);
  assert.equal(tie.result.evidence.contest.winner, 'same');
  assert.equal(tie.result.status, STATUS.NOT);
  assert.ok(tie.result.reason.includes('(24개월 창); 대체(비교 단지) 신뢰도 하가 높지 않아 같은 단지 사용'), tie.result.reason);

  // 기본 창의 같은 단지 추정은 예전처럼 겨루지 않고 이긴다.
  const fresh = await evaluateIn(apt(), [...sale(3, { aptName: '합성공고단지', jibun: '1', unit: 1100 }), ...recent]);
  assert.equal(fresh.result.evidence.path, 'same');
  assert.equal(fresh.result.evidence.windowStep, 0);
  assert.equal(fresh.result.evidence.contest, null);
});

test('the window reader stops at the call cap and after the first failure, and reports it once', async () => {
  const calls = [];
  const getTrades = async (code, months) => { calls.push(['t', code, ...months]); return []; };
  let presaleOk = true;
  const getPresale = async (code, months) => { calls.push(['p', code, ...months]); return { rows: [], ok: presaleOk }; };
  const soft = [];
  const reader = createWindowReader({ getTrades, getPresale, maxCalls: 5, budgetMs: 1000, now: () => 0, onSoft: (kind) => soft.push(kind) });
  // 2달 × 매매·분양권 = 4건
  assert.deepEqual(await reader.read(['11680'], ['202604', '202603']), []);
  assert.equal(reader.stats().calls, 4);
  // 이미 부른 달은 다시 세지 않는다.
  assert.deepEqual(await reader.read(['11680'], ['202604']), []);
  assert.equal(reader.stats().calls, 4);
  // 상한(5건)을 넘을 조회는 아예 부르지 않는다.
  const before = calls.length;
  assert.equal(await reader.read(['11680'], ['202602']), null);
  assert.equal(calls.length, before);
  assert.deepEqual(soft, ['same_window_capped']);
  // 멈춘 뒤에는 상한 안이라도 부르지 않는다.
  assert.equal(await reader.read(['11710'], ['202604'], { trades: false }), null);
  assert.equal(reader.stats().stopped, 'same_window_capped');

  // 분양권 조회 실패(ok false)도 멈춘다. 매매 조회 예외도 같다.
  const failing = [];
  presaleOk = false;
  const second = createWindowReader({ getTrades, getPresale, maxCalls: 100, budgetMs: 1000, now: () => 0, onSoft: (kind) => failing.push(kind) });
  assert.equal(await second.read(['11680'], ['202604']), null);
  assert.equal(await second.read(['11680'], ['202603']), null);
  assert.deepEqual(failing, ['same_window_failed']);
  const thrown = [];
  const third = createWindowReader({ getTrades: async () => { throw new Error('down'); }, getPresale, maxCalls: 100, budgetMs: 1000, now: () => 0, onSoft: (kind) => thrown.push(kind) });
  assert.equal(await third.read(['11680'], ['202604']), null);
  assert.deepEqual(thrown, ['same_window_failed']);

  // 시간 예산(첫 추가 조회부터)을 넘으면 멈춘다.
  let clock = 0;
  const timed = [];
  presaleOk = true;
  const fourth = createWindowReader({ getTrades, getPresale, maxCalls: 100, budgetMs: 1000, now: () => clock, onSoft: (kind) => timed.push(kind) });
  assert.deepEqual(await fourth.read(['11680'], ['202604']), []);
  clock = 1000;
  assert.equal(await fourth.read(['11680'], ['202603']), null);
  assert.deepEqual(timed, ['same_window_budget']);
  // 시간이 지난 뒤에도 이미 읽은 달은 돌려준다.
  assert.deepEqual(await fourth.read(['11680'], ['202604']), []);
});

test('after a stop the window reader still serves codes and months it already read, without new calls', async () => {
  const calls = [];
  const row = (kind, code, ym) => ({ kind, code, ym });
  const getTrades = async (code, months) => { calls.push(`t|${code}|${months.join(',')}`); return months.map((ym) => row('t', code, ym)); };
  const getPresale = async (code, months) => { calls.push(`p|${code}|${months.join(',')}`); return { rows: months.map((ym) => row('p', code, ym)), ok: true }; };
  const soft = [];
  const reader = createWindowReader({ getTrades, getPresale, maxCalls: 4, budgetMs: 1000, now: () => 0, onSoft: (kind) => soft.push(kind) });
  const first = await reader.read(['11680'], ['202604', '202603']);
  // 달마다 부르고, 코드마다 매매를 먼저, 분양권을 뒤에 합친다.
  assert.deepEqual(calls, ['t|11680|202604', 't|11680|202603', 'p|11680|202604', 'p|11680|202603']);
  assert.deepEqual(first, [row('t', '11680', '202604'), row('t', '11680', '202603'), row('p', '11680', '202604'), row('p', '11680', '202603')]);
  // 다른 시군구가 상한을 넘겨 멈춘다.
  assert.equal(await reader.read(['11710'], ['202604']), null);
  assert.equal(reader.stats().stopped, 'same_window_capped');
  // 같은 시군구의 두 번째 공고는 이미 읽은 달을 호출 없이 받는다. 분양권만 읽는 시세 상향 검사도 같다.
  assert.deepEqual(await reader.read(['11680'], ['202604', '202603']), first);
  assert.deepEqual(await reader.read(['11680'], ['202603'], { trades: false }), [row('p', '11680', '202603')]);
  assert.equal(calls.length, 4);
  assert.equal(reader.stats().calls, 4);
  // 읽지 않은 달이 하나라도 섞이면 일부만 읽은 창을 쓰지 않는다.
  assert.equal(await reader.read(['11680'], ['202604', '202602']), null);
  assert.equal(calls.length, 4);
  assert.deepEqual(soft, ['same_window_capped']);
});

test('a capped window keeps the base-window result, says nothing about widening and is marked incomplete', async () => {
  const rows = [...ipju(4, { aptName: '옛단지', jibun: '1', month: '202603', unit: 2500 }), ...sale(5, { aptName: '비교단지', jibun: '7' }), ...sale(5, { aptName: '비교단지2', jibun: '8' })];
  const capped = await evaluateIn(apt(), rows, { maxCalls: 4 });
  assert.equal(capped.result.evidence.path, 'comparables');
  assert.deepEqual(capped.soft, ['same_window_capped']);
  assert.deepEqual(capped.valuation, []);
  assert.ok(!capped.result.reason.includes('개월 창으로 넓혀'), capped.result.reason);
  // 비교 단지 결과는 그대로 쓰되(로또) 이번 실행에서 다 보지 못한 것으로 표시한다.
  assert.equal(capped.result.status, STATUS.LOTTO);
  assert.equal(capped.result.windowIncomplete, true);
  // 조회 실패(lookupFailed)와는 따로 표시한다. decideTrigger의 조회 실패 갈래(반복 공급보다 먼저 확인 필요)를 타지 않게 하려는 것이다.
  assert.equal(capped.result.lookupFailed, undefined);
  assert.ok(capped.result.reason.includes('\n같은 단지 넓힌 창: 이번 실행의 조회 한도·장애로 못 읽어 기본 창으로 판정(다음 실행에서 다시 봄)'), capped.result.reason);
  // 넓힐 필요가 없었던 공고는 표시가 없다.
  const plain = await evaluateIn(apt(), [...sale(5, { aptName: '합성공고단지', jibun: '1' }), ...rows], { maxCalls: 4 });
  assert.equal(plain.result.windowIncomplete, undefined);
  assert.equal(plain.result.lookupFailed, undefined);
});

test('a capped window keeps a stored 로또 or weak alert over 확인 필요 only, never over a base-window 아님', async () => {
  // 같은 단지 거래는 20개월 전에만 있어 넓혀야 한다.
  const oldSame = sale(3, { aptName: '합성공고단지', jibun: '1', month: '202503', unit: 2500 });
  // 기본 창의 비교 단지 추정은 마진이 음수(아님)다. 시세로 정한 근거라 한도에 걸린 실행이어도 저장된 로또·근거 약함 알림을 유지하지 않는다.
  // 한도가 실행마다 걸리면 유지에 끝이 없어서다.
  const notRows = [...oldSame, ...sale(5, { aptName: '비교단지가', jibun: '7', unit: 1000 }), ...sale(5, { aptName: '비교단지나', jibun: '8', unit: 1000 })];
  const capped = await evaluateIn(apt(), notRows, { maxCalls: 4 });
  assert.equal(capped.result.status, STATUS.NOT);
  assert.equal(capped.result.windowIncomplete, true);
  assert.equal(keepPreviousLotto(capped.result, STATUS.LOTTO).status, STATUS.NOT);
  assert.equal(keepPreviousLotto(capped.result, STATUS.UNDETERMINED, { previousWeakAlert: true }).status, STATUS.NOT);
  assert.equal(keepPreviousLotto(capped.result, STATUS.NOT).status, STATUS.NOT);

  // 기본 창의 비교 단지가 한 곳뿐이라(신뢰도 하) 확인 필요면 예전 조회 실패처럼 저장된 로또·근거 약함 알림을 유지한다.
  const checkRows = [...oldSame, ...sale(5, { aptName: '비교단지가', jibun: '7', unit: 2000 })];
  const check = await evaluateIn(apt(), checkRows, { maxCalls: 4 });
  assert.equal(check.result.status, STATUS.CHECK);
  assert.equal(check.result.windowIncomplete, true);
  const keptLotto = keepPreviousLotto(check.result, STATUS.LOTTO, { stored: { margin: 30000, marginRate: 0.3 } });
  assert.equal(keptLotto.status, STATUS.LOTTO);
  assert.equal(keptLotto.keptPrevious, true);
  // 이번 실행의 시세 값은 지우고, 알림 문구는 저장된 마진을 적는다(이번 실행의 마진은 적지 않는다).
  assert.equal(keptLotto.margin, null);
  assert.equal(keptLotto.marginRate, null);
  assert.equal(keptLotto.shortReason, '저장된 안전 마진 3.0억, 마진율 30%(분양가 대비); 이전 판별 유지 (이번 실행: 같은 단지 넓힌 창 못 읽음)');
  const weak = keepPreviousLotto(check.result, STATUS.UNDETERMINED, { previousWeakAlert: true });
  assert.equal(weak.status, STATUS.CHECK);
  assert.equal(weak.weakEvidenceAlert, true);
  assert.equal(weak.shortReason, '이전 판별 유지(근거 약함·큰 마진 알림 대상) (이번 실행: 같은 단지 넓힌 창 못 읽음)');
  // 저장된 로또가 없으면 결과가 그대로다.
  assert.equal(keepPreviousLotto(check.result, STATUS.NOT), check.result);

  // 창을 다 읽은 실행의 아님도 예전처럼 유지하지 않는다.
  const full = await evaluateIn(apt(), notRows);
  assert.equal(full.result.windowIncomplete, undefined);
  assert.equal(full.result.status, STATUS.NOT);
  assert.equal(keepPreviousLotto(full.result, STATUS.LOTTO).status, STATUS.NOT);
});

test('a capped window does not turn a 3rd-round 무순위 without an estimate into 확인 필요: it stays 아님', async () => {
  // 같은 단지 거래가 20개월 전에만 있고 비교 단지가 없어 추정이 없다. 넓힌 창은 한도로 못 읽는다.
  const rows = sale(3, { aptName: '합성공고단지', jibun: '1', month: '202503', unit: 2500 });
  const remainder = (name) => apt({ key: '2-2', kind: 'remainder', houseSecd: '04', name });
  const third = await evaluateIn(remainder('합성공고단지 무순위(3차)'), rows, { maxCalls: 4 });
  assert.equal(third.result.windowIncomplete, true);
  assert.equal(third.result.lookupFailed, undefined);
  assert.equal(third.result.status, STATUS.NOT);
  assert.equal(third.result.repeatedRound, 3);
  assert.ok(third.result.reason.includes('같은 단지 넓힌 창 못 읽음'), third.result.reason);
  // 아님이라 저장된 로또도 유지하지 않는다.
  assert.equal(keepPreviousLotto(third.result, STATUS.LOTTO).status, STATUS.NOT);
  // 2차는 예전처럼 확인 필요이고, 넓힌 창을 못 읽었으니 저장된 로또는 유지한다.
  const second = await evaluateIn(remainder('합성공고단지 무순위(2차)'), rows, { maxCalls: 4 });
  assert.equal(second.result.status, STATUS.CHECK);
  assert.equal(keepPreviousLotto(second.result, STATUS.LOTTO).status, STATUS.LOTTO);
});

test('evaluationOrder gives alert candidates with the soonest upcoming stage the window budget first, then keeps facts-first, then key order', () => {
  const n = (key, starts, extra = {}) => ({ key, region: '서울', kind: 'apt', stages: starts.map((start) => ({ name: '1순위', start, end: start })), ...extra });
  const notices = [
    n('9-1', ['2026-11-20']),
    n('8-1', ['2026-11-01', '2026-11-07']),
    n('7-1', ['2026-11-05']),
    n('6-1', ['2026-11-01']),
    n('5-1', ['2026-11-07'], { region: '부산' }),
    n('4-1', ['2026-11-07'], { kind: 'arbitrary' }),
    n('3-1', []),
    n('2-1', ['2026-11-07']),
  ];
  const candidate = (notice) => notice.region === '서울' && notice.kind === 'apt';
  const facts = new Set(['3-1', '5-1']);
  const order = evaluationOrder(notices, today, candidate, (notice) => facts.has(notice.key)).map((notice) => notice.key);
  // 1) 알림 후보의 다가오는 시작일 순(오늘 7-1, 11-07의 2-1·8-1은 키 순, 11-20의 9-1)
  // 2) 나머지(지난 단계뿐인 6-1, 날짜 없는 3-1, 부산 5-1, 임의공급 4-1)는 분양가 없는 공고 먼저, 그다음 키 순
  assert.deepEqual(order, ['7-1', '2-1', '8-1', '9-1', '4-1', '6-1', '3-1', '5-1']);
  // 입력 순서와 무관하다.
  assert.deepEqual(evaluationOrder([...notices].reverse(), today, candidate, (notice) => facts.has(notice.key)).map((notice) => notice.key), order);
  // 실제 후보 판정: 알림 지역의 APT와 조건형만, 제외 유형(토지임대부·지분적립형)은 빠진다.
  // 2026-12부터 임의공급(includeArbitrary)과 나눔형·신혼희망타운도 판정한다.
  assert.equal(alertPriceCheck(apt(), config), true);
  assert.equal(alertPriceCheck(apt({ region: '부산' }), config), false);
  assert.equal(alertPriceCheck(apt({ kind: 'arbitrary', houseSecd: '' }), config), true);
  assert.equal(alertPriceCheck(apt({ kind: 'arbitrary', houseSecd: '' }), { ...config, lotto: { ...config.lotto, includeArbitrary: false } }), false);
  assert.equal(alertPriceCheck(apt({ name: '합성 나눔형 단지' }), config), true);
  assert.equal(alertPriceCheck(apt({ name: '합성 토지임대부 단지' }), config), false);
  assert.equal(alertPriceCheck(apt({ kind: 'remainder', houseSecd: '04' }), config), true);
});

test('a failed presale lookup in the base window does not widen or check the upside', async () => {
  const rows = [...ipju(4, { aptName: '옛단지', jibun: '1', month: '202603', unit: 2500 }), ...sale(5, { aptName: '비교단지', jibun: '7' })];
  const wide = world(rows);
  const windowReader = createWindowReader({ getTrades: wide.getTrades, getPresale: wide.getPresale, maxCalls: 300, budgetMs: 60000 });
  const result = await evaluateLotto(apt(), {
    config, today, getModels: async () => [{ houseType: '084A', area: 84, price: 100000 }], getTrades: world(rows).getTrades, getPresale: async () => { throw new Error('presale down'); }, windowReader,
  });
  assert.equal(result.evidence.path, 'comparables');
  assert.equal(windowReader.stats().calls, 0);
  assert.equal(result.upside, undefined);
});

// ---- 근거 약함 게이트 ----

test('the evidence gate caps comparables to 하 for locality, 시군구 scope or age, and is off when disabled', () => {
  const subject = buildSubject({ name: '합성공고단지', builder: '', umd: '역삼동', jibun: null, market });
  const complex = (umd) => ({ umd });
  const gate = market.evidenceGate;
  const of = (used, scoped = { scope: '법정동', maxAge: 15 }, setting = gate, who = subject) => evidenceGateOf({ scoped, used, subject: who }, setting);
  // 공고 동 소속 1/3 이상, 법정동, 15년 이내: 통과
  assert.deepEqual(of([complex('역삼동'), complex('도곡동'), complex('개포동')]).reasons, []);
  assert.equal(of([complex('역삼동'), complex('도곡동'), complex('개포동')]).local, 1);
  // 1/4은 1/3 미만
  assert.deepEqual(of([complex('역삼동'), complex('도곡동'), complex('개포동'), complex('대치동')]).reasons, ['localShare']);
  assert.deepEqual(of([complex('역삼동')], { scope: '시군구', maxAge: 15 }).reasons, ['scope']);
  assert.deepEqual(of([complex('역삼동')], { scope: '법정동', maxAge: 25 }).reasons, ['age']);
  assert.deepEqual(of([complex('역삼동')], { scope: '법정동', maxAge: null }).reasons, ['age']);
  assert.deepEqual(of([complex('도곡동')], { scope: '시군구', maxAge: null }).reasons, ['localShare', 'scope', 'age']);
  // 공고 법정동을 모르면 noLocality
  const nowhere = buildSubject({ name: '합성공고단지', builder: '', umd: null, jibun: null, market });
  assert.deepEqual(of([complex('역삼동')], undefined, gate, nowhere).reasons, ['noLocality']);
  // 끄면 이유가 없다.
  assert.deepEqual(of([complex('도곡동')], { scope: '시군구', maxAge: null }, { ...gate, enabled: false }).reasons, []);
  assert.deepEqual(of([complex('도곡동')], { scope: '시군구', maxAge: null }, null).reasons, []);
});

test('the gate changes only comparables estimates, and the source line names its reasons', () => {
  const subject = buildSubject({ name: '합성공고단지', builder: '', umd: '역삼동', jibun: '1', market });
  // 역삼동에 단지가 없어 시군구(도곡동·개포동)로 넓힌 비교 단지 추정. 게이트를 끄면 중이다.
  const outside = [...sale(5, { aptName: '도곡단지', umd: '도곡동', jibun: '7' }), ...sale(5, { aptName: '개포단지', umd: '개포동', jibun: '8' })];
  const run = (rows, settings) => estimateBestMargin({ models: [{ houseType: '084A', area: 84, price: 100000 }], rows, subject, lotto, market: settings, today });
  assert.equal(run(outside, ungated).confidence, CONFIDENCE.MID);
  const gated = run(outside, market);
  assert.equal(gated.confidence, CONFIDENCE.LOW);
  assert.deepEqual(gated.basis.gate, ['localShare', 'scope']);
  // 게이트로 묶인 하는 조회 실패 때문이 아니라 중 기준으로 되돌리지 않는다.
  assert.ok(!gated.confidenceBeforeLookupFailure);
  assert.equal(sourceLine(gated, market), '시세 출처: 대체(비교 단지) 시군구 2곳 10건(15년 이내, 평균 2년), 공고 동 소속 0/2; 근거 약함(공고 동 소속 비교 단지 1/3 미만, 시군구 범위)');
  // 같은 단지 경로는 게이트를 보지 않는다.
  const same = run([...sale(5, { aptName: '합성공고단지', jibun: '1' }), ...outside], market);
  assert.equal(same.basis.kind, 'same');
  assert.notEqual(same.confidence, CONFIDENCE.LOW);
});

// ---- 시세 상향 가능성 ----

test('upsideCheck flags a comparables estimate far below same-시군구 분양권·입주권 prices', () => {
  const best = { basis: { kind: 'comparables' }, area: 84, estimate: 2000 * 84 };
  const rows = (unit, count = 3) => bunyang(count, { unit, aptName: '신축', jibun: '5' });
  assert.deepEqual(upsideCheck({ rows: rows(2600), best, lotto, market }), { flagged: true, ratio: 1.3, samples: 3, unit: 2600 });
  assert.equal(upsideCheck({ rows: rows(2580), best, lotto, market }).flagged, false);
  // 표본 3건 미만이면 보지 않는다.
  assert.deepEqual(upsideCheck({ rows: rows(4000, 2), best, lotto, market }), { flagged: false, ratio: null, samples: 2, unit: null });
  // 매매와 면적이 먼 거래는 세지 않는다.
  assert.equal(upsideCheck({ rows: [...sale(5, { unit: 4000 }), ...bunyang(5, { unit: 4000, area: 59 })], best, lotto, market }).samples, 0);
  // 입주권도 센다.
  assert.equal(upsideCheck({ rows: ipju(3, { unit: 3000 }), best, lotto, market }).flagged, true);
  // 같은 단지 경로와 꺼진 설정은 보지 않는다.
  assert.equal(upsideCheck({ rows: rows(4000), best: { ...best, basis: { kind: 'same' } }, lotto, market }), null);
  assert.equal(upsideCheck({ rows: rows(4000), best, lotto, market: { ...market, upsideCheck: { ...market.upsideCheck, enabled: false } } }), null);
});

test('an upside flag is a 시세차익형 signal for an APT within -10%, and leaves 로또 alone', async () => {
  // 비교 단지는 법정동 안 2곳(중). 분양가가 시세보다 높아 마진이 음수(패스)다. 같은 시군구 분양권은 ㎡당 1.5배다.
  const rows = [
    ...sale(5, { aptName: '구축가', jibun: '7', unit: 1000 }), ...sale(5, { aptName: '구축나', jibun: '8', unit: 1000 }),
    ...bunyang(3, { aptName: '신축분양권', umd: '도곡동', jibun: '5', unit: 1500, month: '202601' }),
  ];
  const { result, valuation, reader } = await evaluateIn(apt(), rows);
  assert.equal(result.evidence.path, 'comparables');
  assert.equal(result.confidence, CONFIDENCE.MID);
  assert.ok(result.margin < 0);
  assert.equal(result.upside.samples, 3);
  // 추정은 최근 거래 가중이라 ㎡당 1000을 조금 넘는다. 비율은 1.3배 이상이다.
  assert.ok(result.upside.ratio > 1.4 && result.upside.ratio < 1.6, String(result.upside.ratio));
  const times = result.upside.ratio.toFixed(2);
  assert.equal(result.upside.months, 12);
  assert.ok(result.reason.includes(`\n시세 상향 가능성: 같은 시군구 12개월 분양권·입주권 3건(84㎡ 안팎)의 ㎡당 중위가가 추정의 ${times}배, 직접 확인`), result.reason);
  // 같은 단지 창(12개월, 매매·분양권 12건)을 이미 읽어 시세 상향 검사는 더 부르지 않는다.
  assert.deepEqual(valuation, ['same_window_read_12', 'same_window_read_24']);
  assert.equal(reader.calls, 36);
  // 마진율이 -10% 아래면 신호가 있어도 시세차익형이 아니라 보류(비싼데 신호만 있음)다.
  const graded = gradeNotice({ evaluation: result, notice: apt(), config });
  assert.ok(result.marginRate < -0.1, String(result.marginRate));
  assert.equal(graded.grade, GRADE.HOLD);
  assert.equal(graded.holdCode, HOLD.EXPENSIVE_SIGNAL);
  assert.ok(graded.gradeReason.includes(`신호: 같은 구 분양권·입주권 시세가 추정의 ${times}배`), graded.gradeReason);
  // -10% 이상이면 시세차익형이다.
  assert.equal(gradeNotice({ evaluation: { ...result, margin: -3000, marginRate: -0.03 }, notice: apt(), config }).grade, GRADE.UPSIDE);
  // 같은 평가에서 상향 표시가 없으면 패스다.
  assert.equal(gradeNotice({ evaluation: { ...result, upside: undefined }, notice: apt(), config }).grade, GRADE.PASS);
  // 로또는 그대로다. 신호가 없고 -5% 이상이면 실거주형이다.
  assert.equal(gradeNotice({ evaluation: { ...result, status: STATUS.LOTTO }, notice: apt(), config }).grade, GRADE.LOTTO);
  assert.equal(gradeNotice({ evaluation: { ...result, upside: undefined, margin: 2000, marginRate: 0.02 }, notice: apt(), config }).grade, GRADE.REAL_HOME);
});

test('upside reads only the 분양권 months it still needs when the same complex was not widened', async () => {
  // 같은 단지 표본이 기본 창에 있어 넓히지 않는 주택형이 없고, 비교 단지 경로도 아니면 보지 않는다. 여기서는 창 설정을 꺼 비교 단지만 남긴다.
  const settings = { ...config, market: { ...market, sameComplex: { ...market.sameComplex, windowMonths: [] } } };
  const rows = [...sale(5, { aptName: '구축가', jibun: '7', unit: 1000 }), ...sale(5, { aptName: '구축나', jibun: '8', unit: 1000 }), ...bunyang(3, { aptName: '신축분양권', umd: '도곡동', jibun: '5', unit: 1500, month: '202601' })];
  const { result, wide, reader } = await evaluateIn(apt(), rows, { settings });
  assert.equal(result.upside.samples, 3);
  assert.deepEqual(wide.trades, []);
  assert.deepEqual(wide.presale, ['202604', '202603', '202602', '202601', '202512', '202511']);
  assert.equal(reader.calls, 6);
});

// ---- 판정 보류 사유 ----

test('hold reasons carry a code, the 신뢰도 하 sub-reason and a counter name', () => {
  const notice = apt();
  const grade = (evaluation, extra = {}) => gradeNotice({ evaluation, notice: { ...notice, ...extra }, config });
  assert.equal(grade({ status: STATUS.OUT_OF_SCOPE }).holdCode, HOLD.OUT_OF_SCOPE);
  assert.equal(grade({ status: STATUS.UNDETERMINED }).holdCode, HOLD.UNDETERMINED);
  assert.equal(grade({ status: STATUS.NOT, margin: null }).holdCode, HOLD.NO_ESTIMATE);
  assert.equal(grade({ status: STATUS.NOT, margin: 1 }, { name: '합성 토지임대부 단지' }).holdCode, HOLD.RESTRICTED);
  const low = (evidence) => grade({ status: STATUS.NOT, margin: -1000, marginRate: -0.1, confidence: '하', evidenceSufficient: false, evidence });
  // 근거 요약이 없는 예전 값은 세부 없이 근거 약함이다.
  assert.deepEqual([low(undefined).holdCode, low(undefined).holdSub, low(undefined).gradeReason], [HOLD.LOW_CONFIDENCE, null, '시세 근거 약함; 안전 마진 -0.1억, 마진율 -10%; 그룹 그 외']);
  assert.equal(low({ path: 'same', windowMonths: 24 }).holdSub, HOLD_LOW.SAME_SAMPLES);
  const mismatch = low({ path: 'comparables', gate: ['localShare', 'scope'], local: 0, total: 3 });
  assert.equal(mismatch.holdSub, HOLD_LOW.LOCAL_MISMATCH);
  assert.ok(mismatch.gradeReason.startsWith('시세 근거 약함(비교 단지 동네 불일치, 시군구 범위); '), mismatch.gradeReason);
  assert.equal(low({ path: 'comparables', gate: ['scope'] }).holdSub, HOLD_LOW.SIGUNGU_SCOPE);
  assert.equal(low({ path: 'comparables', gate: ['age'] }).holdSub, HOLD_LOW.AGE);
  assert.equal(low({ path: 'comparables', gate: ['noLocality'] }).holdSub, HOLD_LOW.JIBUN);
  assert.equal(low({ path: 'comparables', gate: [], jibun: 'unparsed' }).holdSub, HOLD_LOW.JIBUN);
  assert.equal(low({ path: 'comparables', gate: [] }).holdSub, HOLD_LOW.OTHER);
  assert.deepEqual(lowConfidenceCauses({ path: 'comparables', gate: ['localShare', 'scope', 'age'] }), [HOLD_LOW.LOCAL_MISMATCH, HOLD_LOW.SIGUNGU_SCOPE, HOLD_LOW.AGE]);
  // 보류가 아닌 등급에는 사유 코드가 없다.
  assert.equal(grade({ status: STATUS.NOT, margin: -50000, marginRate: -0.5, confidence: '중' }).holdCode, undefined);
  // 모든 코드와 세부에 건수 이름이 있다.
  for (const code of Object.values(HOLD)) assert.ok(HOLD_COUNT_NAMES.includes(`grade_hold_${code}`), code);
  for (const sub of Object.values(HOLD_LOW)) assert.ok(HOLD_COUNT_NAMES.includes(`grade_hold_low_${sub}`), sub);
});

// ---- 잠실 회귀(합성 값) ----

test('regression (잠실 재건축, synthetic): 입주권 of the same 지번 value the notice instead of 시군구 comparables', async () => {
  // 공고 주소는 `20-4번지 일대(…정비사업)`라 예전에는 지번을 읽지 못했고, 같은 단지 거래는 입주권뿐이라 모두 버려졌다.
  // 그래서 시군구의 다른 동 신축 매매로 쟀다(신뢰도 하). 이제 지번 20-4의 입주권으로 같은 단지 시세를 낸다.
  const notice = apt({ name: '합성 잠실 재건축 단지', address: '서울특별시 송파구 신천동 20-4번지 일대(잠실진주주택재건축정비사업)' });
  const models = [{ houseType: '084A', area: 84.96, price: 150000 }, { houseType: '059A', area: 59.47, price: 110000 }];
  const here = { umd: '신천동', jibun: '20-4', aptName: '합성진주' };
  const rows = [
    // 84㎡: 기본 창(6개월)에 입주권 5건
    ...ipju(5, { ...here, area: 84.96, unit: 3000, month: '202609' }),
    // 59㎡: 기본 창에 없고 13~24개월 전에 4건(24개월 창)
    ...ipju(4, { ...here, area: 59.47, unit: 2900, month: '202501' }),
    // 다른 동 신축 매매(시군구 비교 단지 후보). ㎡당 단가가 낮다.
    ...sale(5, { aptName: '합성잠실가', umd: '잠실동', jibun: '40', area: 84.9, unit: 2000, buildYear: 2020 }),
    ...sale(5, { aptName: '합성가락나', umd: '가락동', jibun: '41', area: 84.9, unit: 1900, buildYear: 2019 }),
    ...sale(5, { aptName: '합성잠실다', umd: '잠실동', jibun: '42', area: 59.9, unit: 2100, buildYear: 2020 }),
    ...sale(5, { aptName: '합성가락라', umd: '가락동', jibun: '43', area: 59.9, unit: 2000, buildYear: 2019 }),
  ];
  assert.equal(subjectJibun(notice.address, '신천동', null), '20-4');
  const { result, valuation } = await evaluateIn(notice, rows, { models });
  assert.equal(result.evidence.path, 'same');
  assert.equal(result.evidence.ipjuSamples, 5);
  assert.equal(result.evidence.windowStep, 0);
  assert.equal(result.confidence, CONFIDENCE.HIGH);
  assert.ok(result.reason.includes('같은 단지 거래 5건(분양권 0건, 입주권 포함 5건), 보정 없음'), result.reason);
  assert.ok(result.reason.includes('시세 출처: 같은 단지 입주권 5건(6개월 창)'), result.reason);
  assert.ok(!result.reason.includes('대체(비교 단지)'), result.reason);
  // 59㎡ 주택형 때문에 창을 넓혀 읽었다(판정은 마진이 큰 84㎡).
  assert.deepEqual(valuation, ['same_window_read_12', 'same_window_read_24']);
  // 같은 단지 경로라 시세 상향 검사는 보지 않는다.
  assert.equal(result.upside, undefined);
  assert.equal(result.status, STATUS.LOTTO);

  // 예전처럼 입주권을 버리면(비교 단지 경로) 시군구 범위라 게이트에 걸려 하다.
  const without = await evaluateIn(notice, rows.filter((row) => !row.ipju), { models });
  assert.equal(without.result.evidence.path, 'comparables');
  assert.equal(without.result.confidence, CONFIDENCE.LOW);
  assert.ok(without.result.reason.includes('시세 출처: 대체(비교 단지) 시군구'), without.result.reason);
  assert.notEqual(without.result.status, STATUS.LOTTO);
});

// ---- 청약홈 빈 응답 ----

const odcloud = (byOp) => {
  const calls = {};
  const fetch = async (url) => {
    const op = new URL(String(url)).pathname.split('/').pop();
    calls[op] = (calls[op] ?? 0) + 1;
    const data = byOp[op]?.(calls[op]) ?? [];
    return Response.json({ totalCount: data.length, matchCount: data.length, data });
  };
  return { fetch, calls };
};
const detailRow = { HOUSE_MANAGE_NO: '9', PBLANC_NO: '9', HOUSE_NM: '합성공고단지', HOUSE_SECD: '01', SUBSCRPT_AREA_CODE_NM: '서울', HSSPLY_ADRES: '서울특별시 강남구 역삼동 1', RCRIT_PBLANC_DE: '2026-11-01', RCEPT_BGNDE: today, RCEPT_ENDDE: today };

test('an error-free empty applyhome kind is retried after short waits and reported as empty if it stays empty', async () => {
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); };
  // APT는 두 번째 재시도에서 돌아오고, 잔여세대는 끝내 비고, 임의공급은 재시도 대상이 아니다.
  const { fetch, calls } = odcloud({ getAPTLttotPblancDetail: (n) => (n >= 3 ? [detailRow] : []) });
  const result = await collectApplyhome({ fetch, key: 'k', today, lookbackDays: 30, sleep, emptyRetry: { kinds: ['apt', 'remainder'], delaysMs: [3000, 10000] } });
  assert.equal(result.notices.length, 1);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.emptyKinds, ['remainder']);
  assert.equal(calls.getAPTLttotPblancDetail, 3);
  assert.equal(calls.getRemndrLttotPblancDetail, 3);
  assert.equal(calls.getOPTLttotPblancDetail, 1);
  assert.deepEqual(waits, [3000, 10000, 3000, 10000]);
  // 설정이 없으면 예전처럼 한 번만 읽는다.
  const plain = odcloud({});
  const before = await collectApplyhome({ fetch: plain.fetch, key: 'k', today, lookbackDays: 30, sleep });
  assert.deepEqual(before.emptyKinds, []);
  assert.equal(plain.calls.getAPTLttotPblancDetail, 1);
});

test('an empty model list is retried, then is a lookup failure only when the stored row had model prices', async () => {
  const notice = { ...apt(), houseManageNo: '9', pblancNo: '9', mdlOp: 'getAPTLttotPblancMdl' };
  const waits = [];
  const priced = [{ HOUSE_MANAGE_NO: '9', HOUSE_TY: '084.0000A', LTTOT_TOP_AMOUNT: '100,000' }];
  const late = odcloud({ getAPTLttotPblancMdl: (n) => (n >= 2 ? priced : []) });
  const lookup = createModelLookup({ fetch: late.fetch, key: 'k', sleep: async (ms) => { waits.push(ms); }, emptyRetryMs: [2000, 5000] });
  assert.equal((await lookup(notice)).length, 1);
  assert.deepEqual(waits, [2000]);
  const empty = odcloud({});
  const failing = createModelLookup({ fetch: empty.fetch, key: 'k', sleep: async () => {}, emptyRetryMs: [2000, 5000] });
  await assert.rejects(failing(notice), { kind: 'applyhome_models_empty', breaker: false });
  assert.equal(empty.calls.getAPTLttotPblancMdl, 3);
  const evaluate = async (storedModelPrices) => {
    const soft = [];
    const errors = [];
    const trades = [];
    const getModels = createModelLookup({ fetch: odcloud({}).fetch, key: 'k', sleep: async () => {}, emptyRetryMs: [2000, 5000] });
    const evaluation = await evaluateLotto(apt(), {
      config, today, getModels, storedModelPrices, getTrades: async (code, months) => { trades.push(code); return []; }, onSoft: (kind) => soft.push(kind), onError: (kind) => errors.push(kind),
    });
    return { evaluation, soft, errors, trades };
  };
  // 저장된 분양가가 있던 공고: 있던 자료가 사라진 것이라 장애로 본다. 오류 메일이 아니라 soft models_empty로 세고, 조회 실패라 이전 로또를 둔다.
  const outage = await evaluate(true);
  assert.deepEqual(outage.soft, ['models_empty']);
  assert.deepEqual(outage.errors, []);
  assert.equal(outage.evaluation.status, STATUS.UNDETERMINED);
  assert.equal(outage.evaluation.lookupFailed, true);
  assert.equal(outage.evaluation.reason.split('\n')[0], '주택형 정보 빈 응답');
  assert.equal(keepPreviousLotto(outage.evaluation, STATUS.LOTTO).status, STATUS.LOTTO);
  // 저장된 분양가가 없던 공고(철회됐거나 원래 없음): 이 기능 전처럼 자료 없음이다. 같은 건수로 세지만 이전 로또를 붙들지 않고, 실거래도 부르지 않는다.
  const none = await evaluate(false);
  assert.deepEqual(none.soft, ['models_empty']);
  assert.deepEqual(none.errors, []);
  assert.equal(none.evaluation.status, STATUS.UNDETERMINED);
  assert.equal(none.evaluation.lookupFailed, undefined);
  assert.equal(none.evaluation.reason.split('\n')[0], '주택형 정보 빈 응답(저장된 분양가 없음)');
  assert.deepEqual(none.trades, []);
  assert.equal(keepPreviousLotto(none.evaluation, STATUS.LOTTO).status, STATUS.UNDETERMINED);
  assert.equal(keepPreviousLotto(none.evaluation, STATUS.UNDETERMINED, { previousWeakAlert: true }).weakEvidenceAlert, undefined);
  // 설정이 없으면 예전처럼 빈 목록을 그대로 돌려준다.
  const old = createModelLookup({ fetch: odcloud({}).fetch, key: 'k', sleep: async () => {} });
  assert.deepEqual(await old(notice), []);
});

test('after N consecutive empty model lists the lookup stops waiting and the rest of the run counts them as lookup failures', async () => {
  const notice = (no) => ({ ...apt({ key: `${no}-1` }), houseManageNo: String(no), pblancNo: '1', mdlOp: 'getAPTLttotPblancMdl' });
  const waits = [];
  // 공고 5만 주택형이 있다. 나머지는 모두 빈 응답이다.
  const api = odcloud({ getAPTLttotPblancMdl: () => [] });
  const byNotice = [];
  const fetch = async (url) => {
    const no = new URL(String(url)).searchParams.get('cond[HOUSE_MANAGE_NO::EQ]');
    byNotice.push(no);
    if (no === '5') return Response.json({ totalCount: 1, data: [{ HOUSE_MANAGE_NO: '5', HOUSE_TY: '084.0000A', LTTOT_TOP_AMOUNT: '100,000' }] });
    return api.fetch(url);
  };
  const lookup = createModelLookup({ fetch, key: 'k', sleep: async (ms) => { waits.push(ms); }, emptyRetryMs: [2000, 5000], emptyBreaker: 3 });
  // 1·2번째 빈 응답 뒤 주택형이 있는 응답이 오면 연속 횟수가 0으로 돌아간다.
  for (const no of [1, 2]) await assert.rejects(lookup(notice(no)), { kind: 'applyhome_models_empty', breaker: false });
  assert.equal((await lookup(notice(5))).length, 1);
  // 3번 연이어 비면(3·4·6) 차단기가 걸린다. 그때까지는 쉬며 다시 읽는다.
  for (const no of [3, 4, 6]) await assert.rejects(lookup(notice(no)), { kind: 'applyhome_models_empty', breaker: false });
  assert.equal(waits.length, 10);
  assert.equal(byNotice.length, 16);
  // 그 뒤로는 쉬지 않고 한 번만 읽고, 비면 차단기 표시를 단다. 주택형이 오면 그대로 돌려준다.
  await assert.rejects(lookup(notice(7)), { kind: 'applyhome_models_empty', breaker: true });
  assert.equal((await lookup(notice(5))).length, 1);
  await assert.rejects(lookup(notice(8)), { kind: 'applyhome_models_empty', breaker: true });
  assert.equal(waits.length, 10);
  assert.equal(byNotice.length, 19);

  // 판정에서는 저장된 분양가가 없어도 조회 실패로 세고(장애로 봄), 차단기는 실행당 한 번만 soft로 남긴다.
  const soft = [];
  const run = (no) => evaluateLotto(notice(no), { config, today, getModels: lookup, storedModelPrices: false, getTrades: async () => [], onSoft: (kind) => soft.push(kind), onSoftOnce: (kind) => { if (!soft.includes(kind)) soft.push(kind); } });
  const first = await run(9);
  const second = await run(10);
  for (const evaluation of [first, second]) {
    assert.equal(evaluation.status, STATUS.UNDETERMINED);
    assert.equal(evaluation.lookupFailed, true);
  }
  assert.deepEqual(soft, ['models_empty_breaker', 'models_empty', 'models_empty']);
  assert.equal(waits.length, 10);
  // 차단기를 끄면(0) 예전처럼 매번 쉬며 다시 읽는다.
  const plainWaits = [];
  const plain = createModelLookup({ fetch: odcloud({}).fetch, key: 'k', sleep: async (ms) => { plainWaits.push(ms); }, emptyRetryMs: [2000, 5000], emptyBreaker: 0 });
  for (const no of [1, 2, 3, 4]) await assert.rejects(plain(notice(no)), { breaker: false });
  assert.equal(plainWaits.length, 8);
});

test('suspectEmptyKinds keeps only empty kinds that still have open stored 청약홈 rows', () => {
  const rows = [
    { source: '청약홈', typeLabel: 'APT', end: '2026-11-20' },
    { source: '청약홈', typeLabel: '무순위', end: '2026-11-01' },
    { source: 'LH', typeLabel: '임의공급', end: '2026-11-20' },
  ];
  assert.deepEqual(suspectEmptyKinds(['apt', 'remainder', 'arbitrary'], rows, today), ['apt']);
  assert.deepEqual(suspectEmptyKinds([], rows, today), []);
  assert.deepEqual(suspectEmptyKinds(['apt'], [{ source: '청약홈', typeLabel: '민간사전청약', end: today }], today), ['apt']);
});
