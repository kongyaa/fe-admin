import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { STATUS, evaluateLotto, keepPreviousLotto } from '../src/lotto.js';
import { gradeNotice } from '../src/grade.js';
import { selectUrgent } from '../src/main.js';
import { badSharedGainConfig, restrictedKeywords, sharedGainOf } from '../src/market-estimate.js';
import { buildProperties } from '../src/notion-store.js';

// 차익 공유 유형(나눔형, 신혼희망타운)의 판정(내 몫을 곱한 안전 마진). 공고와 거래는 모두 지어낸 값이다.
const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const today = '2026-11-05';

const apt = (extra = {}) => ({
  key: '1-1',
  kind: 'apt',
  houseSecd: '01',
  region: '서울',
  name: '공고단지',
  typeLabel: 'APT',
  builder: '',
  address: '서울특별시 강남구 역삼동 1',
  flags: { priceCap: false, publicDistrict: false },
  stages: [{ name: '특별공급', start: today, end: today }],
  ...extra,
});

// 비교 단지 두 곳, 각 5건
const saleRows = (unit) => ['a1', 'a2'].flatMap((jibun) => Array.from({ length: 5 }, () => ({
  aptName: `비교${jibun}`,
  umd: '역삼동',
  jibun,
  buildYear: 2026,
  amount: unit * 84,
  area: 84,
  floor: 10,
  dealingGbn: '중개거래',
  dealDate: '2026-10-01',
})));

const evaluate = (notice, { trades = [], soft = [], errors = [], runConfig = config, models = [{ houseType: '084A', area: 84, price: 100000, households: 10 }] } = {}) => evaluateLotto(notice, {
  config: runConfig,
  today,
  getModels: async () => models,
  getTrades: async () => trades,
  onError: (kind) => errors.push(kind),
  onSoft: (kind) => soft.push(kind),
});

test('shared-gain types are found with the restrictedType keyword logic and 토지임대부·지분적립 never qualify', () => {
  const { market } = config;
  assert.deepEqual(market.sharedGain, { 나눔형: 0.7, 신혼희망: 1.0 });
  assert.deepEqual(sharedGainOf({ name: '뉴:홈 하남교산 나눔형' }, market), { type: '나눔형', factor: 0.7 });
  assert.deepEqual(sharedGainOf({ name: '공고', typeLabel: '분양주택 나눔 형' }, market), { type: '나눔형', factor: 0.7 });
  assert.deepEqual(sharedGainOf({ name: '하남교산 신혼희망타운' }, market), { type: '신혼희망', factor: 1 });
  assert.deepEqual(sharedGainOf({ name: '공고', houseSecd: '10' }, market), { type: '신혼희망', factor: 1 });
  // 둘 다면 계수가 작은 쪽이다.
  assert.deepEqual(sharedGainOf({ name: '신혼희망타운 나눔형' }, market), { type: '나눔형', factor: 0.7 });
  for (const notice of [{ name: '고덕강일 토지임대부' }, { name: '광교 지분적립형' }, { name: '나눔형', typeLabel: '분양주택 토지임대부' }, { name: '일반 공고' }]) {
    assert.equal(sharedGainOf(notice, market), null, notice.name);
  }
  assert.deepEqual(restrictedKeywords({ name: '나눔형', typeLabel: '분양주택 토지임대부' }, market), ['토지임대', '나눔형']);
  // 설정이 없거나 틀리면 쓰지 않는다.
  assert.equal(sharedGainOf({ name: '나눔형' }, { ...market, sharedGain: undefined }), null);
  assert.equal(sharedGainOf({ name: '나눔형' }, { ...market, sharedGain: { 나눔형: 1.5 } }), null);
  assert.equal(badSharedGainConfig(market), false);
  assert.equal(badSharedGainConfig({ sharedGain: undefined }), false);
  for (const bad of [[0.7], 'x', { 나눔형: 0 }, { 나눔형: '0.7' }, { 나눔형: 1.2 }]) assert.equal(badSharedGainConfig({ sharedGain: bad }), true, JSON.stringify(bad));
});

test('a positive 나눔형 margin is multiplied by 0.7 before the 로또 rule, the rate follows, and the reason shows both margins', async () => {
  const normal = await evaluate(apt(), { trades: saleRows(2200) });
  assert.ok(normal.margin > 0);
  for (const flags of [{ priceCap: false, publicDistrict: false }, { priceCap: true, publicDistrict: true }]) {
    const result = await evaluate(apt({ name: '하남교산 나눔형', flags }), { trades: saleRows(2200) });
    assert.equal(result.margin, Math.round(normal.margin * 0.7));
    assert.equal(result.marginRate, result.margin / normal.topPrice);
    assert.equal(result.estimate, normal.estimate);
    assert.equal(result.confidence, normal.confidence);
    assert.equal(result.topPrice, normal.topPrice);
    assert.equal(result.averagePrice, 100000);
    assert.deepEqual(result.sharedGain, { type: '나눔형', factor: 0.7, marginBefore: normal.margin, marginRateBefore: normal.marginRate });
    assert.equal(result.clearMarket, undefined);
    // 내 몫이 1억 이상이면 다른 공고처럼 로또다.
    assert.equal(result.status, STATUS.LOTTO);
    assert.ok(result.reason.startsWith('차익 공유(나눔형, 내 몫 ×0.7) 반영: 안전 마진 8.0억 → 5.6억, 마진율 80% → 56%; '), result.reason);
  }
  // 공유 전 1.3억은 1억을 넘지만 내 몫 0.9억은 넘지 못한다.
  const before = await evaluate(apt(), { trades: saleRows(1400) });
  assert.equal(before.status, STATUS.LOTTO);
  const shared = await evaluate(apt({ name: '하남교산 나눔형' }), { trades: saleRows(1400) });
  assert.equal(shared.margin, Math.round(before.margin * 0.7));
  assert.ok(shared.margin < config.lotto.minMarginManwon);
  assert.equal(shared.status, STATUS.CHECK);
  assert.ok(shared.reason.includes('(안전 마진 8960만 원 < 10000만 원)'), shared.reason);
});

test('a negative margin is stored unchanged and 신혼희망타운 uses ×1.0 with its loan note', async () => {
  const normalLow = await evaluate(apt(), { trades: saleRows(1100) });
  assert.ok(normalLow.margin < 0);
  const low = await evaluate(apt({ name: '하남교산 나눔형' }), { trades: saleRows(1100) });
  assert.equal(low.status, normalLow.status);
  assert.equal(low.margin, normalLow.margin);
  assert.equal(low.marginRate, normalLow.marginRate);
  // 바뀐 것이 없으면 머리말을 붙이지 않는다.
  assert.equal(low.reason, normalLow.reason);

  // 신혼희망타운은 차감이 없어 보통 공고와 같은 판정이다(무순위와 같은 근거 규칙).
  const normal = await evaluate(apt(), { trades: saleRows(1400) });
  for (const notice of [apt({ name: '하남교산 신혼희망타운' }), apt({ houseSecd: '10' })]) {
    const result = await evaluate(notice, { trades: saleRows(1400) });
    assert.equal(result.status, STATUS.LOTTO);
    assert.equal(result.margin, normal.margin);
    assert.equal(result.marginRate, normal.marginRate);
    assert.equal(result.reason, `신혼희망타운(차익 공유 차감 없음, 수익공유형 대출 조건 확인); ${normal.reason}`);
  }
});

test('a shared-gain 청약홈 무순위 notice keeps the remainder trigger and the shared margin', async () => {
  const notice = apt({ kind: 'remainder', houseSecd: '04', name: '하남교산 신혼희망타운 무순위' });
  const normal = await evaluate(apt({ kind: 'remainder', houseSecd: '04' }), { trades: saleRows(2200) });
  assert.equal(normal.status, STATUS.LOTTO);
  const result = await evaluate(notice, { trades: saleRows(2200) });
  assert.equal(result.status, STATUS.LOTTO);
  assert.equal(result.margin, normal.margin);
  assert.ok(result.reason.startsWith('신혼희망타운(차익 공유 차감 없음, 수익공유형 대출 조건 확인); 수도권 무순위·잔여세대'), result.reason);
  assert.equal(selectUrgent([{ notice, status: result.status, urgentDate: null }], today, config.alertRegions).length, 1);
});

test('토지임대부 and 지분적립형 keep empty margins (only 관심 rows reach the evaluation), and a bad shared-gain config clears values', async () => {
  for (const name of ['고덕강일 토지임대부', '광교 지분적립형']) {
    const result = await evaluate(apt({ name }), { trades: saleRows(2200) });
    assert.equal(result.status, STATUS.OUT_OF_SCOPE);
    assert.equal(result.clearMarket, true);
    assert.equal(result.margin, null);
    assert.equal(result.estimate, null);
    assert.equal(result.confidence, null);
    assert.ok(result.reason.endsWith('은 로또 판별과 안전 마진 대상이 아님'), result.reason);
    const props = buildProperties(apt({ name }), result, today);
    assert.deepEqual([props['안전 마진'], props['마진율'], props['추정 시세'], props['시세 신뢰도']], [{ number: null }, { number: null }, { number: null }, { select: null }]);
  }
  const name = '하남교산 나눔형';
  // 나눔형은 보통 공고처럼 자료가 없으면 판별 불가다.
  const noSamples = await evaluate(apt({ name }), { trades: [] });
  assert.equal(noSamples.status, STATUS.UNDETERMINED);
  assert.equal(noSamples.margin, null);
  const badSoft = [];
  const bad = await evaluate(apt({ name }), { trades: saleRows(2200), soft: badSoft, runConfig: { ...config, market: { ...config.market, sharedGain: { 나눔형: 7 } } } });
  assert.equal(bad.clearMarket, true);
  assert.deepEqual(badSoft, ['bad_shared_gain_config']);
});

test('a 나눔형 row with a large share is stored with its values and alerts like any 로또, its grade reason shows both margins', async () => {
  const notice = apt({ name: '하남교산 나눔형', flags: { priceCap: true, publicDistrict: true } });
  const evaluation = await evaluate(notice, { trades: saleRows(2200) });
  assert.equal(evaluation.status, STATUS.LOTTO);
  const props = buildProperties(notice, evaluation, today);
  assert.equal(props['안전 마진'].number, evaluation.margin);
  assert.equal(props['마진율'].number, evaluation.marginRate);
  assert.equal(props['시세 신뢰도'].select.name, evaluation.confidence);
  assert.equal(props['추정 시세'].number, evaluation.estimate);
  assert.equal(props['최고 분양가'].number, 100000);
  assert.equal(props['평균 분양가'].number, 100000);
  const record = { notice, status: evaluation.status, reason: evaluation.reason, urgentDate: null, pageId: 'p' };
  assert.equal(selectUrgent([record], today, config.alertRegions).length, 1);
  const { grade, gradeReason } = gradeNotice({ evaluation, notice, config });
  assert.equal(grade, '로또');
  assert.ok(gradeReason.startsWith('안전 마진 5.6억(공유 전 8억), 마진율 56%(공유 전 80%)'), gradeReason);
});
