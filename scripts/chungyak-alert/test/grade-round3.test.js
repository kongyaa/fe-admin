import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { GRADE, gradeNotice } from '../src/grade.js';
import { STATUS, evaluateLotto } from '../src/lotto.js';
import { OLD_BUILDING_MIN_AGE_YEARS, buildSubject, sameComplexRows } from '../src/market-estimate.js';
import { resolveAddress } from '../src/sgg-codes.js';
import { createWindowReader } from '../src/window-reader.js';

// 3차 보정의 합성 자료 테스트. 공고 이름과 주소는 공개 공고의 형식을 본뜬 것이고 금액·건축년도는 지어낸 값이다.
const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const { market, lotto } = config;

const dateOf = (month) => `${month.slice(0, 4)}-${month.slice(4)}-15`;
const ymOf = (row) => row.dealDate.slice(0, 7).replace('-', '');
// 판정일 바로 앞 달의 거래(기본 창 안)
const monthBefore = (today) => {
  const [year, month] = today.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 2, 1));
  return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
};
const sale = (count, { month, unit = 2000, area = 84, ...extra }) => Array.from({ length: count }, (_, index) => ({
  amount: Math.round(unit * area), area, buildYear: 2024, dealDate: dateOf(month), floor: 5 + index, ...extra,
}));
const bunyang = (count, options) => sale(count, { buildYear: null, presale: true, ownership: '', ...options });

function world(rows) {
  const getTrades = async (code, months) => rows.filter((row) => !row.presale && months.includes(ymOf(row)));
  const getPresale = async (code, months) => ({ rows: rows.filter((row) => row.presale && months.includes(ymOf(row))), ok: true });
  return { getTrades, getPresale };
}

const evaluateOn = async (notice, rows, today, { models = [{ houseType: '084A', area: 84, price: 100000 }] } = {}) => {
  const base = world(rows);
  const wide = world(rows);
  const valuation = [];
  const windowReader = createWindowReader({ getTrades: wide.getTrades, getPresale: wide.getPresale, maxCalls: 300, budgetMs: 60000, onSoft: () => {} });
  const result = await evaluateLotto(notice, {
    config, today, getModels: async () => models, getTrades: base.getTrades, getPresale: base.getPresale, windowReader,
    onValuation: (name) => valuation.push(name),
  });
  return { result, valuation, graded: gradeNotice({ evaluation: result, notice, config }) };
};

const resupply = (extra) => ({ key: '9-9', kind: 'remainder', houseSecd: '06', region: '경기', flags: { priceCap: false, publicDistrict: false }, stages: [], ...extra });
const remainder = (extra) => ({ ...resupply(extra), houseSecd: '04', ...extra });
const arbitrary = (extra) => ({ ...resupply(extra), kind: 'arbitrary', houseSecd: '', typeLabel: '임의공급', ...extra });
const apt = (extra) => ({ ...resupply(extra), kind: 'apt', houseSecd: '01', ...extra });
// 같은 동의 다른 단지 두 곳(비교 단지). 같은 단지 거래를 잃으면 이 비교 단지 경로가 된다.
const neighbours = (umd, month, unit = 1500) => [
  ...sale(5, { aptName: '합성비교가', umd, jibun: '901', month, unit, buildYear: 2015 }),
  ...sale(5, { aptName: '합성비교나', umd, jibun: '902', month, unit, buildYear: 2016 }),
];

// ---- A. 입주 예정월이 판정일 뒤인 무순위·재공급의 이미 지은 단지 ----

test('before move-in, a repeat sale treats only a building at least oldBuildingMinAgeYears older as an old building; a first sale keeps move-in year - 1', () => {
  assert.equal(OLD_BUILDING_MIN_AGE_YEARS, 15);
  assert.equal(market.sameComplex.oldBuildingMinAgeYears, 15);
  // 처음 분양하는 공고(4차 보정): 입주 예정 연도 - 1보다 앞선 매매는 모두 옛 건물이다. 아직 짓지 않은 단지라서다.
  const first = buildSubject({ name: '합성센트럴', builder: '', umd: '인계동', jibun: '1173', moveIn: '202603', today: '2026-01-23', market });
  const atFirst = (buildYear) => sameComplexRows(sale(1, { aptName: '합성센트럴', umd: '인계동', jibun: '1173', month: '202512', buildYear }), first, 84, { market, lotto, today: '2026-01-23' }).length;
  assert.equal(atFirst(2025), 1);
  assert.equal(atFirst(2024), 0);
  assert.equal(atFirst(2012), 0);
  // 무순위·재공급·임의공급(repeatSale)은 15년 규칙이다.
  const subject = buildSubject({ name: '합성센트럴', builder: '', umd: '인계동', jibun: '1173', moveIn: '202603', today: '2026-01-23', repeatSale: true, market });
  assert.equal(subject.beforeMoveIn, true);
  const at = (buildYear) => sale(1, { aptName: '합성센트럴', umd: '인계동', jibun: '1173', month: '202512', buildYear });
  // 2024년에 지은 공고 단지 자신(입주 예정 연도 2026 - 2)의 매매는 같은 단지 거래다. 라운드 2는 이 행을 옛 건물로 뺐다.
  assert.equal(sameComplexRows(at(2024), subject, 84, { market, lotto, today: '2026-01-23' }).length, 1);
  assert.equal(sameComplexRows(at(2012), subject, 84, { market, lotto, today: '2026-01-23' }).length, 1);
  // 2026 - 15 = 2011년 이전 건물은 헐린 옛 건물이다(리모델링 15년, 재건축 30년).
  assert.equal(sameComplexRows(at(2011), subject, 84, { market, lotto, today: '2026-01-23' }).length, 0);
  assert.equal(sameComplexRows(at(1974), subject, 84, { market, lotto, today: '2026-01-23' }).length, 0);
  // 설정 값이 틀리면 기본값(15년)을 쓴다.
  const odd = buildSubject({ name: '합성', builder: '', umd: '인계동', jibun: '1', moveIn: '202603', today: '2026-01-23', market: { ...market, sameComplex: { ...market.sameComplex, oldBuildingMinAgeYears: 'x' } } });
  assert.equal(odd.oldBuildingMinAge, 15);
});

test('the move-in month is compared with the judging month in the same YYYY-MM form, whatever form today takes', () => {
  const at = (today, moveIn) => buildSubject({ name: '합성', builder: '', umd: '역삼동', jibun: '1', moveIn, today, market }).beforeMoveIn;
  // '202605' > '2026-06-01'은 글자 비교로 참이지만 입주 예정월(2026-05)은 판정일(2026-06) 앞이다.
  assert.equal(at('2026-06-01', '202605'), false);
  assert.equal(at('20260601', '202605'), false);
  assert.equal(at('2026-04-30', '202605'), true);
  assert.equal(at('20260430', '202605'), true);
  assert.equal(at('2026-05-02', '202605'), false);
});

test('the 동 is read from both "(동 지번, 단지명)" and "(동, 단지명)" road-address forms', () => {
  assert.equal(resolveAddress('경기도 의왕시 어내들로 5 (오전동 52, 더샵캐슬)', '경기').umd, '오전동');
  assert.equal(resolveAddress('경기도 양주시 회천중앙로 220(덕계동 903)', '경기').umd, '덕계동');
  assert.equal(resolveAddress('경기도 평택시 고덕국제대로 77 (고덕동, 힐스테이트 고덕 센트럴)', '경기').umd, '고덕동');
  assert.equal(resolveAddress('경기도 오산시 경기대로 24-27(갈곶동, 힐스테이트오산더퍼스트)', '경기').umd, '갈곶동');
  assert.equal(resolveAddress('경기도 수원시 팔달구 인계동 1173', '경기').umd, '인계동');
  assert.equal(resolveAddress('인천광역시 연수구 송도동 308-1번지(송도국제도시 송도랜드마크시티 6,8공구 A1블록)').umd, '송도동');
  // 블록 주소는 동이 없다(위치 모름, 같은 단지 거래의 위치를 쓴다).
  assert.equal(resolveAddress('경기도 과천시 과천지식정보타운 공공주택지구 S6BL (과천대로8길 65, 과천푸르지오벨라르테)', '경기').umd, null);
});

// 라운드 2에서 같은 단지 경로를 잃은 공고의 주소 형식. 공고 단지는 입주 예정월 몇 해 전에 지었고 판정일 앞 달에 매매가 있다.
const completed = [
  {
    label: '지번 주소(수원 인계동 형식)',
    notice: resupply({ name: '합성 센트럴 아이파크 자이', address: '경기도 수원시 팔달구 인계동 1173', moveIn: '202603' }),
    today: '2026-01-23', umd: '인계동', aptName: '합성센트럴아이파크자이', jibun: '1173', samples: 10,
  },
  {
    label: '도로명 + (동 지번, 단지명)(의왕 형식)',
    notice: resupply({ name: '의왕 합성캐슬', address: '경기도 의왕시 어내들로 5 (오전동 52, 합성캐슬)', moveIn: '202605' }),
    today: '2026-03-06', umd: '오전동', aptName: '의왕합성캐슬', jibun: '52', samples: 5, buildYear: 2023,
  },
  {
    label: '도로명 + (동, 단지명), 지번 없음(평택 고덕 형식)',
    notice: resupply({ name: '힐스테이트 합성 센트럴', address: '경기도 평택시 고덕국제대로 77 (고덕동, 힐스테이트 합성 센트럴)', moveIn: '202604' }),
    today: '2026-03-31', umd: '고덕동', aptName: '힐스테이트합성센트럴', jibun: '1500', samples: 3,
  },
  {
    label: '지번번지 + (괄호 블록)(송도 형식), 회차 붙은 무순위',
    notice: remainder({ name: '더샵 합성마리나베이(조합원 자격상실세대 3회차)', region: '인천', address: '인천광역시 연수구 송도동 308-1번지(송도국제도시 송도랜드마크시티 6,8공구 A1블록)', moveIn: '202612' }),
    today: '2026-09-10', umd: '송도동', aptName: '더샵합성마리나베이', jibun: '308-1', samples: 8,
  },
  {
    label: '도로명(동 지번)(양주 형식), 임의공급',
    notice: arbitrary({ name: '양주 회천지구 A-20BL 합성로제비앙 센트럴', address: '경기도 양주시 회천중앙로 220(덕계동 903)', moveIn: '202605' }),
    today: '2026-03-11', umd: '덕계동', aptName: '양주회천합성로제비앙센트럴', jibun: '903', samples: 4,
  },
  {
    label: '도로명(동, 단지명)(오산 형식), 조합원 자격상실 APT',
    notice: apt({ name: '힐스테이트 합성 더퍼스트(조합원 자격상실 및 제명세대)(2회차)', address: '경기도 오산시 경기대로 24-27(갈곶동, 힐스테이트합성더퍼스트)', moveIn: '202605' }),
    today: '2026-02-19', umd: '갈곶동', aptName: '힐스테이트합성더퍼스트', jibun: '100', samples: 5,
  },
  {
    label: '지번번지 일원(수원 원천동 형식)',
    notice: resupply({ name: '합성포레나 영흥숲', address: '경기도 수원시 영통구 원천동 333-1번지 일원', moveIn: '202611' }),
    today: '2026-10-21', umd: '원천동', aptName: '합성포레나영흥숲', jibun: '333-1', samples: 3,
  },
];

for (const item of completed) {
  test(`a completed complex keeps its own sales before the winners' move-in: ${item.label}`, async () => {
    const month = monthBefore(item.today);
    const rows = [
      ...sale(item.samples, { aptName: item.aptName, umd: item.umd, jibun: item.jibun, month, unit: 2600, buildYear: item.buildYear ?? 2024 }),
      ...neighbours(item.umd, month),
    ];
    const { result } = await evaluateOn(item.notice, rows, item.today);
    assert.equal(result.evidence.path, 'same', `${item.label}: ${result.reason}`);
    assert.equal(result.evidence.saleSamples, item.samples);
    assert.equal(result.evidence.windowMonths, lotto.tradeMonths);
  });
}

test('a block address with no 동 matches its completed complex by name and adopts its 동 (과천 S6BL form)', async () => {
  const notice = resupply({ name: '과천 합성 벨라르테', address: '경기도 과천시 과천지식정보타운 공공주택지구 S6BL (과천대로8길 65, 과천합성벨라르테)', moveIn: '202612' });
  const today = '2026-09-23';
  const month = monthBefore(today);
  const rows = [
    ...sale(4, { aptName: '과천합성벨라르테', umd: '갈현동', jibun: '700', month, unit: 2600, buildYear: 2024 }),
    // 이름 일부만 같은 다른 블록 단지는 묶지 않는다.
    ...sale(4, { aptName: '과천합성벨라르테(S4BL)', umd: '갈현동', jibun: '710', month, unit: 1000, buildYear: 2024 }),
    ...neighbours('갈현동', month),
  ];
  const { result, valuation } = await evaluateOn(notice, rows, today);
  assert.equal(result.evidence.path, 'same', result.reason);
  assert.equal(result.evidence.saleSamples, 4);
  assert.equal(result.evidence.jibun, 'adopted');
  assert.ok(valuation.includes('locality_adopted'), valuation.join());
});

test('a completed complex keeps its sales, so old cheap presale rows in a wide window no longer set the price (고덕 margin collapse)', async () => {
  const notice = resupply({ name: '힐스테이트 합성 센트럴', address: '경기도 평택시 고덕국제대로 77 (고덕동, 힐스테이트 합성 센트럴)', moveIn: '202604' });
  const today = '2026-03-31';
  const rows = [
    ...sale(3, { aptName: '힐스테이트합성센트럴', umd: '고덕동', jibun: '1500', month: monthBefore(today), unit: 2600, buildYear: 2024 }),
    // 2년 전 분양권(싼 값)
    ...bunyang(8, { aptName: '힐스테이트합성센트럴', umd: '고덕동', jibun: '1500', month: '202405', unit: 1300 }),
    ...neighbours('고덕동', monthBefore(today)),
  ];
  const { result } = await evaluateOn(notice, rows, today);
  assert.equal(result.evidence.path, 'same');
  assert.equal(result.evidence.windowMonths, lotto.tradeMonths);
  assert.equal(result.evidence.saleSamples, 3);
  assert.ok(result.margin > 10000, String(result.margin));
});

// ---- A. 지켜야 할 라운드 2 동작 ----

test('a rebuilt complex still ignores the old building at the same 지번 before move-in (이촌·분당 forms)', async () => {
  for (const { address, umd, jibun, moveIn, today, oldYear } of [
    { address: '서울특별시 용산구 이촌동 301-160 일원', umd: '이촌동', jibun: '301-160', moveIn: '202703', today: '2026-03-30', oldYear: 1974 },
    { address: '경기도 성남시 분당구 정자동 90번지', umd: '정자동', jibun: '90', moveIn: '202712', today: '2026-09-11', oldYear: 1994 },
  ]) {
    const notice = apt({ name: '합성 재건축 르엘', region: umd === '이촌동' ? '서울' : '경기', address, moveIn });
    const month = monthBefore(today);
    const rows = [...sale(5, { aptName: '합성옛아파트', umd, jibun, month, unit: 1200, buildYear: oldYear }), ...neighbours(umd, month, 3000)];
    const { result } = await evaluateOn(notice, rows, today);
    assert.equal(result.evidence.path, 'comparables', address);
    assert.equal(result.evidence.sameRows, 0, address);
  }
});

test('a 행정동 address still finds its complex under the 법정동 (광명1동 form), and presale rows of a new complex still count', async () => {
  const notice = resupply({ name: '광명합성포레나', address: '경기도 광명시 광명1동 9-8번지 일원', moveIn: '202605' });
  const today = '2026-04-22';
  const month = monthBefore(today);
  const rows = [
    ...sale(4, { aptName: '광명합성포레나', umd: '광명동', jibun: '9-8', month, unit: 2600, buildYear: 2026 }),
    ...bunyang(5, { aptName: '광명합성포레나', umd: '광명동', jibun: '9-8', month, unit: 2500 }),
    // 같은 지번의 옛 건물(1980년)은 뺀다.
    ...sale(3, { aptName: '광명옛아파트', umd: '광명동', jibun: '9-8', month, unit: 900, buildYear: 1980 }),
    ...neighbours('광명동', month),
  ];
  const { result, valuation } = await evaluateOn(notice, rows, today);
  assert.equal(result.evidence.path, 'same');
  assert.equal(result.evidence.samples, 9);
  assert.ok(valuation.includes('umd_repaired'), valuation.join());
});

// ---- B. 반복 공급은 같은 단지 거래로만 로또 ----

// 같은 동(신정동) 비교 단지 두 곳의 단가가 크게 갈려 신뢰도 하이지만 근거 약함 게이트 까닭은 없다. 분양가 6억이면 15%를 더 깎아도 마진이 1억을 넘는다.
const cleanPair = (month) => [
  ...sale(5, { aptName: '합성비교가', umd: '신정동', jibun: '7', month, unit: 1500, buildYear: 2018 }),
  ...sale(5, { aptName: '합성비교나', umd: '신정동', jibun: '8', month, unit: 2600, buildYear: 2018 }),
];
const urban = (round) => remainder({ name: `어반합성목동(${round}차)`, region: '서울', address: '서울특별시 양천구 신목로2길 7-12 (신정동, 어반합성목동)', moveIn: '202602' });
const cheap = { models: [{ houseType: '084A', area: 84, price: 60000 }] };

test('a 무순위 of round 3 or more that clears 1억 only on comparables through the stress test is 패스, with no weak alert', async () => {
  const today = '2026-01-19';
  const rows = cleanPair(monthBefore(today));
  // 2차는 반복 공급이 아니지만, 단지 두 곳이 크게 갈린 비교 단지라 스트레스 검사를 쓰지 않아(4차 보정) 로또가 아니다(확인 필요).
  const second = await evaluateOn(urban(2), rows, today, cheap);
  assert.equal(second.result.evidence.path, 'comparables');
  assert.equal(second.result.status, STATUS.CHECK);
  for (const round of [3, 11, 12]) {
    const { result, graded } = await evaluateOn(urban(round), rows, today, cheap);
    assert.equal(result.evidence.path, 'comparables');
    assert.ok(result.margin > 20000, String(result.margin));
    assert.equal(result.status, STATUS.NOT, `${round}차`);
    assert.equal(result.repeatedRound, round);
    assert.equal(result.weakEvidenceAlert, undefined);
    assert.equal(graded.grade, GRADE.PASS);
    assert.ok(graded.gradeReason.startsWith(`반복 공급(${round}차)`), graded.gradeReason);
  }
});

test('a repeated round still becomes 로또 on its own same-complex trades', async () => {
  const today = '2026-01-19';
  const month = monthBefore(today);
  const rows = [...sale(5, { aptName: '어반합성목동', umd: '신정동', jibun: '320', month, unit: 2600, buildYear: 2019 }), ...cleanPair(month)];
  const { result, graded } = await evaluateOn(urban(11), rows, today, cheap);
  assert.equal(result.evidence.path, 'same');
  assert.equal(result.status, STATUS.LOTTO);
  assert.equal(graded.grade, GRADE.LOTTO);
});

test('an 임의공급 of round 2 or more is 패스 on comparables, never 보류 or a weak alert; a first round stays 보류', async () => {
  const today = '2026-01-19';
  const rows = cleanPair(monthBefore(today));
  const notice = (name) => arbitrary({ name, region: '서울', address: '서울특별시 양천구 신정동 320' });
  const repeated = await evaluateOn(notice('어반합성목동 임의공급 2차'), rows, today, cheap);
  assert.equal(repeated.result.status, STATUS.NOT);
  assert.equal(repeated.result.repeatedRound, 2);
  assert.equal(repeated.result.weakEvidenceAlert, undefined);
  assert.equal(repeated.graded.grade, GRADE.PASS);
  const first = await evaluateOn(notice('어반합성목동 임의공급'), rows, today, cheap);
  assert.equal(first.result.status, STATUS.CHECK);
  assert.equal(first.graded.grade, GRADE.HOLD);
});
