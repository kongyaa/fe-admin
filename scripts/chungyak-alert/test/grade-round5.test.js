import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { blockTokens, buildSubject, readTradesFor, sameComplexRows } from '../src/market-estimate.js';
import { rentalRule } from '../src/rental.js';
import { reformPartners, resolveAddress } from '../src/sgg-codes.js';
import { createWindowReader } from '../src/window-reader.js';

// 5차 보정(2026-12) 합성 테스트. 공고 이름과 주소는 공개 공고의 형식을 본뜬 것이고 금액은 지어낸 값이다.
const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const { market, lotto } = config;
const today = '2026-11-05';
const context = { market, lotto, today };

// ---- HIGH. 인천 개편 전후 코드는 한 묶음 ----

test('readTradesFor keeps a reform partner code with the code that holds the 동, so the widened window can still read it', async () => {
  // 검단구 당하동 공고: 개편 전 달(202606)의 서구 옛 코드(28260)에만 당하동 거래가 있고 새 코드(28290)의 개편 뒤 달에는 없다.
  const trade = (umd, month, floor) => ({ aptName: '합성단지', umd, jibun: '1', dealDate: `${month.slice(0, 4)}-${month.slice(4)}-15`, amount: 90000, area: 84, floor });
  const byCode = { 28260: [trade('당하동', '202606', 3)], 28290: [trade('불로동', '202610', 7)], 28245: [trade('계산동', '202610', 9)] };
  const getTrades = async (code) => byCode[code];
  const read = await readTradesFor(getTrades, { codes: ['28260', '28290', '28245'] }, ['202610', '202606'], { umd: '당하동' });
  assert.deepEqual(read.codes, ['28260', '28290']);
  assert.equal(read.crossWard, false);
  // 반대쪽(새 코드에만 동이 있음)도 옛 코드를 함께 남긴다.
  const back = await readTradesFor(getTrades, { codes: ['28260', '28290', '28245'] }, ['202610', '202606'], { umd: '불로동' });
  assert.deepEqual(back.codes, ['28260', '28290']);
  assert.ok(reformPartners('28290').includes('28260'));
  assert.deepEqual(reformPartners('11680'), []);
});

test('a window read whose codes were all filtered out by month is not a successful empty read', async () => {
  let calls = 0;
  const reader = createWindowReader({
    getTrades: async () => { calls += 1; return []; },
    getPresale: async () => { calls += 1; return { rows: [], ok: true }; },
    maxCalls: 100, budgetMs: 60000,
  });
  // 28260(옛 서구)은 2026-06까지만 읽는 코드다.
  assert.equal(await reader.read(['28260'], ['202608', '202609']), null);
  assert.equal(await reader.read(['28260', '28140'], ['202608'], { trades: false }), null);
  assert.equal(calls, 0);
  // 쓰이던 달이 하나라도 있으면 읽고, 거래가 없으면 빈 결과다. 새 코드(28290)는 개편 전 달도 읽는다.
  assert.deepEqual(await reader.read(['28290'], ['202601', '202602']), []);
  assert.deepEqual(await reader.read(['28290', '28260'], ['202601', '202608']), []);
  assert.deepEqual(await reader.read([], ['202601']), []);
});

// ---- MEDIUM-1. 이름으로 임대 거르기: 임차인모집은 거부어보다 먼저 ----

test('rental-by-name: 임차인모집 wins over the veto words, and 공공임대·임대주택 with 입주자모집 is rental', () => {
  const rule = (name) => rentalRule({ kind: 'apt', typeLabel: 'APT', name }, config);
  for (const name of ['합성 공공임대 잔여세대 임차인모집', '합성 국민임대주택 일반공급 임차인모집 공고', '임대주택 추가 입주자 모집', '공공임대주택 예비입주자 모집']) {
    assert.equal(rule(name), 'name_strong', name);
  }
  // 4차 보정 결정 그대로: 임대 표시가 없어 분양이다.
  assert.equal(rule('군포대야미지구 A-1블록 6년 분양전환공공임대주택(본청약)'), null);
  // 분양전환만으로는 입주자모집과 짝이 되지 않고, 거부어는 조건어 규칙을 계속 막는다.
  assert.equal(rule('합성 분양전환 아파트 입주자모집'), null);
  for (const name of ['10년 공공임대 분양전환 세대 일반공급', '분양전환 공공임대 잔여세대 일반분양', '공공임대 잔여세대 입주자모집']) {
    assert.equal(rule(name), null, name);
  }
  // 일반 분양 공고 이름은 그대로 분양이다.
  assert.equal(rule('합성자이 입주자모집공고'), null);
});

// ---- MEDIUM-2. 동·리·로·길로 끝나는 낱말만 시군이 아니다 ----

test('a city name followed by a 동-starting district name still maps (화성동탄2, 용인동백, 평택동삭)', () => {
  const of = (address) => resolveAddress(address, '경기');
  for (const [address, code] of [['화성동탄2 A-1블록', '41591'], ['용인동백 12', '41461'], ['평택동삭 A1', '41220']]) {
    const resolved = of(address);
    assert.equal(resolved.region, '경기', address);
    assert.ok(resolved.codes.includes(code), `${address}: ${resolved.codes.join()}`);
  }
  // 동·도로 이름 자체는 여전히 시군이 아니다.
  for (const word of ['시흥동 1', '하남대로 1', '이천로 1', '양평동 1', '광명리 1', '김포길 1', '성남동1가 1']) {
    assert.deepEqual(of(word).codes, [], word);
  }
});

// ---- LOW. 공급 차수, 괄호 차수, ASCII 로마 숫자 ----

test('supply-round phrases are not complex phases, parenthesised phases count on trade names, and ASCII II is phase 2', () => {
  for (const name of ['합성 무순위(사후) 3차', '합성 계약취소주택 3차', '합성 제2차 임의공급', '합성 2차 무순위', '합성 무순위 2차']) {
    assert.equal(blockTokens(name), '', name);
  }
  assert.equal(blockTokens('합성센트럴2차 아파트 무순위(사후)(3차)'), 'p2');
  assert.equal(blockTokens('합성 II'), 'p2');
  assert.equal(blockTokens('합성 III'), 'p3');
  assert.equal(blockTokens('합성 IV'), 'p4');
  assert.equal(blockTokens('합성 VIP'), '');
  // 공고 이름의 괄호 차수는 공급 차수로 보고, 거래 단지명의 괄호 차수는 단지 차수로 본다.
  assert.equal(blockTokens('검단센트럴포레나(2차)'), '');
  assert.equal(blockTokens('검단센트럴포레나(2차)', { parenPhase: true }), 'p2');
});

test('an unverified-동 notice "검단 센트럴 포레나" does not take trades of "검단센트럴포레나(2차)"', () => {
  const subject = buildSubject({ name: '검단 센트럴 포레나', builder: '', umd: '당하동', umdUnverified: true, jibun: null, moveIn: '202812', today, market });
  const rowsOf = (aptName) => Array.from({ length: 4 }, (_, index) => ({
    aptName, umd: '불로동', jibun: '100', amount: 50000, area: 84, buildYear: null, presale: true, ownership: '', dealDate: '2026-10-15', floor: 5 + index,
  }));
  assert.equal(sameComplexRows(rowsOf('검단센트럴포레나(2차)'), subject, 84, context).length, 0);
  assert.equal(sameComplexRows(rowsOf('검단센트럴포레나 II'), subject, 84, context).length, 0);
  assert.equal(sameComplexRows(rowsOf('검단센트럴포레나'), subject, 84, context).length, 4);
});
