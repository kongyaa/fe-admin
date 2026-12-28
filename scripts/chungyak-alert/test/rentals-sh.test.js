import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applySize, audienceOf, baseTitle, classifyRental, isCorrection, lhDisplayName, shDisplayName,
} from '../src/pipeline/rentals/classify.js';
import {
  MAX_FEED_BYTES, SH_RSS_URL, SH_USER_AGENT, carriedNotice, dateRanges, decodeFeed, fetchShFeed, htmlLines, mergeShNotices, parseFeed,
  parsePeriods, shNotice,
} from '../src/pipeline/rentals/sh-rss.js';
import {
  HAPPY_ITEM, LEASE_ITEM, NEWS_ITEM, shFeed, toEucKr,
} from './rentals-fixtures.js';

const today = '2026-12-29';
const periodsOf = (...lines) => parsePeriods(htmlLines(lines.map((line) => `<p>${line}</p>`).join('')));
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
    { label: '1순위', start: '2027-01-14', end: '2027-01-15' },
    { label: '2순위', start: '2027-01-18', end: '2027-01-18' },
    { label: '3·4순위', start: '2027-01-19', end: '2027-01-19' },
  ]);
  assert.deepEqual(shNotice(itemsOf(HAPPY_ITEM)[0]).periods, [
    { label: '인터넷', start: '2027-01-11', end: '2027-01-13' },
    { label: '방문', start: '2027-01-12', end: '2027-01-13' },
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
  const next = mergeShNotices({ items: itemsOf(HAPPY_ITEM), previous, today });
  assert.deepEqual([next.count, next.carried], [1, 1]);
  assert.deepEqual(next.notices.find((notice) => notice.id === 'sh-900001'), first.notices[0]);
  // RSS 실패
  const failed = mergeShNotices({ items: null, previous, today });
  assert.deepEqual([failed.count, failed.carried, failed.excluded], [0, 2, 0]);
  // 마감일 당일까지는 남고 다음 날 빠진다
  assert.deepEqual(mergeShNotices({ items: null, previous, today: '2027-01-13' }).notices.map((n) => n.id), ['sh-900001', 'sh-900002']);
  assert.deepEqual(mergeShNotices({ items: null, previous, today: '2027-01-14' }).notices.map((n) => n.id), ['sh-900001']);
  assert.equal(mergeShNotices({ items: null, previous, today: '2027-01-20' }).notices.length, 0);
  // RSS에 있는데 접수가 끝난 것으로 바뀌었으면 이전 것을 되살리지 않는다
  const ended = { ...HAPPY_ITEM, lines: ['○ 인터넷 접수 : 2026. 12. 20. ~ 12. 22.'] };
  assert.deepEqual(mergeShNotices({ items: itemsOf(ended), previous, today }).notices.map((n) => n.id), ['sh-900001']);
  // 기간을 모르면 공고일부터 45일
  const unknown = [{ ...previous[0], periods: [], start: null, end: null, noticeDate: '2026-12-01' }];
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
  assert.deepEqual(mergeShNotices({ items: itemsOf(fixed), previous, today }).notices.map((n) => n.id), ['sh-900009']);
  // 정정 표시가 없으면 둘 다 둔다
  assert.equal(mergeShNotices({ items: itemsOf(LEASE_ITEM, { ...LEASE_ITEM, seq: '900010' }), today }).notices.length, 2);
});
