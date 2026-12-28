import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  REASONS, attachJeonse, compareJeonse, createRentClient, parseRentXml,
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
      median: 60000, diffRate: 0.194, scope: 'dong', scopeLabel: '마곡동', samples: 10, complexes: ['나', '가'], period: '2026-06~2026-11', maxAge: 15,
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
    complexes: 2, compared: 1, calls: 6, seconds: stats.seconds, skipped: null, errors: [],
  });
  const [first, second, third] = out[0].complexes;
  assert.deepEqual(first.units.map((u) => [u.area, u.jeonse?.median ?? null, u.jeonseReason]), [[44, null, null], [59, 60000, null], [84, 80000, null]]);
  assert.equal(second.units[0].jeonseReason, REASONS.few);
  assert.equal(third.units[0].jeonseReason, null);
  assert.equal(out[1].complexes[0].units[0].jeonseReason, null);
  assert.match(tagNames, /excluUseAr/);
});

test('비교 실패: 키 없음, 연결 실패 두 번, 시간 예산, 태그 변경, 미승인', async () => {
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
  // 두 번 실패(각각 한 번 재시도)하면 나머지 구는 부르지 않는다
  assert.deepEqual([offline.reasons, offline.stats.errors, offline.stats.calls, offline.calls], [[REASONS.failed], ['aptrent_network'], 2, 4]);
  let clock = 0;
  const slow = await run(() => { clock += 40000; return new Response(rentXml([rentItem()])); }, { now: () => clock });
  assert.deepEqual([slow.reasons, slow.stats.errors, slow.calls], [[REASONS.failed], ['aptrent_budget'], 3]);
  const drift = await run(() => new Response(rentXml(['<item><보증금액>60,000</보증금액><전용면적>59</전용면적></item>'])));
  assert.deepEqual([drift.reasons, drift.stats.errors, drift.calls], [[REASONS.failed], ['aptrent_parse'], 1]);
  const denied = await run(() => new Response('', { status: 403 }));
  assert.deepEqual([denied.stats.errors, denied.calls], [['aptrent_not_approved'], 1]);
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

test('전세 비교: 앞의 구가 느려도 마지막 구까지 시간을 나눈다', async () => {
  const districts = ['강서구', '마포구', '서초구'];
  let clock = 0;
  const { notices: out, stats } = await attachJeonse([lease(districts.map((district) => complex(district, '마곡동', [59, 50000])))], {
    fetch: async (url) => {
      // 강서구만 한 번에 20초
      clock += new URL(url).searchParams.get('LAWD_CD') === '11500' ? 20000 : 500;
      return new Response(rentXml(['가', '나'].map((aptNm) => rentItem({ aptNm }))));
    },
    key,
    today,
    sleep,
    now: () => clock,
  });
  assert.deepEqual(out[0].complexes.map((c) => c.units[0].jeonse?.samples ?? c.units[0].jeonseReason), [REASONS.failed, 12, 12]);
  assert.deepEqual(stats, {
    complexes: 3, compared: 2, calls: 14, seconds: 46, skipped: null, errors: ['aptrent_budget'],
  });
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
