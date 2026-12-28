import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BUDGET_MS, CONCURRENCY, MAX_DETAIL_COMPLEXES, REASONS, RULE_VERSION, agreesWithCap, attachJeonse, compareJeonse, createRentClient, parseRentXml,
} from '../src/pipeline/rentals/jeonse.js';
import {
  carryMyhome, collectMyhome, groupMyhome, parseMyhome, regionOf, toManwon, toWholeManwon,
} from '../src/pipeline/rentals/myhome.js';
import {
  myhomeBody, myhomeRow, rentItem, rentXml,
} from './rentals-fixtures.js';

const today = '2026-12-29';
const sleep = async () => {};
const key = 'secret+key/==';

test('마이홈: 공고로 묶고 원을 만원으로 바꾼다', () => {
  const { notices, excluded } = groupMyhome([
    myhomeRow(),
    myhomeRow({ houseSn: 2, hsmpNm: '하남감일 가상2단지', sumSuplyCo: 40, rentGtn: 0, mtRntchrg: 0, totHshldCo: '' }),
    myhomeRow({ pblancId: '600', pblancNm: '전세임대 모집', suplyTyNm: '전세임대' }),
  ]);
  assert.equal(excluded, 1);
  assert.deepEqual(notices, [{
    id: 'myhome-500',
    agency: 'LH',
    name: '하남감일 가상단지 외 1곳 국민임대',
    title: '하남감일 가상단지 국민임대주택 예비입주자 모집공고',
    type: '국민임대',
    tier: 'main',
    sizeOk: null,
    region: '하남',
    district: '하남시',
    audience: ['신혼부부', '일반'],
    audienceText: null,
    households: 100,
    householdsText: '100세대',
    noticeDate: '2026-12-10',
    periods: [{ label: '접수', start: '2027-01-05', end: '2027-01-07' }],
    start: '2027-01-05',
    end: '2027-01-07',
    winnerDate: '2027-03-20',
    summary: null,
    facts: [],
    conditions: null,
    complexes: [
      {
        name: '하남감일 가상단지', district: '하남시', dong: '감이동', households: 700, units: [{ area: null, deposit: 3125, rent: 26.5, jeonse: null, jeonseReason: null }], station: null,
      },
      {
        name: '하남감일 가상2단지', district: '하남시', dong: '감이동', households: null, units: [], station: null,
      },
    ],
    url: 'https://apply.lh.or.kr/x?panId=1',
    sources: [{ title: '마이홈 공고', url: 'https://www.myhome.go.kr/x?pblancId=500', date: '2026-12-10' }],
  }]);
  // 보증금은 만원 단위로 반올림(124,089,000원 → 1억 2,409만), 월세는 0.1만원까지. 소수 찌꺼기가 없다
  const lh = groupMyhome([myhomeRow({ rentGtn: 124089000, mtRntchrg: 465330 }), myhomeRow({ rentGtn: 124089400, mtRntchrg: 465333 })]).notices[0].complexes[0].units;
  assert.deepEqual(lh.map((u) => [u.deposit, u.rent]), [[12409, 46.5]]);
  assert.deepEqual([toWholeManwon(124089000), toWholeManwon('12,900,000'), toWholeManwon(0), toWholeManwon('')], [12409, 1290, null, null]);
  assert.deepEqual([toManwon(65460), toManwon(0), toManwon(''), toManwon('12,900,000')], [6.5, null, null, 1290]);
});

test('마이홈: 정정공고가 가리키는 공고와 취소공고를 빼고, 섞인 유형은 먼저 보여 줄 유형만 쓴다', () => {
  const { notices } = groupMyhome([
    myhomeRow(),
    myhomeRow({ pblancId: '501', sttusNm: '정정공고', beforePblancId: '500', endDe: '20270110' }),
    myhomeRow({ pblancId: '502', sttusNm: '취소공고' }),
  ]);
  assert.deepEqual(notices.map((n) => [n.id, n.end]), [['myhome-501', '2027-01-10']]);
  const mixed = groupMyhome([myhomeRow({ suplyTyNm: '영구임대', hsmpNm: '영구' }), myhomeRow({ hsmpNm: '국민' }), myhomeRow({ suplyTyNm: '매입임대', hsmpNm: '매입' })]);
  assert.deepEqual(mixed.notices.map((n) => [n.type, n.tier, n.complexes.map((c) => c.name)]), [['국민임대', 'main', ['국민']]]);
});

test('마이홈: 지역은 응답의 이름으로 거른다', () => {
  assert.equal(regionOf(myhomeRow()), '하남');
  assert.equal(regionOf({ brtcNm: '서울특별시', signguNm: '' }), '서울');
  assert.equal(regionOf({ brtcNm: '경기도', signguNm: '성남시' }), null);
  assert.equal(regionOf({ brtcNm: '경기도', signguNm: '', fullAdres: '', pblancNm: '경기지역 매입임대' }), null);
  assert.equal(regionOf({ brtcNm: '경기도', signguNm: '', pblancNm: '하남미사 국민임대' }), '하남');
  assert.equal(regionOf({ brtcNm: '강원특별자치도', signguNm: '강릉시' }), null);
});

test('마이홈 조회: 서울, 하남 코드, 비면 경기 전체를 이름으로 거른다', async () => {
  const queries = [];
  const fetch = async (url) => {
    const params = new URL(url).searchParams;
    assert.equal(params.get('serviceKey'), key);
    const query = [params.get('brtcCode'), params.get('signguCode'), params.get('pageNo')].join('/');
    queries.push(query);
    if (query === '11//1') return new Response(myhomeBody([myhomeRow({ pblancId: '1', brtcNm: '서울특별시', signguNm: '강서구', fullAdres: '' })], { totalCount: 2 }));
    if (query === '11//2') return new Response(myhomeBody([myhomeRow({ pblancId: '2', brtcNm: '서울특별시', signguNm: '노원구', endDe: '20261228', beginDe: '20261226' })], { totalCount: 2 }));
    if (query === '41/450/1') return new Response(myhomeBody([]));
    return new Response(myhomeBody([myhomeRow(), myhomeRow({ pblancId: '3', signguNm: '성남시' })]));
  };
  const result = await collectMyhome({
    fetch, key, today, sleep,
  });
  assert.deepEqual(queries, ['11//1', '11//2', '41/450/1', '41//1']);
  // 끝난 공고(2)와 성남(3)은 빠진다
  assert.deepEqual(result.notices.map((n) => [n.id, n.region]), [['myhome-1', '서울'], ['myhome-500', '하남']]);
  assert.deepEqual([result.checked, result.skipped], [4, null]);
});

test('마이홈 실패: 403, 게이트웨이, 형식 오류, 한쪽만 성공', async () => {
  const run = (respond) => collectMyhome({
    fetch: async (url) => respond(new URL(url).searchParams), key, today, sleep,
  });
  const empty = {
    notices: [], checked: 0, excluded: 0, failed: ['서울', '하남'], seen: [],
  };
  assert.deepEqual(await run(() => new Response('Forbidden', { status: 403 })), { ...empty, skipped: 'myhome_not_approved' });
  assert.deepEqual(await run(() => new Response('', { status: 401 })), { ...empty, skipped: 'myhome_not_approved' });
  const gateway = (code) => new Response(`<OpenAPI_ServiceResponse><cmmMsgHeader><returnReasonCode>${code}</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>`);
  assert.equal((await run(() => gateway('30'))).skipped, 'myhome_not_approved');
  assert.equal((await run(() => gateway('22'))).skipped, 'myhome_gateway_22');
  assert.equal((await run(() => new Response('<html>'))).skipped, 'myhome_parse');
  assert.equal((await run(() => { throw new Error(key); })).skipped, 'myhome_network');
  const half = await run((params) => (params.get('brtcCode') === '11'
    ? new Response(myhomeBody([myhomeRow({ brtcNm: '서울특별시', signguNm: '강서구' })])) : new Response('', { status: 500 })));
  assert.deepEqual([half.notices.length, half.skipped, half.failed], [1, 'myhome_http_500', ['하남']]);
  // 서울이 실패해도 하남은 조회한다
  const hanam = await run((params) => (params.get('brtcCode') === '11' ? new Response('', { status: 500 }) : new Response(myhomeBody([myhomeRow()]))));
  assert.deepEqual([hanam.notices.map((n) => n.region), hanam.skipped, hanam.failed], [['하남'], 'myhome_http_500', ['서울']]);
  assert.deepEqual(await collectMyhome({ fetch: null, key: null, today }), { ...empty, skipped: 'no_key' });
  assert.throws(() => parseMyhome(myhomeBody([{ id: 1 }])), { kind: 'myhome_parse' });
  assert.deepEqual(parseMyhome('{"response":{"header":{"resultCode":"03"}}}').rows, []);
  assert.equal(parseMyhome(JSON.stringify({ response: { header: { resultCode: '00' }, body: { item: myhomeRow() } } })).rows.length, 1);
});

test('마이홈 쪽 넘김: 상한에 걸리거나 도중에 실패해도 읽은 쪽은 쓰고, 건수가 없으면 덜 찬 쪽까지 받는다', async () => {
  const seoulRow = (id) => myhomeRow({ pblancId: String(id), brtcNm: '서울특별시', signguNm: '강서구' });
  const run = async (respond, extra = {}) => {
    const pages = [];
    const result = await collectMyhome({
      fetch: async (url) => {
        const params = new URL(url).searchParams;
        if (params.get('brtcCode') === '41') return new Response(myhomeBody([myhomeRow()]));
        pages.push(Number(params.get('pageNo')));
        return respond(Number(params.get('pageNo')));
      },
      key,
      today,
      sleep,
      ...extra,
    });
    return { ...result, pages };
  };
  const limit = await run((page) => new Response(myhomeBody([seoulRow(page)], { totalCount: 5000 })));
  assert.deepEqual([limit.pages.length, limit.notices.length, limit.skipped, limit.failed], [10, 11, 'myhome_page_limit', ['서울']]);
  const broken = await run((page) => (page < 3 ? new Response(myhomeBody([seoulRow(page)], { totalCount: 300 })) : new Response('', { status: 500 })));
  assert.deepEqual([broken.notices.length, broken.skipped, broken.failed], [3, 'myhome_http_500', ['서울']]);
  const full = Array.from({ length: 100 }, (_, i) => seoulRow(1000 + i));
  const uncounted = await run((page) => new Response(myhomeBody(page === 1 ? full : [seoulRow(1)], { totalCount: undefined })));
  assert.deepEqual([uncounted.pages, uncounted.checked, uncounted.skipped], [[1, 2], 102, null]);
  // 서울이 오래 걸려도 하남 몫의 시간은 남는다
  let clock = 0;
  const slow = await run((page) => { clock += 20000; return new Response(myhomeBody([seoulRow(page)], { totalCount: 500 })); }, { now: () => clock });
  assert.deepEqual([slow.pages.length, slow.skipped, slow.failed, slow.notices.map((n) => n.region).includes('하남')], [2, 'myhome_budget', ['서울'], true]);
});

const months = ['202611', '202610', '202609', '202608', '202607', '202606'];
const row = (extra = {}) => ({
  aptName: '가', umd: '마곡동', area: 59.9, deposit: 60000, monthlyRent: 0, contractType: '신규', buildYear: 2015, ...extra,
});
const compare = (rows, extra = {}) => compareJeonse({
  rows, area: 59, deposit: 48360, dong: '마곡동', district: '강서구', months, ...extra,
});

const many = (count, extra = {}) => Array.from({ length: count }, (_, i) => row({ aptName: `단지${i % 5}`, ...extra }));
const FEW = { jeonse: null, reason: '비슷한 신축 전세 거래가 부족해 비교하지 않았습니다' };

test('주변 전세: 같은 동에 신축 2개 단지 10건 이상이면 동 중간값', () => {
  const rows = [58000, 59000, 60000, 61000, 62000].flatMap((deposit, i) => [row({ deposit, aptName: i < 3 ? '나' : '가' }), row({ deposit, aptName: '나' })]);
  assert.deepEqual(compare([...rows, ...many(30, { umd: '화곡동', deposit: 30000 })]), {
    jeonse: {
      median: 60000, p25: 59000, p75: 61000, diffRate: 0.194, scope: 'dong', scopeLabel: '마곡동', samples: 10, complexes: ['나', '가'],
      byComplex: [{ name: '나', dong: '마곡동', buildYear: rows[0].buildYear, trades: 8, median: 59500 }, { name: '가', dong: '마곡동', buildYear: rows[0].buildYear, trades: 2, median: 61500 }], period: '2026-06~2026-11', maxAge: 15, rule: RULE_VERSION, asOf: null,
    },
    reason: null,
  });
  // 공고 보증금이 더 높으면 음수
  assert.equal(compare(rows, { deposit: 66000 }).jeonse.diffRate, -0.1);
});

test('주변 전세: 동이 부족하면 구 전체 3개 단지 20건, 그래도 부족하면 비교하지 않는다', () => {
  const others = (count, extra) => many(count, { umd: '화곡동', deposit: 40000, ...extra });
  const wide = compare([...many(9), ...others(11)]);
  assert.deepEqual([wide.jeonse.scope, wide.jeonse.scopeLabel, wide.jeonse.samples, wide.jeonse.median], ['district', '강서구', 20, 40000]);
  assert.equal(wide.jeonse.complexes.length, 5);
  assert.deepEqual(compare([...many(9), ...others(10)]), FEW);
  assert.deepEqual(compare(others(19), { dong: null }), FEW);
  // 거래가 많아도 단지 수가 모자라면
  assert.deepEqual(compare(many(12, { aptName: '가' })), FEW);
  assert.deepEqual(compare(many(30, { umd: '화곡동', aptName: '가' })), FEW);
  assert.equal(compare([...many(12, { aptName: '가' }), row({ aptName: '나', umd: '화곡동' }), ...others(7, { aptName: '다' })]).jeonse.scope, 'district');
});

test('주변 전세: 원인을 찾을 수 있게 단지별 거래와 사분위를 남긴다', () => {
  // 한 동에 두 가격대가 섞인 경우
  const rows = [
    ...many(6, { aptName: '공공(1단지)', deposit: 40000 }), ...many(4, { aptName: '민간', deposit: 80000, buildYear: 2018 }), ...many(2, { aptName: '공공(2단지)', deposit: 42000 }),
  ];
  const { jeonse } = compare(rows);
  assert.deepEqual([jeonse.median, jeonse.p25, jeonse.p75], [41000, 40000, 80000]);
  assert.deepEqual(jeonse.byComplex.map((c) => [c.name, c.trades, c.median]), [['공공(1단지)', 6, 40000], ['민간', 4, 80000], ['공공(2단지)', 2, 42000]]);
  assert.equal(jeonse.byComplex[1].buildYear, 2018);
  // 12곳까지, 거래가 많은 순서
  const wide = compare(Array.from({ length: 20 }, (_, i) => many(i + 1, { aptName: `단지${i + 1}` })).flat()).jeonse;
  assert.deepEqual([wide.byComplex.length, wide.byComplex[0].trades, wide.byComplex.at(-1).trades, wide.samples], [MAX_DETAIL_COMPLEXES, 20, 9, 210]);
});

test('주변 전세: 준공 15년 이내만 견주고, 준공연도를 모르면 쓰지 않는다', () => {
  // 실제로 있었던 일: 오래된 단지(가양6단지 등)와 견줘 새 단지가 비싸 보였다
  const old = many(40, { buildYear: 1992, deposit: 38000, umd: '가양동' });
  assert.deepEqual(compare(old, { area: 59, deposit: 42666 }), FEW);
  assert.deepEqual(compare(many(40, { buildYear: null })), FEW);
  assert.deepEqual(compare(many(40, { buildYear: 2010 })), FEW);
  assert.equal(compare([...many(10, { buildYear: 2011 }), ...old]).jeonse.samples, 10);
});

test('주변 전세: 공고 단지 자신의 거래는 절반을 넘을 때만 뺀다', () => {
  const own = (count) => many(count, { aptName: '마곡엠밸리16단지', deposit: 48360 });
  const name = '마곡엠밸리 16단지';
  assert.deepEqual([compare([...own(10), ...many(10)], { name }).jeonse.samples], [20]);
  const without = compare([...own(11), ...many(10)], { name });
  assert.deepEqual([without.jeonse.samples, without.jeonse.median, without.jeonse.complexes.includes('마곡엠밸리16단지')], [10, 60000, false]);
  assert.deepEqual(compare([...own(30), ...many(9)], { name }), FEW);
});

test('주변 전세: 월세, 갱신, 면적 10% 밖은 빼고 계약 구분이 비면 남긴다', () => {
  const good = many(10, { contractType: '' });
  const noise = [row({ monthlyRent: 50 }), row({ contractType: '갱신' }), row({ area: 65 }), row({ area: 53 }), row({ deposit: 0 })];
  assert.equal(compare([...good, ...noise]).jeonse.samples, 10);
  assert.equal(compare([...good, row({ area: 64.9 }), row({ area: 53.1 })]).jeonse.samples, 12);
});

test('전월세 응답: 쉼표 금액, 월세 태그가 없으면 전세로 보지 않는다', () => {
  const parsed = parseRentXml(rentXml([rentItem(), rentItem({ monthlyRent: '30' }), rentItem({ monthlyRent: '' })]));
  assert.deepEqual(parsed.rows.map((r) => [r.deposit, r.monthlyRent, r.area, r.umd]), [[60000, 0, 59.9, '마곡동'], [60000, 30, 59.9, '마곡동']]);
  assert.deepEqual([parsed.resultCode, parsed.total, parsed.received], ['000', 3, 3]);
  assert.deepEqual(parseRentXml(rentXml([rentItem({ buildYear: '' }), rentItem({ buildYear: '2015' })])).rows.map((r) => r.buildYear), [null, 2015]);
});

const lease = (complexes, extra = {}) => ({
  id: 'sh-1', type: '장기전세', region: '서울', complexes, ...extra,
});
const complex = (district, dong, ...units) => ({
  name: `${district} 단지`, district, dong, units: units.map(([area, deposit]) => ({
    area, deposit, rent: null, jeonse: null, jeonseReason: null,
  })),
});

test('비교 붙이기: 구·달마다 한 번만 부르고, 대상이 아닌 주택형은 건드리지 않는다', async () => {
  const calls = [];
  const fetch = async (url) => {
    const params = new URL(url).searchParams;
    calls.push(`${params.get('LAWD_CD')}-${params.get('DEAL_YMD')}`);
    return new Response(rentXml(['가상1단지', '가상2단지'].flatMap((aptNm) => [rentItem({ aptNm }), rentItem({ aptNm, excluUseAr: '84.9', deposit: '80,000' })])));
  };
  const notices = [
    lease([complex('강서구', '마곡동', [44, null], [59, 48000], [84, 60000]), complex('강서구', '방화동', [59, 50000]), complex(null, null, [59, 50000])]),
    lease([complex('마포구', '공덕동', [59, 50000])], { type: '행복주택' }),
  ];
  const frozen = JSON.stringify(notices);
  const { notices: out, stats, tagNames } = await attachJeonse(notices, {
    fetch, key, today, sleep,
  });
  assert.equal(JSON.stringify(notices), frozen);
  assert.deepEqual(calls, months.map((month) => `11500-${month}`));
  assert.deepEqual(stats, {
    complexes: 2, compared: 1, carried: 0, official: { agree: 0, contradict: 0 }, calls: 6, seconds: stats.seconds, skipped: null, errors: [],
  });
  const [first, second, third] = out[0].complexes;
  assert.deepEqual(first.units.map((u) => [u.area, u.jeonse, u.jeonseHeld?.median ?? null, u.jeonseReason]), [[44, null, null, null], [59, null, 60000, REASONS.unconfirmed], [84, null, 80000, REASONS.unconfirmed]]);
  assert.equal(second.units[0].jeonseReason, REASONS.few);
  assert.equal(third.units[0].jeonseReason, null);
  assert.equal(out[1].complexes[0].units[0].jeonseReason, null);
  assert.match(tagNames, /excluUseAr/);
});

test('비교 실패: 키 없음, 연결 실패, 시간 예산, 태그 변경, 미승인', async () => {
  const notices = [lease(['강서구', '마포구', '서초구', '강동구'].map((district) => complex(district, null, [59, 50000])))];
  const run = async (fetch, extra = {}) => {
    let calls = 0;
    const { notices: out, stats } = await attachJeonse(notices, {
      fetch: async (url) => { calls += 1; return fetch(url); }, key, today, sleep, ...extra,
    });
    return { reasons: [...new Set(out[0].complexes.map((c) => c.units[0].jeonseReason))], stats, calls };
  };
  const noKey = await run(null, { key: null });
  assert.deepEqual([noKey.reasons, noKey.stats.skipped, noKey.calls], [[REASONS.noKey], 'no_key', 0]);
  const offline = await run(() => { throw new Error(key); });
  // 바로 끊기면 구마다 세 달을 한 번씩 다시 부르고 끝낸다. 다시 부른 것도 calls에 센다. 마지막 한 번은 확인 요청이다
  assert.deepEqual([offline.reasons, offline.stats.errors, offline.stats.calls, offline.calls], [[REASONS.failed], ['aptrent_network'], 25, 25]);
  let clock = 0;
  const slow = await run(() => { clock += 40000; return new Response(rentXml([rentItem()])); }, { now: () => clock });
  assert.deepEqual([slow.reasons, slow.stats.errors, slow.calls], [[REASONS.failed], ['aptrent_budget'], 3]); // 동시에 부른 세 번
  const drift = await run(() => new Response(rentXml(['<item><보증금액>60,000</보증금액><전용면적>59</전용면적></item>'])));
  assert.deepEqual([drift.reasons, drift.stats.errors, drift.calls], [[REASONS.failed], ['aptrent_parse'], 3]);
  const denied = await run(() => new Response('', { status: 403 }));
  assert.deepEqual([denied.stats.errors, denied.calls], [['aptrent_not_approved'], 3]);
});

test('전월세 클라이언트: 서버 오류는 그 구만 비우고 다른 구는 계속한다', async () => {
  const client = createRentClient({
    fetch: async (url) => (new URL(url).searchParams.get('LAWD_CD') === '11500' ? new Response('', { status: 500 }) : new Response(rentXml([rentItem()]))),
    key,
    sleep,
  });
  assert.equal(await client.getTrades('11500', ['202611']), null);
  assert.equal((await client.getTrades('11440', ['202611', '202610'])).length, 2);
  assert.deepEqual(client.stats().errors, ['aptrent_http_500']);
});

test('전월세 클라이언트: 건수가 없으면 덜 찬 쪽이 나올 때까지 받는다', async () => {
  const pagesFor = async (sizes, xml = (items) => rentXml(items).replace(/<totalCount>\d+<\/totalCount>/, '')) => {
    const pages = [];
    const client = createRentClient({
      fetch: async (url) => {
        const page = Number(new URL(url).searchParams.get('pageNo'));
        pages.push(page);
        return new Response(xml(Array.from({ length: sizes[page - 1] ?? 0 }, () => rentItem())));
      },
      key,
      sleep,
    });
    return [pages, (await client.getTrades('11500', ['202611']))?.length ?? client.stats().errors];
  };
  assert.deepEqual(await pagesFor([1000, 1000, 3]), [[1, 2, 3], 2003]);
  assert.deepEqual(await pagesFor([1000]), [[1, 2], 1000]);
  assert.deepEqual(await pagesFor([5]), [[1], 5]);
  // 서버가 한 쪽의 크기를 줄여 주는 경우(numOfRows를 응답에서 읽는다)
  assert.deepEqual(await pagesFor([100, 100, 7], (items) => rentXml(items).replace(/<totalCount>\d+<\/totalCount>/, '').replace('<numOfRows>1000<', '<numOfRows>100<')), [[1, 2, 3], 207]);
  assert.deepEqual(await pagesFor(Array(30).fill(1000)), [Array.from({ length: 20 }, (_, i) => i + 1), ['aptrent_page_limit']]);
});

// 가짜 시계: 응답·대기·AbortSignal.timeout이 모두 이 시계로 흐른다. respond(params, 몇 번째 요청인지, 지금 시각) → { ms, xml?, status? } | { stall: 'body' | 'connect' } | { broken: ms }
const ANY_CAP = { share: 1, by: '서울시', source: null }; // 이 표본의 중간값(60,000)은 보증금 50,000과 맞는다
async function simulate(t, districts, respond, extra = {}) {
  let clock = 0;
  let timers = [];
  const after = (ms, run) => timers.push({ at: clock + ms, run });
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    assert.ok(Number.isInteger(ms));
    const controller = new AbortController();
    after(ms, () => controller.abort(new DOMException('timed out', 'TimeoutError')));
    return controller.signal;
  });
  const seen = new Map();
  let active = 0;
  let peak = 0;
  let calls = 0;
  let lastCall = 0;
  const fetch = async (url, { signal }) => {
    const params = new URL(url).searchParams;
    const id = `${params.get('LAWD_CD')}-${params.get('DEAL_YMD')}-${params.get('pageNo')}`;
    seen.set(id, (seen.get(id) ?? 0) + 1);
    calls += 1;
    active += 1;
    peak = Math.max(peak, active);
    lastCall = clock;
    const plan = respond(params, seen.get(id), clock);
    const settle = (ms, make) => new Promise((resolve, reject) => {
      const finish = (act) => () => { active -= signal.finished ? 0 : 1; signal.finished = true; act(); };
      signal.addEventListener('abort', finish(() => reject(signal.reason)));
      if (ms !== null) after(ms, finish(() => { try { resolve(make()); } catch (error) { reject(error); } }));
    });
    if (plan.stall === 'connect') return settle(null);
    const text = () => {
      if (plan.stall) return settle(null);
      if (plan.broken) return settle(plan.broken, () => { throw new TypeError('terminated'); });
      return settle(plan.ms, () => plan.xml ?? rentXml(['가', '나'].map((aptNm) => rentItem({ aptNm }))));
    };
    if (plan.status) {
      await settle(plan.ms, () => null);
      return { ok: false, status: plan.status, headers: new Headers() };
    }
    return { ok: true, status: 200, headers: new Headers(), text };
  };
  let done = false;
  const work = attachJeonse([lease(districts.map((district) => complex(district, '마곡동', [59, 50000])), { depositCap: ANY_CAP })], {
    fetch, key, today, sleep: (ms) => new Promise((resolve) => { after(ms, resolve); }), now: () => clock, ...extra,
  }).finally(() => { done = true; });
  while (!done) {
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
    if (done || timers.length === 0) continue;
    timers.sort((a, b) => a.at - b.at);
    const [next] = timers;
    timers = timers.slice(1);
    clock = Math.max(clock, next.at);
    next.run();
  }
  const { notices, stats } = await work;
  return {
    stats, peak, calls, lastCall, units: notices[0].complexes.map((c) => c.units[0]), results: notices[0].complexes.map((c) => c.units[0].jeonse?.samples ?? c.units[0].jeonseReason),
  };
}
const FIVE = ['강서구', '마포구', '성동구', '강동구', '서초구'];

test('전월세 멈춤: 본문이 멈추거나 끊긴 요청도 한 번 다시 받는다', async (t) => {
  for (const bad of [{ stall: 'body' }, { stall: 'connect' }, { broken: 300 }, { ms: 200, status: 502 }]) {
    // 한 번, 그리고 서로 다른 구에서 두 번. 이전에는 두 번이면 모두 비웠다
    for (const [stalls, seconds] of [[['11500-202611-1'], 24], [['11500-202611-1', '11200-202608-1'], 34]]) {
      const { results, stats, calls } = await simulate(t, FIVE, (params, nth) => (
        nth === 1 && stalls.includes(`${params.get('LAWD_CD')}-${params.get('DEAL_YMD')}-${params.get('pageNo')}`) ? bad : { ms: 1200 }));
      assert.deepEqual([results, stats.errors, stats.compared, stats.calls, calls], [Array(5).fill(12), [], 5, 30 + stalls.length, 30 + stalls.length]);
      assert.ok(stats.seconds <= seconds, `${stats.seconds}`);
    }
  }
});

test('전월세 멈춤: 한 달을 끝내 못 받으면 그 구만 비운다', async (t) => {
  const { results, stats } = await simulate(t, FIVE, (params) => (
    ['11440-202610', '11680-202609', '11650-202606'].includes(`${params.get('LAWD_CD')}-${params.get('DEAL_YMD')}`) ? { stall: 'body' } : { ms: 1200 }));
  assert.deepEqual(results, [12, REASONS.failed, 12, 12, REASONS.failed]);
  assert.deepEqual([stats.errors, stats.compared], [['aptrent_timeout'], 3]);
  assert.ok(stats.seconds <= 90);
});

test('전월세 서비스가 멈추면 두 구에서 확인하고 그만둔다', async (t) => {
  const down = await simulate(t, FIVE, () => ({ stall: 'body' }));
  assert.deepEqual([[...new Set(down.results)], down.stats.errors, down.calls, down.stats.calls], [[REASONS.failed], ['aptrent_timeout'], 10, 10]); // 확인 요청 한 번 포함
  assert.ok(down.stats.seconds <= 50, `${down.stats.seconds}`);
  // 잠깐 끊겼다가 돌아오면 다음 구부터 계속하고, 남은 시간에 첫 구를 다시 받는다
  let nth = 0;
  const flaky = await simulate(t, FIVE, () => { nth += 1; return nth <= 7 ? { broken: 100 } : { ms: 1200 }; });
  assert.deepEqual([flaky.results, flaky.stats.compared, flaky.stats.errors], [Array(5).fill(12), 5, []]);
});

test('시작할 때 잠깐 멈춘 서비스: 쉬었다가 한 번 확인하고 이어 받는다', async (t) => {
  for (const bad of [{ broken: 100 }, { stall: 'body' }, { ms: 200, status: 503 }]) {
    for (const districts of [FIVE, FIVE.slice(0, 1)]) {
      const early = await simulate(t, districts, (params, nth, at) => (at < 8000 ? bad : { ms: 1200 }));
      assert.deepEqual([early.results, early.stats.errors, early.stats.calls], [districts.map(() => 12), [], early.calls]);
      assert.ok(early.stats.seconds <= 60 && early.peak <= CONCURRENCY, `${early.stats.seconds}`);
    }
  }
  // 확인 요청도 실패하면 더 부르지 않는다. 확인은 한 번뿐이다
  const times = [];
  const dead = await simulate(t, FIVE, (params, nth, at) => { times.push(at); return at < 60000 ? { broken: 100 } : { ms: 100 }; });
  assert.deepEqual([[...new Set(dead.results)], dead.calls], [[REASONS.failed], 31]);
  assert.ok(times.at(-1) - times.at(-2) >= 9000);
  // 30초가 안 남으면 확인하지 않는다
  const short = await simulate(t, FIVE, (params, nth, at) => (at < 8000 ? { broken: 100 } : { ms: 100 }), { budgetMs: 32000 });
  assert.deepEqual([[...new Set(short.results)], short.calls], [[REASONS.failed], 30]);
  // 확인 뒤 시간이 모자라면 아직 받지 않은 구도 부르지 않고, 예산을 넘기지 않는다
  const tight = await simulate(t, FIVE, (params, nth, at) => (at < 25000 ? { stall: 'body' } : { ms: 9000 }), { budgetMs: 52000 });
  assert.ok(tight.stats.seconds <= 52 && tight.lastCall < 52000);
  assert.equal(tight.stats.calls, tight.calls);
});

test('못 받은 구는 15초 넘게 남았을 때 한 번만 더 받는다', async (t) => {
  const idOf = (params) => `${params.get('LAWD_CD')}-${params.get('DEAL_YMD')}`;
  // 마포구 한 달이 두 번 멈췄다가 세 번째에 온다. 받아 둔 달은 다시 받지 않는다
  const asked = [];
  const back = await simulate(t, FIVE, (params, nth) => {
    asked.push(idOf(params));
    return idOf(params) === '11440-202610' && nth <= 2 ? { stall: 'body' } : { ms: 1200 };
  });
  assert.deepEqual([back.results, back.stats.errors, back.stats.compared, back.stats.calls, back.calls], [Array(5).fill(12), [], 5, 32, 32]);
  assert.equal(new Set(asked).size, 30);
  assert.ok(back.stats.seconds <= 60, `${back.stats.seconds}`);
  // 끝내 안 오면 한 번 더 받고 만다(요청 4번)
  let stuck = 0;
  const gone = await simulate(t, FIVE, (params) => {
    if (idOf(params) !== '11440-202610') return { ms: 1200 };
    stuck += 1;
    return { broken: 300 };
  });
  assert.deepEqual([gone.results, stuck, gone.stats.errors], [[12, REASONS.failed, 12, 12, 12], 4, ['aptrent_network']]);
  // 마포구가 18초를 쓴다. 예산이 33초면 15초가 안 남아 강서구를 다시 받지 않는다
  for (const [budgetMs, expected] of [[BUDGET_MS, [12, 12]], [36000, [12, 12]], [33000, [REASONS.failed, 12]]]) {
    let tries = 0; // 강서구의 첫 세 달이 두 번씩 끊긴다
    const { results, stats } = await simulate(t, ['강서구', '마포구'], (params) => {
      if (params.get('LAWD_CD') !== '11500') return { ms: 9000 };
      tries += 1;
      return tries <= 6 ? { broken: 100 } : { ms: 100 };
    }, { budgetMs });
    assert.deepEqual(results, expected, `${budgetMs}`);
    assert.ok(stats.seconds * 1000 <= budgetMs);
  }
  // 다시 받아도 같을 오류(쪽 수 상한, 결과 코드)는 다시 받지 않는다
  const coded = await simulate(t, ['강서구', '마포구'], (params) => ({ ms: 100, ...(params.get('LAWD_CD') === '11500' ? { xml: rentXml([rentItem()]).replace(/<resultCode>\d+</, '<resultCode>22<') } : {}) }));
  assert.deepEqual([coded.results, coded.calls, coded.stats.errors], [[REASONS.failed, 12], 9, ['aptrent_result_22']]);
});

test('느린 서비스: 90초를 넘기지 않고, 동시 요청은 3개까지, 구마다 차례가 온다', async (t) => {
  const pages = (total) => (params) => ({
    ms: 1200, xml: rentXml(Array.from({ length: params.get('pageNo') === '1' ? 1000 : total - 1000 }, (_, i) => rentItem({ aptNm: `단지${i % 5}` }))).replace(/<totalCount>\d+</, `<totalCount>${total}<`),
  });
  // 지금 공고: 5개 구 × 6개월 × 두 쪽 = 60번
  const now = await simulate(t, FIVE, pages(1500));
  assert.deepEqual([now.stats.compared, now.stats.calls, now.stats.errors, now.peak], [5, 60, [], CONCURRENCY]);
  assert.ok(now.stats.seconds <= 25, `${now.stats.seconds}`);
  // 한 번에 8초: 일부 구만 되고, 시간은 지킨다
  const slow = await simulate(t, FIVE, () => ({ ms: 8000 }));
  assert.ok(slow.stats.seconds <= BUDGET_MS / 1000 && slow.lastCall < BUDGET_MS);
  assert.equal(slow.stats.calls, slow.calls);
  assert.equal(slow.stats.compared, 5);
  const slower = await simulate(t, FIVE, () => ({ ms: 9500 }));
  assert.ok(slower.stats.seconds <= BUDGET_MS / 1000);
  assert.ok(slower.calls >= 5 * CONCURRENCY); // 모든 구를 시도한다
  // 첫 구만 느리면 그 구의 몫만 쓰고, 다른 구를 마친 뒤 남은 시간에 나머지 달을 받는다
  const first = await simulate(t, ['강서구', '마포구', '서초구'], (params) => ({ ms: params.get('LAWD_CD') === '11500' ? 9900 : 500, ...(params.get('LAWD_CD') === '11500' ? { xml: pages(9000)(params).xml } : {}) }));
  assert.deepEqual([first.results, first.stats.errors], [[54000, 12, 12], []]);
  assert.ok(first.stats.seconds <= BUDGET_MS / 1000 && first.lastCall < BUDGET_MS, `${first.stats.seconds}`);
});

test('이전 비교 이어 쓰기: 조회하지 못한 구만, 같은 규칙·공고·단지·면적·보증금, 31일까지', async (t) => {
  const good = () => ({ ms: 100 });
  const down = () => ({ broken: 100 });
  const two = ['강서구', '마포구'];
  const made = await simulate(t, two, good, { today: '2026-12-01' });
  assert.deepEqual(made.units.map((u) => [u.jeonse.rule, u.jeonse.asOf, u.jeonse.carried]), [[RULE_VERSION, '2026-12-01', undefined], [RULE_VERSION, '2026-12-01', undefined]]);
  const before = (units, extra = {}) => [{
    ...lease(two.map((district, i) => ({ ...complex(district, '마곡동', [59, 50000]), units: [units[i]] }))), ...extra,
  }];
  const kept = await simulate(t, two, down, { today: '2026-12-29', previous: before(made.units) });
  assert.deepEqual(kept.units.map((u) => [u.jeonse, u.jeonseReason]), made.units.map((u) => [{ ...u.jeonse, carried: true }, null]));
  assert.deepEqual([kept.stats.compared, kept.stats.carried, kept.stats.errors], [0, 2, ['aptrent_network']]);
  // 비율은 저장된 값을 믿지 않고 중간값과 보증금으로 다시 계산한다
  for (const diffRate of [0.9, -3, 'x', null]) {
    const again = await simulate(t, two, down, { today: '2026-12-29', previous: before(made.units.map((u) => ({ ...u, jeonse: { ...u.jeonse, diffRate } }))) });
    assert.deepEqual(again.units.map((u) => u.jeonse.diffRate), [0.167, 0.167]);
  }
  // 이어 쓴 것을 또 이어도 처음 계산한 날부터 센다
  assert.deepEqual((await simulate(t, two, down, { today: '2027-01-01', previous: before(kept.units) })).stats.carried, 2);
  assert.deepEqual((await simulate(t, two, down, { today: '2027-01-02', previous: before(kept.units) })).results, [REASONS.failed, REASONS.failed]);
  // 한 구만 실패하면 그 구만
  const half = await simulate(t, two, (params) => (params.get('LAWD_CD') === '11500' ? down() : good()), { previous: before(made.units) });
  assert.deepEqual(half.units.map((u) => [u.jeonse.asOf, u.jeonse.carried ?? false]), [['2026-12-01', true], [today, false]]);
  assert.deepEqual([half.stats.compared, half.stats.carried], [1, 1]);
  // 이번에 거래가 부족했으면 옛 값을 쓰지 않고, 이전에 부족했던 것은 이을 값이 없다
  const few = await simulate(t, two, () => ({ ms: 100, xml: rentXml([rentItem()]) }), { previous: before(made.units) });
  assert.deepEqual([few.results, few.stats.carried], [[REASONS.few, REASONS.few], 0]);
  assert.deepEqual((await simulate(t, two, down, { previous: before(few.units) })).results, [REASONS.failed, REASONS.failed]);
  // 규칙·공고·단지·동·면적·보증금이 다르거나 값이 이상하면 쓰지 않는다
  const [first] = made.units;
  const change = (jeonse) => before([{ ...first, jeonse: { ...first.jeonse, ...jeonse } }, null]);
  for (const previous of [
    null, 'x', [null, { id: 'sh-1' }], before([first, null], { id: 'sh-2' }), before([{ ...first, area: 58 }, null]), before([{ ...first, deposit: 50001 }, null]),
    [lease([{ ...complex('강서구', '마곡동'), name: '다른 단지', units: [first] }])], [lease([{ ...complex('강서구', '방화동'), units: [first] }])],
    change({ rule: RULE_VERSION + 1 }), change({ rule: undefined }), change({ asOf: undefined }), change({ asOf: '2026-12-30' }), change({ asOf: '2026-11-27' }), change({ median: 'x' }), change({ period: null }), change({ p25: undefined }),
  ]) assert.deepEqual((await simulate(t, two, down, { previous })).stats.carried, 0, JSON.stringify(previous));
  // 키가 없어 조회하지 못한 때도 같다
  const noKey = await simulate(t, two, down, { key: null, previous: before(made.units) });
  assert.deepEqual([noKey.stats.carried, noKey.stats.skipped, noKey.calls], [2, 'no_key', 0]);
});

test('시간 한도: 남은 시간이 소수여도 정수로 넘긴다(AbortSignal.timeout은 정수만 받는다)', async () => {
  // 7개 구로 나누면 몫이 12857.14…ms다
  const districts = ['강서구', '마포구', '성동구', '강동구', '서초구', '송파구', '강북구'];
  let clock = 0.5;
  const { stats } = await attachJeonse([lease(districts.map((district) => complex(district, '가상동', [59, 50000])))], {
    fetch: async () => {
      clock += 2500.25;
      return new Response(rentXml([rentItem()]));
    },
    key, today, sleep, now: () => clock,
  });
  assert.ok(stats.calls > 30);
  assert.deepEqual(stats.errors, ['aptrent_budget']);
  let left = 0;
  const { checked, failed } = await collectMyhome({
    fetch: async (url) => {
      left += 20000.4;
      return new Response(myhomeBody(new URL(url).searchParams.get('brtcCode') === '11' ? [] : [myhomeRow()]));
    },
    key, today, sleep, now: () => left,
  });
  assert.deepEqual([checked, failed], [1, []]);
});

test('마이홈 이어 싣기: 확인하지 못한 지역의 열린 공고만, 이번에 나온 공고는 되살리지 않는다', () => {
  const rows = [
    myhomeRow(),
    myhomeRow({ pblancId: '1', brtcNm: '서울특별시', signguNm: '강서구' }),
    myhomeRow({ pblancId: '2', beginDe: '20261221', endDe: '20261228' }),
  ];
  const previous = { asOf: '2026-12-28', notices: JSON.parse(JSON.stringify(groupMyhome(rows).notices)) };
  const carry = (failed, extra = {}) => carryMyhome({
    previous, today, failed, ...extra,
  });
  assert.deepEqual(carry(['서울', '하남']).map((n) => [n.id, n.region, n.carried, n.lastSeen]).sort(), [['myhome-1', '서울', true, '2026-12-28'], ['myhome-500', '하남', true, '2026-12-28']]);
  assert.deepEqual(carry(['하남']).map((n) => n.id), ['myhome-500']);
  assert.deepEqual(carry([]), []);
  // 값은 그대로다. 두 번 이어도 마지막으로 확인한 날은 바뀌지 않는다
  const { carried, lastSeen, ...same } = carry(['하남'])[0];
  assert.deepEqual([carried, lastSeen, same], [true, '2026-12-28', previous.notices.find((n) => n.id === 'myhome-500')]);
  assert.equal(carryMyhome({ previous: { asOf: today, notices: carry(['하남']) }, today, failed: ['하남'] })[0].lastSeen, '2026-12-28');
  // 읽은 쪽에 나온 공고: 정정으로 바뀐 앞 공고, 취소된 공고
  const { seen } = groupMyhome([myhomeRow({ pblancId: '501', sttusNm: '정정공고', beforePblancId: '500' }), myhomeRow({ pblancId: '1', sttusNm: '취소공고' })]);
  assert.deepEqual(carry(['서울', '하남'], { seen }), []);
  // 접수가 끝나면 빠진다
  assert.deepEqual(carryMyhome({ previous, today: '2027-01-08', failed: ['서울', '하남'] }), []);
  // 꼴이 다른 자료
  const good = previous.notices.find((n) => n.id === 'myhome-500');
  for (const bad of [undefined, null, {}, { notices: 'x' }, { notices: [null, 3, { ...good, id: 'myhome-"><' }, { ...good, id: 'sh-1' }, { ...good, region: '성남' }, { ...good, title: '' }] }]) {
    assert.deepEqual(carryMyhome({ previous: bad, today, failed: ['서울', '하남'] }), []);
  }
  const [odd] = carryMyhome({ previous: { notices: [{ ...good, url: 'javascript:alert(1)', complexes: [null, { name: '가', units: [{ deposit: 'x', rent: 3 }] }], sources: 3, audience: ['x'] }] }, today, failed: ['하남'] });
  assert.deepEqual([odd.url, odd.complexes[0].units[0].deposit, odd.complexes[0].units[0].rent, odd.sources, odd.audience], [null, null, 3, [], []]);
});

test('공식 발표(주변 전세의 80% 이하)와 어긋나는 비교는 싣지 않는다', async (t) => {
  const cap = { share: 0.8, by: '서울시', source: { title: '서울시', url: 'https://example.com', date: null } };
  // 미리내집 9차에서 옛 규칙으로 계산했던 값
  assert.deepEqual([[61932, 78000], [64662, 85000], [48360, 49374], [42666, 38000], [60450, 54700]].map(([deposit, median]) => agreesWithCap(cap, deposit, median)), [true, true, false, false, false]);
  assert.deepEqual([agreesWithCap(cap, 48000, 60000), agreesWithCap(cap, 48000, 59999), agreesWithCap(null, 48000, 1)], [true, false, null]);
  // 중간값 60,000: 48,000은 맞고 50,000은 어긋난다
  const notices = (extra) => [lease([complex('강서구', '마곡동', [59, 48000], [60, 50000], [44, null])], extra)];
  const run = (list, extra = {}) => attachJeonse(list, {
    fetch: async () => new Response(rentXml(['가', '나'].map((aptNm) => rentItem({ aptNm })))), key, today, sleep, ...extra,
  });
  const { notices: [out], stats } = await run(notices({ depositCap: cap }));
  const [agree, contradict, unknown] = out.complexes[0].units;
  assert.deepEqual([agree.jeonse.median, agree.jeonseReason, 'jeonseHeld' in agree], [60000, null, false]);
  assert.deepEqual([contradict.jeonse, contradict.jeonseReason, contradict.jeonseHeld.check, contradict.jeonseHeld.median, contradict.jeonseHeld.samples], [null, REASONS.official, 'contradict', 60000, 12]);
  assert.deepEqual(contradict.jeonseHeld.byComplex.map((c) => [c.name, c.trades, c.median]), [['가', 6, 60000], ['나', 6, 60000]]);
  assert.deepEqual([unknown.jeonse, unknown.jeonseReason], [null, null]);
  assert.deepEqual([stats.compared, stats.official], [1, { agree: 1, contradict: 1 }]);
  // 발표가 없는 공고는 계산해 남기되(확인하지 못한 값) 싣지 않는다
  const plain = await run(notices());
  const [held] = plain.notices[0].complexes[0].units;
  assert.deepEqual([held.jeonse, held.jeonseReason, held.jeonseHeld.check, held.jeonseHeld.median], [null, REASONS.unconfirmed, 'unconfirmed', 60000]);
  assert.deepEqual([plain.stats.compared, plain.stats.official], [1, { agree: 0, contradict: 0 }]);
  // 이어 쓴 비교(싣지 않았던 것도)는 지금의 발표와 다시 견준다
  const down = { fetch: async () => { throw new Error('offline'); } };
  const carried = await run(notices({ depositCap: cap }), { ...down, previous: plain.notices });
  const units = carried.notices[0].complexes[0].units;
  assert.deepEqual([units.map((u) => u.jeonse?.median ?? null), units[0].jeonse.carried, 'check' in units[0].jeonse, carried.stats.official], [[60000, null, null], true, false, { agree: 1, contradict: 1 }]);
  assert.deepEqual([units[1].jeonseHeld.check, units[1].jeonseHeld.byComplex], ['contradict', contradict.jeonseHeld.byComplex]);
  const later = await run(notices(), { ...down, previous: [out] });
  assert.deepEqual(later.notices[0].complexes[0].units.map((u) => [u.jeonse, u.jeonseHeld?.check ?? null]), [[null, 'unconfirmed'], [null, 'unconfirmed'], [null, null]]);
});
