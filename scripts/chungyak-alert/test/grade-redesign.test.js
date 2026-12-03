import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { competitionFacts, createDistrictSignals, districtSettings } from '../src/district-signals.js';
import { parseArbitraryRound } from '../src/lotto.js';
import { sameSize } from '../src/market-estimate.js';
import { GROUP, blockOf, districtKeyOf, groupOf, isTwinNotice, sameDistrictArea, sigunguOf } from '../src/notice-class.js';

// 2026-12 청약 등급 개편에서 새로 생긴 조각: 지구 이름, ±10% 면적, 임의공급 차수, 같은 지구 신호(공고 이력과 경쟁률 API).
// 값은 모두 합성이다. 외부 호출은 가짜 fetch로 대신한다.
const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const TODAY = '2026-12-04';

test('districtKeyOf reads config keywords first, then the word before a block mark, and rejects generic words', () => {
  assert.equal(districtKeyOf('고양창릉 A-4블록 공공분양', config), '고양창릉');
  assert.equal(districtKeyOf('LH 창릉지구 S-2BL', config), '고양창릉');
  // 짧은 별칭은 목록에 없다. 블록 표시 바로 앞 낱말이면 그 낱말이 지구다(시군구 확인으로 가린다).
  assert.equal(districtKeyOf('LH 창릉 S-2BL', config), '창릉');
  // 다른 이름에 섞인 짧은 이름은 그 지구가 아니다.
  assert.equal(districtKeyOf('광교산 합성단지 A-1BL', config), '합성단지');
  assert.equal(districtKeyOf('검단산 합성단지', config), null);
  assert.equal(districtKeyOf('인천검단 AA-21BL', config), '검단');
  assert.equal(districtKeyOf('검단신도시 합성단지', config), '검단');
  // 공백을 무시한다.
  assert.equal(districtKeyOf('하남 교산 A-1BL', config), '하남교산');
  // 목록에 없으면 블록 표시 바로 앞 낱말이다.
  assert.equal(districtKeyOf('LH 합성가정2 A1BL', config), '합성가정2');
  assert.equal(districtKeyOf('(합성지구 B-3블럭) 분양', config), '합성지구');
  // 일반 낱말, 한글 한 글자, 블록 표시 없음은 지구를 모른다.
  assert.equal(districtKeyOf('공공분양 A-3BL', config), null);
  assert.equal(districtKeyOf('뉴홈 A-3BL', config), null);
  assert.equal(districtKeyOf('가 A-3BL', config), null);
  assert.equal(districtKeyOf('합성단지 아파트', config), null);
  assert.equal(districtKeyOf('', config), null);
  assert.equal(districtKeyOf(null, config), null);
});

test('sameSize uses ±areaToleranceRate of the judged area, and falls back to the old absolute ㎡ tolerance', () => {
  const lotto = { areaToleranceRate: 0.1, areaToleranceM2: 3 };
  assert.equal(config.lotto.areaToleranceRate, 0.1);
  assert.equal(sameSize(92.4, 84, lotto), true);
  assert.equal(sameSize(75.6, 84, lotto), true);
  assert.equal(sameSize(92.5, 84, lotto), false);
  assert.equal(sameSize(75.5, 84, lotto), false);
  // 59㎡는 ±5.9㎡다(예전 ±3㎡보다 넓다).
  assert.equal(sameSize(64.5, 59, lotto), true);
  // 비율이 없거나 틀리면 예전 절대 기준이다.
  for (const rate of [undefined, 0, 1, -0.1, '0.1']) {
    const fallback = { areaToleranceRate: rate, areaToleranceM2: 3 };
    assert.equal(sameSize(87, 84, fallback), true);
    assert.equal(sameSize(87.5, 84, fallback), false);
  }
});

test('parseArbitraryRound reads the 임의공급 round from the notice name', () => {
  assert.equal(parseArbitraryRound('합성단지 임의공급 3차'), 3);
  assert.equal(parseArbitraryRound('합성단지 임의공급(2차)'), 2);
  assert.equal(parseArbitraryRound('합성단지 (4차)'), 4);
  assert.equal(parseArbitraryRound('합성단지 임의공급'), null);
  assert.equal(parseArbitraryRound('합성단지 임의공급 0차'), null);
  assert.equal(parseArbitraryRound(undefined), null);
});

test('districtSettings falls back to the defaults for missing or bad values', () => {
  const defaults = { historyMonths: 12, historyBudgetMs: 30000, historyMaxPages: 9, minRate: 10, maxCalls: 20, budgetMs: 60000, timeoutMs: 10000 };
  assert.deepEqual(districtSettings({}), defaults);
  assert.deepEqual(districtSettings({ grade: { historyMonths: 6, historyMaxPages: 'x', competition: { minRate: 5, maxCalls: -1, budgetMs: 'x' } } }), { ...defaults, historyMonths: 6, minRate: 5 });
  assert.deepEqual(districtSettings(config), { ...defaults, historyBudgetMs: config.grade.historyBudgetMs, historyMaxPages: config.grade.historyMaxPages });
  assert.equal(districtSettings(config).minRate, config.grade.competition.minRate);
});

test('competitionFacts keeps the 1순위 rate and flags a shortfall in any house type', () => {
  assert.equal(competitionFacts(null), null);
  assert.deepEqual(competitionFacts({ rate: 12.5, byType: [{ shortfall: false }] }), { rate: 12.5, shortfall: false });
  assert.deepEqual(competitionFacts({ rate: null, byType: [{ shortfall: false }, { shortfall: true }] }), { rate: null, shortfall: true });
});

// ---- 같은 지구 신호(가짜 청약홈) ----

const SUBJECT = {
  key: '900-1', kind: 'apt', houseManageNo: '900', pblancNo: '1', houseSecd: '01', typeLabel: 'APT',
  name: '고양창릉 A-9블록', announceDate: '2026-11-20', flags: { publicDistrict: true }, region: '경기', address: '경기도 고양시 덕양구 합성동 1',
};
const detail = (no, name, date, extra = {}) => ({
  HOUSE_MANAGE_NO: String(no), PBLANC_NO: '1', HOUSE_NM: name, HOUSE_SECD: '01', RCRIT_PBLANC_DE: date,
  SUBSCRPT_AREA_CODE_NM: '경기', HSSPLY_ADRES: '경기도 고양시 덕양구 합성동 1', ...extra,
});
// 1순위 행 두 거주지역(접수건수는 더하고 공급세대수는 한 번만 센다)과 2순위 행(빼고 본다).
const competitionRows = (households, applicants) => [
  { SUBSCRPT_RANK_CODE: '1', HOUSE_TY: '084.9000A', RESIDE_SECD: '01', SUPLY_HSHLDCO: String(households), REQ_CNT: String(Math.ceil(applicants / 2)) },
  { SUBSCRPT_RANK_CODE: '1', HOUSE_TY: '084.9000A', RESIDE_SECD: '02', SUPLY_HSHLDCO: String(households), REQ_CNT: String(Math.floor(applicants / 2)) },
  { SUBSCRPT_RANK_CODE: '2', HOUSE_TY: '084.9000A', RESIDE_SECD: '01', SUPLY_HSHLDCO: String(households), REQ_CNT: '99999' },
];

// apt, remainder, arbitrary는 각 엔드포인트의 상세 행, competition은 공고 관리번호별 경쟁률 행 또는 HTTP 상태다.
function fakeApplyhome({ apt = [], remainder = [], arbitrary = [], competition = {}, historyStatus = null }) {
  const calls = [];
  const fetch = async (url) => {
    const text = String(url);
    const parsed = new URL(text);
    calls.push(text);
    if (text.includes('LttotPblancDetail')) {
      if (historyStatus) return new Response('', { status: historyStatus });
      const rows = text.includes('getAPTLttotPblancDetail') ? apt : text.includes('getRemndrLttotPblancDetail') ? remainder : text.includes('getOPTLttotPblancDetail') ? arbitrary : [];
      return Response.json({ totalCount: rows.length, data: rows });
    }
    if (text.includes('getAPTLttotPblancCmpet')) {
      const answer = competition[parsed.searchParams.get('cond[HOUSE_MANAGE_NO::EQ]')];
      if (typeof answer === 'number') return new Response('', { status: answer });
      return Response.json({ totalCount: (answer ?? []).length, data: answer ?? [] });
    }
    throw new Error(`unexpected ${text}`);
  };
  return { fetch, calls };
}

function signals(fake, overrides = {}) {
  const counts = {};
  const soft = [];
  const client = createDistrictSignals({
    fetch: fake.fetch, key: 'synthetic-key', sleep: async () => {}, today: TODAY, config: overrides.config ?? config,
    counts, onSoft: (kind) => soft.push(kind), now: overrides.now,
  });
  return { client, counts, soft };
}
const competitionCalls = (fake) => fake.calls.filter((url) => url.includes('Cmpet'));

test('district signals: the best 1순위 rate of earlier same-district blocks within 12 months, read once per block', async () => {
  const fake = fakeApplyhome({
    apt: [
      detail(901, '고양창릉 A-1블록', '2026-03-10'),
      detail(902, '고양 창릉 S-2BL', '2026-08-01'),
      detail(903, '고양창릉 A-3블록', '2025-10-01'), // 12개월 밖
      detail(904, '남양주왕숙 A-1블록', '2026-05-01'), // 다른 지구
      detail(905, '고양창릉 A-5블록', '2026-11-30'), // 공고보다 늦음
      detail(900, '고양창릉 A-9블록', '2026-11-20'), // 공고 자신
    ],
    competition: { 901: competitionRows(100, 800), 902: competitionRows(50, 1250) },
  });
  const { client, counts, soft } = signals(fake);
  const result = await client.signalsFor(SUBJECT);
  assert.deepEqual(result, { district: '고양창릉', competition: { rate: 25 }, weakDemand: null, earlierBlocks: 2 });
  assert.equal(client.minRate, 10);

  // 공고 이력은 APT·무순위·임의공급 엔드포인트를 공고일 조건으로 읽는다(임의공급은 YYYYMMDD).
  const history = fake.calls.filter((url) => url.includes('LttotPblancDetail')).map((url) => new URL(url));
  assert.deepEqual(history.map((url) => url.pathname.split('/').at(-1)), ['getAPTLttotPblancDetail', 'getRemndrLttotPblancDetail', 'getOPTLttotPblancDetail']);
  assert.ok(/^2025-12-0\d$/.test(history[0].searchParams.get('cond[RCRIT_PBLANC_DE::GTE]')), history[0].search);
  assert.ok(/^2025120\d$/.test(history[2].searchParams.get('cond[RCRIT_PBLANC_DE::GTE]')), history[2].search);

  // 경쟁률은 공고 관리번호와 공고 번호로 거른다. 새 블록부터 부른다.
  const asked = competitionCalls(fake).map((url) => new URL(url));
  assert.ok(asked.every((url) => url.pathname.endsWith('/ApplyhomeInfoCmpetRtSvc/v1/getAPTLttotPblancCmpet')));
  assert.deepEqual(asked.map((url) => url.searchParams.get('cond[HOUSE_MANAGE_NO::EQ]')), ['902', '901']);
  assert.deepEqual(asked.map((url) => url.searchParams.get('cond[PBLANC_NO::EQ]')), ['1', '1']);
  assert.equal(counts.competition_calls, 2);
  assert.equal(counts.signal_presale_block_todo, 1);
  assert.deepEqual(soft, []);

  // 같은 실행에서는 이력과 경쟁률을 다시 부르지 않는다.
  const before = fake.calls.length;
  // 다른 블록 공고(공고일이 900보다 앞서 900은 앞 블록이 아니다)도 같은 블록의 경쟁률을 다시 부르지 않는다.
  const again = await client.signalsFor({ ...SUBJECT, key: '906-1', houseManageNo: '906', name: '고양창릉 A-6블록', announceDate: '2026-11-19' });
  assert.deepEqual(again.competition, { rate: 25 });
  assert.equal(fake.calls.length, before);
  assert.equal(counts.competition_calls, 2);
});

test('district signals: a 1순위 shortfall or a leftover (무순위 04, 임의공급) in the district is weak demand', async () => {
  const shortfall = fakeApplyhome({
    apt: [detail(901, '고양창릉 A-1블록', '2026-03-10'), detail(902, '고양창릉 A-2블록', '2026-06-10')],
    competition: {
      901: competitionRows(100, 2000),
      // 두 주택형 중 하나만 미달이어도 약한 수요다.
      902: [...competitionRows(100, 1500), { SUBSCRPT_RANK_CODE: '1', HOUSE_TY: '059.9000A', RESIDE_SECD: '01', SUPLY_HSHLDCO: '40', REQ_CNT: '12' }],
    },
  });
  const first = await signals(shortfall).client.signalsFor(SUBJECT);
  assert.deepEqual(first.weakDemand, { kind: 'shortfall' });
  assert.deepEqual(first.competition, { rate: 20 });

  const leftover = fakeApplyhome({
    remainder: [
      detail(911, '고양창릉 A-1블록', '2026-09-01', { HOUSE_SECD: '04' }),
      detail(912, '고양창릉 A-2블록', '2026-09-02', { HOUSE_SECD: '06' }), // 재공급은 남은 물량이 아니다
      detail(913, '남양주왕숙 A-1블록', '2026-09-03', { HOUSE_SECD: '04' }),
    ],
    arbitrary: [detail(914, '고양창릉 A-4BL 임의공급', '2026-10-01')],
  });
  const second = await signals(leftover).client.signalsFor(SUBJECT);
  assert.deepEqual(second, { district: '고양창릉', competition: null, weakDemand: { kind: 'leftover', count: 2 }, earlierBlocks: 0 });
  assert.deepEqual(competitionCalls(leftover), []);
});

test('district signals: maxCalls and the time budget cap competition calls', async () => {
  const blocks = [detail(901, '고양창릉 A-1블록', '2026-03-10'), detail(902, '고양창릉 A-2블록', '2026-06-10'), detail(903, '고양창릉 A-3블록', '2026-07-10')];
  const competition = { 901: competitionRows(10, 300), 902: competitionRows(10, 50), 903: competitionRows(10, 60) };
  const capped = fakeApplyhome({ apt: blocks, competition });
  const limited = signals(capped, { config: { ...config, grade: { ...config.grade, competition: { ...config.grade.competition, maxCalls: 2 } } } });
  const result = await limited.client.signalsFor(SUBJECT);
  // 새 블록 둘만 부르고 가장 오래된 블록(경쟁률 30)은 보지 않는다.
  assert.deepEqual(result.competition, { rate: 6 });
  assert.equal(limited.counts.competition_calls, 2);
  assert.equal(limited.counts.competition_capped, 1);

  // 경쟁률 호출마다 40초가 흐른다. 60초 예산이면 두 번째 호출 뒤 멈춘다.
  let clock = 0;
  const slow = fakeApplyhome({ apt: blocks, competition });
  const tick = { ...slow, fetch: async (url) => { if (String(url).includes('Cmpet')) clock += 40000; return slow.fetch(url); } };
  const timed = signals(tick, { now: () => clock });
  await timed.client.signalsFor(SUBJECT);
  assert.equal(timed.counts.competition_calls, 2);
  assert.equal(timed.counts.competition_capped, 1);
});

test('district signals: a failed competition call is no signal and a soft count; an outage stops later calls', async () => {
  const blocks = [detail(901, '고양창릉 A-1블록', '2026-03-10'), detail(902, '고양창릉 A-2블록', '2026-06-10')];
  // 500은 장애가 아니다. 다음 블록은 부른다.
  const flaky = fakeApplyhome({ apt: blocks, competition: { 902: 500, 901: competitionRows(10, 150) } });
  const one = signals(flaky);
  const first = await one.client.signalsFor(SUBJECT);
  assert.deepEqual(first.competition, { rate: 15 });
  assert.equal(one.counts.competition_failed, 1);
  assert.deepEqual(one.soft, ['competition_failed']);

  // 403(활용신청 전)은 이번 실행의 남은 호출을 막는다.
  const denied = fakeApplyhome({ apt: blocks, competition: { 902: 403, 901: competitionRows(10, 150) } });
  const two = signals(denied);
  const second = await two.client.signalsFor(SUBJECT);
  assert.equal(second.competition, null);
  assert.equal(second.weakDemand, null);
  assert.equal(two.counts.competition_failed, 1);
  assert.equal(two.counts.competition_capped, 1);
  assert.equal(competitionCalls(denied).length, 1);
});

test('district signals: only 신도시·공공택지 APT notices with a known district get signals; history failure is a soft count', async () => {
  const fake = fakeApplyhome({ apt: [detail(901, '고양창릉 A-1블록', '2026-03-10')] });
  const { client, counts } = signals(fake);
  // 그룹이 다르면 부르지 않는다.
  const other = { ...SUBJECT, flags: {} };
  assert.equal(groupOf(other, config), GROUP.OTHER);
  assert.equal(await client.signalsFor(other), null);
  assert.equal(await client.signalsFor({ ...SUBJECT, kind: 'remainder', houseSecd: '04' }), null);
  // 지구를 모르면 신호 없음이고 건수만 센다.
  assert.equal(await client.signalsFor({ ...SUBJECT, name: '합성단지 아파트' }), null);
  assert.equal(counts.district_unmatched, 1);
  assert.deepEqual(fake.calls, []);
  // LH 공고는 신도시 그룹이다.
  assert.equal(groupOf({ ...SUBJECT, kind: 'lh', flags: {} }, config), GROUP.NEWTOWN);

  const broken = fakeApplyhome({ historyStatus: 403 });
  const failed = signals(broken);
  assert.equal(await failed.client.signalsFor(SUBJECT), null);
  assert.equal(failed.counts.district_history_failed, 1);
  assert.deepEqual(failed.soft, ['district_history_failed']);
  // 이력은 한 번만 읽는다.
  const calls = broken.calls.length;
  assert.equal(await failed.client.signalsFor(SUBJECT), null);
  assert.equal(broken.calls.length, calls);

  // 키가 없으면 부르지 않는다.
  const keyless = createDistrictSignals({ fetch: fake.fetch, key: '', sleep: async () => {}, today: TODAY, config });
  assert.equal(await keyless.signalsFor(SUBJECT), null);
});

test('same-district area: same region and 시군구 from the address; 인천 개편 names stay one area', () => {
  assert.equal(sigunguOf('경기도 하남시 교산동 1'), '하남시');
  assert.equal(sigunguOf('서울특별시 강남구 역삼동 1'), '강남구');
  assert.equal(sigunguOf('경기도 부천시 대장지구 A-1BL'), '부천시');
  assert.equal(sigunguOf('경기도'), null);
  assert.equal(sigunguOf('인천광역시 서구 합성동 1', '인천'), sigunguOf('인천광역시 검단구 합성동 1', '인천'));
  const at = (region, address) => ({ region, address });
  assert.equal(sameDistrictArea(at('경기', '경기도 하남시 교산동 1'), at('경기', '경기도 하남시 천현동 2')), true);
  assert.equal(sameDistrictArea(at('경기', '경기도 하남시 교산동 1'), at('경기', '경기도 수원시 영통구 이의동 1')), false);
  assert.equal(sameDistrictArea(at('경기', '경기도 하남시 교산동 1'), at('서울', '서울특별시 하남시 1')), false);
  assert.equal(sameDistrictArea(at('경기', '경기도'), at('경기', '경기도')), false);
  assert.equal(blockOf('고양창릉 A-9블록'), 'A9');
  assert.equal(blockOf('고양창릉A9BL'), 'A9');
  assert.equal(blockOf('합성단지'), null);
  const notice = { name: '고양창릉 A-9블록', announceDate: '2026-11-20' };
  assert.equal(isTwinNotice({ name: 'LH 고양창릉 A9BL 공공분양', announceDate: '2026-11-18' }, notice, 3), true);
  assert.equal(isTwinNotice({ name: '고양창릉 A-9블록', announceDate: '2026-11-22' }, notice, 3), true);
  assert.equal(isTwinNotice({ name: '고양창릉 A-9블록', announceDate: '2026-10-01' }, notice, 3), false);
  assert.equal(isTwinNotice({ name: '고양창릉 A-8블록', announceDate: '2026-11-19' }, notice, 3), false);
});

test('district signals: other 시군구, colliding names and the notice own LH/청약홈 twin are not earlier blocks', async () => {
  const fake = fakeApplyhome({
    apt: [
      detail(901, '고양창릉 A-1블록', '2026-03-10'),
      // 같은 지구 이름이지만 다른 시군구다.
      detail(902, '고양창릉 A-2블록', '2026-04-10', { HSSPLY_ADRES: '경기도 파주시 합성동 1' }),
      // 다른 시도다.
      detail(903, '고양창릉 A-3블록', '2026-05-10', { SUBSCRPT_AREA_CODE_NM: '서울', HSSPLY_ADRES: '서울특별시 은평구 합성동 1' }),
      // 같은 블록이 며칠 앞서 청약홈에 올라온 쌍이다(LH 공고의 쌍둥이).
      detail(904, 'LH 고양창릉 A9BL', '2026-11-18'),
    ],
    competition: { 901: competitionRows(10, 150), 902: competitionRows(10, 900), 903: competitionRows(10, 900), 904: competitionRows(10, 900) },
  });
  const { client } = signals(fake);
  const lh = { ...SUBJECT, key: 'lh-1', kind: 'lh', houseManageNo: 'lh-1', pblancNo: null };
  const result = await client.signalsFor(lh);
  assert.deepEqual(result, { district: '고양창릉', competition: { rate: 15 }, weakDemand: null, earlierBlocks: 1 });
  assert.deepEqual(competitionCalls(fake).map((url) => new URL(url).searchParams.get('cond[HOUSE_MANAGE_NO::EQ]')), ['901']);

  // 공고 주소에 시군구가 없으면 같은 지구를 가릴 수 없어 신호 없음이고 이력을 읽지 않는다.
  const blind = fakeApplyhome({ apt: [detail(901, '고양창릉 A-1블록', '2026-03-10')] });
  const quiet = signals(blind);
  assert.equal(await quiet.client.signalsFor({ ...SUBJECT, address: '경기도' }), null);
  assert.equal(quiet.counts.district_area_unknown, 1);
  assert.deepEqual(blind.calls, []);
});

test('district history: a deadline and a page cap stop it as a soft count, its time counts in the competition budget, and only table regions are kept', async () => {
  const blocks = [detail(901, '고양창릉 A-1블록', '2026-03-10'), detail(902, '고양창릉 A-2블록', '2026-06-10')];
  // 이력 한 쪽마다 20초가 흐르면 30초 안에 세 엔드포인트를 다 읽지 못한다. 신호 없음이고 soft 건수다.
  let clock = 0;
  const slow = fakeApplyhome({ apt: blocks, competition: { 901: competitionRows(10, 300), 902: competitionRows(10, 300) } });
  const ticking = { ...slow, fetch: async (url) => { if (String(url).includes('LttotPblancDetail')) clock += 20000; return slow.fetch(url); } };
  const late = signals(ticking, { now: () => clock });
  assert.equal(await late.client.signalsFor(SUBJECT), null);
  assert.equal(late.counts.district_history_capped, 1);
  assert.equal(late.counts.district_history_failed ?? 0, 0);
  assert.deepEqual(late.soft, ['district_history_capped']);
  assert.equal(slow.calls.filter((url) => url.includes('LttotPblancDetail')).length, 2);
  assert.deepEqual(competitionCalls(slow), []);

  // 쪽 수 상한도 같다.
  const paged = fakeApplyhome({ apt: blocks });
  const capped = signals(paged, { config: { ...config, grade: { ...config.grade, historyMaxPages: 2 } } });
  assert.equal(await capped.client.signalsFor(SUBJECT), null);
  assert.equal(capped.counts.district_history_capped, 1);
  assert.equal(paged.calls.length, 2);

  // 이력에 든 시간은 경쟁률 예산(60초)에 든다. 이력이 50초 걸리면 첫 경쟁률 호출 뒤 남은 예산이 없다.
  clock = 0;
  const spent = fakeApplyhome({ apt: blocks, competition: { 901: competitionRows(10, 300), 902: competitionRows(10, 300) } });
  const spending = { ...spent, fetch: async (url) => { const text = String(url); if (text.includes('LttotPblancDetail')) clock += 9000; if (text.includes('Cmpet')) clock += 30000; return spent.fetch(url); } };
  const budget = signals(spending, { now: () => clock, config: { ...config, grade: { ...config.grade, historyBudgetMs: 60000 } } });
  const result = await budget.client.signalsFor(SUBJECT);
  assert.equal(budget.counts.competition_calls, 2);
  assert.equal(result.earlierBlocks, 2);
  clock = 0;
  const spent2 = fakeApplyhome({ apt: blocks, competition: { 901: competitionRows(10, 300), 902: competitionRows(10, 300) } });
  const spending2 = { ...spent2, fetch: async (url) => { const text = String(url); if (text.includes('LttotPblancDetail')) clock += 17000; if (text.includes('Cmpet')) clock += 30000; return spent2.fetch(url); } };
  const budget2 = signals(spending2, { now: () => clock, config: { ...config, grade: { ...config.grade, historyBudgetMs: 60000 } } });
  await budget2.client.signalsFor(SUBJECT);
  // 이력 51초 + 첫 호출 30초로 60초를 넘어 두 번째 블록은 부르지 않는다.
  assert.equal(budget2.counts.competition_calls, 1);
  assert.equal(budget2.counts.competition_capped, 1);

  // 표 지역 밖(부산) 공고는 이력에서 버린다.
  const far = fakeApplyhome({ apt: [detail(901, '고양창릉 A-1블록', '2026-03-10', { SUBSCRPT_AREA_CODE_NM: '부산', HSSPLY_ADRES: '부산광역시 고양시 덕양구 합성동 1' })], competition: { 901: competitionRows(10, 300) } });
  const farResult = await signals(far).client.signalsFor({ ...SUBJECT, region: '부산', address: '부산광역시 고양시 덕양구 합성동 1' });
  assert.equal(farResult.earlierBlocks, 0);
  assert.deepEqual(competitionCalls(far), []);
});
