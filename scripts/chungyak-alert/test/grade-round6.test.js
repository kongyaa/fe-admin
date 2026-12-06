import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { STATUS, evaluateLotto } from '../src/lotto.js';
import { createWindowReader } from '../src/window-reader.js';

// 6차 보정(2026-12) 합성 테스트. 5차 백테스트에서 2026-07 전에 나온 인천 서구·중구 공고 23건이 추정을 잃은 회귀.
// 국토부 실거래 API는 개편 전 달의 거래도 새 코드(28275, 28290, 28125, 28155)로 준다. 가짜 조회기는 그렇게 동작하고 옛 코드는 비어 있다.
const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));

const ymOf = (row) => row.dealDate.slice(0, 7).replace('-', '');
const RECODED = new Set(['28275', '28290', '28125', '28155']);
const sale = (count, { month, unit = 2000, area = 84, ...extra }) => Array.from({ length: count }, (_, index) => ({
  amount: Math.round(unit * area), area, buildYear: 2024, dealDate: `${month.slice(0, 4)}-${month.slice(4)}-15`, floor: 3 + index, ...extra,
}));

function molit(byCode) {
  const asked = [];
  const pick = (code, months, presale) => (RECODED.has(code) ? byCode[code] ?? [] : []).filter((row) => Boolean(row.presale) === presale && months.includes(ymOf(row)));
  return {
    asked,
    getTrades: async (code, months) => { asked.push([code, ...months]); return pick(code, months, false); },
    getPresale: async (code, months) => ({ rows: pick(code, months, true), ok: true }),
  };
}

async function evaluateIn(notice, byCode, today) {
  const base = molit(byCode);
  const wide = molit(byCode);
  const windowReader = createWindowReader({ getTrades: wide.getTrades, getPresale: wide.getPresale, maxCalls: 300, budgetMs: 60000, onSoft: () => {} });
  const result = await evaluateLotto(notice, {
    config, today, getModels: async () => [{ houseType: '084A', area: 84, price: 100000 }], getTrades: base.getTrades, getPresale: base.getPresale, windowReader,
  });
  return { result, base, wide };
}

const notice = (extra) => ({ key: '1-1', kind: 'apt', houseSecd: '01', region: '인천', name: '합성루원단지', flags: { priceCap: false, publicDistrict: false }, stages: [], ...extra });

test('an old-address 서구 notice announced before 2026-07 finds its trades under the new codes', async () => {
  const months = ['202509', '202510', '202511', '202512', '202601'];
  const byCode = { 28275: months.flatMap((month) => sale(2, { month, aptName: '합성루원단지', umd: '가정동', jibun: '600', unit: 3000 })) };
  const { result, base } = await evaluateIn(notice({ address: '인천광역시 서구 가정동 600' }), byCode, '2026-02-13');
  assert.equal(result.evidence.path, 'same');
  assert.equal(result.evidence.samples, 10);
  assert.notEqual(result.undetermined, '실거래 표본 부족');
  // 새 코드는 개편 전 달도 묻고, 옛 코드는 그대로 함께 묻는다.
  assert.ok(base.asked.some(([code, ...asked]) => code === '28275' && asked.includes('202601')));
  assert.ok(base.asked.some(([code]) => code === '28260'));
});

test('an old-address 중구 영종 notice without a 동 match keeps its comparables estimate', async () => {
  const byCode = { 28155: ['비교가', '비교나', '비교다', '비교라'].flatMap((aptName, index) => sale(4, { month: '202601', aptName, umd: '운남동', jibun: String(10 + index) })) };
  const { result } = await evaluateIn(notice({ address: '인천광역시 중구 운남동 1696-1(영종하늘도시 A20BL)', name: '합성영종단지' }), byCode, '2026-02-01');
  assert.equal(result.evidence.path, 'comparables');
  assert.ok(Number.isFinite(result.margin), String(result.margin));
});

test('a 검단구 당하동 notice still widens its window across the reform (5차 보정 HIGH stays fixed)', async () => {
  // 같은 단지 거래는 9개월 전(202602)에만 있다. 기본 6개월 창에는 비교 단지만 있다.
  const byCode = {
    28290: [
      ...sale(4, { month: '202602', aptName: '합성검단단지', umd: '당하동', jibun: '1', unit: 3000, buildYear: null, presale: true, ownership: '' }),
      ...['비교가', '비교나'].flatMap((aptName, index) => sale(3, { month: '202610', aptName, umd: '당하동', jibun: String(20 + index) })),
    ],
  };
  const { result, wide } = await evaluateIn(notice({ address: '인천광역시 검단구 당하동 1', name: '합성검단단지', moveIn: '202812' }), byCode, '2026-11-05');
  // 같은 단지 거래 4건을 12개월 창에서 찾았다(비교 단지 추정과 겨룬 뒤 더 나은 쪽을 쓴다).
  assert.equal(result.evidence.contest.windowStep, 1);
  assert.equal(result.evidence.sameRows, 4);
  assert.notEqual(result.status, STATUS.UNDETERMINED);
  // 넓힌 창은 새 코드의 개편 전 달과 옛 코드를 모두 읽었다.
  assert.ok(wide.asked.some(([code, month]) => code === '28290' && month === '202602'), JSON.stringify(wide.asked));
  assert.ok(wide.asked.some(([code, month]) => code === '28260' && month === '202602'), JSON.stringify(wide.asked));
});
