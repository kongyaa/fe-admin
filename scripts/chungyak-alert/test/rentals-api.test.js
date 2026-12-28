import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  REASONS, attachJeonse, compareJeonse, createRentClient, parseRentXml,
} from '../src/pipeline/rentals/jeonse.js';
import {
  collectMyhome, groupMyhome, parseMyhome, regionOf, toManwon,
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
  const empty = { notices: [], checked: 0, excluded: 0 };
  assert.deepEqual(await run(() => new Response('Forbidden', { status: 403 })), { ...empty, skipped: 'myhome_not_approved' });
  assert.deepEqual(await run(() => new Response('', { status: 401 })), { ...empty, skipped: 'myhome_not_approved' });
  const gateway = (code) => new Response(`<OpenAPI_ServiceResponse><cmmMsgHeader><returnReasonCode>${code}</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>`);
  assert.equal((await run(() => gateway('30'))).skipped, 'myhome_not_approved');
  assert.equal((await run(() => gateway('22'))).skipped, 'myhome_gateway_22');
  assert.equal((await run(() => new Response('<html>'))).skipped, 'myhome_parse');
  assert.equal((await run(() => { throw new Error(key); })).skipped, 'myhome_network');
  const half = await run((params) => (params.get('brtcCode') === '11'
    ? new Response(myhomeBody([myhomeRow({ brtcNm: '서울특별시', signguNm: '강서구' })])) : new Response('', { status: 500 })));
  assert.deepEqual([half.notices.length, half.skipped], [1, 'myhome_http_500']);
  assert.deepEqual(await collectMyhome({ fetch: null, key: null, today }), { ...empty, skipped: 'no_key' });
  assert.throws(() => parseMyhome(myhomeBody([{ id: 1 }])), { kind: 'myhome_parse' });
  assert.deepEqual(parseMyhome('{"response":{"header":{"resultCode":"03"}}}').rows, []);
  assert.equal(parseMyhome(JSON.stringify({ response: { header: { resultCode: '00' }, body: { item: myhomeRow() } } })).rows.length, 1);
});

const months = ['202611', '202610', '202609', '202608', '202607', '202606'];
const row = (extra = {}) => ({
  aptName: '가', umd: '마곡동', area: 59.9, deposit: 60000, monthlyRent: 0, contractType: '신규', ...extra,
});
const compare = (rows, extra = {}) => compareJeonse({
  rows, area: 59, deposit: 48360, dong: '마곡동', district: '강서구', months, ...extra,
});

test('주변 전세: 같은 동 5건 이상이면 동 중간값', () => {
  const rows = [58000, 59000, 60000, 61000, 62000].map((deposit, i) => row({ deposit, aptName: i < 3 ? '나' : '가' }));
  assert.deepEqual(compare([...rows, ...Array.from({ length: 20 }, () => row({ umd: '화곡동', deposit: 30000 }))]), {
    jeonse: {
      median: 60000, diffRate: 0.194, scope: 'dong', scopeLabel: '마곡동', samples: 5, complexes: ['나', '가'], period: '2026-06~2026-11',
    },
    reason: null,
  });
  // 공고 보증금이 더 높으면 음수
  assert.equal(compare(rows, { deposit: 66000 }).jeonse.diffRate, -0.1);
});

test('주변 전세: 동이 부족하면 구 전체 10건, 그래도 부족하면 이유', () => {
  const dong = Array.from({ length: 4 }, () => row());
  const others = (count) => Array.from({ length: count }, (_, i) => row({ umd: '화곡동', deposit: 40000, aptName: `단지${i}` }));
  const wide = compare([...dong, ...others(6)]);
  assert.deepEqual([wide.jeonse.scope, wide.jeonse.scopeLabel, wide.jeonse.samples, wide.jeonse.median], ['district', '강서구', 10, 40000]);
  assert.equal(wide.jeonse.complexes.length, 5);
  assert.deepEqual(compare([...dong, ...others(5)]), { jeonse: null, reason: '비교할 전세 거래가 부족합니다(같은 동 4건, 구 전체 9건)' });
  assert.deepEqual(compare(others(9), { dong: null }), { jeonse: null, reason: REASONS.few(null, 9) });
});

test('주변 전세: 월세, 갱신, 면적 10% 밖은 빼고 계약 구분이 비면 남긴다', () => {
  const good = Array.from({ length: 5 }, () => row({ contractType: '' }));
  const noise = [row({ monthlyRent: 50 }), row({ contractType: '갱신' }), row({ area: 65 }), row({ area: 53 }), row({ deposit: 0 })];
  assert.equal(compare([...good, ...noise]).jeonse.samples, 5);
  assert.equal(compare([...good, row({ area: 64.9 }), row({ area: 53.1 })]).jeonse.samples, 7);
});

test('전월세 응답: 쉼표 금액, 월세 태그가 없으면 전세로 보지 않는다', () => {
  const parsed = parseRentXml(rentXml([rentItem(), rentItem({ monthlyRent: '30' }), rentItem({ monthlyRent: '' })]));
  assert.deepEqual(parsed.rows.map((r) => [r.deposit, r.monthlyRent, r.area, r.umd]), [[60000, 0, 59.9, '마곡동'], [60000, 30, 59.9, '마곡동']]);
  assert.deepEqual([parsed.resultCode, parsed.total, parsed.received], ['000', 3, 3]);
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
    return new Response(rentXml([rentItem(), rentItem({ excluUseAr: '84.9', deposit: '80,000' })]));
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
    complexes: 2, compared: 1, calls: 6, skipped: null, errors: [],
  });
  const [first, second, third] = out[0].complexes;
  assert.deepEqual(first.units.map((u) => [u.area, u.jeonse?.median ?? null, u.jeonseReason]), [[44, null, null], [59, 60000, null], [84, 80000, null]]);
  assert.equal(second.units[0].jeonseReason, '비교할 전세 거래가 부족합니다(같은 동 0건, 구 전체 6건)');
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
