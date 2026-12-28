import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applySize, audienceOf, baseTitle, classifyRental, correctionKind, isCorrection, matchesTitle, lhDisplayName, shDisplayName,
} from '../src/pipeline/rentals/classify.js';
import {
  MAX_FEED_BYTES, SH_RSS_URL, SH_USER_AGENT, carriedNotice, dateRanges, decodeFeed, fetchShFeed, htmlLines, mergeShNotices, parseFeed,
  parsePeriods, shNotice,
} from '../src/pipeline/rentals/sh-rss.js';
import {
  HAPPY_ITEM, LEASE_ITEM, NEWS_ITEM, shFeed, toEucKr,
} from './rentals-fixtures.js';

const today = '2026-12-29';
// 날짜와 이름만 견준다(시각은 rentals-periods.test.js)
const periodsOf = (...lines) => parsePeriods(htmlLines(lines.map((line) => `<p>${line}</p>`).join(''))).map(({ label, start, end }) => ({ label, start, end }));
const timed = (label, start, end = start) => ({
  label, start, end, startTime: '10:00', endTime: '17:00',
});
const one = (label, start, end = start) => [{ label, start, end }];
const itemsOf = (...items) => parseFeed(shFeed(items));

test('접수 기간: 공고마다 다른 날짜 꼴', () => {
  assert.deepEqual(periodsOf('○ [인터넷청약] 2027. 1. 4.(월) 10:00 ~ 2027. 1. 6.(수) 17:00'), one('인터넷', '2027-01-04', '2027-01-06'));
  assert.deepEqual(periodsOf('○ 인터넷접수: 2027.01.20.(수) 10시 ~ 2027.01.22.(금) 17시'), one('인터넷', '2027-01-20', '2027-01-22'));
  // 끝 날짜에 연도가 없음
  assert.deepEqual(periodsOf('○ 인터넷 청약신청 : 2027. 1. 18.(월) 10:00 ~ 1. 20.(수) 17:00'), one('인터넷', '2027-01-18', '2027-01-20'));
  assert.deepEqual(periodsOf('■ 접수기간 : 2026. 12. 30.(수) ~ 1. 5.(화)'), one('접수', '2026-12-30', '2027-01-05'));
  // 괄호·낱말 사이 빈칸
  assert.deepEqual(periodsOf('■ 청약신청 일정', '○ 2027. 1. 14.( 목 ) 10:00 ~ 2027. 1. 15.( 금 )'), one('접수', '2027-01-14', '2027-01-15'));
  assert.deepEqual(periodsOf('▷ 접 수 기 간 : 2026.12.28.( 월 ) ~ 2027.01.04.( 월 ) 까지'), one('접수', '2026-12-28', '2027-01-04'));
  // 하루짜리: 시각만 이어짐
  assert.deepEqual(periodsOf('○ [2 순위 ] 2027. 1. 18.( 월 ) 10:00 ~ 17:00 (12:00 ~ 13:00 점심시간 제외 )'), one('2순위', '2027-01-18'));
  assert.deepEqual(periodsOf('■ 접수기간 : 2027년 1월 4일(월) ~ 1월 6일(수)'), one('접수', '2027-01-04', '2027-01-06'));
});

test('접수 기간: 순위별·방법별, 같은 기간은 합친다', () => {
  assert.deepEqual(shNotice(itemsOf(LEASE_ITEM)[0]).periods, [
    timed('1순위', '2027-01-14', '2027-01-15'), timed('2순위', '2027-01-18'), timed('3·4순위', '2027-01-19'),
  ]);
  assert.deepEqual(shNotice(itemsOf(HAPPY_ITEM)[0]).periods, [
    timed('인터넷', '2027-01-11', '2027-01-13'), timed('방문', '2027-01-12', '2027-01-13'),
  ]);
  assert.deepEqual(periodsOf(
    '○ [인터넷청약] 2027. 1. 4.(월) 10:00 ~ 2027. 1. 6.(수) 17:00',
    '○ [방문청약] 2027. 1. 4.(월) 10:00 ~ 2027. 1. 6.(수) 17:00',
  ), one('인터넷·방문', '2027-01-04', '2027-01-06'));
  // 한 줄에 두 기간
  assert.deepEqual(periodsOf('■ 접수기간 : 인터넷 2027. 1. 4. ~ 1. 6. / 방문 2027. 1. 5. ~ 1. 6.'), [
    { label: '인터넷', start: '2027-01-04', end: '2027-01-06' }, { label: '방문', start: '2027-01-05', end: '2027-01-06' },
  ]);
  // 표의 칸
  assert.deepEqual(parsePeriods(htmlLines('<table><tr><td><p>접수기간</p></td><td><p>2027. 1. 4.</p><p>~ 1. 6.</p></td></tr></table>')), one('접수', '2027-01-04', '2027-01-06'));
});

test('접수가 아닌 날짜는 읽지 않는다', () => {
  assert.deepEqual(periodsOf(
    '■ 모집공고일 : 2026. 12. 21.(월)',
    '■ 신청자격 : 입주자모집공고일(2026.12.28.) 현재 19세 이상',
    '■ 심사대상자 서류제출기간 : 2027.02.10.(수) ~ 2027.02.12.(금)',
    '- 등기우편으로 접수(일반우편으로는 접수받지 않습니다.)',
    '■ 서류심사대상자 발표 : 2027.02.04.(목)',
    '■ 공급일정',
    '○ 서류심사대상자 입주자격 심사 : ~ 2027. 5월',
    '○ 당첨자 계약 : 2027. 6. 7.(월) ~ 6. 10.(목)',
    '- 온라인(전자)계약 기간: 2027. 6. 7.(월) ~ 6. 9.(수)',
    '○ 입주기간 : 2027. 6. 28.(월) ~ 2027. 8. 26.(목)',
    '■ 신청문의 : 콜센터 1600-0000',
    '6. 본 게시글은 27. 1. 28. 일까지 게시될 예정입니다.',
  ), []);
  // 접수 항목 안에 서류제출 항목이 이어져도 끊는다
  assert.deepEqual(periodsOf('■ 접수일정', '○ 인터넷 : 2027. 1. 4. ~ 1. 6.', '○ 서류제출', '- 2027. 2. 1. ~ 2. 3.'), one('인터넷', '2027-01-04', '2027-01-06'));
  // 없는 날짜, 거꾸로 된 기간
  assert.deepEqual(periodsOf('■ 접수기간 : 2027. 2. 30. ~ 2027. 3. 2.'), []);
  assert.deepEqual(periodsOf('■ 접수기간 : 2027. 3. 5. ~ 2027. 3. 2.'), []);
  assert.deepEqual(periodsOf('■ 접수기간 : ~ 2027. 3. 2.(화)'), []);
  assert.deepEqual(dateRanges('전화 02-1234-5678, 주택관리번호 2026-000657'), []);
});

test('RSS 글 → 공고: 공고일, 세대수, 신청자격, 발표일', () => {
  const notice = shNotice(itemsOf(LEASE_ITEM)[0]);
  assert.deepEqual(notice, {
    id: 'sh-900001',
    agency: 'SH',
    name: '장기전세 61차',
    title: '제61차 장기전세주택 입주자 모집공고(2026.12.21. 공고)',
    type: '장기전세',
    tier: 'main',
    sizeOk: null,
    region: '서울',
    district: null,
    audience: ['신혼부부', '일반'],
    audienceText: '모집공고일 (2026.12.21.) 기준 서울특별시에 거주하는 무주택세대구성원',
    households: 1234,
    householdsText: '총 1,234세대 (예비입주자 모집 포함)',
    noticeDate: '2026-12-21',
    periods: notice.periods,
    start: '2027-01-14',
    end: '2027-01-19',
    winnerDate: '2027-07-16',
    summary: null,
    facts: [{ label: '서류심사 대상 발표', value: '2027-02-17' }],
    conditions: null,
    complexes: [],
    url: 'https://www.i-sh.co.kr/main/lay2/program/S1T294C295/www/brd/m_241/view.do?seq=900001',
    sources: [],
  });
  const bare = shNotice(itemsOf({ seq: '1', title: '2026년 1차 국민임대주택 입주자 모집공고', lines: ['■ 신청자격: 입주자모집 공고문 참조', '첨부를 확인하세요'], pubDate: 'Mon, 21 Dec 2026 20:00:00 GMT' })[0]);
  assert.deepEqual([bare.periods, bare.start, bare.end, bare.households, bare.audienceText], [[], null, null, null, null]);
  // pubDate는 KST 날짜로
  assert.equal(bare.noticeDate, '2026-12-22');
  // '306호 (총 1호)'는 총수
  assert.equal(shNotice(itemsOf({ seq: '2', title: '[토지지원 사회주택]가상하우스_창동 입주자 모집 공고', lines: ['▷ 모 집 세 대 : 306 호 ( 총 1 호 )'] })[0]).households, 1);
  const long = shNotice(itemsOf({ ...HAPPY_ITEM, lines: [`■ 신청자격 : ${'가'.repeat(300)}`] })[0]);
  assert.equal(long.audienceText.length, 160);
});

test('분류: 먼저 보여 줄 유형, 접는 유형, 빼는 글', () => {
  const of = (title, typeName) => {
    const { tier, type } = classifyRental({ title, typeName });
    return `${tier}|${type}`;
  };
  assert.equal(of('제9차 장기전세주택2(미리내집) 입주자 모집 공고'), 'main|장기전세2(미리내집)');
  assert.equal(of('제9차 장기전세주택Ⅱ 입주자 모집 공고'), 'main|장기전세2(미리내집)');
  assert.equal(of('제52차 장기전세주택 입주자 모집공고'), 'main|장기전세');
  assert.equal(of('2026년 2차 국민임대주택 예비입주자 모집공고'), 'main|국민임대');
  assert.equal(of('통합공공임대주택 입주자 모집공고'), 'main|통합공공임대');
  assert.equal(of('2026년 3차 행복주택 입주자 모집공고'), 'main|행복주택');
  assert.equal(of('10년 공공임대주택 예비입주자 모집공고'), 'main|10년 공공임대');
  assert.equal(of('분양전환 공공임대주택 입주자 모집공고'), 'main|분양전환 공공임대');
  assert.equal(of('2026년 제2차 일반주택형 미리내집 입주자 모집공고'), 'folded|매입임대(일반주택형 미리내집)');
  assert.equal(of('2026년 3차 청년안심주택(공공임대) 입주자 모집공고'), 'folded|청년안심주택');
  assert.equal(of('2026년 2차 청년 매입임대주택 입주자 모집공고'), 'folded|청년 매입임대');
  assert.equal(of('[토지지원 사회주택]가상하우스 입주자 모집 공고'), 'folded|사회주택');
  assert.equal(of('2026년 가상마을 잔여세대 입주자모집공고'), 'folded|기타 임대');
  // 모집·선착순 안내와, 괄호 안에만 발표·안내가 있는 모집공고
  assert.equal(of('2026년 1차 국민임대주택 예비입주자 모집 안내'), 'main|국민임대');
  assert.equal(of('2026년 가상마을 잔여세대 선착순 계약 안내'), 'folded|기타 임대');
  assert.equal(of('행복주택 잔여세대 선착순 동호지정 공급'), 'main|행복주택');
  assert.equal(of('2026년 3차 행복주택 입주자 모집공고 (당첨자 발표일 변경)'), 'main|행복주택');
  assert.equal(of('[안내] 2026년 3차 행복주택 입주자 모집공고'), 'main|행복주택');
  // 임대인 분양전환, 미분양 매입임대, 토지임대부 사회주택
  assert.equal(of('미분양 매입임대주택 입주자 모집공고'), 'folded|매입임대');
  assert.equal(of('토지임대부 사회주택 입주자 모집공고'), 'folded|사회주택');
  // 괄호 안의 설명이나 함께 모집하는 우선공급 때문에 빠지지 않는다
  for (const [title, expected] of [
    ['2025년 1차 국민임대주택 입주자 모집공고(우선공급, 일반공급)', 'main|국민임대'],
    ['제53차 장기전세주택(우선공급·일반공급) 입주자 모집공고', 'main|장기전세'],
    ['2026년 1차 행복주택 입주자 모집공고(우선공급 포함)', 'main|행복주택'],
    ['2026년 1차 국민임대주택 입주자 모집공고(신규단지: 고덕강일 분양·임대 혼합단지)', 'main|국민임대'],
    ['2026년 1차 장기전세주택 입주자 모집공고(공공분양 단지 내 임대)', 'main|장기전세'],
    ['2026년 국민임대주택 예비입주자 모집공고(창업지원주택 포함)', 'main|국민임대'],
    ['2026년 1차 청년 매입임대주택 입주자 모집공고(일자리 연계형)', 'folded|청년 매입임대'],
    ['2026년 고령자 매입임대주택(공공모집) 입주자 모집공고', 'folded|매입임대'],
  ]) assert.equal(of(title), expected, title);
  for (const title of [
    '제49차 장기전세주택(2025.12.15.공고) 예비 6차 입주대상자 발표',
    '2026년 하반기 일반 매입임대주택 입주대기자 선정결과 발표',
    '행복주택 예비당첨자 게시',
    '[입주안내문] 가상단지',
    '자립준비청년 2026년 하반기 청년 매입임대주택 우선공급 인터넷 청약 최종 경쟁률 공지',
    '자립준비청년 청년 매입임대주택 입주자 모집공고',
    '2026-2차 의료안심주택 잔여세대 모집공고',
    '2026년 3차 임대상가 재공급 모집공고',
    '가상동 잔여상가(판매시설) 매각공고',
    '2026년 전세임대주택 입주자 모집공고',
    '영구임대주택 예비입주자 모집공고',
    '50년 공공임대주택 예비입주자 모집공고',
    '2026-2차 희망하우징(공공기숙사) 입주자 모집공고',
    '2027년 매력일자리(주거상담가) 신규 참여자 모집공고',
    '복합화사업 건설공사 안전점검 수행기관 지정 공고',
    '공공분양주택 입주자 모집공고',
    '토지임대부 분양주택 입주자 모집공고',
    '가상지구 토지임대부 주택 사전예약 입주자 모집공고',
    '지식산업센터 입주자 모집공고',
    '청년창업공간 입주자 모집공고',
    '행복주택 입주자 모집공고 서류제출 안내',
    '행복주택 잔여세대 선착순 계약 결과 안내',
    '[취소] 2026년 3차 행복주택 입주자 모집공고',
    '2026년 3차 행복주택 입주자 모집공고 취소 안내',
    '2026년 1차 국민임대주택 예비입주자 모집 공고 (다자녀 우선공급)',
    '제52차 장기전세주택 입주자 모집공고 (1순위 청약접수 결과)',
    '제52차 장기전세주택 입주자 모집공고 [청약 경쟁률]',
    '제52차 장기전세주택 입주자 모집공고(2026.12.21.) 관련 자주 묻는 질문',
    '제52차 장기전세주택 입주자 모집공고 FAQ',
    '제52차 장기전세주택 입주자 모집공고(2026.12.21.) 주택공개 일정',
    '2026년 3차 행복주택 입주자 모집공고 관련 청약 유의사항 안내',
  ]) assert.equal(of(title), 'excluded|null', title);
  // 유형 값이 있으면(마이홈) 유형을 먼저 본다
  assert.equal(of('[서울지역본부] 비분양전환형 든든전세주택 입주자 모집공고', '매입임대'), 'folded|매입임대');
  assert.equal(of('신혼·신생아 매입임대 모집', '매입임대'), 'folded|신혼 매입임대');
  assert.equal(of('전세임대형 든든주택', '전세임대'), 'excluded|null');
  assert.equal(of('가상단지 영구임대', '영구임대'), 'excluded|null');
});

test('49㎡: 하나라도 이상이면 true, 모두 작으면 접고, 모르면 null', () => {
  const size = (tier, ...areas) => applySize({ tier, complexes: [{ units: areas.map((area) => ({ area })) }] });
  assert.deepEqual(size('main', 44, 49), { tier: 'main', sizeOk: true });
  assert.deepEqual(size('main', 29, 48.9), { tier: 'folded', sizeOk: false });
  assert.deepEqual(size('main', null), { tier: 'main', sizeOk: null });
  assert.deepEqual(applySize({ tier: 'main', complexes: [] }), { tier: 'main', sizeOk: null });
  assert.deepEqual(size('folded', 84), { tier: 'folded', sizeOk: true });
});

test('짧은 이름과 대상', () => {
  const name = (title) => shDisplayName(title, classifyRental({ title }).type);
  assert.equal(name('제9차 장기전세주택2(미리내집) 입주자 모집 공고(2026. 12. 21.)'), '미리내집 9차');
  assert.equal(name('제52차 장기전세주택 입주자 모집공고(2026.12.21. 공고)'), '장기전세 52차');
  assert.equal(name('2026년 3차 행복주택 입주자 모집공고'), '행복주택 3차');
  assert.equal(name('2026년 제2차 일반주택형 미리내집 입주자 모집공고(2026.12.24.)'), '일반주택형 미리내집 2차');
  assert.equal(name('2026년 2차 청년 매입임대주택 입주자 모집공고'), '청년 매입임대 2차');
  assert.equal(name('[토지지원 사회주택]가상하우스_창동 입주자 모집 공고'), '가상하우스 창동');
  assert.equal(name('2026년 국민임대주택 입주자 모집공고'), '국민임대주택');
  assert.equal(lhDisplayName({ complexNames: ['하남감일 1단지'], region: '하남', type: '국민임대' }), '하남감일 1단지 국민임대');
  assert.equal(lhDisplayName({ complexNames: ['가 행복주택'], region: '서울', type: '행복주택' }), '가 행복주택');
  assert.equal(lhDisplayName({ complexNames: ['가', '나', '나', '다'], region: '서울', type: '국민임대' }), '가 외 2곳 국민임대');
  assert.equal(lhDisplayName({ complexNames: [''], districts: ['도봉구'], region: '서울', type: '매입임대' }), '도봉구 매입임대');
  assert.equal(lhDisplayName({ districts: ['도봉구', '강북구'], region: '서울', type: '매입임대' }), '서울 매입임대');
  assert.deepEqual(audienceOf({ title: '미리내집', type: '장기전세2(미리내집)' }), ['신혼부부']);
  assert.deepEqual(audienceOf({ title: '행복주택', type: '행복주택' }), ['신혼부부', '청년']);
  assert.deepEqual(audienceOf({ title: '청년 매입임대주택', type: '청년 매입임대' }), ['청년']);
  assert.deepEqual(audienceOf({ title: '일반주택형 미리내집', type: '매입임대(일반주택형 미리내집)' }), ['신혼부부']);
  assert.deepEqual(audienceOf({ title: '사회주택', type: '사회주택' }), []);
});

test('RSS 받기: EUC-KR, 한 번만, 실패 종류, 크기 제한', async () => {
  const calls = [];
  const xml = await fetchShFeed({
    fetch: async (url, init) => {
      calls.push([url, init.headers['user-agent']]);
      return new Response(toEucKr(shFeed([LEASE_ITEM])));
    },
  });
  assert.equal(parseFeed(xml)[0].title, LEASE_ITEM.title);
  assert.deepEqual(calls, [[SH_RSS_URL, SH_USER_AGENT]]);
  let tries = 0;
  const failing = (respond) => fetchShFeed({ fetch: async () => { tries += 1; return respond(); } });
  await assert.rejects(failing(() => new Response('', { status: 503 })), { kind: 'sh_http_503' });
  await assert.rejects(failing(() => { throw new Error('offline'); }), { kind: 'sh_network' });
  await assert.rejects(failing(() => new Response('x', { headers: { 'content-length': String(MAX_FEED_BYTES + 1) } })), { kind: 'sh_too_large' });
  await assert.rejects(failing(() => new Response(Buffer.alloc(MAX_FEED_BYTES + 1, 32))), { kind: 'sh_too_large' });
  assert.equal(tries, 4);
  assert.throws(() => parseFeed('<html>점검 중</html>'), { kind: 'sh_parse' });
  assert.match(decodeFeed(Buffer.from(shFeed([LEASE_ITEM], 'UTF-8'))), /장기전세/);
});

test('이어 싣기: RSS에서 밀려난 공고, RSS 실패, 끝난 공고, RSS가 기준', () => {
  const first = mergeShNotices({ items: itemsOf(LEASE_ITEM, HAPPY_ITEM, NEWS_ITEM), today });
  assert.deepEqual([first.count, first.carried, first.excluded], [2, 0, 1]);
  const previous = JSON.parse(JSON.stringify(first.notices));
  // 장기전세가 RSS에서 밀려남
  const next = mergeShNotices({ items: itemsOf(HAPPY_ITEM), previous, previousAsOf: '2026-12-28', today });
  assert.deepEqual([next.count, next.carried], [1, 1]);
  const lease = next.notices.find((notice) => notice.id === 'sh-900001');
  assert.deepEqual(lease, { ...first.notices.find((notice) => notice.id === 'sh-900001'), carried: true, lastSeen: '2026-12-28' });
  // 다음 빌드에도 처음 확인하지 못한 날이 아니라 마지막으로 확인한 날이 남는다
  const later = mergeShNotices({ items: null, previous: next.notices, previousAsOf: '2026-12-29', today });
  assert.deepEqual(later.notices.map((n) => [n.id, n.lastSeen]).sort(), [['sh-900001', '2026-12-28'], ['sh-900002', '2026-12-29']]);
  // 다시 RSS에 보이면 표시가 사라진다
  assert.equal('carried' in mergeShNotices({ items: itemsOf(LEASE_ITEM), previous: next.notices, today }).notices[0], false);
  // RSS 실패
  const failed = mergeShNotices({ items: null, previous, today });
  assert.deepEqual([failed.count, failed.carried, failed.excluded], [0, 2, 0]);
  // 마감일 당일까지는 남고 다음 날 빠진다
  assert.deepEqual(mergeShNotices({ items: null, previous, today: '2027-01-13' }).notices.map((n) => n.id).sort(), ['sh-900001', 'sh-900002']);
  assert.deepEqual(mergeShNotices({ items: null, previous, today: '2027-01-14' }).notices.map((n) => n.id), ['sh-900001']);
  assert.equal(mergeShNotices({ items: null, previous, today: '2027-01-20' }).notices.length, 0);
  // RSS에 있는데 접수가 끝난 것으로 바뀌었으면 이전 것을 되살리지 않는다
  const ended = { ...HAPPY_ITEM, lines: ['○ 인터넷 접수 : 2026. 12. 20. ~ 12. 22.'] };
  assert.deepEqual(mergeShNotices({ items: itemsOf(ended), previous, today }).notices.map((n) => n.id), ['sh-900001']);
  // 기간을 모르면 공고일부터 45일
  const unknown = [{ ...previous.find((n) => n.id === 'sh-900001'), periods: [], start: null, end: null, noticeDate: '2026-12-01' }];
  assert.equal(mergeShNotices({ items: null, previous: unknown, today: '2027-01-15' }).carried, 1);
  assert.equal(mergeShNotices({ items: null, previous: unknown, today: '2027-01-16' }).carried, 0);
});

test('이전 자료의 꼴이 달라도 멈추지 않고, 상세·비교 값은 이어 오지 않는다', () => {
  for (const previous of [undefined, null, 'x', {}, [null, 1, { id: 'sh-1' }, { id: 'myhome-1', title: '국민임대 모집' }, { id: 'sh-1"><', title: '국민임대 입주자 모집' }]]) {
    assert.deepEqual(mergeShNotices({ items: null, previous, today }).notices, []);
  }
  const [notice] = mergeShNotices({ items: itemsOf(LEASE_ITEM), today }).notices;
  const carried = carriedNotice({
    ...notice, summary: '옛 요약', complexes: [{ name: '옛 단지' }], facts: [{ label: '보증금', value: '옛' }, ...notice.facts], url: 'javascript:alert(1)',
    periods: [...notice.periods, { label: 'x', start: '2027-01-40', end: 'y' }],
  });
  assert.deepEqual([carried.summary, carried.complexes, carried.facts, carried.url, carried.periods], [null, [], notice.facts, null, notice.periods]);
});

test('정정공고가 같은 이름의 앞 공고를 바꾼다', () => {
  const fixed = { ...LEASE_ITEM, seq: '900009', title: '[정정공고] 제61차 장기전세주택 입주자 모집공고(2026.12.21. 공고)' };
  assert.equal(isCorrection(fixed.title), true);
  assert.equal(baseTitle(fixed.title), baseTitle(LEASE_ITEM.title));
  assert.notEqual(baseTitle('제60차 장기전세주택 입주자 모집공고'), baseTitle(LEASE_ITEM.title));
  assert.deepEqual(mergeShNotices({ items: itemsOf(LEASE_ITEM, fixed), today }).notices.map((n) => n.id), ['sh-900009']);
  // 앞 공고가 이전 배포에만 있어도 같다
  const { notices: previous } = mergeShNotices({ items: itemsOf(LEASE_ITEM), today });
  const [replaced] = mergeShNotices({ items: itemsOf(fixed), previous, today }).notices;
  // 상세(rentals.yaml)를 이어 붙일 원래 번호를 남긴다
  assert.deepEqual([replaced.id, replaced.replaces, replaced.periods.length], ['sh-900009', 'sh-900001', 3]);
  // 정정 표시가 없으면 둘 다 둔다
  assert.equal(mergeShNotices({ items: itemsOf(LEASE_ITEM, { ...LEASE_ITEM, seq: '900010' }), today }).notices.length, 2);
});

const TITLE = LEASE_ITEM.title;
const post = (title, ...lines) => ({ seq: '900050', title, lines, pubDate: 'Thu, 24 Dec 2026 02:00:00 GMT' });
const URL_OF = (seq) => `https://www.i-sh.co.kr/main/lay2/program/S1T294C295/www/brd/m_241/view.do?seq=${seq}`;

test('고치는 글의 종류와 가리키는 공고', () => {
  for (const [title, kind] of [
    [TITLE, null],
    ['[정정공고] 제61차 장기전세주택 입주자 모집공고', 'change'],
    ['제61차 장기전세주택 접수기간 변경 안내', 'change'],
    ['제61차 장기전세주택 청약일정 연기', 'change'],
    ['제61차 장기전세주택 입주자 모집공고 취소 안내', 'cancel'],
    ['[취소공고] 제61차 장기전세주택 입주자 모집공고', 'cancel'],
    ['제61차 장기전세주택 입주자 모집 취소', 'cancel'],
    ['제61차 장기전세주택 일부 단지 공급 취소 안내', 'note'],
    ['제61차 장기전세주택 입주자 모집공고 중 고덕강일 공급 취소 안내', 'note'],
    ['제61차 장기전세주택 입주자 모집공고(2026.12.21. 공고) 중 ○○단지 모집 취소 안내', 'note'],
    ['제61차 장기전세주택 입주자 모집공고 공급세대 변경(취소) 안내', 'note'],
    ['제61차 장기전세주택 서류심사대상자 서류제출 기간 변경 안내', 'note'],
    ['제61차 장기전세주택 입주자 모집공고 붙임파일 변경 안내', 'note'],
    ['제61차 장기전세주택 입주자 모집공고 관련 소득기준 변경 안내', 'note'],
    ['제61차 장기전세주택 입주자 모집공고 관련 인터넷청약 취소 방법 안내', 'note'],
    [`${TITLE} (당첨자 발표일 변경)`, 'note'],
    [`${TITLE} (접수기간 변경)`, 'change'],
    ['제61차 장기전세주택 청약접수 및 당첨자 발표 일정 변경', 'change'],
    ['제61차 장기전세주택 공급일정 변경 안내', 'change'],
    ['제61차 장기전세주택 입주자 모집공고문 오기 정정 안내', 'change'],
    ['[정정공고] 제61차 장기전세주택 입주자 모집공고 소득기준', 'change'],
    ['제9차 장기전세주택2(미리내집) 공급 철회 안내', 'cancel'],
    ['제61차 장기전세주택 당첨 취소자 공고', null],
    ['행복주택 계약취소세대 입주자 모집공고', null],
    ['제61차 장기전세주택 예비 2차 입주대상자 발표(수정)', null],
    ['제61차 장기전세주택 당첨자 발표일 변경 안내', 'note'],
  ]) assert.equal(correctionKind(title), kind, title);
  const notices = [TITLE, '제62차 장기전세주택 입주자 모집공고', '2026년 3차 행복주택 입주자 모집공고', '2025년 3차 행복주택 입주자 모집공고', '제9차 장기전세주택2(미리내집) 입주자 모집 공고(2026. 12. 21.)']
    .map((title) => ({ title, type: classifyRental({ title }).type }));
  for (const [title, expected] of [
    ['[정정] 61차 장기전세주택 입주자 모집공고(2026.12.24. 공고)', [0]],
    ['정정공고 제61차 장기전세주택 입주자 모집공고', [0]],
    ['제61차 장기전세주택 접수기간 변경 안내', [0]],
    ['장기전세주택 제61차 모집 일정 변경', [0]],
    ['2026년 제3차 행복주택 청약접수 연기 안내', [2]],
    ['3차 행복주택 모집 일정 변경', []], // 올린 날을 모르면 어느 해 것인지 짐작하지 않는다
    ['제61차 장기전세주택 잔여세대 입주자 모집공고 정정', []], // 따로 낸 공고
    ['제9차 장기전세주택2 접수기간 변경 안내', [4]],
    ['제63차 장기전세주택 접수기간 변경 안내', []],
    ['국민임대주택 접수기간 변경 안내', []],
  ]) assert.deepEqual(matchesTitle(title, notices).map((notice) => notices.indexOf(notice)), expected, title);
  // 연도 없는 글은 120일 안에 낸 공고의 접수 일정을 바꿀 때만 잇는다
  const dated = [{ title: '2026년 3차 행복주택 입주자 모집공고', type: '행복주택', noticeDate: '2026-12-23' }, { title: '2025년 3차 행복주택 입주자 모집공고', type: '행복주택', noticeDate: '2025-12-20' }];
  const yearless = (title, date) => matchesTitle(title, dated, { date }).map((notice) => dated.indexOf(notice));
  assert.deepEqual(yearless('3차 행복주택 모집 일정 변경', '2026-12-28'), [0]);
  assert.deepEqual(yearless('3차 행복주택 모집 일정 변경', '2027-08-01'), []);
  assert.deepEqual(yearless('3차 행복주택 예비입주자 계약일정 변경 안내', '2026-12-28'), []);
  assert.deepEqual(yearless('2025년 3차 행복주택 청약접수 연기 안내', '2026-12-28'), [1]);
});

test('접수와 상관없는 변경, 일부 취소: 기간과 원문 주소는 그대로 두고 새 글의 주소만 붙인다', () => {
  const { notices: previous } = mergeShNotices({ items: itemsOf(LEASE_ITEM), today });
  for (const title of [
    '제61차 장기전세주택 당첨자 발표일 변경 안내', '제61차 장기전세주택 서류심사대상자 서류제출 기간 변경 안내', '제61차 장기전세주택 입주자 모집공고 붙임파일 변경 안내',
    '제61차 장기전세주택 입주자 모집공고 관련 소득기준 변경 안내', '제61차 장기전세주택 입주자 모집공고 관련 인터넷청약 취소 방법 안내',
    '제61차 장기전세주택 입주자 모집공고 중 고덕강일 공급 취소 안내', '제61차 장기전세주택 입주자 모집공고 공급세대 변경(취소) 안내', '제61차 장기전세주택 고덕강일 모집 취소',
  ]) {
    const note = post(title, '■ 당첨자 발표: 2027. 7. 23.(금)');
    const carried = mergeShNotices({ items: itemsOf(note), previous, previousAsOf: '2026-12-28', today });
    const again = mergeShNotices({ items: itemsOf(note), previous: carried.notices, previousAsOf: today, today });
    for (const { notices } of [mergeShNotices({ items: itemsOf(LEASE_ITEM, note), today }), carried, again]) {
      assert.deepEqual(notices.map((n) => [n.id, n.periods.length, n.url, n.correction, n.updates]), [
        ['sh-900001', 3, URL_OF(900001), undefined, [{ title, url: URL_OF(900050), date: '2026-12-24' }]],
      ], title);
    }
  }
  // 다른 해의 같은 차수, 이름이 넓은 취소 글은 잇지 않는다
  for (const title of ['7차 행복주택 예비입주자 계약일정 변경 안내', '2025년 7차 행복주택 청약접수 연기 안내', '행복주택 입주자 모집공고 취소 안내']) {
    const [happy] = mergeShNotices({ items: itemsOf(HAPPY_ITEM, post(title)), today }).notices;
    assert.deepEqual([happy.id, happy.periods.length, happy.correction, happy.updates], ['sh-900002', 2, undefined, undefined], title);
  }
});

test('바뀐 순위만 적은 정정공고는 앞 공고를 대신하지 않고, 여러 번 고쳐도 빠진 순위를 숨기지 않는다', () => {
  const partial = post(`[정정공고] ${TITLE}`, '■ 정정사항: 2순위 청약일 정정', '○ [2순위] 2027. 1. 20.(수) 10:00 ~ 17:00');
  const first = { ...partial, lines: ['○ [1순위] 2027. 1. 21.(목) ~ 1. 22.(금)'] };
  const full = { ...LEASE_ITEM, seq: '900051', title: `[정정공고] ${TITLE}`, pubDate: 'Mon, 28 Dec 2026 02:00:00 GMT' };
  for (const item of [partial, first]) {
    const { notices } = mergeShNotices({ items: itemsOf(LEASE_ITEM, item), today });
    assert.deepEqual(notices.map((n) => [n.id, n.periods, n.correction?.url]), [['sh-900001', [], URL_OF(900050)]]);
    // 다음 빌드에 다시 1순위만 적은 글이 와도 비워 두고, 전체를 적은 글이 오면 바꾼다
    const next = mergeShNotices({ items: itemsOf({ ...first, seq: '900051', pubDate: full.pubDate }), previous: notices, today });
    assert.deepEqual(next.notices.map((n) => [n.id, n.periods, n.correction?.url]), [['sh-900001', [], URL_OF(900051)]]);
    assert.deepEqual(mergeShNotices({ items: itemsOf(full), previous: notices, today }).notices.map((n) => [n.id, n.periods.length]), [['sh-900051', 3]]);
  }
  // 같은 글을 고쳐 바뀐 순위만 남긴 경우. 다음 빌드에도 비워 둔다
  const { notices: previous } = mergeShNotices({ items: itemsOf(LEASE_ITEM), today });
  const edited = { ...LEASE_ITEM, title: `[정정] ${TITLE}`, lines: first.lines };
  const once = mergeShNotices({ items: itemsOf(edited), previous, today }).notices;
  const twice = mergeShNotices({ items: itemsOf(edited), previous: once, today: '2026-12-30' }).notices;
  for (const notices of [once, twice]) assert.deepEqual(notices.map((n) => [n.id, n.periods, n.correction]), [['sh-900001', [], { title: edited.title, url: URL_OF(900001), date: today }]]);
  // 전체를 다시 적었으면 그대로 읽는다
  assert.equal(mergeShNotices({ items: itemsOf({ ...LEASE_ITEM, title: edited.title }), previous, today }).notices[0].periods.length, 3);
  // 잔여세대 재공고는 따로 낸 공고다
  const leftover = post('제61차 장기전세주택 입주자 모집 재공고(잔여세대)', '■ 접수기간: 2027. 2. 1.(월) ~ 2. 2.(화)');
  assert.deepEqual(mergeShNotices({ items: itemsOf(LEASE_ITEM, leftover), today }).notices.map((n) => [n.id, n.periods.length]).sort(), [['sh-900001', 3], ['sh-900050', 1]]);
});

test('정정·변경 안내 글: 앞 공고의 기간을 지우고 새 글로 잇는다', () => {
  const { notices: previous } = mergeShNotices({ items: itemsOf(LEASE_ITEM), today });
  for (const title of ['제61차 장기전세주택 접수기간 변경 안내', '제61차 장기전세주택 입주자 모집공고 정정 안내', '제61차 장기전세주택 청약일정 연기', '[변경] 제61차 장기전세주택 입주자 모집공고']) {
    const change = post(title, '변경된 일정은 첨부한 공고문을 확인하세요.');
    // 앞 공고가 RSS에 있을 때, 이전 배포에만 있을 때, 그다음 빌드
    const fresh = mergeShNotices({ items: itemsOf(LEASE_ITEM, change), today });
    const carried = mergeShNotices({ items: itemsOf(change), previous, previousAsOf: '2026-12-28', today });
    const again = mergeShNotices({ items: null, previous: carried.notices, previousAsOf: today, today });
    for (const { notices } of [fresh, carried, again]) {
      assert.deepEqual(notices.map((n) => [n.id, n.periods, n.start, n.end, n.households, n.url]), [['sh-900001', [], null, null, 1234, URL_OF(900050)]], title);
      assert.deepEqual(notices[0].correction, { title, url: URL_OF(900050), date: '2026-12-24' }, title);
    }
  }
  // 기간을 모르게 된 공고는 정정 글의 날짜부터 45일 동안 보인다
  const [cleared] = mergeShNotices({ items: itemsOf(LEASE_ITEM, post('제61차 장기전세주택 접수기간 변경 안내')), today }).notices;
  assert.equal(mergeShNotices({ items: null, previous: [cleared], today: '2027-02-07' }).notices.length, 1);
  assert.equal(mergeShNotices({ items: null, previous: [cleared], today: '2027-02-08' }).notices.length, 0);
  // 앞 공고가 없으면 아무것도 바꾸지 않는다
  assert.deepEqual(mergeShNotices({ items: itemsOf(HAPPY_ITEM, post('제61차 장기전세주택 접수기간 변경 안내')), today }).notices.map((n) => [n.id, n.periods.length]), [['sh-900002', 2]]);
});

test('정정·변경 글에서 접수 기간을 확실히 읽었으면 그 기간을 쓴다', () => {
  const change = (...lines) => post('제61차 장기전세주택 접수기간 변경 안내', ...lines);
  const after = (item) => mergeShNotices({ items: itemsOf(LEASE_ITEM, item), today }).notices.map((n) => [n.id, n.periods.map((p) => [p.label, p.start, p.end])]);
  const MOVED = ['○ [1순위] 2027. 1. 25.(월) ~ 1. 26.(화)', '○ [2순위] 2027. 1. 27.(수) 10:00 ~ 17:00', '○ [3·4순위] 2027. 1. 28.(목) 10:00 ~ 17:00'];
  const PERIODS = [['1순위', '2027-01-25', '2027-01-26'], ['2순위', '2027-01-27', '2027-01-27'], ['3·4순위', '2027-01-28', '2027-01-28']];
  assert.deepEqual(after(change(...MOVED)), [['sh-900001', PERIODS]]);
  // 순위 없이 '접수기간'만 적으면 어느 순위인지 모른다
  assert.deepEqual(after(change('■ 접수기간 : 2027. 1. 25.(월) ~ 1. 27.(수)')), [['sh-900001', []]]);
  // 일부 순위만 적은 글로 나머지 순위를 바꾸지 않는다
  const partial = change('■ 2순위 접수기간 : 2027. 1. 25.(월) ~ 1. 27.(수)');
  assert.deepEqual(after(partial), [['sh-900001', []]]);
  const { notices: once } = mergeShNotices({ items: itemsOf(LEASE_ITEM, partial), today });
  assert.deepEqual(mergeShNotices({ items: itemsOf(partial), previous: once, today }).notices[0].periods, []);
  // 앞뒤 일정을 함께 적은 글은 어느 쪽인지 정하지 않는다
  assert.deepEqual(after(change('■ 접수기간', '(당초) 2027. 1. 14. ~ 1. 15.', '(변경) 2027. 1. 25. ~ 1. 27.')), [['sh-900001', []]]);
  // 전체를 다시 올린 정정공고는 그 글이 대신한다
  assert.deepEqual(after({ ...post(`[정정공고] ${TITLE}`), lines: MOVED }), [['sh-900050', PERIODS]]);
});

test('취소 공고: 앞 공고와 취소 글이 모두 빠진다', () => {
  const { notices: previous } = mergeShNotices({ items: itemsOf(LEASE_ITEM), today });
  for (const title of ['제61차 장기전세주택 입주자 모집공고 취소 안내', `[취소공고] ${TITLE}`]) {
    assert.deepEqual(mergeShNotices({ items: itemsOf(LEASE_ITEM, HAPPY_ITEM, post(title)), today }).notices.map((n) => n.id), ['sh-900002'], title);
    assert.deepEqual(mergeShNotices({ items: itemsOf(post(title)), previous, today }).notices, [], title);
  }
  // 취소 뒤 다시 낸 공고는 남는다
  const again = { ...LEASE_ITEM, seq: '900060', pubDate: 'Mon, 28 Dec 2026 02:00:00 GMT' };
  assert.deepEqual(mergeShNotices({ items: itemsOf(LEASE_ITEM, post(`[취소공고] ${TITLE}`), again), today }).notices.map((n) => n.id), ['sh-900060']);
});

test('같은 글의 제목이 바뀌어 분류에서 빠지면 이전 공고를 기간 없이 남긴다', () => {
  const { notices: previous } = mergeShNotices({ items: itemsOf(LEASE_ITEM), today: '2026-12-28' });
  const edited = { ...LEASE_ITEM, title: '제61차 장기전세주택 접수기간 변경 안내' };
  const kept = mergeShNotices({ items: itemsOf(edited), previous, today });
  assert.deepEqual([kept.count, kept.carried], [1, 0]);
  assert.deepEqual(kept.notices.map((n) => [n.id, n.title, n.periods, n.correction]), [['sh-900001', TITLE, [], { title: edited.title, url: URL_OF(900001), date: today }]]);
  // 다음 빌드에도 같은 날짜로 남는다
  assert.deepEqual(mergeShNotices({ items: itemsOf(edited), previous: kept.notices, today: '2026-12-30' }).notices, kept.notices);
  // 괄호로 덧붙인 제목은 그대로 모집공고다
  assert.equal(mergeShNotices({ items: itemsOf({ ...LEASE_ITEM, title: `${TITLE} (당첨자 발표일 변경)` }), previous, today }).notices[0].periods.length, 3);
  // 취소로 바뀌었으면 뺀다
  assert.deepEqual(mergeShNotices({ items: itemsOf({ ...LEASE_ITEM, title: `[취소] ${TITLE}` }), previous, today }).notices, []);
});
