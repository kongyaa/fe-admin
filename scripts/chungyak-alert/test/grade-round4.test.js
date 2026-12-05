import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { GRADE, HOLD_LOW, gradeNotice, lowConfidenceCauses } from '../src/grade.js';
import { STATUS, evaluateLotto, isRepeatSale } from '../src/lotto.js';
import { adoptLocality, blockTokens, buildSubject, sameComplexRows } from '../src/market-estimate.js';
import { rentalRule } from '../src/rental.js';
import { resolveAddress } from '../src/sgg-codes.js';
import { createWindowReader } from '../src/window-reader.js';

// 4차 보정(2026-12) 합성 테스트. 공고 이름과 주소는 공개 공고의 형식을 본뜬 것이고 금액은 지어낸 값이다.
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
  const asked = [];
  const getTrades = async (code, months) => { asked.push([code, ...months]); return rows.filter((row) => !row.presale && months.includes(ymOf(row))); };
  const getPresale = async (code, months) => ({ rows: rows.filter((row) => row.presale && months.includes(ymOf(row))), ok: true });
  return { getTrades, getPresale, asked };
}

const evaluateIn = async (notice, rows, { models = [{ houseType: '084A', area: 84, price: 100000 }] } = {}) => {
  const base = world(rows);
  const wide = world(rows);
  const valuation = [];
  const windowReader = createWindowReader({ getTrades: wide.getTrades, getPresale: wide.getPresale, maxCalls: 300, budgetMs: 60000, onSoft: () => {} });
  const result = await evaluateLotto(notice, {
    config, today, getModels: async () => models, getTrades: base.getTrades, getPresale: base.getPresale, windowReader,
    onValuation: (name) => valuation.push(name),
  });
  return { result, valuation, base, wide };
};

const apt = (extra = {}) => ({
  key: '1-1', kind: 'apt', houseSecd: '01', region: '서울', name: '합성공고단지', address: '서울특별시 강남구 역삼동 1', flags: { priceCap: false, publicDistrict: false }, stages: [], ...extra,
});

// ---- 2. 위치를 모르는 공고의 이름 일치: 다른 차수 ----

test('blockTokens reads phase marks: N차, roman numerals and a trailing number', () => {
  assert.equal(blockTokens('검단 센트럴 포레나 2차'), 'p2');
  assert.equal(blockTokens('검단 센트럴 포레나Ⅱ'), 'p2');
  assert.equal(blockTokens('검단 센트럴 포레나 2'), 'p2');
  assert.equal(blockTokens('검단 센트럴 포레나'), '');
  assert.equal(blockTokens('합성 A-3블록 2차'), 'a3,p2');
  // 공급 차수(괄호 안, 무순위·임의공급 뒤)는 단지 차수가 아니다.
  assert.equal(blockTokens('고촌센트럴자이(9차)'), '');
  assert.equal(blockTokens('합성센트럴 무순위 14차'), '');
  assert.equal(blockTokens('합성센트럴 임의공급 2차'), '');
  assert.equal(blockTokens('합성센트럴2차 아파트 무순위(사후)(3차)'), 'p2');
  // 블록·단지 표시는 예전과 같다.
  assert.equal(blockTokens('파주운정3 A-12BL'), 'a12');
  assert.equal(blockTokens('합성단지2단지'), 'd2');
});

test('with an unknown place, "검단 센트럴 포레나" and "검단 센트럴 포레나 2차" never match, in either direction', () => {
  const subjectOf = (name) => buildSubject({ name, builder: '', umd: null, jibun: null, moveIn: '202812', today, market });
  const rowsOf = (aptName) => bunyang(4, { aptName, umd: '불로동', jibun: '100' });
  assert.equal(sameComplexRows(rowsOf('검단 센트럴 포레나 2차'), subjectOf('검단 센트럴 포레나'), 84, context).length, 0);
  assert.equal(sameComplexRows(rowsOf('검단 센트럴 포레나'), subjectOf('검단 센트럴 포레나 2차'), 84, context).length, 0);
  assert.equal(sameComplexRows(rowsOf('검단 센트럴 포레나Ⅱ'), subjectOf('검단 센트럴 포레나'), 84, context).length, 0);
  // 같은 차수는 그대로 찾는다.
  assert.equal(sameComplexRows(rowsOf('검단센트럴포레나2차'), subjectOf('검단 센트럴 포레나 2차'), 84, context).length, 4);
  assert.equal(sameComplexRows(rowsOf('검단센트럴포레나'), subjectOf('검단 센트럴 포레나'), 84, context).length, 4);
  // 다른 차수의 위치를 가져오지 않는다.
  const subject = subjectOf('검단 센트럴 포레나');
  assert.equal(adoptLocality(subject, rowsOf('검단 센트럴 포레나 2차'), [{ area: 84 }], context), subject);
});

test('a block-address notice (no 동) whose own trades sit only in the 12-month window is not sufficient on part of the name alone', async () => {
  // 이름 일부만 같은 분양권(블록 표시 같음)이 7~12개월 전에만 있다. 위치를 가져와도(adopted) 주소로 안 위치가 아니라 스트레스 검사를 쓰지 않는다.
  const notice = apt({ region: '경기', address: '김포 풍무역세권 도시개발사업 B2블록', name: '김포풍무 B2블록 합성센트럴', moveIn: '202812' });
  const rows = [
    ...bunyang(3, { aptName: '합성센트럴(B2블록)', umd: '풍무동', jibun: '100', unit: 3000, month: '202604' }),
    ...sale(5, { aptName: '비교단지가', umd: '풍무동', jibun: '7' }),
  ];
  const { result, valuation } = await evaluateIn(notice, rows);
  assert.ok(valuation.includes('locality_adopted'), valuation.join());
  assert.equal(result.evidence.path, 'same');
  assert.equal(result.evidence.windowStep, 1);
  assert.ok(result.margin > 30000, String(result.margin));
  assert.equal(result.evidenceSufficient, false);
  assert.notEqual(result.status, STATUS.LOTTO);
  const graded = gradeNotice({ evaluation: result, notice, config });
  assert.equal(graded.holdSub, HOLD_LOW.SAME_WINDOW);
  assert.ok(graded.gradeReason.includes('같은 단지 거래가 12개월 창에만 있음'), graded.gradeReason);
  // 주소에 동이 있으면(주소로 안 위치) 같은 자료의 12개월 창 추정은 스트레스 검사로 근거 충분이다.
  const known = await evaluateIn({ ...notice, address: '경기도 김포시 풍무동 100', name: '합성센트럴(B2블록)' }, rows);
  assert.equal(known.result.evidence.windowStep, 1);
  assert.equal(known.result.evidenceSufficient, true);
});

// ---- 4. 시군구 찾기 ----

test('findCityToken reads only the first token, ward-split cities resolve to their wards, and 동·도로 names are not cities', () => {
  const codes = (address, region = '경기') => resolveAddress(address, region).codes;
  const seongnam = ['41131', '41133', '41135'];
  const yongin = ['41461', '41463', '41465'];
  const anyang = ['41171', '41173'];
  const suwon = ['41111', '41113', '41115', '41117'];
  assert.deepEqual(codes('성남 금토지구 A-1 (시흥동)'), seongnam);
  assert.deepEqual(codes('용인 구성역 플랫폼시티 하남대로'), yongin);
  assert.deepEqual(codes('안양 평촌 과천대로 1'), anyang);
  assert.deepEqual(codes('수원 당수 이천로 1'), suwon);
  // 표에 있는 시 아래 모르는 구는 다른 시군(구리로 → 구리시)을 찾지 않고 미매핑이다.
  const unknownWard = codes('경기도 성남시 신설구 구리로 1', null);
  assert.ok(!unknownWard.includes('41310'), unknownWard.join());
  assert.ok(unknownWard.length === 0 || unknownWard.every((code) => seongnam.includes(code)), unknownWard.join());
  // 양평동은 양평군이 아니다.
  assert.ok(!codes('양평동 1').includes('41830'));
  for (const word of ['시흥동 1', '하남대로 1', '과천대로 1', '이천로 1', '양평동 1']) assert.deepEqual(codes(word), [], word);
  // 시군 이름이 낱말 앞에 붙은 택지지구 이름
  assert.deepEqual(codes('고양창릉 S-5'), ['41281', '41285', '41287']);
  assert.deepEqual(codes('수원당수 A5'), suwon);
  assert.deepEqual(codes('성남복정1 A1'), seongnam);
  assert.deepEqual(codes('안산장상 A1'), ['41271', '41273']);
  // 구가 뒤따르면 그 구 코드다.
  assert.deepEqual(codes('수원 영통구 이의동 1'), ['41117']);
  // 뒤 낱말의 시군 이름은 보지 않는다(첫 낱말만).
  assert.deepEqual(codes('풍무역세권 김포 1'), []);
});

// ---- 8. 인천 개편 전후 코드 ----

test('a new-address 인천 notice reads the predecessor code for months before 2026-07 and its own code for every month', async () => {
  const notice = apt({ region: '인천', address: '인천광역시 검단구 당하동 1', name: '합성검단단지' });
  const rows = [...sale(5, { aptName: '합성검단단지', umd: '당하동', jibun: '1', month: '202606' }), ...sale(5, { aptName: '비교단지', umd: '당하동', jibun: '7', month: '202610' })];
  const { base } = await evaluateIn(notice, rows);
  const byCode = new Map();
  for (const [code, ...months] of base.asked) byCode.set(code, [...(byCode.get(code) ?? []), ...months]);
  assert.ok(byCode.get('28260').every((ym) => ym < '202607'), byCode.get('28260').join());
  // 새 코드는 개편 전 달도 읽는다(국토부가 개편 전 거래도 새 코드로 준다, 6차 보정).
  assert.ok(byCode.get('28290').includes('202606') && byCode.get('28290').includes('202610'), byCode.get('28290').join());
  assert.ok(byCode.get('28260').includes('202606'));
});

// ---- 6. 이름으로 임대 거르기 ----

test('rental-by-name: 임차인모집 alone, other rental words only with a rental marker, and sale words veto', () => {
  const rule = (name) => rentalRule({ kind: 'apt', typeLabel: 'APT', name }, config);
  for (const name of ['10년 공공임대 분양전환 세대 일반공급', '분양전환 공공임대 잔여세대 일반분양', '○○아파트 (분양전환가능)', '위례 공공임대주택 부지 래미안']) {
    assert.equal(rule(name), null, name);
  }
  assert.equal(rule('이천시 장호원읍 5년 공공건설임대주택(카사펠리스이천) 임차인모집'), 'name_strong');
  // 규칙대로면 임대 표시(임차인, 임대 입주자, 임대주택 입주자모집)가 없어 분양으로 남는다. 4차 보정 보고서에 적었다.
  assert.equal(rule('군포대야미지구 A-1블록 6년 분양전환공공임대주택(본청약)'), null);
  // 임차인모집은 거부어보다 먼저다(5차 보정).
  assert.equal(rule('합성 공공임대 잔여세대 임차인모집'), 'name_strong');
});

// ---- 7. 입주 전 옛 건물: 처음 분양과 반복 공급 ----

test('repeat-sale notices are 무순위·재공급·임의공급 and APT-labelled 자격상실·제명·회차 resales', () => {
  assert.equal(isRepeatSale({ kind: 'remainder', houseSecd: '04', name: '합성' }), true);
  assert.equal(isRepeatSale({ kind: 'arbitrary', name: '합성' }), true);
  assert.equal(isRepeatSale({ kind: 'apt', name: '힐스테이트 합성(조합원 자격상실 및 제명세대)(2회차)' }), true);
  assert.equal(isRepeatSale({ kind: 'apt', name: '합성 2차' }), false);
  assert.equal(isRepeatSale({ kind: 'apt', name: '합성센트럴' }), false);
});

test('a first-sale APT before move-in drops same-지번 sales built before move-in year - 1, a 무순위 keeps them unless 15 years older', async () => {
  // 입주 예정 2028년. 같은 지번의 2020년 매매는 처음 분양 공고에서는 옛 건물, 무순위에서는 공고 단지 자신일 수 있다.
  const rows = [
    ...sale(5, { aptName: '합성공고단지', jibun: '1', unit: 1500, buildYear: 2020 }),
    ...sale(5, { aptName: '비교단지가', jibun: '7' }),
  ];
  const first = await evaluateIn(apt({ moveIn: '202812' }), rows);
  assert.equal(first.result.evidence.path, 'comparables');
  const remainder = await evaluateIn(apt({ moveIn: '202812', kind: 'remainder', houseSecd: '04', name: '합성공고단지 무순위' }), rows);
  assert.equal(remainder.result.evidence.path, 'same');
  assert.equal(remainder.result.evidence.saleSamples, 5);
});

// ---- 10. 등급 사유 ----

test('the hold cause names the widened window and an unverified 동 instead of 표본 부족 and 지번 실패', () => {
  assert.deepEqual(lowConfidenceCauses({ path: 'same', windowStep: 2, windowMonths: 24 }), [HOLD_LOW.SAME_WINDOW]);
  assert.deepEqual(lowConfidenceCauses({ path: 'same', windowStep: 0 }), [HOLD_LOW.SAME_SAMPLES]);
  assert.deepEqual(lowConfidenceCauses({ path: 'comparables', gate: ['localShare'], jibun: 'unverified' }), [HOLD_LOW.NO_LOCAL_TRADES, HOLD_LOW.LOCAL_MISMATCH]);
  const evaluation = {
    status: STATUS.CHECK, margin: 3000, marginRate: 0.03, confidence: '하', effectiveConfidence: '하', evidenceSufficient: false, tradeSamples: 3,
    evidence: { path: 'same', samples: 3, saleSamples: 3, windowStep: 1, windowMonths: 12 },
  };
  const graded = gradeNotice({ evaluation, notice: apt(), config });
  assert.equal(graded.grade, GRADE.HOLD);
  assert.ok(graded.gradeReason.startsWith('시세 근거 약함(같은 단지 거래가 12개월 창에만 있음)'), graded.gradeReason);
});
