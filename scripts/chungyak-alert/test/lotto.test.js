import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AppError } from '../src/util.js';
import { STATUS, badMarginConfig, badTriggerConfig, evaluateLotto, keepPreviousLotto, parseRemainderRound } from '../src/lotto.js';
import { acquisitionTax, estimateBestMargin } from '../src/market-estimate.js';
import { createMolitClient } from '../src/sources/molit.js';

const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const today = '2026-11-05';

const apt = (extra = {}) => ({
  key: '1-1',
  kind: 'apt',
  houseSecd: '01',
  region: '서울',
  address: '서울특별시 강남구 역삼동 1',
  flags: { priceCap: false, publicDistrict: false },
  stages: [],
  ...extra,
});

// 만원/㎡ 단가가 unit인 거래
const trades = (count, unit, extra = {}) => Array.from({ length: count }, () => ({
  amount: unit * 84,
  area: 84,
  umd: '역삼동',
  // 올해 입주 단지라 연식 보정이 없다.
  buildYear: 2026,
  ...extra,
}));

// 같은 단가의 단지 두 곳. 단지가 4곳 미만이라 오차를 재지 못해 할인하지 않지만, 단지 2곳, 표본 10건, 퍼짐 0이라 신뢰도는 중이다.
const two = (count, unit, extra = {}) => [...trades(count, unit, { ...extra, jibun: 'a1' }), ...trades(count, unit, { ...extra, jibun: 'a2' })];
// 공고 단지(역삼동 1) 자신의 거래 5건(같은 단지 경로). 분양가 10억 기준 안전 마진이 marginManwon이다.
const sameAt = (marginManwon) => trades(5, 0, { amount: 104800 + marginManwon, jibun: '1', aptName: '합성단지' });
// 분양가 10억 기준 단지 1곳(신뢰도 하)의 마진율: trades(5, 1100)은 -12.4%, trades(5, 1200)은 -4%다. 마진이 0 이하라 어떤 공고든 아님이다.

const evaluate = (notice, { models = [{ houseType: '084A', area: 84, price: 100000 }], data = [], overrides = {} } = {}) => evaluateLotto(notice, {
  config: { ...config, lotto: { ...config.lotto, ...overrides } },
  today,
  getModels: async () => models,
  getTrades: async () => data,
});

test('price rule: a margin of 1억 or more with a rate of 10% or more is 로또', async () => {
  const result = await evaluate(apt(), { data: two(5, 2200) });
  assert.equal(result.status, STATUS.LOTTO);
  assert.equal(result.confidence, '중');
  assert.equal(result.estimate, 184800);
  // 보수 시세 184800(할인 0%). 184800 - 100000 - 옵션 1500 - 취득세 3300 (10억의 3.3%)
  assert.equal(result.margin, 80000);
  assert.ok(result.reason.includes('법정동'));
  assert.ok(result.reason.includes('안전 마진 8.0억'));
});

test('price rule: a small price with a high margin rate and a margin over 1억 is 로또', async () => {
  const result = await evaluate(apt(), {
    models: [{ houseType: '084A', area: 84, price: 30000 }],
    data: two(5, 600),
  });
  // 50400 - 30000 - 1500 - 330 = 18570, 분양가 대비 62%
  assert.equal(result.margin, 18570);
  assert.equal(result.status, STATUS.LOTTO);
  assert.equal(result.confidence, '중');
});

test('price rule: a positive margin under the thresholds is 확인 필요, and a margin of 0 or less is 아님', async () => {
  const thin = await evaluate(apt(), { data: trades(5, 1250) });
  // 단지 1곳이라 할인하지 않는다. 105000 - 100000 - 1500 - 3300
  assert.equal(thin.margin, 200);
  assert.equal(thin.status, STATUS.CHECK);
  const loss = await evaluate(apt(), { data: trades(5, 1200) });
  assert.equal(loss.margin, -4000);
  assert.equal(loss.status, STATUS.NOT);
});

test('too few samples is 판별 불가', async () => {
  const result = await evaluate(apt(), { data: trades(4, 3000) });
  assert.equal(result.status, STATUS.UNDETERMINED);
  assert.equal(result.reason, '실거래 표본 부족');
});

test('unmapped district is 판별 불가 and regions outside the alert list are 대상 외', async () => {
  const unmapped = await evaluate(apt({ address: '서울특별시 서구 어딘가' }), { data: trades(5, 3000) });
  assert.equal(unmapped.status, STATUS.UNDETERMINED);
  assert.equal(unmapped.reason, '시군구 코드 미매핑');

  let called = false;
  const outside = await evaluateLotto(apt({ region: '부산' }), {
    config,
    today,
    getModels: async () => { called = true; return []; },
    getTrades: async () => [],
  });
  assert.equal(outside.status, STATUS.OUT_OF_SCOPE);
  assert.equal(called, false);
});

test('a flag trigger whose price check is turned off makes 로또 even when price says no, and records the price', async () => {
  // 가격 확인을 끈 조건은 시세와 무관하게 로또다. 기본 설정은 불법행위 재공급도 시세를 보므로(resupply: true) 설정으로 끈 경우를 시험한다.
  const resupply = apt({ kind: 'remainder', houseSecd: '06' });
  const off = { triggerPriceCheck: { ...config.lotto.triggerPriceCheck, resupply: false } };
  const low = await evaluate(resupply, { data: trades(5, 1200), overrides: off });
  assert.equal(low.status, STATUS.LOTTO);
  assert.equal(low.estimate, 100800);
  assert.ok(low.reason.includes('재공급'));
  // 100800 - 100000 - 1500 - 3300 = -4000(마진율 -4%). 시세를 보지 않아 마진이 음수여도 로또이고 근거에 함께 적는다.
  assert.equal(low.margin, -4000);
  assert.ok(low.reason.includes('안전 마진 -0.4억'));

  // 기본 설정에서는 재공급도 같은 추정이 아님이다.
  const checked = await evaluate(resupply, { data: trades(5, 1200) });
  assert.equal(checked.status, STATUS.NOT);

  const noData = await evaluate(apt({ kind: 'remainder', houseSecd: '06' }), { data: [], overrides: off });
  assert.equal(noData.status, STATUS.LOTTO);
  assert.equal(noData.estimate, null);
  assert.equal(noData.topPrice, 100000);
});

test('a data failure keeps an unchecked trigger 로또, and makes a price-checked trigger (무순위 and 재공급) 확인 필요', async () => {
  const run = async (houseSecd, resupplyCheck = true) => {
    const errors = [];
    const result = await evaluateLotto(apt({ kind: 'remainder', houseSecd }), {
      config: { ...config, lotto: { ...config.lotto, triggerPriceCheck: { ...config.lotto.triggerPriceCheck, resupply: resupplyCheck } } },
      today,
      getModels: async () => { throw new Error('https://secret.test/?serviceKey=x'); },
      getTrades: async () => [],
      onError: (kind) => errors.push(kind),
    });
    return { result, errors };
  };
  // 재공급의 가격 확인을 끈 설정은 시세와 무관하게 로또다.
  const unchecked = await run('06', false);
  assert.equal(unchecked.result.status, STATUS.LOTTO);
  assert.deepEqual(unchecked.errors, ['unexpected_error']);
  // 시세를 보는 조건은 추정이 없어 확인 필요다. 조회 실패로 모르는 것이라 keepPreviousLotto가 저장된 로또를 유지한다.
  for (const houseSecd of ['04', '06']) {
    const checked = await run(houseSecd);
    assert.equal(checked.result.status, STATUS.CHECK, houseSecd);
    assert.equal(checked.result.lookupFailed, true, houseSecd);
    assert.deepEqual(checked.errors, ['unexpected_error']);
    assert.equal(keepPreviousLotto(checked.result, STATUS.LOTTO).status, STATUS.LOTTO, houseSecd);
  }
});

test('config switches control each trigger', async () => {
  // 추정이 없으면 조건형 후보는 확인 필요, 조건 없는 공고는 판별 불가라 둘이 갈린다.
  const data = [];
  const off = await evaluate(apt({ kind: 'remainder', houseSecd: '04' }), { data, overrides: { includeRemainder: false } });
  assert.equal(off.status, STATUS.OUT_OF_SCOPE);

  // 임의공급은 2026-12부터 기본으로 판정한다(includeArbitrary true). 끄면 예전처럼 대상 외다.
  const arbitrary = apt({ kind: 'arbitrary', houseSecd: '' });
  assert.equal(config.lotto.includeArbitrary, true);
  assert.equal((await evaluate(arbitrary, { data })).status, STATUS.CHECK);
  assert.equal((await evaluate(arbitrary, { data, overrides: { includeArbitrary: false } })).status, STATUS.OUT_OF_SCOPE);

  const allOff = { includePriceCap: false, includePublicDistrict: false };
  const capped = apt({ flags: { priceCap: true, publicDistrict: false } });
  const district = apt({ flags: { priceCap: false, publicDistrict: true } });
  assert.equal((await evaluate(capped, { data, overrides: allOff })).status, STATUS.UNDETERMINED);
  assert.equal((await evaluate(district, { data, overrides: allOff })).status, STATUS.UNDETERMINED);
  assert.equal((await evaluate(capped, { data, overrides: { includePublicDistrict: false } })).status, STATUS.CHECK);
  assert.equal((await evaluate(capped, { data, overrides: { includePriceCap: false } })).status, STATUS.UNDETERMINED);
  assert.equal((await evaluate(district, { data, overrides: { includePriceCap: false } })).status, STATUS.CHECK);
});

test('price cap and public district are judged as triggers by default', async () => {
  assert.equal(config.lotto.includePriceCap, true);
  assert.equal(config.lotto.includePublicDistrict, true);
  const firm = two(5, 2200);
  const capped = await evaluate(apt({ flags: { priceCap: true, publicDistrict: false } }), { data: firm });
  assert.equal(capped.status, STATUS.LOTTO);
  assert.equal(capped.estimate, 184800);
  assert.ok(capped.reason.startsWith('분양가상한제 적용; '));
  // 시세 추정이 없으면 로또가 아니라 확인 필요다.
  const district = await evaluate(apt({ flags: { priceCap: false, publicDistrict: true } }), { data: [] });
  assert.equal(district.status, STATUS.CHECK);
  const plain = await evaluate(apt(), { data: trades(5, 1200) });
  assert.equal(plain.status, STATUS.NOT);
});

test('any qualifying model makes 로또 and the largest qualifying margin is recorded', async () => {
  const large = two(5, 1000, { area: 120, amount: 120000 });
  const small = two(5, 1000, { area: 59, amount: 59000 });
  const small2 = { houseType: '059B', area: 59, price: 35000 };
  const result = await evaluate(apt(), {
    models: [
      { houseType: '120A', area: 120, price: 100000 },
      { houseType: '059A', area: 59, price: 30000 },
      small2,
    ],
    data: [...large, ...small],
  });
  assert.equal(result.status, STATUS.LOTTO);
  assert.equal(result.confidence, '중');
  assert.equal(result.topPrice, 30000);
  assert.equal(result.estimate, 59000);
  // 59000 - 30000 - 1500 - 330
  assert.equal(result.margin, 27170);
  assert.ok(result.reason.includes('059A'));
});

test('with no qualifying model the largest margin is recorded and the status is 확인 필요', async () => {
  const result = await evaluate(apt(), {
    models: [
      { houseType: '120A', area: 120, price: 110000 },
      { houseType: '059A', area: 59, price: 55000 },
    ],
    data: [...trades(5, 1000, { area: 120, amount: 120000 }), ...trades(5, 1000, { area: 59, amount: 59000 })],
  });
  // 마진은 둘 다 양수이지만 1억에 못 미쳐 확인 필요다.
  assert.equal(result.status, STATUS.CHECK);
  // 120A: 120000 - 110000 - 1500 - 3630 = 4870, 059A: 59000 - 55000 - 1500 - 605 = 1895
  assert.equal(result.margin, 4870);
  assert.equal(result.estimate, 120000);
});

test('models are not fetched for types that do not use the price rule', async () => {
  let calls = 0;
  const run = (notice, overrides = {}) => evaluateLotto(notice, {
    config: { ...config, lotto: { ...config.lotto, ...overrides } },
    today,
    getModels: async () => { calls += 1; return []; },
    getTrades: async () => [],
  });
  for (const kind of ['urbty', 'pblrent']) {
    assert.equal((await run(apt({ kind, houseSecd: '' }))).status, STATUS.OUT_OF_SCOPE);
  }
  assert.equal((await run(apt({ kind: 'arbitrary', houseSecd: '' }), { includeArbitrary: false })).status, STATUS.OUT_OF_SCOPE);
  await run(apt({ kind: 'remainder', houseSecd: '04' }), { includeRemainder: false });
  assert.equal(calls, 0);
  await run(apt({ kind: 'remainder', houseSecd: '04' }));
  await run(apt());
  assert.equal(calls, 2);
});

test('non-APT types are 대상 외 and LH makes no calls', async () => {
  assert.equal((await evaluate(apt({ kind: 'urbty' }))).status, STATUS.OUT_OF_SCOPE);
  let called = false;
  const lh = await evaluateLotto(apt({ kind: 'lh' }), {
    config,
    today,
    getModels: async () => { called = true; return []; },
    getTrades: async () => [],
  });
  assert.equal(lh.status, STATUS.OUT_OF_SCOPE);
  assert.equal(called, false);
});

const market = config.market;
const subject = { umd: '역삼동', brandTier: 'other', ageYears: 0, walkMinutes: null, name: '' };
const best = (models, rows, extra = {}) => estimateBestMargin({ models, rows, subject, lotto: config.lotto, market, today, ...extra });

test('the comparable scope prefers 법정동 and falls back to 시군구', () => {
  const models = [{ houseType: '084A', area: 84, price: 100000 }];
  // 연식이 비슷한 단지를 고를 때는 단지가 2곳 이상이어야 한다.
  const dong = [...trades(5, 1000, { jibun: '1' }), ...trades(5, 1000, { jibun: '2' })];
  const other = trades(5, 2000, { umd: '삼성동' });

  const first = best(models, [...dong, ...other]);
  assert.equal(first.basis.scope, '법정동');
  assert.equal(first.estimate, 84000);

  const widened = best(models, [...trades(2, 1000), ...other]);
  assert.equal(widened.basis.scope, '시군구');
  assert.equal(widened.basis.samples, 7);
});

test('area tolerance filters trades and the largest margin model is kept', () => {
  const far = trades(5, 3000, { area: 120, amount: 3000 * 120 });
  assert.equal(best([{ area: 84, price: 1 }], far), null);

  const result = best([
    { houseType: 'small', area: 84, price: 120000 },
    { houseType: 'cheap', area: 84, price: 90000 },
    { houseType: 'invalid', area: null, price: 1 },
  ], trades(5, 1250));
  assert.equal(result.houseType, 'cheap');
  // 105000 - 90000 - 1500 - 2970
  assert.equal(result.margin, 10530);
});

test('cancelled trades are excluded from the estimate', async () => {
  const row = (amount, cancelled) => `<item><dealAmount>${amount}</dealAmount><excluUseAr>84</excluUseAr><umdNm>역삼동</umdNm><buildYear>2026</buildYear><cdealType>${cancelled}</cdealType></item>`;
  const items = [
    ...Array.from({ length: 5 }, () => row('84,000', '')),
    ...Array.from({ length: 6 }, () => row('999,000', 'O')),
  ];
  const client = createMolitClient({
    key: 'k',
    sleep: async () => {},
    fetch: async () => new Response(`<r><resultCode>000</resultCode><items>${items.join('')}</items><totalCount>${items.length}</totalCount></r>`),
  });
  const result = await evaluateLotto(apt(), {
    config,
    today,
    getModels: async () => [{ houseType: '084A', area: 84, price: 80000 }],
    getTrades: (code) => client.getTrades(code, ['202610']),
  });
  assert.equal(result.estimate, 84000);
  // 84000 - 80000 - 1500 - 2053 = 447. 양수이지만 1억에 못 미쳐 확인 필요다.
  assert.equal(result.margin, 447);
  assert.equal(result.status, STATUS.CHECK);
});

test('current month is never requested from MOLIT', async () => {
  const requested = [];
  await evaluateLotto(apt(), {
    config,
    today,
    getModels: async () => [{ houseType: '084A', area: 84, price: 80000 }],
    getTrades: async (code, months) => { requested.push(...months); return []; },
  });
  assert.equal(requested.length, config.lotto.tradeMonths);
  assert.ok(!requested.includes('202611'));
  assert.equal(requested[0], '202610');
});

test('MOLIT failure gives 판별 불가, and a previous 로또 is kept', async () => {
  const errors = [];
  const evaluation = await evaluateLotto(apt(), {
    config,
    today,
    getModels: async () => [{ houseType: '084A', area: 84, price: 80000 }],
    getTrades: async () => { throw new Error('x'); },
    onError: (kind) => errors.push(kind),
  });
  assert.equal(evaluation.status, STATUS.UNDETERMINED);
  assert.equal(errors.length, 1);
  assert.equal(keepPreviousLotto(evaluation, STATUS.LOTTO).status, STATUS.LOTTO);
  assert.equal(keepPreviousLotto(evaluation, STATUS.NOT).status, STATUS.UNDETERMINED);
  assert.equal(keepPreviousLotto({ status: STATUS.NOT }, STATUS.LOTTO).status, STATUS.NOT);
});

// 조건형 로또 후보의 가격 확인. 공고명과 거래는 모두 합성 값이다.
const remainder = (name = '합성단지 무순위') => apt({ kind: 'remainder', houseSecd: '04', name });
const capped = () => apt({ flags: { priceCap: true, publicDistrict: false } });
const resupplyNotice = (name = '합성단지 재공급') => apt({ kind: 'remainder', houseSecd: '06', name });

// 분양가 price(만원)에서 안전 마진이 margin(만원)이 되는 거래 금액(옵션과 취득세를 더한다). 단지 1곳이면 신뢰도 하, 2곳이면 중이다.
// 신뢰도 상은 공고 단지 자신의 거래 5건(공고 이름 '공고단지', 지번 1)으로 만든다(같은 단지 거래). 공고 이름이 같아야 한다.
const amountFor = (price, margin) => price + config.market.optionCostManwon + acquisitionTax(price, config.market.acquisitionTax) + margin;
const weakFor = (price, margin) => trades(5, 0, { amount: amountFor(price, margin) });
const confidentFor = (price, margin) => two(5, 0, { amount: amountFor(price, margin) });
const firmFor = (price, margin) => trades(5, 0, { aptName: '공고단지', jibun: '1', amount: amountFor(price, margin) });
const modelAt = (price) => [{ houseType: '084A', area: 84, price }];
// 신뢰도 하(단지 1곳) 추정의 마진율을 정해 둔 거래. 분양가 10억이라 마진 = amount - 104800, 마진율 = 마진 / 100000.
const weakAt = (marginManwon) => trades(5, 0, { amount: 104800 + marginManwon });

test('trigger with a confident estimate that meets 1억 and 10% is 로또 with the price text', async () => {
  // 126000 - 100000 - 1500 - 3300 = 21200(마진율 21%)
  for (const notice of [remainder(), capped()]) {
    const result = await evaluate(notice, { data: two(5, 1500) });
    assert.equal(result.confidence, '중');
    assert.equal(result.margin, 21200);
    assert.equal(result.status, STATUS.LOTTO);
    assert.ok(/^(수도권 무순위·잔여세대|분양가상한제 적용); 안전 마진 2\.1억/.test(result.reason), result.reason);
  }
});

test('trigger with a confident negative margin is 아님 with the no-advantage reason', async () => {
  const result = await evaluate(remainder(), { data: two(5, 1100) });
  assert.equal(result.confidence, '중');
  assert.equal(result.margin, -12400);
  assert.equal(result.status, STATUS.NOT);
  assert.ok(result.reason.startsWith('수도권 무순위·잔여세대 해당이나 시세 대비 이점 없음; 안전 마진 -1.2억'), result.reason);
  assert.ok(result.shortReason.startsWith('수도권 무순위·잔여세대 해당이나 시세 이점 없음; 안전 마진 -1.2억'), result.shortReason);
  assert.ok(!result.shortReason.includes('비교 단지'));

  const district = await evaluate(apt({ flags: { priceCap: false, publicDistrict: true } }), { data: two(5, 1100) });
  assert.equal(district.status, STATUS.NOT);
  assert.ok(district.reason.startsWith('공공주택지구 해당이나 시세 대비 이점 없음; '));
});

test('a trigger with a mildly negative 하 estimate is 아님, and with no estimate it is 확인 필요', async () => {
  // 예전에는 마진율 -5%~0의 신뢰도 하 추정과 추정 없는 조건형 공고를 놓치지 않으려고 로또로 두었다. 이제 그 완충은 없다.
  const weak = await evaluate(remainder(), { data: trades(5, 1200) });
  assert.equal(weak.confidence, '하');
  assert.equal(weak.marginRate, -0.04);
  assert.equal(weak.status, STATUS.NOT);
  assert.ok(weak.reason.startsWith('수도권 무순위·잔여세대 해당이나 시세 대비 이점 없음; 안전 마진 -0.4억'), weak.reason);

  const none = await evaluate(capped(), { data: [] });
  assert.equal(none.estimate, null);
  assert.equal(none.status, STATUS.CHECK);
  assert.equal(none.reason, '분양가상한제 적용 해당이나 시세 추정 없음(실거래 표본 부족)');
  assert.equal(none.shortReason, none.reason);
  assert.equal(none.checkNote, none.reason);
  assert.equal(none.topPrice, 100000);
  assert.equal(none.lookupFailed, undefined);
});

test('불법행위 재공급 follows the same 로또 criteria as every other trigger by default', async () => {
  // 예전에는 재공급을 늘 로또로 두었지만 실제 사례(15억대 재공급, 마진 +2.4%)가 긴급 알림 대상이 되어 같은 기준으로 바꿨다.
  assert.equal(config.lotto.triggerPriceCheck.resupply, true);
  const resupply = resupplyNotice('합성단지 재공급(14차)');
  // 마진이 음수면 아님이다.
  const loss = await evaluate(resupply, { data: two(5, 1100) });
  assert.equal(loss.confidence, '중');
  assert.equal(loss.margin, -12400);
  assert.equal(loss.status, STATUS.NOT);
  assert.ok(loss.reason.startsWith('수도권 불법행위 재공급 해당이나 시세 대비 이점 없음; '), loss.reason);
  // 로또 조건을 모두 넘으면 로또다.
  const firm = await evaluate(resupply, { data: two(5, 2200) });
  assert.equal(firm.confidence, '중');
  assert.equal(firm.margin, 80000);
  assert.equal(firm.status, STATUS.LOTTO);
  assert.ok(firm.reason.startsWith('수도권 불법행위 재공급; 안전 마진 8.0억'), firm.reason);
  // 실제 사례: 분양가 15억대, 마진 +2.4%(3,600만 원)는 로또가 아니라 확인 필요다. 긴급 알림 대상이 아니다.
  const real = await evaluate(resupply, { models: modelAt(150000), data: confidentFor(150000, 3600) });
  assert.equal(real.margin, 3600);
  assert.equal(real.marginRate, 0.024);
  assert.equal(real.status, STATUS.CHECK);
  assert.ok(real.checkNote.startsWith('수도권 불법행위 재공급 해당이나 마진이 기준에 못 미침'), real.checkNote);
  // 신뢰도 하의 양수 마진도 확인 필요다.
  assert.equal((await evaluate(resupply, { data: weakAt(30000) })).status, STATUS.CHECK);
  // 추정이 없으면 확인 필요다. 재공급에는 차수가 없어 이름의 (14차)가 반복 공급 규칙을 켜지 않는다.
  const none = await evaluate(resupply, { data: [] });
  assert.equal(none.status, STATUS.CHECK);
  assert.equal(none.reason, '수도권 불법행위 재공급 해당이나 시세 추정 없음(실거래 표본 부족)');
  assert.equal(none.repeatedRound, undefined);

  // 설정으로 재공급의 가격 확인을 끄면 시세와 무관하게 로또다. 무순위의 가격 확인을 끄는 것과 같다.
  const off = { triggerPriceCheck: { ...config.lotto.triggerPriceCheck, resupply: false } };
  assert.equal((await evaluate(resupply, { data: two(5, 1100), overrides: off })).status, STATUS.LOTTO);
  assert.equal((await evaluate(resupply, { data: [], overrides: off })).status, STATUS.LOTTO);
  const unchecked = { triggerPriceCheck: { ...config.lotto.triggerPriceCheck, remainder: false } };
  assert.equal((await evaluate(remainder(), { data: two(5, 1100), overrides: unchecked })).status, STATUS.LOTTO);
  assert.equal((await evaluate(remainder(), { data: [], overrides: unchecked })).status, STATUS.LOTTO);
});

test('repeated 무순위 rounds only turn a would-be 확인 필요 into 아님, and keep a real 로또', async () => {
  assert.equal(config.lotto.remainderMaxRound, 3);
  const repeated = remainder('합성단지 무순위(사후)(14차)');

  // 하 추정의 양수 마진은 확인 필요가 될 것이 반복 공급이라 아님이다.
  const weak = await evaluate(repeated, { data: weakAt(10000) });
  assert.equal(weak.confidence, '하');
  assert.equal(weak.status, STATUS.NOT);
  assert.equal(weak.repeatedRound, 14);
  assert.ok(weak.reason.startsWith('수도권 무순위·잔여세대 14차 반복 공급; 안전 마진 1.0억'), weak.reason);
  assert.ok(weak.shortReason.startsWith('수도권 무순위·잔여세대 14차 반복 공급; 안전 마진'));

  // 추정이 없으면 확인 필요가 될 것이 반복 공급이라 아님이다(3차 이상의 추정 없음은 아님).
  const none = await evaluate(repeated, { data: [] });
  assert.equal(none.status, STATUS.NOT);
  assert.equal(none.reason, '수도권 무순위·잔여세대 14차 반복 공급; 시세 추정 없음(실거래 표본 부족)');
  assert.equal(none.shortReason, '수도권 무순위·잔여세대 14차 반복 공급; 시세 추정 없음');
  assert.equal(none.checkNote, undefined);

  // 반복 공급은 같은 단지 거래로 로또 조건을 넘을 때만 로또다. 비교 단지 추정(신뢰도 중)으로만 넘으면 아님(등급 패스)이다.
  const rich = await evaluate(repeated, { data: two(5, 2200) });
  assert.equal(rich.confidence, '중');
  assert.equal(rich.margin, 80000);
  assert.equal(rich.status, STATUS.NOT);
  assert.equal(rich.repeatedRound, 14);
  assert.equal(rich.weakEvidenceAlert, undefined);
  const own = await evaluate(repeated, { data: sameAt(80000) });
  assert.equal(own.evidence.path, 'same');
  assert.equal(own.status, STATUS.LOTTO);
  // 마진이 1억 미만이면 확인 필요가 될 것이라 아님이다.
  assert.equal((await evaluate(repeated, { data: two(5, 1300) })).status, STATUS.NOT);
  assert.equal((await evaluate(repeated, { data: two(5, 1100) })).status, STATUS.NOT);

  // 기준 차수(3차) 미만이거나 차수 규칙을 끄면 같은 추정이 확인 필요다.
  assert.equal((await evaluate(remainder('합성단지 무순위(2차)'), { data: [] })).status, STATUS.CHECK);
  assert.equal((await evaluate(repeated, { data: [], overrides: { remainderMaxRound: null } })).status, STATUS.CHECK);
});

test('an unknown round is not a repeated round: a 하 estimate or no estimate is 확인 필요', async () => {
  for (const name of ['합성단지 무순위', '합성단지 14차', '', undefined]) {
    const weak = await evaluate(remainder(name), { data: weakAt(10000) });
    assert.equal(weak.status, STATUS.CHECK, String(name));
    assert.equal(weak.repeatedRound, undefined);
    assert.equal((await evaluate(remainder(name), { data: [] })).status, STATUS.CHECK, String(name));
  }
});

test('a trailing (N차) is read as the round, and a low one is not a repeated round', async () => {
  // 청약홈 공고문 파일명처럼 키워드 없이 이름 끝 괄호에 차수가 있다.
  const repeated = await evaluate(remainder('합성단지(14차)'), { data: weakAt(10000) });
  assert.equal(repeated.status, STATUS.NOT);
  assert.equal(repeated.repeatedRound, 14);
  assert.ok(repeated.reason.startsWith('수도권 무순위·잔여세대 14차 반복 공급; '));

  // 2차 무순위(실제 사례: 2차 단지가 없는 단일 단지의 "…(2차)")는 기준(3차) 미만이라 확인 필요다.
  assert.equal(parseRemainderRound('합성단지(2차)'), 2);
  for (const data of [weakAt(10000), []]) {
    const phase = await evaluate(remainder('합성단지(2차)'), { data });
    assert.equal(phase.status, STATUS.CHECK);
    assert.equal(phase.repeatedRound, undefined);
  }
});

test('parseRemainderRound reads the round after 무순위, 사후 or 잔여, or in a trailing (N차)', () => {
  assert.equal(parseRemainderRound('합성단지 무순위(사후)(14차)'), 14);
  assert.equal(parseRemainderRound('합성단지 사후무순위 3차'), 3);
  assert.equal(parseRemainderRound('합성단지 무순위 14 차'), 14);
  assert.equal(parseRemainderRound('합성단지 잔여세대(5차)'), 5);
  assert.equal(parseRemainderRound('합성단지 2차 무순위(사후)(3차)'), 3);
  assert.equal(parseRemainderRound('합성 단지(14차)'), 14);
  assert.equal(parseRemainderRound('합성 단지 (14 차) '), 14);
  // 괄호 없는 단지 차수, 끝이 아닌 괄호 차수는 모른다.
  assert.equal(parseRemainderRound('합성단지 2차'), null);
  assert.equal(parseRemainderRound('합성단지(2차) 101동'), null);
  assert.equal(parseRemainderRound('합성단지(0차)'), null);
  assert.equal(parseRemainderRound('합성단지 2차 무순위(사후)'), null);
  assert.equal(parseRemainderRound('합성단지 무순위 2026년 1차'), null);
  assert.equal(parseRemainderRound('합성단지 무순위(0차)'), null);
  assert.equal(parseRemainderRound(''), null);
  assert.equal(parseRemainderRound(null), null);
  assert.equal(parseRemainderRound(undefined), null);
  // 리뷰에서 찔러 본 이름들
  assert.equal(parseRemainderRound('합성 e편한세상 3차'), null);
  assert.equal(parseRemainderRound('합성자이(3차) 무순위'), null);
  assert.equal(parseRemainderRound('합성 3차 무순위 (2차)'), 2);
  assert.equal(parseRemainderRound('합성(2차) 사후접수 5차'), 5);
  assert.equal(parseRemainderRound('합성 무순위 3차 (잔여 10세대)'), 3);
  assert.equal(parseRemainderRound('무순위(계약취소 3세대)'), null);
  assert.equal(parseRemainderRound('합성 1,2차 무순위'), null);
  assert.equal(parseRemainderRound('합성단지(3BL)'), null);
});

// 주택형 두 개: 84㎡는 단지 2곳(신뢰도 중), 59㎡는 단지 1곳(신뢰도 하).
const mixedModels = (price59) => [
  { houseType: '084A', area: 84, price: 100000 },
  { houseType: '059A', area: 59, price: price59 },
];
const mixedData = (unit84) => [...two(5, unit84), ...trades(5, 1000, { area: 59, amount: 59000, jibun: 'b1' })];

test('a 하 model with a larger margin cannot hide a confident model', async () => {
  // 84㎡ 중: 92400 - 100000 - 1500 - 3300 = -12400. 59㎡ 하: 59000 - 58000 - 1500 - 638 = -1138.
  const loss = await evaluate(remainder(), { models: mixedModels(58000), data: mixedData(1100) });
  assert.equal(loss.confidence, '중');
  assert.equal(loss.margin, -12400);
  assert.equal(loss.status, STATUS.NOT);

  // 84㎡ 중: 109200 - 100000 - 1500 - 3300 = 4400. 59㎡ 하: 59000 - 50000 - 1500 - 550 = 6950으로 더 크다. 중이 먼저라 확인 필요다.
  const gain = await evaluate(remainder(), { models: mixedModels(50000), data: mixedData(1300) });
  assert.equal(gain.confidence, '중');
  assert.equal(gain.margin, 4400);
  assert.equal(gain.status, STATUS.CHECK);

  // 84㎡ 중이 로또 조건을 넘어도(126000 - 100000 - 1500 - 3300 = 21200) 비교 단지 추정이라 반복 공급(14차)이면 아님이다.
  const qualifying = await evaluate(remainder('합성단지(14차)'), { models: mixedModels(50000), data: mixedData(1500) });
  assert.equal(qualifying.confidence, '중');
  assert.equal(qualifying.margin, 21200);
  assert.equal(qualifying.status, STATUS.NOT);
  assert.equal(qualifying.repeatedRound, 14);
  // 반복 공급이 아니면 같은 추정이 로또다.
  assert.equal((await evaluate(remainder(), { models: mixedModels(50000), data: mixedData(1500) })).status, STATUS.LOTTO);
});

test('a repeated round with a 하 estimate that has a big margin is 아님, not 로또 or 확인 필요', async () => {
  // 하 추정은 마진이 커도 로또가 아니라 확인 필요인데, 반복 공급이면 아님이 먼저다.
  const result = await evaluate(remainder('합성단지 무순위(사후)(14차)'), { data: trades(5, 2200) });
  assert.equal(result.confidence, '하');
  assert.equal(result.margin, 80000);
  assert.equal(result.status, STATUS.NOT);
  assert.equal(result.repeatedRound, 14);
  assert.ok(result.reason.startsWith('수도권 무순위·잔여세대 14차 반복 공급; 안전 마진 8.0억'), result.reason);
  // 같은 추정이 반복 공급이 아니면 확인 필요다.
  assert.equal((await evaluate(remainder('합성단지 무순위(사후)(2차)'), { data: trades(5, 2200) })).status, STATUS.CHECK);
});

// 59㎡는 단지 1곳(신뢰도 하): 88500 - 30000 - 1500 - 330 = 56670(마진은 크다). 84㎡는 단지 2곳(신뢰도 중): -12400.
const richWeakModels = mixedModels(30000);
const richWeakData = [...two(5, 1100), ...trades(5, 1500, { area: 59, amount: 88500, jibun: 'b1' })];

test('estimateBestMargin puts the confident model before the largest margin only when asked', () => {
  const plain = best(richWeakModels, richWeakData);
  assert.equal(plain.houseType, '059A');
  assert.equal(plain.confidence, '하');
  assert.equal(plain.margin, 56670);

  // 신뢰도 중 주택형의 마진이 0 이하이고 마진이 양수인 하 주택형이 있으면 그쪽이다. 마진이 양수인 하 추정은 아님이 아니라 확인 필요이기 때문이다.
  const preferred = best(richWeakModels, richWeakData, { preferConfident: true });
  assert.equal(preferred.houseType, '059A');
  assert.equal(preferred.confidence, '하');
  assert.equal(preferred.margin, 56670);
  // 중 주택형의 마진이 양수이면 하 주택형의 마진이 더 커도 중이 먼저다.
  const thin = best(mixedModels(50000), mixedData(1300), { preferConfident: true });
  assert.equal(thin.houseType, '084A');
  assert.equal(thin.margin, 4400);
  // 하 주택형의 마진도 0 이하이면 중이 먼저다.
  assert.equal(best(mixedModels(58000), mixedData(1100), { preferConfident: true }).houseType, '084A');

  // 신뢰도 중 이상이면서 로또 조건을 넘는 주택형은 어느 쪽이든 먼저다.
  const qualifying = [...two(5, 2200), ...trades(5, 1500, { area: 59, amount: 88500, jibun: 'b1' })];
  assert.equal(best(richWeakModels, qualifying).houseType, '084A');
  assert.equal(best(richWeakModels, qualifying, { preferConfident: true }).houseType, '084A');
  // 신뢰도 중 이상 주택형이 없으면 전체에서 마진이 가장 큰 것이다.
  assert.equal(best(richWeakModels, trades(5, 1500, { area: 59, amount: 88500, jibun: 'b1' }), { preferConfident: true }).houseType, '059A');
});

test('a non-trigger APT picks the same type as a trigger, and a weak estimate no longer keeps a stored 로또', async () => {
  // 신뢰도 중 주택형(마진 -12400)이 손해이고 신뢰도 하 주택형(마진 56670)이 양수면 하 주택형을 본다(마진이 양수인 하는 확인 필요).
  // 59㎡ 중 -0.7억 + 84㎡ 하 양수 마진 → 확인 필요라는 규칙을 조건형과 조건 없는 공고가 같게 지킨다.
  for (const notice of [apt(), remainder()]) {
    const result = await evaluate(notice, { models: richWeakModels, data: richWeakData });
    assert.equal(result.confidence, '하');
    assert.equal(result.margin, 56670);
    assert.equal(result.status, STATUS.CHECK);
    assert.equal(keepPreviousLotto(result, STATUS.LOTTO).status, STATUS.CHECK);
  }
  // 신뢰도 중 주택형의 마진이 양수이면 그쪽이다.
  const confident = await evaluate(apt(), { models: mixedModels(50000), data: mixedData(1300) });
  assert.equal(confident.confidence, '중');
  assert.equal(confident.margin, 4400);

  // 신뢰도 하 추정만 있으면 마진이 커도 확인 필요이고, 저장된 로또는 유지하지 않는다. 마진이 커서 근거 약함 알림 대상이다.
  const weak = await evaluate(apt(), { data: trades(5, 2200) });
  assert.equal(weak.confidence, '하');
  assert.equal(weak.margin, 80000);
  assert.equal(weak.status, STATUS.CHECK);
  assert.equal(weak.weakEvidenceAlert, true);
  assert.ok(weak.reason.startsWith('시세 근거가 약함(신뢰도 하); 근거 약함·큰 마진 알림 대상; 안전 마진 8.0억'), weak.reason);
  assert.equal(weak.checkNote, '시세 근거가 약함');
  assert.equal(keepPreviousLotto(weak, STATUS.LOTTO).status, STATUS.CHECK);
});

test('a trigger with a 하 type that has a big margin and a 중 type with a loss is 확인 필요, and a 하 type with a loss is 아님', async () => {
  const result = await evaluate(remainder(), { models: richWeakModels, data: richWeakData });
  assert.equal(result.confidence, '하');
  assert.equal(result.margin, 56670);
  assert.equal(result.status, STATUS.CHECK);
  assert.ok(result.reason.startsWith('수도권 무순위·잔여세대 해당이나 시세 근거가 약함(신뢰도 하'), result.reason);
  // 하 주택형의 마진도 손해이면 중 주택형의 손해가 그대로 아님이다.
  const loss = await evaluate(remainder(), { models: mixedModels(58000), data: mixedData(1100) });
  assert.equal(loss.confidence, '중');
  assert.equal(loss.status, STATUS.NOT);
  assert.equal(keepPreviousLotto(loss, STATUS.LOTTO).status, STATUS.NOT);
  // 가격 확인을 끈 조건은 시세와 무관하게 로또다. 주택형 선택은 같다.
  const unchecked = { triggerPriceCheck: { ...config.lotto.triggerPriceCheck, remainder: false } };
  const off = await evaluate(remainder(), { models: richWeakModels, data: richWeakData, overrides: unchecked });
  assert.equal(off.status, STATUS.LOTTO);
  assert.equal(off.margin, 56670);
});

test('bad trigger config falls back to the old behaviour and is reported once', async () => {
  const run = async (notice, data, overrides) => {
    const soft = [];
    const result = await evaluateLotto(notice, {
      config: { ...config, lotto: { ...config.lotto, ...overrides } },
      today,
      getModels: async () => [{ houseType: '084A', area: 84, price: 100000 }],
      getTrades: async () => data,
      onSoftOnce: (kind) => soft.push(kind),
    });
    return { result, soft };
  };
  const repeated = remainder('합성단지(14차)');
  // 차수 규칙이 꺼져 14차 추정 없음이 아님이 아니라 확인 필요다.
  for (const remainderMaxRound of [0, -1, 2.5, '3']) {
    const { result, soft } = await run(repeated, [], { remainderMaxRound });
    assert.equal(result.status, STATUS.CHECK, String(remainderMaxRound));
    assert.deepEqual(soft, ['bad_trigger_config'], String(remainderMaxRound));
  }
  // 가격 확인이 꺼져 시세와 무관하게 로또다.
  for (const triggerPriceCheck of [true, 'remainder', ['remainder'], null]) {
    const { result, soft } = await run(remainder(), two(5, 1100), { triggerPriceCheck });
    assert.equal(result.status, STATUS.LOTTO, JSON.stringify(triggerPriceCheck));
    assert.deepEqual(soft, ['bad_trigger_config'], JSON.stringify(triggerPriceCheck));
  }
  // 끄는 값(null)과 true가 아닌 키 값은 형식 오류가 아니다. 빠진 설정도 오류가 아니다.
  const { lotto } = config;
  const { triggerPriceCheck: _checks, remainderMaxRound: _round, ...withoutKeys } = lotto;
  // null은 반복 공급 규칙만 끈다(추정이 없는 14차가 확인 필요). 'yes'는 가격 확인을 끈다(중 음수 마진도 로또).
  for (const [overrides, data, expected] of [[{ remainderMaxRound: null }, [], STATUS.CHECK], [{ triggerPriceCheck: { remainder: 'yes' } }, two(5, 1100), STATUS.LOTTO]]) {
    const { result, soft } = await run(repeated, data, overrides);
    assert.equal(result.status, expected, JSON.stringify(overrides));
    assert.deepEqual(soft, []);
  }
  const missing = await evaluateLotto(remainder(), {
    config: { ...config, lotto: withoutKeys },
    today,
    getModels: async () => [{ houseType: '084A', area: 84, price: 100000 }],
    getTrades: async () => two(5, 1100),
    onSoftOnce: () => assert.fail('missing keys are not a config error'),
  });
  assert.equal(missing.status, STATUS.LOTTO);
  // 기본 설정은 오류가 아니다.
  assert.deepEqual((await run(repeated, [], {})).soft, []);
});

test('a missing or non-numeric margin threshold makes no notice 로또 and is reported once', async () => {
  const run = async (overrides) => {
    const soft = [];
    const result = await evaluateLotto(apt(), {
      config: { ...config, lotto: { ...config.lotto, ...overrides } },
      today,
      getModels: async () => modelAt(100000),
      getTrades: async () => two(5, 2200),
      onSoftOnce: (kind) => soft.push(kind),
    });
    return { result, soft };
  };
  assert.deepEqual((await run({})).soft, []);
  // 숫자가 아닌 기준은 문자열 "10000"처럼 비교로는 통과할 값이어도 쓰지 않는다.
  // 마진율 기준은 없어져(2026-12) 틀린 값이어도 보지 않는다.
  for (const overrides of [{ minMarginRate: null }, { minMarginRate: Number.NaN }]) assert.deepEqual((await run(overrides)).soft, [], JSON.stringify(overrides));
  for (const overrides of [{ minMarginManwon: undefined }, { minMarginManwon: '10000' }, { minMarginManwon: -1 }]) {
    const { result, soft } = await run(overrides);
    assert.deepEqual(soft, ['bad_margin_config'], JSON.stringify(overrides));
    assert.notEqual(result.status, STATUS.LOTTO, JSON.stringify(overrides));
  }
  assert.equal(badMarginConfig(config.lotto), false);
  assert.equal(badMarginConfig({ minMarginManwon: 0 }), false);
  assert.equal(badMarginConfig({}), true);
});

test('the removed margin settings are gone from the config and no longer validated', () => {
  assert.equal(config.lotto.minMarginManwon, 10000);
  // 로또 마진율 조건은 2026-12에 없앴다.
  assert.equal('minMarginRate' in config.lotto, false);
  assert.equal('lowConfidenceMinMarginRate' in config.lotto, false);
  assert.equal('triggerMinMarginRate' in config.lotto, false);
  assert.equal(STATUS.CHECK, '확인 필요');
  assert.equal(badTriggerConfig(config.lotto), false);
  // 예전 키는 있어도 아무 일도 하지 않는다.
  assert.equal(badTriggerConfig({ ...config.lotto, lowConfidenceMinMarginRate: 'x', triggerMinMarginRate: 'x' }), false);
});

test('a previous 로또 is dropped by a confident no-advantage, a repeated round or a 하 estimate', async () => {
  const confident = await evaluate(remainder(), { data: two(5, 1100) });
  assert.equal(keepPreviousLotto(confident, STATUS.LOTTO).status, STATUS.NOT);

  // 반복 공급의 아님은 신뢰도 하 추정이 있어도 이전 로또를 유지하지 않는다. 추정이 없을 때와 같다.
  const weakRound = await evaluate(remainder('합성단지 무순위(사후)(14차)'), { data: weakAt(10000) });
  assert.equal(weakRound.confidence, '하');
  assert.equal(keepPreviousLotto(weakRound, STATUS.LOTTO).status, STATUS.NOT);
  const noneRound = await evaluate(remainder('합성단지 무순위(사후)(14차)'), { data: [] });
  assert.equal(keepPreviousLotto(noneRound, STATUS.LOTTO).status, STATUS.NOT);

  // 신뢰도 하 아님도 이제 이전 로또를 유지하지 않는다. 조건 없는 공고도 같다.
  const weakPlain = await evaluate(apt(), { data: trades(5, 1100) });
  assert.equal(weakPlain.status, STATUS.NOT);
  assert.equal(weakPlain.confidence, '하');
  assert.equal(keepPreviousLotto(weakPlain, STATUS.LOTTO).status, STATUS.NOT);
});

test('a 하 estimate with a margin of 0 or less is 아님 for every trigger, whatever the rate', async () => {
  for (const notice of [remainder(), capped(), apt({ flags: { priceCap: false, publicDistrict: true } }), apt()]) {
    for (const margin of [-13000, -5000, -3000, -1, 0]) {
      const result = await evaluate(notice, { data: weakAt(margin) });
      assert.equal(result.confidence, '하');
      assert.equal(result.margin, margin);
      assert.equal(result.status, STATUS.NOT, `${margin}`);
      assert.equal(result.checkNote, undefined);
    }
  }
  const result = await evaluate(remainder(), { data: weakAt(-13000) });
  assert.equal(result.marginRate, -0.13);
  assert.ok(result.reason.startsWith('수도권 무순위·잔여세대 해당이나 시세 대비 이점 없음; 안전 마진 -1.3억'), result.reason);
});

test('a previous 로또 is dropped by a 하 trigger estimate, and the 아님 carries no stale flags', async () => {
  const result = await evaluate(remainder(), { data: weakAt(-13000) });
  const kept = keepPreviousLotto(result, STATUS.LOTTO);
  assert.equal(kept.status, STATUS.NOT);
  assert.equal(kept.reason, result.reason);
  // 하 신뢰도의 아님·확인 필요는 직접 만든 값으로도 유지 대상이 아니다.
  assert.equal(keepPreviousLotto({ status: STATUS.NOT, confidence: '하', reason: 'x' }, STATUS.LOTTO).status, STATUS.NOT);
  assert.equal(keepPreviousLotto({ status: STATUS.CHECK, confidence: '하', reason: 'x' }, STATUS.LOTTO).status, STATUS.CHECK);
});

// 주택형이 모두 신뢰도 하(각각 단지 1곳)인 조건형 공고. 059A는 5억, 084A는 15억이다.
// 059A: 마진 = amount - 50000 - 1500 - 550, 084A: 마진 = amount - 150000 - 1500 - 4950.
const weakPair = (amount59, amount84) => [
  ...trades(5, 0, { area: 59, amount: amount59, jibun: 'b1' }),
  ...trades(5, 0, { area: 84, amount: amount84, jibun: 'a1' }),
];
const pairModels = [{ houseType: '059A', area: 59, price: 50000 }, { houseType: '084A', area: 84, price: 150000 }];

test('with only 하 types every kind of notice looks at the largest margin', async () => {
  // 059A -3020(-6.04%), 084A -4500(-3%). 조건형이든 아니든 마진 금액이 큰 059A다.
  for (const notice of [remainder(), apt()]) {
    const result = await evaluate(notice, { models: pairModels, data: weakPair(49030, 151950) });
    assert.equal(result.confidence, '하');
    assert.equal(result.margin, -3020);
    assert.ok(result.reason.includes('(059A, 신뢰도 하)'), result.reason);
    assert.equal(result.status, STATUS.NOT);
  }
});

test('estimateBestMargin without a confident or qualifying type returns the largest margin', () => {
  const data = weakPair(49030, 151950);
  assert.equal(best(pairModels, data).houseType, '059A');
  assert.equal(best(pairModels, data, { preferConfident: true }).houseType, '059A');

  // 신뢰도 하는 마진이 아무리 커도 로또 조건을 넘지 못한다. 마진 금액이 큰 084A(3억 넘음)가 그대로 고른다.
  // 084A(20억): 240000 - 200000 - 1500 - 6600 = 31900. 059A(3억): 36800 - 30000 - 1500 - 330 = 4970.
  const richModels = [{ houseType: '059A', area: 59, price: 30000 }, { houseType: '084A', area: 84, price: 200000 }];
  const richData = [
    ...trades(5, 0, { area: 59, amount: 36800, jibun: 'b1' }),
    ...trades(5, 0, { area: 84, amount: 240000, jibun: 'a1' }),
  ];
  const rich = best(richModels, richData, { preferConfident: true });
  assert.equal(rich.houseType, '084A');
  assert.equal(rich.margin, 31900);
  assert.equal(rich.confidence, '하');
});

test('a repeated round with only 하 types is 아님, whatever the largest margin', async () => {
  const richModels = [{ houseType: '059A', area: 59, price: 30000 }, { houseType: '084A', area: 84, price: 200000 }];
  const richData = [
    ...trades(5, 0, { area: 59, amount: 36800, jibun: 'b1' }),
    ...trades(5, 0, { area: 84, amount: 240000, jibun: 'a1' }),
  ];
  const result = await evaluate(remainder('합성단지 무순위(사후)(14차)'), { models: richModels, data: richData });
  assert.equal(result.confidence, '하');
  assert.equal(result.margin, 31900);
  // 하 추정이라 확인 필요가 될 것을 반복 공급이 아님으로 만든다.
  assert.equal(result.status, STATUS.NOT);
  assert.equal(result.repeatedRound, 14);
});

// ---- 확인 필요(STATUS.CHECK): 마진은 양수인데 로또 조건에 못 미친 공고, 시세 추정이 없는 조건형 후보 ----

// 신뢰도 중(단지 2곳) 추정의 안전 마진을 정해 둔 거래. 분양가 10억이라 마진 = amount - 104800, 마진율 = 마진 / 100000.
const confidentAt = (marginManwon) => two(5, 0, { amount: 104800 + marginManwon });
const district = () => apt({ flags: { priceCap: false, publicDistrict: true } });

// 읍·면 주소인데 같은 읍·면 단지가 없어 시군구(다산동 단지 4곳)로 넓힌 추정. 신뢰도 하이고 마진율은 +27.5%다.
const namyangju = () => apt({ kind: 'remainder', houseSecd: '04', name: '합성단지 무순위', region: '경기', address: '경기도 남양주시 오남읍 양지리 1' });
const widenedData = () => ['d1', 'd2', 'd3', 'd4'].flatMap((jibun) => trades(5, 0, { umd: '다산동', jibun, amount: 132300 }));

test('a confident estimate under 1억 is 확인 필요 with the reason, at the threshold it is 로또', async () => {
  // 신뢰도 중, 마진 +700만원(분양가 10억의 +0.7%)
  for (const notice of [remainder(), capped(), district()]) {
    const thin = await evaluate(notice, { data: confidentAt(700) });
    assert.equal(thin.confidence, '중');
    assert.equal(thin.margin, 700);
    assert.equal(thin.marginRate, 0.007);
    assert.equal(thin.status, STATUS.CHECK);
    assert.ok(/^(수도권 무순위·잔여세대|분양가상한제 적용|공공주택지구) 해당이나 마진이 기준에 못 미침\(안전 마진 700만 원 < 10000만 원\); 안전 마진 0\.1억, 마진율 1%\(분양가 대비\) \(084A, 신뢰도 중\); /.test(thin.reason), thin.reason);
    assert.ok(thin.shortReason.endsWith('(안전 마진 700만 원 < 10000만 원); 안전 마진 0.1억, 마진율 1%(분양가 대비) (084A, 신뢰도 중)'), thin.shortReason);
    assert.ok(/^(수도권 무순위·잔여세대|분양가상한제 적용|공공주택지구) 해당이나 마진이 기준에 못 미침\(안전 마진 1\.0억 미만\)$/.test(thin.checkNote), thin.checkNote);
  }
  // 마진이 정확히 0이면 아님이다(0 이하).
  assert.equal((await evaluate(remainder(), { data: confidentAt(0) })).status, STATUS.NOT);
  assert.equal((await evaluate(remainder(), { data: confidentAt(9999) })).status, STATUS.CHECK);
  // 경계(1억)는 로또다. 그 위도 로또다.
  const edge = await evaluate(remainder(), { data: confidentAt(10000) });
  assert.equal(edge.marginRate, 0.1);
  assert.equal(edge.status, STATUS.LOTTO);
  assert.equal(edge.checkNote, undefined);
  assert.equal((await evaluate(remainder(), { data: confidentAt(10001) })).status, STATUS.LOTTO);
  assert.equal((await evaluate(remainder(), { data: confidentAt(50000) })).status, STATUS.LOTTO);
  // 음수 마진은 아님이다.
  const negative = await evaluate(remainder(), { data: confidentAt(-100) });
  assert.equal(negative.status, STATUS.NOT);
  assert.ok(negative.reason.startsWith('수도권 무순위·잔여세대 해당이나 시세 대비 이점 없음; '), negative.reason);
});

test('only the margin amount counts (1억), the margin rate no longer does (2026-12)', async () => {
  // 분양가 5억: 마진 9999만원은 마진율 20%이지만 1억 미만이다.
  const smallPrice = await evaluate(remainder(), { models: modelAt(50000), data: confidentFor(50000, 9999) });
  assert.equal(smallPrice.confidence, '중');
  assert.equal(smallPrice.margin, 9999);
  assert.ok(smallPrice.marginRate > 0.19);
  assert.equal(smallPrice.status, STATUS.CHECK);
  assert.ok(smallPrice.reason.includes('(안전 마진 9999만 원 < 10000만 원)'), smallPrice.reason);
  assert.ok(smallPrice.checkNote.endsWith('마진이 기준에 못 미침(안전 마진 1.0억 미만)'), smallPrice.checkNote);
  assert.equal((await evaluate(remainder(), { models: modelAt(50000), data: confidentFor(50000, 10000) })).status, STATUS.LOTTO);

  // 분양가 20억: 마진 19999만원은 마진율이 10% 미만(9.9995%)이지만 1억을 넘어 로또다. 예전(마진율 10% AND)에는 확인 필요였다.
  const bigPrice = await evaluate(remainder(), { models: modelAt(200000), data: confidentFor(200000, 19999) });
  assert.equal(bigPrice.margin, 19999);
  assert.ok(bigPrice.marginRate < 0.1);
  assert.equal(bigPrice.status, STATUS.LOTTO);
  assert.equal(bigPrice.checkNote, undefined);
  // 분양가 40억에 마진 3.2억(8%)도 로또다.
  const huge = await evaluate(remainder(), { models: modelAt(400000), data: confidentFor(400000, 32000) });
  assert.equal(huge.margin, 32000);
  assert.equal(huge.marginRate, 0.08);
  assert.equal(huge.status, STATUS.LOTTO);
});

test('every row of the outcome table, for a trigger candidate and for a plain 분양 notice', async () => {
  // [설명, 분양가, 거래 만드는 함수, 마진, 조건형 후보 결과, 일반 공고 결과]
  const rows = [
    ['중 exactly at 1억 and 10%', 100000, confidentFor, 10000, STATUS.LOTTO, STATUS.LOTTO],
    ['중 just below both', 100000, confidentFor, 9999, STATUS.CHECK, STATUS.CHECK],
    ['중 just below the amount only', 50000, confidentFor, 9999, STATUS.CHECK, STATUS.CHECK],
    ['중 below 10% but over 1억 (no rate condition)', 200000, confidentFor, 19999, STATUS.LOTTO, STATUS.LOTTO],
    ['중 at the amount and rate on a bigger price', 200000, confidentFor, 20000, STATUS.LOTTO, STATUS.LOTTO],
    ['상 at the thresholds', 100000, firmFor, 10000, STATUS.LOTTO, STATUS.LOTTO],
    ['상 with 4% (about 2,800만원)', 70000, firmFor, 2800, STATUS.CHECK, STATUS.CHECK],
    ['하 with a large positive margin', 100000, weakFor, 30000, STATUS.CHECK, STATUS.CHECK],
    ['하 with 27%', 100000, weakFor, 27000, STATUS.CHECK, STATUS.CHECK],
    ['하 with -3%', 100000, weakFor, -3000, STATUS.NOT, STATUS.NOT],
    ['하 with 0', 100000, weakFor, 0, STATUS.NOT, STATUS.NOT],
    ['중 with 0', 100000, confidentFor, 0, STATUS.NOT, STATUS.NOT],
    ['중 with a loss', 100000, confidentFor, -1, STATUS.NOT, STATUS.NOT],
    ['상 with a loss', 100000, firmFor, -5000, STATUS.NOT, STATUS.NOT],
  ];
  for (const [label, price, make, margin, trigger, plain] of rows) {
    const data = make(price, margin);
    const models = modelAt(price);
    const triggered = await evaluate(remainder('공고단지'), { models, data });
    assert.equal(triggered.margin, margin, label);
    assert.equal(triggered.status, trigger, `trigger: ${label}`);
    const notice = await evaluate(apt({ name: '공고단지' }), { models, data });
    assert.equal(notice.status, plain, `plain: ${label}`);
    // 확인 필요만 주간 메일용 사유를 가진다.
    assert.equal(triggered.checkNote !== undefined, trigger === STATUS.CHECK, label);
    assert.equal(notice.checkNote !== undefined, plain === STATUS.CHECK, label);
  }
  // 신뢰도는 상, 중, 하가 그대로 나온다.
  assert.equal((await evaluate(apt({ name: '공고단지' }), { models: modelAt(100000), data: firmFor(100000, 10000) })).confidence, '상');
  assert.equal((await evaluate(apt(), { models: modelAt(100000), data: confidentFor(100000, 10000) })).confidence, '중');
  assert.equal((await evaluate(apt(), { models: modelAt(100000), data: weakFor(100000, 10000) })).confidence, '하');
});

test('no estimate: a price-checked trigger (including 불법행위 재공급) is 확인 필요, a plain notice is 판별 불가', async () => {
  for (const data of [[], trades(4, 3000)]) {
    for (const notice of [remainder(), capped(), district(), apt({ kind: 'arbitrary', houseSecd: '' })]) {
      const overrides = notice.kind === 'arbitrary' ? { includeArbitrary: true } : {};
      const result = await evaluate(notice, { data, overrides });
      assert.equal(result.status, STATUS.CHECK);
      assert.equal(result.estimate, null);
      assert.equal(result.margin, null);
      assert.ok(result.checkNote.includes('시세 추정 없음(실거래 표본 부족)'), result.checkNote);
      assert.ok(!result.reason.includes('로또'), result.reason);
    }
    assert.equal((await evaluate(apt(), { data })).status, STATUS.UNDETERMINED);
    // 불법행위 재공급도 같다. 예전의 늘 로또 예외는 없다.
    const resupply = await evaluate(resupplyNotice(), { data });
    assert.equal(resupply.status, STATUS.CHECK);
    assert.ok(resupply.checkNote.includes('시세 추정 없음(실거래 표본 부족)'), resupply.checkNote);
  }
  // 시군구 코드를 찾지 못한 주소도 추정이 없는 것이다.
  const unmapped = await evaluate(apt({ kind: 'remainder', houseSecd: '04', address: '서울특별시 서구 어딘가' }), { data: trades(5, 3000) });
  assert.equal(unmapped.status, STATUS.CHECK);
  assert.ok(unmapped.reason.endsWith('시세 추정 없음(시군구 코드 미매핑)'), unmapped.reason);
});

test('a lotto valued from comparables in the whole 시군구 (2.16억, 37.8%) is capped to 하 by the evidence gate, and stays 로또 only with the gate off', async () => {
  // 하남 교산 A-2 사후 검증 사례를 합성 값으로 옮겼다. 교산동에는 거래가 없어 하남시 전체 단지로 쟀다.
  // 근거 약함 게이트(market.evidenceGate): 시군구 범위이고 공고 동 소속 단지가 0/2라 신뢰도를 하로 묶는다. 마진은 그대로이고 판정은 확인 필요다.
  const price = 57100;
  // 교산동 거래는 다른 평형 한 건뿐이다(공고 동이 거래 자료에 있어 동을 모르는 것으로 바꾸지 않는다, repairDong).
  const data = [...trades(5, 0, { umd: '풍산동', jibun: 'h1', amount: amountFor(price, 21600) }), ...trades(5, 0, { umd: '망월동', jibun: 'h2', amount: amountFor(price, 21600) }), { amount: 30000, area: 30, umd: '교산동', jibun: 'g1', buildYear: 2026 }];
  const home = apt({ region: '경기', address: '경기도 하남시 교산동 1', flags: { priceCap: true, publicDistrict: true } });
  const gated = await evaluate(home, { models: modelAt(price), data });
  assert.equal(gated.confidence, '하');
  assert.equal(gated.margin, 21600);
  assert.equal(gated.status, STATUS.CHECK);
  assert.ok(gated.reason.includes('근거 약함(공고 동 소속 비교 단지 1/3 미만, 시군구 범위)'), gated.reason);
  assert.ok(gated.reason.includes('\n시세 출처: 대체(비교 단지) 시군구 2곳 10건'), gated.reason);
  assert.equal(gated.evidence.gate.join(','), 'localShare,scope');
  const ungated = (notice) => evaluateLotto(notice, {
    config: { ...config, market: { ...config.market, evidenceGate: { ...config.market.evidenceGate, enabled: false } } },
    today,
    getModels: async () => modelAt(price),
    getTrades: async () => data,
  });
  for (const notice of [home, apt({ ...home, flags: { priceCap: false, publicDistrict: false } })]) {
    const result = await ungated(notice);
    assert.equal(result.confidence, '중');
    assert.equal(result.margin, 21600);
    assert.ok(Math.abs(result.marginRate - 0.378) < 0.001, String(result.marginRate));
    assert.equal(result.status, STATUS.LOTTO);
    assert.ok(result.reason.includes('시군구'), result.reason);
    assert.ok(!result.reason.includes('비교 범위 확대(시군구)') || result.status === STATUS.LOTTO);
  }
});

test('a false positive (하, +27%, widened scope) is 확인 필요, not 로또', async () => {
  const town = await evaluate(namyangju(), { data: widenedData() });
  assert.equal(town.confidence, '하');
  assert.equal(town.marginRate, 0.275);
  assert.equal(town.status, STATUS.CHECK);
  assert.ok(town.reason.includes('비교 범위 확대(같은 읍·면 단지 없어 시군구)'), town.reason);
  // 조건 없는 공고도 같다.
  const plain = await evaluate(apt({ ...namyangju(), kind: 'apt', houseSecd: '01' }), { data: widenedData() });
  assert.equal(plain.confidence, '하');
  assert.equal(plain.status, STATUS.CHECK);
  assert.equal(keepPreviousLotto(plain, STATUS.LOTTO).status, STATUS.CHECK);
});

test('a 하 trigger estimate with a positive margin is 확인 필요, even with a large margin rate', async () => {
  // 마진율 +10%, 하
  const mild = await evaluate(remainder(), { data: weakAt(10000) });
  assert.equal(mild.confidence, '하');
  assert.equal(mild.marginRate, 0.1);
  assert.equal(mild.status, STATUS.CHECK);
  assert.ok(mild.reason.startsWith('수도권 무순위·잔여세대 해당이나 시세 근거가 약함(신뢰도 하); 안전 마진 1.0억'), mild.reason);
  assert.ok(mild.shortReason.endsWith('시세 근거가 약함(신뢰도 하); 안전 마진 1.0억, 마진율 10%(분양가 대비) (084A, 신뢰도 하)'), mild.shortReason);
  assert.equal(mild.checkNote, '수도권 무순위·잔여세대 해당이나 시세 근거가 약함');
  // 마진율 +27.5%도 확인 필요다. 비교 범위를 넓히지 않았으면 범위 말은 없다.
  const rich = await evaluate(remainder(), { data: weakAt(27500) });
  assert.equal(rich.status, STATUS.CHECK);
  assert.ok(!rich.reason.includes('비교 범위 확대'), rich.reason);
  // 마진이 0을 넘으면 아주 작아도 확인 필요다. 신뢰도 하 추정은 근거 자체가 약하다.
  assert.equal((await evaluate(remainder(), { data: weakAt(1) })).status, STATUS.CHECK);
  // 다른 조건형 공고도 같다.
  for (const notice of [capped(), district()]) assert.equal((await evaluate(notice, { data: weakAt(10000) })).status, STATUS.CHECK);
});

test('a 하 estimate from a widened scope says so in the reason (읍·면 example)', async () => {
  const town = await evaluate(namyangju(), { data: widenedData() });
  assert.equal(town.confidence, '하');
  assert.equal(town.marginRate, 0.275);
  assert.equal(town.status, STATUS.CHECK);
  // 읍·면 공고를 시군구 전체로 잰 추정(townWide)은 마진이 커도 근거 약함·큰 마진 알림 대상이 아니다.
  assert.ok(town.reason.startsWith('수도권 무순위·잔여세대 해당이나 시세 근거가 약함(신뢰도 하, 비교 범위 확대(같은 읍·면 단지 없어 시군구)); 안전 마진 2.8억'), town.reason);
  assert.equal(town.weakEvidenceAlert, undefined);
  assert.equal(town.checkNote, '수도권 무순위·잔여세대 해당이나 시세 근거가 약함(비교 범위 확대(같은 읍·면 단지 없어 시군구))');
  // 근거 문구에 기존 읍·면 설명도 그대로 있다.
  assert.ok(town.reason.includes('같은 읍·면 단지를 찾지 못해 신뢰도 하'));

  // 동 주소가 같은 법정동 거래가 없어 시군구로 넓힌 경우도 범위를 적는다.
  const dong = await evaluate(remainder(), { data: [...trades(5, 0, { umd: '삼성동', amount: 132300 }), { amount: 30000, area: 30, umd: '역삼동', jibun: 'y1', buildYear: 2026 }] });
  assert.equal(dong.confidence, '하');
  assert.equal(dong.status, STATUS.CHECK);
  assert.ok(dong.reason.startsWith('수도권 무순위·잔여세대 해당이나 시세 근거가 약함(신뢰도 하, 비교 범위 확대(시군구)); '), dong.reason);
});

test('불법행위 재공급 is judged like every other trigger, and only the config switch makes it 로또 whatever the evidence', async () => {
  const resupply = resupplyNotice();
  const expected = [[confidentAt(700), STATUS.CHECK], [weakAt(27500), STATUS.CHECK], [weakAt(10000), STATUS.CHECK], [weakAt(-13000), STATUS.NOT], [[], STATUS.CHECK], [confidentAt(15000), STATUS.LOTTO]];
  for (const [data, status] of expected) assert.equal((await evaluate(resupply, { data })).status, status);
  // 재공급의 가격 확인을 끄면 늘 로또다(설정으로만 가능하다).
  const off = { triggerPriceCheck: { ...config.lotto.triggerPriceCheck, resupply: false } };
  for (const [data] of expected) {
    const result = await evaluate(resupply, { data, overrides: off });
    assert.equal(result.status, STATUS.LOTTO);
    assert.equal(result.checkNote, undefined);
  }
  const checked = { triggerPriceCheck: { ...config.lotto.triggerPriceCheck, resupply: true } };
  assert.equal((await evaluate(resupply, { data: confidentAt(700), overrides: checked })).status, STATUS.CHECK);
  // 무순위의 가격 확인을 끄면 확인 필요 규칙도 꺼져 시세와 무관하게 로또다.
  const unchecked = { triggerPriceCheck: { ...config.lotto.triggerPriceCheck, remainder: false } };
  for (const data of [confidentAt(700), weakAt(27500), []]) assert.equal((await evaluate(remainder(), { data, overrides: unchecked })).status, STATUS.LOTTO);
});

test('a repeated round beats 확인 필요: the candidate becomes 아님, and only a real 로또 stays 로또', async () => {
  const repeated = remainder('합성단지 무순위(사후)(14차)');
  const thin = await evaluate(repeated, { data: confidentAt(700) });
  assert.equal(thin.confidence, '중');
  assert.equal(thin.status, STATUS.NOT);
  assert.equal(thin.repeatedRound, 14);
  assert.equal(thin.checkNote, undefined);
  assert.ok(thin.reason.startsWith('수도권 무순위·잔여세대 14차 반복 공급; 안전 마진 0.1억'), thin.reason);

  const weak = await evaluate(repeated, { data: weakAt(10000) });
  assert.equal(weak.confidence, '하');
  assert.equal(weak.status, STATUS.NOT);
  assert.equal(weak.repeatedRound, 14);

  // 반복 공급은 같은 단지 거래로 1억을 넘을 때만 로또다. 신뢰도 중의 비교 단지 추정으로 넘으면 아님이다.
  assert.equal((await evaluate(repeated, { data: sameAt(15000) })).status, STATUS.LOTTO);
  const comparables = await evaluate(repeated, { data: confidentAt(15000) });
  assert.equal(comparables.status, STATUS.NOT);
  assert.equal(comparables.repeatedRound, 14);
  // 기준 차수 미만(2차)이면 같은 추정이 확인 필요다.
  const second = remainder('합성단지 무순위(사후)(2차)');
  assert.equal((await evaluate(second, { data: confidentAt(700) })).status, STATUS.CHECK);
  assert.equal((await evaluate(second, { data: weakAt(10000) })).status, STATUS.CHECK);
  // 차수 규칙을 끄면 반복 공급도 확인 필요다.
  assert.equal((await evaluate(repeated, { data: confidentAt(700), overrides: { remainderMaxRound: null } })).status, STATUS.CHECK);
});

test('a previous 로또 that becomes 확인 필요 or 아님 is demoted, only 판별 불가 and lookup failures are kept', async () => {
  const thin = await evaluate(remainder(), { data: confidentAt(700) });
  assert.equal(thin.status, STATUS.CHECK);
  assert.equal(keepPreviousLotto(thin, STATUS.LOTTO).status, STATUS.CHECK);
  assert.equal(keepPreviousLotto(thin, STATUS.LOTTO).reason, thin.reason);
  const weak = await evaluate(remainder(), { data: weakAt(10000) });
  assert.equal(weak.confidence, '하');
  assert.equal(keepPreviousLotto(weak, STATUS.LOTTO).status, STATUS.CHECK);
  assert.equal(keepPreviousLotto(thin, STATUS.CHECK).status, STATUS.CHECK);
  // 하 → 아님도 같다(예전의 신뢰도 하 보호는 없다).
  const lost = await evaluate(remainder(), { data: weakAt(-3000) });
  assert.equal(lost.status, STATUS.NOT);
  assert.equal(keepPreviousLotto(lost, STATUS.LOTTO).status, STATUS.NOT);
  // 자료가 없어 추정이 없는 확인 필요도 시세로 정한 판정이라 유지하지 않는다.
  const none = await evaluate(remainder(), { data: [] });
  assert.equal(none.status, STATUS.CHECK);
  assert.equal(keepPreviousLotto(none, STATUS.LOTTO).status, STATUS.CHECK);
  // 직접 만든 값으로도 같다.
  assert.equal(keepPreviousLotto({ status: STATUS.CHECK, confidence: '하', reason: 'x' }, STATUS.LOTTO).status, STATUS.CHECK);

  // 자료가 없어 모르는 판별 불가(실거래 표본 부족)와 미매핑은 유지하지 않는다. 유지하면 로또가 영영 남아 알림이 간다.
  const undetermined = await evaluate(apt(), { data: [] });
  assert.equal(undetermined.status, STATUS.UNDETERMINED);
  assert.equal(undetermined.lookupFailed, undefined);
  assert.equal(keepPreviousLotto(undetermined, STATUS.LOTTO).status, STATUS.UNDETERMINED);
  const unmapped = await evaluate(apt({ address: '서울특별시 서구 어딘가' }), { data: trades(5, 3000) });
  assert.equal(unmapped.reason, '시군구 코드 미매핑');
  assert.equal(keepPreviousLotto(unmapped, STATUS.LOTTO).status, STATUS.UNDETERMINED);
  // 주택형이 null로 와도(예외 없음) 자료가 없는 것이다.
  const noModels = await evaluateLotto(apt(), { config, today, getModels: async () => null, getTrades: async () => [] });
  assert.equal(noModels.status, STATUS.UNDETERMINED);
  assert.equal(noModels.lookupFailed, undefined);
  assert.equal(keepPreviousLotto(noModels, STATUS.LOTTO).status, STATUS.UNDETERMINED);
  // 조회가 예외로 실패해 모르는 것이면 조건 없는 공고도 유지한다. 주택형 조회 실패, 실거래 조회 실패 모두다.
  const failedTrades = await evaluateLotto(apt(), { config, today, getModels: async () => modelAt(100000), getTrades: async () => { throw new Error('x'); }, onError: () => {} });
  assert.equal(failedTrades.status, STATUS.UNDETERMINED);
  assert.equal(failedTrades.lookupFailed, true);
  const keptUndetermined = keepPreviousLotto(failedTrades, STATUS.LOTTO);
  assert.equal(keptUndetermined.status, STATUS.LOTTO);
  assert.ok(keptUndetermined.reason.startsWith('이전 판별 유지 (이번 실행: '), keptUndetermined.reason);
  const failedModels = await evaluateLotto(apt(), { config, today, getModels: async () => { throw new Error('x'); }, getTrades: async () => [], onError: () => {} });
  assert.equal(failedModels.lookupFailed, true);
  assert.equal(keepPreviousLotto(failedModels, STATUS.LOTTO).status, STATUS.LOTTO);
  // 3차 이상 무순위도 일시적인 조회 실패로는 아님으로 내려가지 않는다(반복 공급 규칙보다 먼저 본다).
  const failedRoundTrades = await evaluateLotto(remainder('합성단지(14차)'), { config, today, getModels: async () => modelAt(100000), getTrades: async () => { throw new Error('x'); }, onError: () => {} });
  assert.equal(failedRoundTrades.status, STATUS.CHECK);
  assert.equal(failedRoundTrades.lookupFailed, true);
  assert.equal(keepPreviousLotto(failedRoundTrades, STATUS.LOTTO).status, STATUS.LOTTO);
  // 직접 만든 판별 불가는 lookupFailed가 없으면 유지하지 않는다.
  assert.equal(keepPreviousLotto({ status: STATUS.UNDETERMINED, reason: 'x' }, STATUS.LOTTO).status, STATUS.UNDETERMINED);
  const failed = await evaluateLotto(remainder(), {
    config,
    today,
    getModels: async () => modelAt(100000),
    getTrades: async () => { throw new Error('x'); },
    onError: () => {},
  });
  assert.equal(failed.status, STATUS.CHECK);
  assert.equal(failed.lookupFailed, true);
  assert.equal(keepPreviousLotto(failed, STATUS.LOTTO).status, STATUS.LOTTO);
  assert.equal(keepPreviousLotto(failed, STATUS.NOT).status, STATUS.CHECK);
  assert.equal(keepPreviousLotto(failed, null).status, STATUS.CHECK);
});

test('an empty trade lookup is counted softly, and only when the lookup returned no rows', async () => {
  const run = async (data, notice = apt()) => {
    const soft = [];
    const result = await evaluateLotto(notice, {
      config,
      today,
      getModels: async () => modelAt(100000),
      getTrades: async () => data,
      onSoft: (kind) => soft.push(kind),
    });
    return { result, soft };
  };
  assert.deepEqual((await run([])).soft, ['trade_lookup_empty']);
  assert.deepEqual((await run([], remainder())).soft, ['trade_lookup_empty']);
  // 표본이 모자라도 거래가 있으면 세지 않는다.
  assert.deepEqual((await run(trades(2, 1000))).soft, []);
  assert.deepEqual((await run(trades(5, 1000))).soft, []);
  // 지역 밖 공고와 시군구 코드를 찾지 못한 공고는 조회하지 않아 세지 않는다.
  assert.deepEqual((await run([], apt({ address: '서울특별시 서구 어딘가' }))).soft, []);
  assert.deepEqual((await run([], apt({ region: '부산' }))).soft, []);
});

// ---- 조회 실패로 낮아진 신뢰도는 판정을 바꾸지 않는다 ----

// 분양권 조회가 실패하거나 역 정보 조회가 실패한 실행. 신뢰도 중 추정이 하로 내려간다.
const evaluateWith = (notice, { data, models = [{ houseType: '084A', area: 84, price: 100000 }], presale, aptInfo, walkMinutes = null, overrides = {} }) => evaluateLotto(notice, {
  config: { ...config, lotto: { ...config.lotto, ...overrides } },
  today,
  getModels: async () => models,
  getTrades: async () => data,
  getPresale: presale,
  aptInfo,
  walkMinutes,
});
const presaleDown = async () => { throw new Error('presale down'); };
// 공동주택 목록 조회가 AppError로 실패하면 역 정보가 없는 것으로 본다(src/lotto.js의 resolveStations).
const aptInfoDown = { getDirectory: async () => { throw new AppError('apt_info_down'); }, getStation: async () => null };

test('a presale lookup failure lowers the shown confidence but not the decision of a 중 trigger 로또', async () => {
  const ok = await evaluateWith(remainder(), { data: confidentAt(15000), presale: async () => ({ rows: [], ok: true }) });
  assert.equal(ok.confidence, '중');
  assert.equal(ok.status, STATUS.LOTTO);

  const down = await evaluateWith(remainder(), { data: confidentAt(15000), presale: presaleDown });
  assert.equal(down.confidence, '하');
  assert.equal(down.marginRate, 0.15);
  assert.equal(down.status, STATUS.LOTTO);
  assert.ok(down.reason.split('\n')[0].endsWith('; 분양권·역 정보 조회 실패로 신뢰도를 하로 낮췄으나 중 기준으로 판정'), down.reason);
  assert.ok(!down.shortReason.includes('조회 실패'));
  // 새 공고도, 저장된 로또도 같다. 저장된 로또는 유지가 아니라 이번 판정 그대로 로또다.
  assert.equal(keepPreviousLotto(down, STATUS.LOTTO).status, STATUS.LOTTO);
  assert.equal(keepPreviousLotto(down, STATUS.LOTTO).reason, down.reason);
  assert.equal(keepPreviousLotto(down, STATUS.NOT).status, STATUS.LOTTO);
  // 같은 날 다른 조건형 공고와 조건 없는 공고도 같다.
  for (const notice of [capped(), district(), apt()]) assert.equal((await evaluateWith(notice, { data: confidentAt(15000), presale: presaleDown })).status, STATUS.LOTTO);

  // 중 기준으로 보면 마진이 모자라거나 음수인 공고는 조회 실패와 상관없이 같은 판정이다.
  assert.equal((await evaluateWith(remainder(), { data: confidentAt(700), presale: presaleDown })).status, STATUS.CHECK);
  const negative = await evaluateWith(remainder(), { data: confidentAt(-3000), presale: presaleDown });
  assert.equal(negative.status, STATUS.NOT);
  // 반복 공급은 비교 단지 추정으로 로또가 되지 않는다(같은 단지 거래만). 조회 실패와 상관없이 아님이다.
  assert.equal((await evaluateWith(remainder('합성단지 무순위(사후)(14차)'), { data: confidentAt(15000), presale: presaleDown })).status, STATUS.NOT);
});

test('a station lookup failure lowers the shown confidence but not the decision of a 중 trigger 로또', async () => {
  const run = (data, extra = {}) => evaluateWith(remainder(), { data, aptInfo: aptInfoDown, walkMinutes: 5, ...extra });
  const down = await run(confidentAt(15000));
  assert.equal(down.stationState, 'noData');
  assert.equal(down.confidence, '하');
  assert.equal(down.status, STATUS.LOTTO);
  assert.ok(down.reason.split('\n')[0].endsWith('; 분양권·역 정보 조회 실패로 신뢰도를 하로 낮췄으나 중 기준으로 판정'), down.reason);
  assert.equal(keepPreviousLotto(down, STATUS.LOTTO).status, STATUS.LOTTO);
  // 역 정보 조회가 실패한 날에도 마진이 모자라면 확인 필요다.
  assert.equal((await run(confidentAt(700))).status, STATUS.CHECK);
  // 조회에 실패한 것이 아니라 비교 단지에 역 정보가 없는 경우(실패 아님)는 자료 문제라 신뢰도 하로 본다.
  const noStation = await evaluateWith(remainder(), { data: confidentAt(15000), aptInfo: { getDirectory: async () => [], getStation: async () => null }, walkMinutes: 5 });
  assert.equal(noStation.confidence, '하');
  assert.equal(noStation.status, STATUS.CHECK);
});

test('a lookup failure does not rescue a 하 estimate that is 하 for data reasons', async () => {
  // 읍·면 단지를 못 찾아 시군구로 넓힌 추정은 조회와 상관없이 하다.
  const town = await evaluateWith(namyangju(), { data: widenedData(), presale: presaleDown });
  assert.equal(town.confidence, '하');
  assert.equal(town.status, STATUS.CHECK);
  assert.ok(!town.reason.includes('조회 실패'));
  // 비교 단지 1곳(표본이 모자란 하)도 그대로 확인 필요다.
  const one = await evaluateWith(remainder(), { data: weakAt(10000), presale: presaleDown });
  assert.equal(one.confidence, '하');
  assert.equal(one.status, STATUS.CHECK);
});

test('a 하 estimate without a parsable 법정동 is not described as a widened scope', async () => {
  // 동을 읽지 못한 주소는 처음부터 시군구로 본다. 더 좁은 범위를 보지 않았으니 범위를 넓혔다고 쓰지 않는다.
  const noDong = await evaluate(apt({ kind: 'remainder', houseSecd: '04', name: '합성단지 무순위', address: '서울특별시 강남구 1' }), { data: trades(5, 0, { umd: '삼성동', amount: 132300 }) });
  assert.equal(noDong.confidence, '하');
  assert.equal(noDong.status, STATUS.CHECK);
  assert.ok(noDong.reason.startsWith('수도권 무순위·잔여세대 해당이나 시세 근거가 약함(신뢰도 하); '), noDong.reason);
  assert.equal(noDong.checkNote, '수도권 무순위·잔여세대 해당이나 시세 근거가 약함');
  // 법정동을 읽었는데 그 동에 같은 평형 거래가 없어 넓힌 경우는 그대로 적는다.
  const dong = await evaluate(remainder(), { data: [...trades(5, 0, { umd: '삼성동', amount: 132300 }), { amount: 30000, area: 30, umd: '역삼동', jibun: 'y1', buildYear: 2026 }] });
  assert.ok(dong.reason.includes('비교 범위 확대(시군구)'), dong.reason);
});

test('the shortfall reason states the amount in 만 원 so 9,999만 원 never reads as equal to 1억', async () => {
  // 분양가 20억, 마진 9999만원. 마진율 조건이 없어 마진율은 사유에 나오지 않는다.
  const near = await evaluate(remainder(), { models: modelAt(200000), data: confidentFor(200000, 9999) });
  assert.equal(near.status, STATUS.CHECK);
  assert.ok(near.reason.startsWith('수도권 무순위·잔여세대 해당이나 마진이 기준에 못 미침(안전 마진 9999만 원 < 10000만 원); '), near.reason);
  // 분양가 20억, 마진 19960만원(9.98%)은 이제 로또다.
  assert.equal((await evaluate(remainder(), { models: modelAt(200000), data: confidentFor(200000, 19960) })).status, STATUS.LOTTO);
});

test('with only 중 types the type that meets 1억 is picked, the largest margin among those that meet it', async () => {
  // 084A(30억): 마진 28000만원(9.3%), 059A(5억): 마진 10500만원(21%). 마진율 조건이 없어 둘 다 넘고 마진이 큰 084A다.
  const models = [{ houseType: '084A', area: 84, price: 300000 }, { houseType: '059A', area: 59, price: 50000 }];
  const data = [...two(5, 0, { area: 84, amount: amountFor(300000, 28000) }), ...two(5, 0, { area: 59, amount: amountFor(50000, 10500) })];
  for (const notice of [remainder(), apt()]) {
    const picked = await evaluate(notice, { models, data });
    assert.equal(picked.confidence, '중');
    assert.ok(picked.reason.includes('(084A, 신뢰도 중)'), picked.reason);
    assert.equal(picked.margin, 28000);
    assert.equal(picked.status, STATUS.LOTTO);
  }
  // 기준을 넘는 주택형이 없으면 마진 금액이 큰 주택형이고 확인 필요다.
  const none = await evaluate(remainder(), { models, data: [...two(5, 0, { area: 84, amount: amountFor(300000, 9500) }), ...two(5, 0, { area: 59, amount: amountFor(50000, 9000) })] });
  assert.ok(none.reason.includes('(084A, 신뢰도 중)'), none.reason);
  assert.equal(none.status, STATUS.CHECK);
});

// ---- 구로 나뉜 시의 주소: 구 코드마다 조회해 합친다 ----

const bucheon = (extra = {}) => apt({ region: '경기', address: '경기도 부천시 대장동 일원', flags: { priceCap: true, publicDistrict: false }, ...extra });

test('a 부천 address without a 구 asks for each 구 code and merges the trades into one estimate', async () => {
  const asked = [];
  // 거래가 구마다 흩어져 있다. 한 코드만 보면 단지 1곳(신뢰도 하)이지만 합치면 단지 2곳(신뢰도 중)이다.
  const byCode = {
    41192: trades(5, 2200, { umd: '대장동', jibun: 'b1' }),
    41194: trades(5, 2200, { umd: '대장동', jibun: 'b2' }),
    41196: [],
  };
  const result = await evaluateLotto(bucheon(), {
    config,
    today,
    getModels: async () => modelAt(100000),
    getTrades: async (code, months) => { asked.push(code); assert.equal(months.length, config.lotto.tradeMonths); return byCode[code]; },
  });
  // 구 없는 시 코드(41190)는 부르지 않는다.
  assert.deepEqual([...new Set(asked)], ['41192', '41194', '41196']);
  assert.equal(result.confidence, '중');
  assert.equal(result.estimate, 184800);
  assert.equal(result.status, STATUS.LOTTO);
  assert.ok(result.reason.includes('법정동'), result.reason);
});

test('a 구 address asks for one code, and a failing 구 code makes the whole lookup a failure', async () => {
  const asked = [];
  await evaluateLotto(bucheon({ address: '경기도 부천시 원미구 중동 1' }), {
    config,
    today,
    getModels: async () => modelAt(100000),
    getTrades: async (code) => { asked.push(code); return []; },
  });
  assert.deepEqual([...new Set(asked)], ['41192']);

  const errors = [];
  const failed = await evaluateLotto(bucheon(), {
    config,
    today,
    getModels: async () => modelAt(100000),
    getTrades: async (code) => { if (code === '41194') throw new Error('x'); return trades(5, 2200, { umd: '대장동' }); },
    onError: (kind) => errors.push(kind),
  });
  assert.equal(errors.length, 1);
  assert.equal(failed.status, STATUS.CHECK);
  assert.equal(failed.lookupFailed, true);
  assert.ok(failed.reason.includes('실거래 조회 실패'), failed.reason);
  // 이 경우 저장된 로또는 유지한다.
  assert.equal(keepPreviousLotto(failed, STATUS.LOTTO).status, STATUS.LOTTO);
});

test('presale rows and the 단지 목록 of every 구 code are read for a 부천 address', async () => {
  const presaleAsked = [];
  const directoryAsked = [];
  const result = await evaluateLotto(bucheon(), {
    config,
    today,
    getModels: async () => modelAt(100000),
    getTrades: async () => two(5, 2200, { umd: '대장동' }),
    getPresale: async (code) => { presaleAsked.push(code); return { rows: [], ok: true }; },
    aptInfo: {
      getDirectory: async (code) => { directoryAsked.push(code); return []; },
      getStation: async () => null,
    },
    walkMinutes: 5,
  });
  assert.deepEqual([...new Set(presaleAsked)], ['41192', '41194', '41196']);
  assert.deepEqual(directoryAsked, ['41192', '41194', '41196']);
  // 비교 단지에 역 정보가 없어 신뢰도 하(자료 문제)지만, 대장동 비교 단지만 쓴 깨끗한 근거이고 보수 시세를 15% 더 깎아도 마진이 1억을 넘어
  // 근거 충분(스트레스 검사)이라 로또다. 조회한 구 코드를 확인하는 것이 이 테스트의 요점이다.
  assert.equal(result.confidence, '하');
  assert.equal(result.evidenceSufficient, true);
  assert.equal(result.status, STATUS.LOTTO);
  // 한 구의 분양권 조회가 실패하면 신뢰도만 낮추고 추정은 한다. 조회 실패라 판정은 중 기준 그대로다.
  const down = await evaluateLotto(bucheon(), {
    config,
    today,
    getModels: async () => modelAt(100000),
    getTrades: async () => two(5, 2200, { umd: '대장동' }),
    getPresale: async (code) => { if (code === '41194') throw new Error('x'); return { rows: [], ok: true }; },
  });
  assert.equal(down.confidence, '하');
  assert.equal(down.status, STATUS.LOTTO);
});

// ---- 구 코드가 모두 비면 구 없는 시 코드로 한 번 더 (화성), 구를 알 수 없는 주소의 구 선택 (성남) ----

const hwaseong = (extra = {}) => apt({ region: '경기', address: '경기도 화성시 봉담읍 1', flags: { priceCap: true, publicDistrict: false }, ...extra });
const withCodes = async (notice, byCode, extra = {}) => {
  const asked = [];
  const presaleAsked = [];
  const soft = [];
  const result = await evaluateLotto(notice, {
    config,
    today,
    getModels: async () => modelAt(100000),
    getTrades: async (code) => { asked.push(code); return byCode[code] ?? []; },
    getPresale: async (code) => { presaleAsked.push(code); return { rows: [], ok: true }; },
    onSoft: (kind) => soft.push(kind),
    ...extra,
  });
  return { result, asked, presaleAsked, soft };
};

test('child codes are read first, the parent code only when they are all empty, and never together', async () => {
  const rows = two(5, 2200, { umd: '봉담읍' });
  // 구 코드에 거래가 있으면 구 없는 시 코드(41590)는 부르지 않는다.
  const children = await withCodes(hwaseong(), { 41593: rows });
  assert.deepEqual([...new Set(children.asked)], ['41591', '41593', '41595', '41597']);
  assert.equal(children.result.status, STATUS.LOTTO);
  assert.deepEqual(children.soft, []);
  assert.deepEqual([...new Set(children.presaleAsked)], ['41593']);

  // 구 코드가 모두 비고 구 없는 시 코드에 거래가 있으면 그것으로 판정한다. 분양권도 그 코드로 읽고, soft도 없다.
  const parent = await withCodes(hwaseong(), { 41590: rows });
  assert.deepEqual([...new Set(parent.asked)], ['41591', '41593', '41595', '41597', '41590']);
  assert.equal(parent.result.estimate, 184800);
  assert.equal(parent.result.status, STATUS.LOTTO);
  assert.deepEqual(parent.presaleAsked, ['41590']);
  assert.deepEqual(parent.soft, []);

  // 부천도 같다. 구 코드가 비면 41190을 한 번 더 본다.
  const bucheonParent = await withCodes(bucheon(), { 41190: rows.map((row) => ({ ...row, umd: '대장동' })) });
  assert.equal(bucheonParent.result.status, STATUS.LOTTO);
  assert.deepEqual(bucheonParent.asked.slice(-2), ['41196', '41190']);

  // 둘 다 비면 그때만 soft로 센다(한 번). 분양권은 구 코드로만 읽는다.
  const empty = await withCodes(hwaseong(), {});
  assert.deepEqual(empty.soft, ['trade_lookup_empty']);
  assert.equal(empty.result.status, STATUS.CHECK);
  assert.deepEqual(empty.presaleAsked, ['41591', '41593', '41595', '41597']);
});

test('a 성남 address without a 구 keeps only the 구 whose trades contain its 법정동', async () => {
  const notice = apt({ region: '경기', address: '경기도 성남시 신흥동 1', flags: { priceCap: true, publicDistrict: false } });
  const byCode = {
    // 수정구: 신흥동의 두 단지. 중원구: 다른 동의 싼 단지. 분당구: 다른 동의 비싼 단지.
    41131: two(5, 2200, { umd: '신흥동' }),
    41133: trades(5, 500, { umd: '상대원동', jibun: 'c1' }),
    41135: trades(5, 5000, { umd: '정자동', jibun: 'd1' }),
  };
  const { result, presaleAsked } = await withCodes(notice, byCode);
  // 수정구 거래만 쓴다. 다른 구가 섞이면 추정이 달라진다.
  assert.equal(result.estimate, 184800);
  assert.equal(result.confidence, '중');
  assert.equal(result.status, STATUS.LOTTO);
  assert.ok(!result.reason.includes('구 없는 주소라'), result.reason);
  assert.deepEqual([...new Set(presaleAsked)], ['41131']);
});

test('a 성남 address whose 법정동 is in no 구 uses every 구 but lowers the confidence one level and says so', async () => {
  const notice = apt({ region: '경기', address: '경기도 성남시 신흥동 1', flags: { priceCap: true, publicDistrict: false } });
  // 비교 단지가 분당구에만 있다(수정구 주소에 분당구 거래뿐).
  const onlyBundang = { 41135: two(5, 2200, { umd: '정자동' }) };
  const { result, presaleAsked } = await withCodes(notice, onlyBundang);
  // 같은 거래라도 구가 맞지 않아 중이 아니라 하다. 마진이 커도 확인 필요다.
  assert.equal(result.confidence, '하');
  assert.equal(result.status, STATUS.CHECK);
  assert.ok(result.reason.includes('구 없는 주소라 구 전체 합산'), result.reason);
  assert.ok(result.checkNote.includes('구 없는 주소라 구 전체 합산'), result.checkNote);
  assert.deepEqual([...new Set(presaleAsked)], ['41131', '41133', '41135']);

  // 같은 거래라도 구가 있는 주소(분당구 정자동)는 낮추지 않는다.
  const bundangAddress = apt({ region: '경기', address: '경기도 성남시 분당구 정자동 1', flags: { priceCap: true, publicDistrict: false } });
  const direct = await withCodes(bundangAddress, onlyBundang);
  assert.equal(direct.result.confidence, '중');
  assert.equal(direct.result.status, STATUS.LOTTO);

  // 법정동을 읽지 못한 주소(동이 없음)는 위치를 몰라 모든 구를 합치되 낮추지 않는다.
  const noDong = apt({ region: '경기', address: '경기도 성남시 일원', flags: { priceCap: true, publicDistrict: false } });
  const flat = await withCodes(noDong, onlyBundang);
  assert.ok(!flat.result.reason.includes('구 없는 주소라'), flat.result.reason);
  // 다만 근거 약함 게이트가 공고 법정동을 읽지 못한 비교 단지 추정을 하로 묶는다. 게이트를 끄면 중이다.
  assert.equal(flat.result.confidence, '하');
  assert.ok(flat.result.reason.includes('근거 약함(공고 법정동을 읽지 못함'), flat.result.reason);
  const flatUngated = await withCodes(noDong, onlyBundang, { config: { ...config, market: { ...config.market, evidenceGate: { enabled: false } } } });
  assert.equal(flatUngated.result.confidence, '중');
});

test('a 택지지구 name is not a 구: the address fans out to every 구 code', async () => {
  const asked = [];
  await evaluateLotto(bucheon({ address: '경기도 부천시 대장지구 일원' }), {
    config,
    today,
    getModels: async () => modelAt(100000),
    getTrades: async (code) => { asked.push(code); return []; },
  });
  assert.deepEqual([...new Set(asked)], ['41192', '41194', '41196', '41190']);
});

test('the margin thresholds are range-checked, and a wrong-scale value is reported and makes nothing 로또', async () => {
  const run = async (overrides, data = two(5, 2200)) => {
    const soft = [];
    const result = await evaluateLotto(apt(), {
      config: { ...config, lotto: { ...config.lotto, ...overrides } },
      today,
      getModels: async () => modelAt(100000),
      getTrades: async () => data,
      onSoftOnce: (kind) => soft.push(kind),
    });
    return { result, soft };
  };
  // 10%를 10으로 적는 식의 단위 실수와 범위 밖 값.
  // 마진율 기준은 2026-12에 없앴으므로 범위 밖 값이어도 보지 않는다.
  for (const overrides of [{ minMarginRate: 10 }, { minMarginRate: 1 }, { minMarginRate: -0.1 }]) assert.deepEqual((await run(overrides)).soft, [], JSON.stringify(overrides));
  for (const overrides of [{ minMarginManwon: -1 }, { minMarginManwon: Number.POSITIVE_INFINITY }]) {
    const { result, soft } = await run(overrides);
    assert.deepEqual(soft, ['bad_margin_config'], JSON.stringify(overrides));
    assert.notEqual(result.status, STATUS.LOTTO, JSON.stringify(overrides));
  }
  // 경계값은 쓸 수 있다.
  assert.deepEqual((await run({ minMarginRate: 0, minMarginManwon: 0 })).soft, []);
  assert.deepEqual((await run({ minMarginRate: 0.999 })).soft, []);
  assert.equal(badMarginConfig({ minMarginManwon: 10000, minMarginRate: 10 }), false);
  assert.equal(badMarginConfig({ minMarginManwon: -1, minMarginRate: 0.1 }), true);
  assert.equal(badMarginConfig({ minMarginManwon: 0, minMarginRate: 0 }), false);
  // 설정이 틀리면 근거에 NaN이나 undefined가 나오지 않는다.
  for (const overrides of [{ minMarginManwon: undefined }, { minMarginManwon: Number.NaN }]) {
    const { result } = await run(overrides, weakAt(10000));
    assert.equal(result.status, STATUS.CHECK);
    assert.ok(!/NaN|undefined/.test(`${result.reason} ${result.shortReason}`), result.reason);
  }
  const middle = await run({ minMarginManwon: -1 }, confidentAt(5000));
  assert.equal(middle.result.status, STATUS.CHECK);
  assert.ok(middle.result.reason.includes('로또 기준 설정 오류'), middle.result.reason);
  assert.ok(!/NaN|undefined/.test(middle.result.checkNote), middle.result.checkNote);
});

test('an LH notice with a failed lookup is 판별 불가 and keeps a stored 로또', async () => {
  const pending = await evaluateLotto(apt({ kind: 'lh', lhDetailState: 'failed', stages: [], flags: { priceCap: true } }), { config, today, getModels: async () => [], getTrades: async () => [] });
  assert.equal(pending.status, STATUS.UNDETERMINED);
  assert.equal(pending.lookupFailed, true);
  assert.equal(keepPreviousLotto(pending, STATUS.LOTTO).status, STATUS.LOTTO);
});
