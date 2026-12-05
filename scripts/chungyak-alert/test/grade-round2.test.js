import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { GRADE, HOLD, HOLD_COUNT_NAMES, HOLD_LOW, gradeNotice } from '../src/grade.js';
import { STATUS, evaluateLotto } from '../src/lotto.js';
import {
  CONFIDENCE, adoptLocality, blockTokens, buildSubject, evidenceSufficient, mergeCodeRows, normalizeMoveIn, readTradesFor, repairDong,
  sameComplexRows, stressSettings, stressedMargin,
} from '../src/market-estimate.js';
import { rentalRule } from '../src/rental.js';
import { monthsForCode, resolveAddress } from '../src/sgg-codes.js';
import { ENDPOINTS, normalizeDetail } from '../src/sources/applyhome.js';
import { createWindowReader } from '../src/window-reader.js';

// 합성 값만 쓴다. 공고 이름과 주소는 공개 공고의 형식을 본뜬 것이고 금액은 지어낸 값이다.
const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const { market, lotto } = config;
const today = '2026-11-05';
const context = { market, lotto, today };

const dateOf = (month) => `${month.slice(0, 4)}-${month.slice(4)}-15`;
const ymOf = (row) => row.dealDate.slice(0, 7).replace('-', '');
const sale = (count, { month = '202610', unit = 2000, area = 84, ...extra } = {}) => Array.from({ length: count }, (_, index) => ({
  amount: Math.round(unit * area), area, umd: '역삼동', buildYear: 2024, dealDate: dateOf(month), floor: 5 + index, ...extra,
}));
const bunyang = (count, options = {}) => sale(count, { buildYear: null, presale: true, ownership: '', ...options });

function world(rows) {
  const getTrades = async (code, months) => rows.filter((row) => !row.presale && months.includes(ymOf(row)));
  const getPresale = async (code, months) => ({ rows: rows.filter((row) => row.presale && months.includes(ymOf(row))), ok: true });
  return { getTrades, getPresale };
}

const evaluateIn = async (notice, rows, { models = [{ houseType: '084A', area: 84, price: 100000 }], settings = config } = {}) => {
  const base = world(rows);
  const wide = world(rows);
  const valuation = [];
  const windowReader = createWindowReader({ getTrades: wide.getTrades, getPresale: wide.getPresale, maxCalls: 300, budgetMs: 60000, onSoft: () => {} });
  const result = await evaluateLotto(notice, {
    config: settings, today, getModels: async () => models, getTrades: base.getTrades, getPresale: base.getPresale, windowReader,
    onValuation: (name) => valuation.push(name),
  });
  return { result, valuation };
};

const apt = (extra = {}) => ({
  key: '1-1', kind: 'apt', houseSecd: '01', region: '서울', name: '합성공고단지', address: '서울특별시 강남구 역삼동 1', flags: { priceCap: false, publicDistrict: false }, stages: [], ...extra,
});

// ---- 1. 위치 복구: 주소 읽기 ----

test('특례시 reads as 시, and an address without a 시도 resolves by a known 시군 name, alone or glued to a word', () => {
  assert.deepEqual(resolveAddress('경기도 화성특례시 봉담읍 동화리 1', '경기').codes, ['41591', '41593', '41595', '41597']);
  assert.equal(resolveAddress('경기도 화성특례시 봉담읍 동화리 1', '경기').village, '동화리');
  assert.equal(resolveAddress('경기도 고양특례시 덕양구 원흥동 1', '경기').code, '41281');
  assert.equal(resolveAddress('수원특례시 영통구 망포동 1', '경기').code, '41117');
  assert.equal(resolveAddress('김포 풍무역세권 도시개발사업 B2블록', '경기').code, '41570');
  assert.equal(resolveAddress('파주메디컬클러스터 도시개발구역 1BL', '경기').code, '41480');
  // 가장 긴 이름 줄기를 고른다(남양주 > 양주).
  assert.equal(resolveAddress('남양주왕숙 A-1BL', '경기').code, '41360');
  assert.equal(resolveAddress('양주옥정 A-1BL', '경기').code, '41630');
  // 시도가 없고 시군 이름도 없으면 그대로 미매핑이다. 다른 시도 이름(광주광역시)은 경기 광주시로 읽지 않는다.
  assert.deepEqual(resolveAddress('풍무역세권 B2블록', '경기').codes, []);
  assert.deepEqual(resolveAddress('광주광역시 북구 1', '경기').codes, []);
  // 시도를 모르면 찾지 않는다.
  assert.deepEqual(resolveAddress('김포 풍무역세권').codes, []);
});

test('the abolished 인천 중구·동구·서구 read their own code plus the successor codes', () => {
  assert.deepEqual(resolveAddress('인천광역시 서구 청라동 1').codes, ['28260', '28275', '28290']);
  assert.deepEqual(resolveAddress('인천광역시 중구 운서동 1').codes, ['28110', '28125', '28155']);
  assert.deepEqual(resolveAddress('인천광역시 동구 송림동 1').codes, ['28140', '28125']);
  assert.equal(resolveAddress('인천광역시 서구 청라동 1').fallbackCode, null);
  assert.equal(resolveAddress('인천광역시 서구 청라동 1').umd, '청라동');
  // 새 구 주소는 새 코드와 이어받은 옛 코드를 함께 담는다(4차 보정). 옛 코드는 2026-07 전 달만 읽고, 새 코드는 모든 달을 읽는다(6차 보정).
  assert.deepEqual(resolveAddress('인천광역시 서해구 청라동 1').codes, ['28275', '28260']);
  assert.deepEqual(resolveAddress('인천광역시 검단구 당하동 1').codes, ['28290', '28260']);
  assert.deepEqual(resolveAddress('인천광역시 제물포구 송림동 1').codes, ['28125', '28110', '28140']);
  assert.deepEqual(resolveAddress('인천광역시 영종구 운서동 1').codes, ['28155', '28110']);
  assert.equal(resolveAddress('인천광역시 검단구 당하동 1').fallbackCode, null);
  assert.deepEqual(monthsForCode('28260', ['202605', '202606', '202607', '202608']), ['202605', '202606']);
  assert.deepEqual(monthsForCode('28290', ['202605', '202606', '202607', '202608']), ['202605', '202606', '202607', '202608']);
  assert.deepEqual(monthsForCode('28177', ['202605', '202608']), ['202605', '202608']);
});

test('a 동 is read only from the jibun-address position, never from a building name or a road address', () => {
  assert.equal(resolveAddress('서울특별시 강동구 e편한세상 강동 프레스티지원').umd, null);
  assert.equal(resolveAddress('서울특별시 강동구 성내로 52 e편한세상 강동 프레스티지원').umd, null);
  assert.equal(resolveAddress('서울특별시 강동구 천호동 e편한세상 강동 프레스티지원').umd, '천호동');
  // 도로명 주소는 끝 괄호의 법정동을 읽는다.
  assert.equal(resolveAddress('서울특별시 강동구 천호대로 1077 (천호동)').umd, '천호동');
  // 시군구 바로 뒤가 아니어도 지번이나 일원이 뒤따르면 지번 주소 자리다.
  assert.equal(resolveAddress('경기도 평택시 고덕국제신도시 고덕동 일원', '경기').umd, '고덕동');
  assert.equal(resolveAddress('경기도 평택시 고덕국제신도시 고덕동 1234-5', '경기').umd, '고덕동');
  assert.equal(resolveAddress('경기도 남양주시 화도읍 마석우리 295-32', '경기').umd, '화도읍');
});

// ---- 1. 위치 복구: 행정동 → 법정동, 없는 동 ----

test('repairDong maps a 행정동 to its 법정동 when only that appears in the trades, and drops a 동 that never appears', () => {
  const rows = [{ umd: '광명동' }, { umd: '간석동' }, { umd: '안양동' }, { umd: '역삼동' }];
  assert.equal(repairDong('광명1동', rows), '광명동');
  assert.equal(repairDong('간석제1동', rows), '간석동');
  assert.equal(repairDong('안양2동', rows), '안양동');
  assert.equal(repairDong('역삼동', rows), '역삼동');
  assert.equal(repairDong('삼성동', rows), null);
  assert.equal(repairDong('삼성1동', rows), null);
  // 읍·면과 행이 없는 경우는 그대로다.
  assert.equal(repairDong('화도읍', rows), '화도읍');
  assert.equal(repairDong('삼성동', []), '삼성동');
  assert.equal(repairDong(null, rows), null);
});

test('readTradesFor picks the codes that hold the repaired 법정동 and drops the same trade read under two codes', async () => {
  const trade = (umd, extra = {}) => ({ aptName: '합성단지', umd, jibun: '1', dealDate: '2026-10-15', amount: 100000, area: 84, floor: 5, ...extra });
  const byCode = {
    28260: [trade('청라동'), trade('청라동', { floor: 9 })],
    28275: [trade('청라동'), trade('청라동', { floor: 12 })],
    28290: [trade('당하동', { floor: 3 })],
  };
  const asked = {};
  const getTrades = async (code, months) => { asked[code] = months; return byCode[code]; };
  const read = await readTradesFor(getTrades, { codes: ['28260', '28275', '28290'] }, ['202610', '202606'], { umd: '청라1동' });
  // 28290(검단구)은 동이 없지만 서구 옛 코드(28260)와 한 묶음이라 함께 남는다(5차 보정).
  assert.deepEqual(read.codes, ['28260', '28275', '28290']);
  // 폐지된 서구 코드는 개편 전 달만 읽고, 새 코드는 개편 전 달도 읽는다(6차 보정).
  assert.deepEqual(asked, { 28260: ['202606'], 28275: ['202610', '202606'], 28290: ['202610', '202606'] });
  assert.equal(read.crossWard, false);
  // 옛 코드와 새 코드에 같은 거래가 있으면 한 번만 센다. 층이 다르면 다른 거래다.
  assert.deepEqual(read.rows.map((row) => row.floor), [5, 9, 12, 3]);
  // 거래일·금액이 없는 행은 같은 거래인지 몰라 그대로 둔다.
  assert.equal(mergeCodeRows([[{ code: 1 }], [{ code: 1 }]]).length, 2);
});

test('a 행정동 address finds its same-complex trades under the 법정동 name', async () => {
  const notice = apt({ region: '경기', address: '경기도 광명시 광명1동 158-1', name: '합성광명단지' });
  const rows = [
    ...sale(5, { aptName: '광명합성아파트', umd: '광명동', jibun: '158-1', unit: 2500 }),
    ...sale(5, { aptName: '비교단지가', umd: '철산동', jibun: '7' }),
    ...sale(5, { aptName: '비교단지나', umd: '철산동', jibun: '8' }),
  ];
  const { result, valuation } = await evaluateIn(notice, rows);
  assert.equal(result.evidence.path, 'same');
  assert.equal(result.evidence.samples, 5);
  assert.ok(valuation.includes('umd_repaired'), valuation.join());
});

test('a 동 that appears in no trade row stays on the subject as unverified: the gate and comparables keep it, and the hold says 동네 거래 없음', async () => {
  const rows = [...sale(5, { aptName: '비교단지가', umd: '삼성동', jibun: '7' }), ...sale(5, { aptName: '비교단지나', umd: '대치동', jibun: '8' })];
  const { result, valuation } = await evaluateIn(apt(), rows);
  assert.ok(valuation.includes('umd_unverified'), valuation.join());
  assert.equal(result.evidence.path, 'comparables');
  // 주소의 동(역삼동)을 그대로 써서 공고 동 소속 단지는 0곳이다(동을 모른다고 하지 않는다).
  assert.equal(result.evidence.local, 0);
  assert.ok(result.evidence.gate.includes('localShare'), result.evidence.gate.join());
  assert.ok(!result.evidence.gate.includes('noLocality'), result.evidence.gate.join());
  assert.equal(result.evidence.jibun, 'unverified');
  const graded = gradeNotice({ evaluation: result, notice: apt(), config });
  assert.equal(graded.holdSub, HOLD_LOW.NO_LOCAL_TRADES);
  assert.ok(graded.gradeReason.includes('동네 거래 없음'), graded.gradeReason);
  assert.ok(!graded.gradeReason.includes('지번 실패'), graded.gradeReason);
});

test('an unverified 동 still finds its own complex by an exact name in a neighbouring 동, never by part of the name', async () => {
  const rows = [
    ...sale(5, { aptName: '합성공고센트럴', umd: '삼성동', jibun: '1', unit: 2600 }),
    ...sale(5, { aptName: '비교단지가', umd: '삼성동', jibun: '7' }),
    ...sale(5, { aptName: '비교단지나', umd: '대치동', jibun: '8' }),
  ];
  const notice = apt({ name: '합성공고센트럴' });
  const { result } = await evaluateIn(notice, rows);
  assert.equal(result.evidence.path, 'same');
  assert.equal(result.evidence.samples, 5);
  const partial = rows.map((row) => (row.aptName === '합성공고센트럴' ? { ...row, aptName: '합성공고센트럴파크' } : row));
  assert.equal((await evaluateIn(notice, partial)).result.evidence.path, 'comparables');
});

test('a first redevelopment in a 동 with no apartment trades gets its 같은 구 reference again', async () => {
  // 공고 동(신설동)에는 아파트 거래가 없고, 같은 구 다른 동에 신축 두 곳이 있다. 예전에는 동을 모르는 것으로 바꿔 첫 재개발 판단을 하지 않았다.
  const rows = [
    ...sale(5, { aptName: '합성신축가', umd: '용두동', jibun: '7', buildYear: 2022, unit: 2600 }),
    ...sale(5, { aptName: '합성신축나', umd: '청량리동', jibun: '8', buildYear: 2021, unit: 2700 }),
  ];
  const notice = apt({ address: '서울특별시 동대문구 신설동 1', name: '합성재개발단지', flags: { redevelopment: true, speculative: true } });
  const { result } = await evaluateIn(notice, rows);
  assert.equal(result.reference?.first, true);
  assert.ok(Number.isFinite(result.reference.margin), JSON.stringify(result.reference));
});

// ---- 1. 위치 복구: 위치를 모를 때 이름 일치 ----

test('blockTokens reads 블록·단지 marks so different blocks never match', () => {
  assert.equal(blockTokens('화성동탄2 A51-1블록 합성예미지'), 'a51-1');
  assert.equal(blockTokens('동탄2신도시 A55블록'), 'a55');
  assert.equal(blockTokens('파주운정3 A-12BL'), 'a12');
  assert.equal(blockTokens('합성단지 1단지'), 'd1');
  assert.equal(blockTokens('합성단지2단지'), 'd2');
  assert.equal(blockTokens('합성 3블록'), 'b3');
  assert.equal(blockTokens('e편한세상 합성'), '');
  assert.notEqual(blockTokens('A51-1'), blockTokens('A55'));
});

test('with the place unknown, only new rows match by part of the name, the block marks must agree, and their 동·지번 become the subject place', () => {
  const subject = buildSubject({ name: '김포풍무 B2블록 합성센트럴', builder: '', umd: null, jibun: null, moveIn: '202812', today, market });
  const rows = [
    ...bunyang(3, { aptName: '합성센트럴(B2블록)', umd: '풍무동', jibun: '100' }),
    // 다른 블록의 분양권
    ...bunyang(3, { aptName: '합성센트럴(B3블록)', umd: '풍무동', jibun: '200' }),
    // 블록 표시 없는 옛 매매(새 거래 행이 아니다)
    ...sale(3, { aptName: '합성센트럴', umd: '사우동', jibun: '300', buildYear: 2005 }),
    // 블록 표시가 같아도 새 거래 행이 아니면 이름 일부 일치를 쓰지 않는다
    ...sale(3, { aptName: '합성센트럴(B2블록)', umd: '감정동', jibun: '400', buildYear: 2010 }),
    // 입주 예정 연도 - 1 이상인 매매는 새 거래 행이다
    ...sale(2, { aptName: '합성센트럴(B2블록)', umd: '풍무동', jibun: '100', buildYear: 2027 }),
  ];
  const found = sameComplexRows(rows, subject, 84, context);
  assert.equal(found.length, 5);
  assert.ok(found.every((row) => row.umd === '풍무동' && row.jibun === '100'));
  const adopted = adoptLocality(subject, rows, [{ area: 84 }], context);
  assert.equal(adopted.umd, '풍무동');
  assert.equal(adopted.jibun, '100');
  assert.equal(adopted.adopted, true);
  // 위치를 알면 그대로다.
  const known = buildSubject({ name: '합성', builder: '', umd: '역삼동', jibun: '1', market });
  assert.equal(adoptLocality(known, rows, [{ area: 84 }], context), known);
});

test('an address without a 동 adopts the place of its own presale trades and uses local comparables', async () => {
  const notice = apt({ region: '경기', address: '김포 풍무역세권 도시개발사업 B2블록', name: '김포풍무 B2블록 합성센트럴', moveIn: '202812' });
  const rows = [
    ...bunyang(3, { aptName: '합성센트럴(B2블록)', umd: '풍무동', jibun: '100', unit: 2600 }),
    ...sale(5, { aptName: '비교단지가', umd: '풍무동', jibun: '7' }),
    ...sale(5, { aptName: '비교단지나', umd: '사우동', jibun: '8' }),
  ];
  const { result, valuation } = await evaluateIn(notice, rows);
  assert.ok(valuation.includes('locality_adopted'), valuation.join());
  assert.equal(result.evidence.path, 'same');
  assert.equal(result.evidence.presaleSamples, 3);
  assert.equal(result.evidence.jibun, 'adopted');
});

// ---- 2. 입주 전 옛 건물 매매 ----

test('normalizeMoveIn and buildSubject read the move-in month, and the applyhome detail keeps MVN_PREARNGE_YM', () => {
  assert.equal(normalizeMoveIn('202812'), '2028-12');
  assert.equal(normalizeMoveIn('2028.3'), '2028-03');
  assert.equal(normalizeMoveIn('2028-03'), '2028-03');
  assert.equal(normalizeMoveIn('미정'), null);
  assert.equal(normalizeMoveIn(null), null);
  const subject = buildSubject({ name: '합성', builder: '', umd: '역삼동', jibun: '1', moveIn: '202812', today, market });
  assert.equal(subject.moveInYear, 2028);
  assert.equal(subject.beforeMoveIn, true);
  assert.equal(buildSubject({ name: '합성', builder: '', umd: '역삼동', jibun: '1', moveIn: '202610', today, market }).beforeMoveIn, false);
  assert.equal(buildSubject({ name: '합성', builder: '', umd: '역삼동', jibun: '1', market }).beforeMoveIn, false);
  const detail = normalizeDetail(ENDPOINTS[0], { HOUSE_MANAGE_NO: '1', PBLANC_NO: '1', MVN_PREARNGE_YM: '202812' });
  assert.equal(detail.moveIn, '202812');
  assert.equal(normalizeDetail(ENDPOINTS[0], { HOUSE_MANAGE_NO: '1', PBLANC_NO: '1' }).moveIn, null);
});

test('before move-in, sales of the old building at the same 지번 are not same-complex trades; presale rows stay', async () => {
  const rows = [
    ...sale(5, { aptName: '합성옛아파트', jibun: '1', unit: 1200, buildYear: 1985 }),
    ...bunyang(3, { aptName: '합성공고단지', jibun: '1', unit: 2600 }),
    ...sale(5, { aptName: '비교단지가', umd: '역삼동', jibun: '7' }),
  ];
  const subject = buildSubject({ name: '합성공고단지', builder: '', umd: '역삼동', jibun: '1', moveIn: '202812', today, market });
  const same = sameComplexRows(rows, subject, 84, context);
  assert.equal(same.length, 3);
  assert.ok(same.every((row) => row.presale));
  // 입주 예정월을 모르거나 이미 입주했으면 예전처럼 같은 지번 매매도 쓴다.
  assert.equal(sameComplexRows(rows, { ...subject, beforeMoveIn: false }, 84, context).length, 8);

  const before = await evaluateIn(apt({ moveIn: '202812' }), rows);
  assert.equal(before.result.evidence.path, 'same');
  assert.equal(before.result.evidence.saleSamples, 0);
  assert.equal(before.result.evidence.presaleSamples, 3);
  const unknown = await evaluateIn(apt(), rows);
  assert.equal(unknown.result.evidence.saleSamples, 5);
});

// ---- 3. 스트레스 검사 ----

test('stressSettings reads market.stressTest (15%) with the 로또 bar and the 중 noise limits, and a bad value turns it off', () => {
  assert.deepEqual(stressSettings(market, lotto), { cut: 0.15, minMarginManwon: 10000, midSpread: 0.3, midLooError: 0.2, minComplexes: 4 });
  assert.equal(stressSettings({ ...market, confidence: undefined }, lotto), null);
  assert.equal(stressSettings({ ...market, stressTest: { cut: 15 } }, lotto), null);
  assert.equal(stressSettings({ ...market, stressTest: { ...market.stressTest, enabled: false } }, lotto), null);
  assert.equal(stressSettings({ ...market, stressTest: undefined }, lotto), null);
  assert.equal(stressedMargin({ margin: 30000, safeValue: 100000 }, { cut: 0.15 }), 15000);
  // 깎는 폭은 cut, 퍼짐의 절반, 서로 맞혀 본 오차 중 큰 값이다.
  assert.equal(stressedMargin({ margin: 30000, safeValue: 100000, basis: { spread: 0.4, looError: 0.1 } }, { cut: 0.15 }), 10000);
  assert.equal(stressedMargin({ margin: 30000, safeValue: 100000, basis: { spread: 0.2, looError: 0.18 } }, { cut: 0.15 }), 12000);
});

test('a clean, quiet low-confidence comparables estimate is sufficient only when the margin holds after the further cut', () => {
  const stress = stressSettings(market, lotto);
  const clean = { kind: 'comparables', gate: [], scope: '법정동', local: 4, total: 4, townWide: false, measuredComplexes: 4, spread: 0.2, looError: 0.1 };
  const candidate = (margin, basis = clean, extra = {}) => ({ margin, safeValue: 100000, confidence: CONFIDENCE.LOW, basis, ...extra });
  assert.equal(evidenceSufficient(candidate(30000), { stress }), true);
  assert.equal(evidenceSufficient(candidate(24000), { stress }), false);
  assert.equal(evidenceSufficient(candidate(30000)), false);
  // 시군구 범위, 공고 위치 모름, 게이트 까닭 있음, 읍·면을 시군구로 넓힘은 검사하지 않는다.
  assert.equal(evidenceSufficient(candidate(30000, { ...clean, scope: '시군구' }), { stress }), false);
  assert.equal(evidenceSufficient(candidate(30000, { ...clean, local: null }), { stress }), false);
  assert.equal(evidenceSufficient(candidate(30000, { ...clean, gate: ['age'] }), { stress }), false);
  assert.equal(evidenceSufficient(candidate(30000, { ...clean, townWide: true }), { stress }), false);
  // 잡음이 큰 비교 단지(4차 보정): 할인 상한 초과, 퍼짐·오차가 중 기준 밖, 단지 4곳 미만, 오차를 모름은 검사하지 않는다.
  assert.equal(evidenceSufficient(candidate(30000, clean, { discountExceeded: true }), { stress }), false);
  assert.equal(evidenceSufficient(candidate(30000, { ...clean, spread: 0.31 }), { stress }), false);
  assert.equal(evidenceSufficient(candidate(30000, { ...clean, looError: 0.21 }), { stress }), false);
  assert.equal(evidenceSufficient(candidate(30000, { ...clean, measuredComplexes: 3 }), { stress }), false);
  assert.equal(evidenceSufficient(candidate(30000, { ...clean, looError: null }), { stress }), false);
  // 같은 단지 거래에서 가져온 위치, 거래 자료에 없는 동도 검사하지 않는다.
  assert.equal(evidenceSufficient(candidate(30000, { ...clean, adopted: true }), { stress }), false);
  assert.equal(evidenceSufficient(candidate(30000, { ...clean, umdUnverified: true }), { stress }), false);
  // 잡음이 cut보다 크면 그만큼 깎는다. 오차 0.18이면 마진 2.7억은 18%를 깎아 0.9억이라 넘지 못한다.
  assert.equal(evidenceSufficient(candidate(27000, { ...clean, looError: 0.18 }), { stress }), false);
  assert.equal(evidenceSufficient(candidate(27000), { stress }), true);
  // 신뢰도 중 이상은 예전처럼 충분하다.
  assert.equal(evidenceSufficient({ ...candidate(100), confidence: CONFIDENCE.MID }, { stress }), true);
});

test('a widened same-complex estimate passes the stress test only at 12 months and only when the place is known from the address', () => {
  const stress = stressSettings(market, lotto);
  const same = (margin, placeKnown = true, windowStep = 1, extra = {}) => ({ margin, safeValue: 100000, confidence: CONFIDENCE.LOW, basis: { kind: 'same', windowStep, placeKnown, ...extra } });
  assert.equal(evidenceSufficient(same(30000), { stress }), true);
  assert.equal(evidenceSufficient(same(20000), { stress }), false);
  assert.equal(evidenceSufficient(same(30000, false), { stress }), false);
  // 24개월 창은 스트레스 검사를 하지 않는다.
  assert.equal(evidenceSufficient(same(90000, true, 2), { stress }), false);
  // 표본 퍼짐의 절반이 cut보다 크면 그만큼 깎는다.
  assert.equal(evidenceSufficient(same(30000, true, 1, { spread: 0.5 }), { stress }), false);
  assert.equal(evidenceSufficient(same(-1000, true, 2), { stress, widenedSame: true }), true);
});

test('an unknown-place same-complex estimate from part of the name needs 중 confidence or an exact name, even in the base window', () => {
  const same = (confidence, extra = {}) => ({ margin: 30000, safeValue: 100000, confidence, basis: { kind: 'same', windowStep: 0, placeKnown: false, ...extra } });
  assert.equal(evidenceSufficient(same(CONFIDENCE.LOW)), false);
  assert.equal(evidenceSufficient(same(CONFIDENCE.LOW, { nameExact: true })), true);
  assert.equal(evidenceSufficient(same(CONFIDENCE.MID)), true);
  // 불법행위 재공급의 넓힌 창 규칙도 이 조건을 넘지 못한다.
  assert.equal(evidenceSufficient(same(CONFIDENCE.LOW, { windowStep: 2 }), { widenedSame: true }), false);
});

test('a noisy low-confidence comparables pair is no longer 로또 through the stress test (4차 보정); a 시군구-wide one stays 확인 필요', async () => {
  // 역삼동 비교 단지 두 곳(㎡당 1500, 2600)이 크게 갈려 신뢰도 하다. 분양가 6억이면 15%를 더 깎아도 마진이 1억을 넘지만,
  // 단지가 4곳 미만이고 퍼짐이 중 기준(0.3)을 넘어 스트레스 검사를 쓰지 않는다. 예전에는 이 잡음이 로또를 만들었다.
  const models = [{ houseType: '084A', area: 84, price: 60000 }];
  const pair = (umd) => [...sale(5, { aptName: '비교단지가', umd, jibun: '7', unit: 1500 }), ...sale(5, { aptName: '비교단지나', umd, jibun: '8', unit: 2600 })];
  const local = await evaluateIn(apt(), pair('역삼동'), { models });
  assert.equal(local.result.confidence, CONFIDENCE.LOW);
  assert.deepEqual(local.result.evidence.gate, []);
  assert.equal(local.result.evidenceSufficient, false);
  assert.equal(local.result.status, STATUS.CHECK);
  // 공고 동에 같은 평형 거래가 없어 시군구로 넓혔으면 검사하지 않는다.
  const wide = await evaluateIn(apt(), [...pair('삼성동')], { models });
  assert.equal(wide.result.evidenceSufficient, false);
  assert.equal(wide.result.status, STATUS.CHECK);
});

// ---- 4. 검증된 도심 재개발 그룹의 구축 비교 단지 ----

const evaluation = (extra = {}) => ({
  status: STATUS.NOT, margin: -5000, marginRate: -0.1, confidence: '중', effectiveConfidence: '중', evidenceSufficient: true, tradeSamples: 12, estimate: 49500,
  evidence: { path: 'comparables', samples: 12, meanAge: 5, sameRows: 0 }, ...extra,
});
const redevelopment = (extra = {}) => ({ name: '합성단지', region: '서울', kind: 'apt', typeLabel: 'APT', flags: { redevelopment: true, speculative: true }, ...extra });
const gradeOf = (value, notice = redevelopment()) => gradeNotice({ evaluation: value, notice, config });

test('in the 검증된 도심 재개발 group, a would-be 패스 from old comparables or with same-complex trades is 보류(old_comparables)', () => {
  assert.ok(HOLD_COUNT_NAMES.includes('grade_hold_old_comparables'));
  const old = gradeOf(evaluation({ evidence: { path: 'comparables', samples: 12, meanAge: 25, sameRows: 0 } }));
  assert.equal(old.grade, GRADE.HOLD);
  assert.equal(old.holdCode, HOLD.OLD_COMPARABLES);
  assert.ok(old.gradeReason.startsWith('비교 단지 평균 25년(구축), 마진 음수'), old.gradeReason);
  const same = gradeOf(evaluation({ evidence: { path: 'comparables', samples: 12, meanAge: 5, sameRows: 2 } }));
  assert.equal(same.holdCode, HOLD.OLD_COMPARABLES);
  assert.ok(same.gradeReason.startsWith('같은 단지 거래 2건 있으나 표본 부족'), same.gradeReason);
  // 신축 비교 단지이고 같은 단지 거래가 없으면 패스다. 기준은 grade.newBuildMaxAgeYears(10년)다.
  assert.equal(gradeOf(evaluation()).grade, GRADE.PASS);
  assert.equal(gradeOf(evaluation({ evidence: { path: 'comparables', samples: 12, meanAge: 10, sameRows: 0 } })).grade, GRADE.PASS);
  // 실거주형(마진율 -5% 이상)은 그대로다.
  assert.equal(gradeOf(evaluation({ margin: -1500, marginRate: -0.03, evidence: { path: 'comparables', samples: 12, meanAge: 25, sameRows: 3 } })).grade, GRADE.REAL_HOME);
  // 같은 단지 경로, 다른 그룹은 보지 않는다.
  assert.equal(gradeOf(evaluation({ evidence: { path: 'same', samples: 6, meanAge: null, sameRows: null } })).grade, GRADE.PASS);
  assert.equal(gradeOf(evaluation({ evidence: { path: 'comparables', samples: 12, meanAge: 25, sameRows: 2 } }), { ...redevelopment(), flags: {} }).grade, GRADE.PASS);
  // 근거가 약하면 예전처럼 근거 약함 보류다.
  assert.equal(gradeOf(evaluation({ confidence: '하', effectiveConfidence: '하', evidenceSufficient: false, evidence: { path: 'comparables', samples: 12, meanAge: 25, sameRows: 2, gate: ['age'] } })).holdCode, HOLD.LOW_CONFIDENCE);
});

test('the estimate records the mean comparable age and the same-complex rows it could not use', async () => {
  const rows = [
    ...sale(2, { aptName: '합성공고단지', jibun: '1', unit: 2000 }),
    ...sale(5, { aptName: '비교단지가', jibun: '7', buildYear: 2000 }),
    ...sale(5, { aptName: '비교단지나', jibun: '8', buildYear: 1998 }),
  ];
  const { result } = await evaluateIn(apt(), rows);
  assert.equal(result.evidence.path, 'comparables');
  assert.equal(result.evidence.sameRows, 2);
  // 같은 단지 2건도 비교 단지 하나로 들어가 평균은 (2 + 26 + 28) / 3이다.
  assert.equal(result.evidence.meanAge, 19);
});

// ---- 5. 근거 약함 알림 거르기 ----

test('an 임의공급 with comparables only never gets a weak-evidence alert, however big the margin', async () => {
  const rows = [...sale(5, { aptName: '합성도곡', umd: '도곡동', jibun: '7' }), ...sale(5, { aptName: '합성개포', umd: '개포동', jibun: '8' })];
  const arbitrary = apt({ key: '3-3', kind: 'arbitrary', houseSecd: '', typeLabel: '임의공급', name: '합성공고단지 임의공급' });
  const { result } = await evaluateIn(arbitrary, rows);
  assert.equal(result.status, STATUS.CHECK);
  assert.ok(result.margin > 10000, String(result.margin));
  assert.equal(result.weakEvidenceAlert, undefined);
  // 같은 자료의 APT는 근거 약함·큰 마진 알림 대상이다.
  assert.equal((await evaluateIn(apt(), rows)).result.weakEvidenceAlert, true);
});

test('an APT-labelled notice whose name says it is a rental is a rental; other sale labels still ignore the name', () => {
  for (const name of ['합성 공공임대 임차인모집', '합성 임대주택 입주자모집', '합성지구 10년 공공임대 입주자 모집(임차인)', '합성 분양전환 공공임대 임대 입주자 모집']) {
    assert.equal(rentalRule({ kind: 'apt', typeLabel: 'APT', name }, config), 'name_strong', name);
  }
  // 공공임대·분양전환·임대주택만 있고 임대 표시(임차인, 임대 입주자, 임대주택 입주자모집)가 없으면 분양으로 둔다(4차 보정).
  for (const name of ['합성지구 10년 공공임대주택', '합성 분양전환 임대']) assert.equal(rentalRule({ kind: 'apt', typeLabel: 'APT', name }, config), null, name);
  assert.equal(rentalRule({ kind: 'apt', typeLabel: 'APT', name: '합성 토지임대부 분양' }, config), null);
  assert.equal(rentalRule({ kind: 'remainder', typeLabel: '무순위', name: '공공임대 인근 무순위' }, config), null);
  assert.equal(rentalRule({ kind: 'apt', typeLabel: 'APT', name: '합성 공공임대' }, { ...config, rentalNameKeywords: [] }), null);
});
