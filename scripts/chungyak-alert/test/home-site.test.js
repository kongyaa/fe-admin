// 홈, 청약 일정, 지역 화면의 순수 함수 검사(site/calendar-core.js, site/home-core.js). DOM 없이 import 되어야 한다.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const app = await import('../site/app.js');
const { resultLines } = await import('../site/page-schedule.js');
const read = (name) => readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');
const TODAY = '2026-12-29';

const notice = (over = {}) => ({
  key: 'n1', name: '디에이치 반포124', url: 'https://www.applyhome.co.kr/1', typeLabel: '민영', announceDate: '2026-12-24', end: '2027-01-07', winnerDate: '2027-01-13',
  stages: [{ name: '특별공급', start: '2027-01-04', end: '2027-01-04' }, { name: '1순위 해당', start: '2027-01-05', end: '2027-01-05' }, { name: '1순위 기타', start: '2027-01-06', end: '2027-01-06' }, { name: '2순위', start: '2027-01-07', end: '2027-01-07' }],
  ...over,
});
const seoul = (over = {}) => ({ id: 'seoul-1', name: '반포주공1단지', region: '서울', district: '서초구', kind: '재건축', stage: '착공', stageDates: { 착공: '2024-03-01' }, saleHouseholds: 100, households: 120, notices: [], ...over });
const rentals = (...notices) => app.cleanRentals({
  asOf: TODAY,
  notices: notices.map((n, i) => ({ id: `r${i}`, agency: 'SH', name: `임대 ${i}`, type: '행복주택', tier: 'main', region: '서울', audience: ['청년'], periods: [], url: 'https://www.i-sh.co.kr/x', ...n })),
});

// --- 달력 --------------------------------------------------------------------------

test('holidays: fixed days, lunar days and substitute days', () => {
  const y = app.koreanHolidays(2027);
  assert.equal(y.get('2027-01-01'), '신정');
  for (const d of ['2027-02-09', '2027-05-03', '2027-08-16', '2027-10-04', '2027-10-11', '2027-12-27']) assert.ok(y.has(d), d);
  assert.equal(y.has('2027-01-04'), false);
});

test('calendar events: consecutive stages join, winner day is its own event, rentals keep their 순위 periods', () => {
  const r = rentals({ name: '장기전세 52차', periods: [{ label: '1순위', start: '2027-01-14', end: '2027-01-15' }, { label: '2순위', start: '2027-01-18', end: '2027-01-18' }], winnerDate: '2027-07-16' });
  const events = app.calendarEvents({ projects: [seoul({ notices: [notice()] })], rentals: r });
  assert.deepEqual(events.map((e) => [e.kind, app.eventText(e), app.eventDates(e)]), [
    ['sale', '디에이치 반포124 특별공급', '1/4'], ['sale', '디에이치 반포124 1순위', '1/5~1/6'], ['sale', '디에이치 반포124 2순위', '1/7'], ['win', '디에이치 반포124 발표', '1/13'],
    ['rent', '장기전세 52차 1순위, SH 행복주택', '1/14~1/15'], ['rent', '장기전세 52차 2순위, SH 행복주택', '1/18'], ['win', '장기전세 52차 발표', '7/16'],
  ]);
  assert.equal(new Set(events.map((e) => e.id)).size, events.length);
  assert.deepEqual(app.calendarEvents({}), []);
  // 날짜가 달력에 없는 값이면 버린다
  assert.deepEqual(app.calendarEvents({ projects: [seoul({ notices: [notice({ stages: [{ name: '1순위', start: '2027-02-30', end: '2027-02-30' }], end: null, winnerDate: 'x' })] })] }), []);
});

const ev = (id, start, end = start, over = {}) => ({ id, noticeId: id, name: id, kind: 'rent', saleKind: '임대', who: ['청년'], start, end, ...over });

test('calendar weeks: Monday first, bars never overlap in a lane, a long period is cut at the week', () => {
  const crowded = Array.from({ length: 12 }, (_, i) => ev(`e${i}`, `2027-01-0${4 + (i % 4)}`, `2027-01-0${5 + (i % 4)}`));
  const weeks = app.calendarWeeks([...crowded, ev('two', '2027-01-07', '2027-01-19'), ev('month', '2027-01-29', '2027-02-02')], TODAY);
  assert.equal(weeks.length, 5);
  assert.equal(weeks[0].start, '2026-12-28');
  for (const w of weeks) {
    const byLane = new Map();
    for (const b of w.bars) {
      for (const other of byLane.get(b.lane) ?? []) assert.ok(b.to < other.from || b.from > other.to, `${w.start} lane ${b.lane}`);
      byLane.set(b.lane, [...(byLane.get(b.lane) ?? []), b]);
      assert.ok(b.from >= 1 && b.to <= 7 && b.lane < app.CAL_LANES);
    }
  }
  // 두 주를 넘는 공고는 걸친 주마다 조각이 있다
  // 같은 공고의 한 순위만 보이고 다른 순위가 가려지면 그 기간도 센다
  const rank = (i) => ev(`r${i}`, '2027-01-04', '2027-01-08', { noticeId: 'same' });
  assert.equal(app.calendarWeeks(Array.from({ length: app.CAL_LANES + 2 }, (_, i) => rank(i)), TODAY)[1].more, 2);
  const quiet = app.calendarWeeks([ev('two', '2027-01-07', '2027-01-19')], TODAY).map((w) => w.bars.map((b) => [b.from, b.to, b.cutStart, b.cutEnd]));
  assert.deepEqual(quiet, [[], [[4, 7, false, true]], [[1, 7, true, true]], [[1, 2, true, false]], []]);
  // 달이 바뀌는 주(1월 29일~2월 2일)는 그 주까지만 보이고, 1일에는 달을 함께 적는다
  assert.equal(app.calendarWeeks([], '2027-01-27')[0].days.find((d) => d.date === '2027-01-31').label, '31');
  assert.equal(app.calendarWeeks([], '2027-01-27')[1].days[0].label, '2/1');
  assert.ok(weeks[1].more > 0, 'crowded week says how many are left');
});

test('conditions: 대상 and 종류 narrow both the sale and rental events; a rental with unknown audience is never hidden', () => {
  const m = (item, who, kind = '전체') => app.condMatches(item, { who, kind });
  assert.equal(m({ saleKind: '임대', who: ['신혼부부'] }, '청년'), false);
  assert.equal(m({ saleKind: '임대', who: ['신혼부부'] }, '신혼부부'), true);
  assert.equal(m({ saleKind: '임대', who: [] }, '청년'), true);
  assert.equal(m({ saleKind: '분양', who: [...app.SALE_AUDIENCE] }, '일반', '임대'), false);
  assert.equal(m({ saleKind: '분양', who: [...app.SALE_AUDIENCE] }, '일반', '분양'), true);
  assert.deepEqual(app.cleanCond({ who: 'x', kind: '임대' }), { who: '전체', kind: '임대' });
  assert.deepEqual(app.cleanCond(null), { who: '전체', kind: '전체' });
  const blocked = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
  assert.deepEqual(app.readCond(blocked), { who: '전체', kind: '전체' });
  assert.equal(app.writeCond(blocked, app.DEFAULT_COND), false);
});

test('schedule weeks: one row per notice and week with its steps; what already started is under this week', () => {
  const events = app.calendarEvents({ projects: [seoul({ notices: [notice()] })], rentals: rentals({ name: '사회주택', periods: [{ label: null, start: '2026-12-20', end: '2027-01-04' }] }) });
  const weeks = app.scheduleWeeks(events, TODAY);
  assert.deepEqual(weeks.map((w) => [w.title, w.rows.map((r) => r.name)]), [
    ['12월 28일~1월 1일', ['사회주택']], ['1월 4~8일', ['디에이치 반포124']], ['1월 11~15일', ['디에이치 반포124']],
  ]);
  assert.equal(weeks[0].rows[0].open, true);
  assert.equal(app.rowMeta(weeks[1].rows[0]), '서초구 반포주공1단지, 특별공급 4일, 1순위 5~6일, 2순위 7일');
  assert.match(app.rowMeta(weeks[2].rows[0]), /당첨자 발표$/);
  assert.equal(app.dayRange('2027-01-30', '2027-02-02'), '30일~2월 2일');
});

// --- 분양 시기 ------------------------------------------------------------------------

const PLAN = { label: '2027년 10월', from: '2027-10', to: '2027-10', builder: '현대건설', brand: '디에이치 켄트로나인', outlet: '머니투데이', date: '2026-12-28', url: 'https://news.mt.co.kr/1' };

test('timing: open notice, reported sale, reported plan, past notice, likely sold, unknown; nothing is guessed', () => {
  const kind = (over) => app.timing(seoul(over), TODAY);
  assert.equal(kind({ notices: [notice()], plan: PLAN }).kind, 'live');
  assert.deepEqual([kind({ plan: PLAN }).kind, kind({ plan: PLAN }).label], ['plan', '2027년 10월 계획']);
  assert.equal(kind({ plan: { ...PLAN, label: '2026년 10월', from: '2026-10', to: '2026-10' } }).late, true);
  assert.equal(kind({ notices: [notice({ end: '2026-02-01', announceDate: '2026-01-10', stages: [] })] }).label, '2026년 1월 공고');
  assert.equal(kind({ stageDates: { 착공: '2024-06-01' } }).kind, 'unknown'); // 30개월
  assert.equal(kind({ stageDates: { 착공: '2024-05-01' } }).kind, 'likely'); // 31개월
  assert.deepEqual([kind({ stage: '이주', stageDates: {} }).kind, kind({ stage: '이주', stageDates: {} }).label], ['unknown', '시기 모름']);
  // 임대 공고만 열려 있으면 분양 공고 중이 아니다. 출처 주소가 없는 계획은 쓰지 않는다
  assert.notEqual(kind({ notices: [notice({ name: 'A-1블록 행복주택' })] }).kind, 'live');
  assert.equal(kind({ stage: '이주', stageDates: {}, plan: { ...PLAN, url: 'javascript:alert(1)' } }).kind, 'unknown');
  // 예전 자료의 규칙 기간(window)은 시기로 쓰지 않는다
  assert.equal(kind({ stage: '이주', stageDates: {}, window: { from: '2027-01', to: '2028-01' }, windowStatus: 'estimated' }).label, '시기 모름');
});

test('timing: only an 오피스텔 or 도시형생활주택 notice keeps the project a candidate and says so', () => {
  const other = (typeLabel, over = {}) => notice({ key: typeLabel, typeLabel, announceDate: '2026-04-17', end: '2026-04-27', stages: [], ...over });
  const p = seoul({ stageDates: { 착공: '2024-01-12' }, saleHouseholds: 63, notices: [other('오피스텔'), other('도시형생활주택')] }); // 착공 35개월
  assert.deepEqual([app.timing(p, TODAY).kind, app.timing(p, TODAY).label, app.timing(p, TODAY).nonApt], ['unknown', '시기 모름', '오피스텔·도시형생활주택']);
  assert.deepEqual(app.candidates([p], TODAY).wait.map((r) => r.project.id), ['seoul-1']);
  assert.equal(app.timing({ ...p, plan: PLAN }, TODAY).kind, 'plan');
  // 아파트 공고가 하나라도 있으면 지난 공고다. 무순위만 있어도 이미 분양한 것이다
  assert.deepEqual([app.timing({ ...p, notices: [...p.notices, other('민영')] }, TODAY).kind, app.timing({ ...p, notices: [...p.notices, other('민영')] }, TODAY).nonApt], ['announced', null]);
  assert.equal(app.timing({ ...p, notices: [other('무순위')] }, TODAY).kind, 'announced');
  assert.equal(app.timing({ ...p, notices: [other('오피스텔', { end: '2027-01-02' })] }, TODAY).label, '오피스텔 공고 중');
  assert.equal(app.timing({ ...p, notices: [] }, TODAY).kind, 'likely');
});

test('sizes and outlets are named: 전체, 계획, 조합원 포함, 일반분양, and the site that carries the article', () => {
  assert.equal(app.totalText(seoul({ households: 5007 })), '전체 5,007세대');
  assert.equal(app.totalText({ kind: '공공주택지구', households: 17980 }), '계획 17,980세대');
  assert.equal(app.totalText({}), null);
  assert.equal(app.outletName({ outlet: '머니투데이', via: '서플' }), '머니투데이(서플 게재)');
  assert.equal(app.outletName(app.cleanPlan(PLAN)), '머니투데이');
  assert.match(app.projectFacts(seoul({ plan: { ...PLAN, via: '서플' } }), TODAY), /분양 계획\(머니투데이 보도, 서플 게재\)$/);
  const region = read('page-region.js');
  assert.equal(/`분양 \$\{|, 분양 \$\{/.test(region), false, '이름 없는 분양 세대수');
  assert.equal(region.split('SIZE_NOTE').length - 1, 3); // 정의, 지역, 후보 목록
});

test('candidates: plan, wait, sold, unsized and far; the map counts plan and wait only', () => {
  const list = [
    seoul({ id: 'a', plan: PLAN }), seoul({ id: 'b', stageDates: { 착공: '2026-05-01' }, saleHouseholds: 3000 }), seoul({ id: 'c', stage: '이주', stageDates: { 이주: '2025-01-01' } }),
    seoul({ id: 'd', stage: '이주', stageDates: { 이주: '2026-06-01' } }), seoul({ id: 'e' , stageDates: { 착공: '2023-01-01' } }), seoul({ id: 'f', stageDates: { 착공: '2026-05-01' }, saleHouseholds: null }),
    seoul({ id: 'g', stage: '관리처분인가', stageDates: {} }), seoul({ id: 'h', notices: [notice()] }), seoul({ id: 'i', region: '경기', plan: PLAN }),
  ];
  const c = app.candidates(list, TODAY);
  const ids = (rows) => rows.map((r) => r.project.id);
  assert.deepEqual([ids(c.plan), ids(c.wait), ids(c.sold), ids(c.unsized)], [['a'], ['b', 'c'], ['e'], ['f']]);
  assert.deepEqual([ids(c.far['이주 1년 미만']), ids(c.far.관리처분인가), ids(c.far.사업시행인가)], [['d'], ['g'], []]);
  const cell = app.districtCandidates(c).get('서초구');
  assert.deepEqual([cell.rows.length, cell.households, app.mapShade(cell), app.mapShade(undefined)], [3, 3200, 3, 0]);
  assert.equal(Object.keys(app.SEOUL_MAP).length, 25);
  assert.equal(new Set(Object.values(app.SEOUL_MAP).map(String)).size, 25);
});

test('chance text needs at least 10 cases and never appears without data', () => {
  const chances = { stages: { 착공: { hit: 12, total: 22 }, 이주: { hit: 8, total: 58 }, 관리처분인가: { hit: 1, total: 4 } } };
  assert.equal(app.chanceSentence(chances), '최근 2년 기록으로는 착공 30개월 이내인 곳은 22건 중 12건, 이주한 지 1년이 넘은 곳은 58건 중 8건이 1년 안에 공고를 냈습니다.');
  assert.equal(app.chanceSentence(undefined), null);
  assert.equal(app.chanceOf(chances, '관리처분인가'), null);
  assert.equal(app.projectChance(seoul({ stage: '이주', stageDates: { 이주: '2025-01-01' } }), chances, '2026-12'), '최근 2년 기록으로는 이주한 지 1년이 넘은 곳 58건 중 8건이 1년 안에 공고를 냈습니다.');
  assert.equal(app.projectChance(seoul({ stage: '조합설립', stageDates: {} }), chances, '2026-12'), null);
});

test('town plan: the earliest reported sale blocks, rentals left out, passed plans say so', () => {
  const src = [{ title: 'x', url: 'https://a.kr/1' }];
  const block = (name, expected, from, to, over = {}) => ({ block: name, type: '민간분양', households: 500, status: '다음 예정(보도)', sources: src, plan: { expected, from, to }, ...over });
  const town = (blocks) => ({ kind: '공공주택지구', stage: '블록별 분양', blocks });
  assert.equal(app.townPlan(town([block('A4', '2027-상반기', '2027-01', '2027-06'), block('A5', '2027-상반기', '2027-01', '2027-06'), block('A9', '2028-01', '2028-01', '2028-01')]), TODAY).text, '2027년 상반기, A4·A5 1,000세대');
  assert.deepEqual(app.townPlan(town([block('A1', '2027-04', '2027-04', '2027-04', { rental: true, type: '국민임대' })]), TODAY), { text: '분양 계획 없음', plan: false, late: false });
  assert.equal(app.townPlan(town([block('A1', '2026-04', '2026-04', '2026-04')]), TODAY).late, true);
  assert.equal(app.townPlan(town([]), TODAY).text, '계획 없음');
});

// --- 소식 ----------------------------------------------------------------------------

const FEED = app.cleanFeed([
  { id: 'a', storyId: 's1', date: '2026-12-28', kind: '뉴스', projectId: 'seoul-1', title: '대장홍대선 연장', source: { title: '가신문', url: 'https://a.kr/1', provider: 'naver' } },
  { id: 'b', storyId: 's1', date: '2026-12-27', kind: '뉴스', projectId: 'seoul-1', title: '대장홍대선 연장 추진', source: { title: '나신문', url: 'https://a.kr/2', provider: 'naver' } },
  { id: 'c', date: '2026-12-24', kind: '공고', projectId: 'seoul-1', title: '청약홈 공고: x', source: { title: '청약홈', url: 'https://a.kr/3' } },
  { id: 'd', date: '2027-01-04', kind: '접수', projectId: 'seoul-1', title: '접수 시작', source: { title: '청약홈', url: 'https://a.kr/4' } },
]);

test('stories: the same story is one item with the rest listed under it; without storyId nothing is joined', () => {
  const list = app.stories(FEED, TODAY);
  assert.deepEqual(list.map((s) => [s.id, s.kind, s.similar.length]), [['s1', '기사', 1], ['c', '공고', 0]]);
  assert.equal(list[0].similar[0].outlet, '나신문');
  assert.equal(app.stories(FEED.map((f) => ({ ...f, storyId: null })), TODAY).length, 3);
});

test('home news: 오늘의 소식 only with an item from today or yesterday; titles stay as they are; old data falls back to the feed', () => {
  const byId = new Map([['seoul-1', seoul({ asOf: '2026-06', plan: PLAN })]]);
  const n = (over) => ({ id: 'x', kind: '기사', title: '원문 제목', outlet: '가신문', url: 'https://a.kr/1', date: '2026-12-28', projectId: 'seoul-1', similar: [], ...over });
  const today = app.homeNews({ news: [n()], byId, today: TODAY });
  assert.equal(today.heading, '오늘의 소식');
  assert.equal(today.items[0].title, '원문 제목');
  assert.equal(today.items[0].facts, '서초구, 전체 120세대, 착공(2026년 6월 자료), 2027년 10월 분양 계획(머니투데이 보도)');
  // 접수일은 마감 날까지만. 대표와 주소가 같은 기사는 비슷한 기사로 세지 않는다
  const facts = (receipt, day = TODAY) => app.homeNews({ news: [n({ kind: '공고', facts: '서초구', receipt })], byId, today: day }).items[0].facts;
  const receipt = { start: '2027-01-04', end: '2027-01-07' };
  assert.deepEqual([facts(receipt), facts(receipt, '2027-01-07'), facts(receipt, '2027-01-08'), facts(null), facts({ start: 'x', end: '2027-01-07' }), facts({ start: '2027-01-04', end: '2027-01-04' })],
    ['서초구, 청약 접수 1월 4일~1월 7일', '서초구, 청약 접수 1월 4일~1월 7일', '서초구', '서초구', '서초구', '서초구, 청약 접수 1월 4일']);
  const twin = (url, title = 't') => ({ title, outlet: '나신문', date: TODAY, url });
  assert.deepEqual(app.homeNews({ news: [n({ similar: [twin('https://a.kr/1'), twin('https://a.kr/2'), twin('https://a.kr/2'), twin('x')] })], byId, today: TODAY }).items[0].similar.map((x) => x.url), ['https://a.kr/2']);
  // 실제 빌드처럼 며칠 지난 공고와 사업 진행만 있을 때
  const old = app.homeNews({ news: [n({ kind: '공고', date: '2026-12-24' }), n({ id: 'y', kind: '사업 진행', date: '2026-11-19' })], byId, today: TODAY });
  assert.deepEqual([old.heading, old.items.length], ['최근 소식', 2]);
  // 보관 한도를 넘긴 기사, 앞날의 소식, 주소가 없는 소식은 뺀다
  assert.equal(app.homeNews({ news: [n({ date: '2026-11-01' }), n({ date: '2027-01-02' }), n({ url: 'javascript:x' })], today: TODAY }).items.length, 0);
  const fallback = app.homeNews({ feed: FEED, byId, today: TODAY });
  assert.deepEqual([fallback.heading, fallback.items.length], ['오늘의 소식', 1]);
  assert.equal(app.newsSource(fallback.items[0]), '가신문 외 비슷한 기사 1건, 12월 28일');
  assert.deepEqual(app.homeNews({ today: TODAY }), { heading: '최근 소식', items: [] });
});

// --- 가격과 경쟁률 ----------------------------------------------------------------------

test('price rows: a basis is required, ended notices are left out, rentals need the published cap', () => {
  const cap = { share: 0.8, by: '서울시', source: { title: '서울시', url: 'https://e.com/cap', date: '2026-12-21' } };
  const held = (area, over) => ({ area, deposit: 60450, jeonse: null, ...over });
  const r = rentals({
    id: 'with', depositCap: cap, name: '미리내집', complexes: [{ name: '아크로', units: [held(44, { jeonseHeld: { median: 69966, check: 'contradict' } }), held(59), held(73, { jeonseReason: '전월세 실거래를 조회하지 못해 비교하지 않았습니다' })] }],
  }, { id: 'without' });
  const basis = { complexes: 6, samples: 41, period: '2026-05~2026-10', scopeLabel: '예시동', confidence: '중' };
  const sale = { kind: '분양', name: '단지', area: 84.9, noticeId: 's', projectId: 'seoul-1', price: 139000, compare: 185000, basis };
  const rent = { kind: '임대', name: '임대', noticeId: 'with', price: 61000, compare: 78000, basis: { ...basis, complexes: null, confidence: null, asOf: '2026-12-28' } };
  const run = (list, extra) => app.priceItems(list, { byId: new Map([['seoul-1', seoul()]]), rentals: r, ...extra });
  const [a, b] = run([rent, sale]);
  assert.deepEqual([a.gap, a.price, a.compare, a.basis, a.href, a.cap], ['25% 낮음', '분양가 최고 13억 9,000만 원', '예시동 주변 시세 18억 5,000만 원', '비교 단지 6곳, 거래 41건, 2026년 5~10월, 신뢰도 중', '#p=seoul-1', null]);
  assert.deepEqual([b.gap, b.basis, b.cap.by], ['22% 낮음', '거래 41건, 2026년 5~10월, 12월 28일에 계산한 값', '서울시']);
  assert.equal(run([{ ...sale, basis: { ...basis, staleTrades: { months: 2, fetchedOn: '2026-12-28' } } }], { today: TODAY })[0].basis, '비교 단지 6곳, 거래 41건, 2026년 5~10월, 신뢰도 중, 12월 28일에 받은 실거래');
  assert.deepEqual(run([{ ...rent, noticeId: 'without' }]), []);
  const official = { text: '주변 전세의 80% 이하', by: '서울시', url: 'https://e.com/cap' };
  // 발표만 있는 줄: 비율과 막대가 없고, 확인한 줄 뒤에, 왜 확인하지 못했는지와 함께
  const only = (area) => ({ ...rent, name: '아크로, 미리내집', area, compare: null, basis: null, official });
  const mixed = run([only(44), only(59), only(73), { ...sale, price: 190000 }]);
  assert.deepEqual(mixed.map((x) => [x.gap, x.width === null, x.official?.text ?? null, x.unchecked ?? null]), [
    ['3% 높음', false, null, null],
    [null, true, '서울시 발표: 주변 전세의 80% 이하', '이 사이트 계산으로는 확인하지 못했습니다'],
    [null, true, '서울시 발표: 주변 전세의 80% 이하', '비교할 거래가 부족해 확인하지 못했습니다'],
    [null, true, '서울시 발표: 주변 전세의 80% 이하', '실거래를 조회하지 못해 확인하지 못했습니다'],
  ]);
  assert.ok(!/20%|69966/.test(JSON.stringify(mixed)));
  assert.deepEqual(run([{ ...rent, noticeId: 'without', compare: null, basis: null, official }]), []);
  assert.deepEqual(run([{ ...sale, basis: { ...basis, samples: 0 } }]), []);
  assert.deepEqual(run([sale], { ended: new Set(['s']) }), []);
  assert.deepEqual(app.priceItems(undefined), []);
});

test('price heading follows the dates: nothing is called open before its first day', () => {
  const events = [ev('a', '2027-01-04', '2027-01-06'), ev('b', '2026-12-20', '2026-12-30'), { ...ev('a', '2026-12-01'), kind: 'win' }, ev('c', '2026-12-28'), ev('c', '2026-12-31')];
  const head = (...ids) => app.priceHeading(new Set(ids), events, TODAY);
  assert.equal(head('a'), '신청을 앞둔 곳, 얼마나 싼가');
  assert.equal(head('a', 'b'), '신청 중이거나 앞둔 곳, 얼마나 싼가');
  assert.equal(head('c'), '신청 중이거나 앞둔 곳, 얼마나 싼가'); // 순위 사이의 쉬는 날
  assert.equal(app.priceHeading(new Set(['a']), events, '2027-01-04'), '신청 중이거나 앞둔 곳, 얼마나 싼가');
  assert.equal(head(), '얼마나 싼가'); // 빈 목록에는 '앞둔 곳'이라고 하지 않는다
  assert.equal(app.priceEmpty([], false), '지금은 가격을 비교할 수 있는 공고가 없습니다.');
  assert.equal(app.priceEmpty([], true), '이 조건에서는 가격을 비교할 수 있는 공고가 없습니다.');
  assert.match(app.priceEmpty(undefined, true), /^가격과 주변 시세를 비교한 자료가 아직 없습니다/);
  const site = readdirSync(new URL('../site/', import.meta.url)).filter((f) => /\.(js|html)$/.test(f));
  for (const f of site) assert.equal(read(f).includes('지금 신청'), false, f);
});

test('home calendar note: says where the 사회주택 notices are, so the count matches 청약 일정', () => {
  const e = (noticeId, end, social = false, saleKind = '임대') => ({ noticeId, start: '2026-12-28', end, social, saleKind });
  const all = () => true;
  const list = [e('a', '2027-01-04'), e('b', '2027-01-06', false, '분양'), e('s1', '2027-01-04', true), e('s1', '2027-01-08', true), e('s2', '2027-01-04', true), e('s3', '2026-12-28', true)];
  assert.equal(app.homeCalendarNote(list, TODAY, all), '공고 2곳. 사회주택 2곳은 청약 일정 메뉴에 있습니다. 소득, 자산, 청약통장 조건은 공고문에서 확인하세요.');
  assert.equal(app.homeCalendarNote(list, TODAY, (x) => x.saleKind === '분양'), '공고 1곳. 소득, 자산, 청약통장 조건은 공고문에서 확인하세요.');
  assert.equal(app.homeCalendarNote([e('s1', '2027-01-04', true)], TODAY, all), '이 기간에 날짜가 나온 공고가 없습니다. 사회주택 1곳은 청약 일정 메뉴에 있습니다.');
  assert.equal(app.homeCalendarNote([], TODAY, all), '이 기간에 날짜가 나온 공고가 없습니다.');
});

test('left-out notices: 분양 by name with the true reason, 임대 as a count; old data has only the count', () => {
  const sale = (name, reason) => ({ kind: '분양', name, reason });
  const rent = (n, reason = 'no_price') => Array.from({ length: n }, () => ({ kind: '임대', name: 'x', reason }));
  assert.equal(app.leftNote([sale('디에이치 반포124', 'no_estimate'), ...rent(7)]), '디에이치 반포124는 비교할 주변 거래가 부족해 싣지 않았습니다. 임대 7곳도 가격이나 거래가 부족합니다.');
  assert.equal(app.leftNote([sale('디에이치 반포124', 'trades_failed'), ...rent(2, 'monthly')]), '디에이치 반포124는 실거래를 조회하지 못해 싣지 않았습니다. 임대 2곳도 주변 전세와 비교하지 못해 싣지 않았습니다.');
  assert.equal(app.leftNote([sale('가', 'no_price'), sale('나', 'zzz'), sale('강', 'no_price')]), '가, 강은 분양가를 확인하지 못해 싣지 않았습니다. 나는 주변 시세와 비교하지 못해 싣지 않았습니다.');
  assert.equal(app.leftNote([sale('가', 'low_confidence')]), '가는 주변 시세 추정이 확실하지 않아 싣지 않았습니다.');
  assert.equal(app.leftNote(rent(3)), '임대 3곳은 가격이나 거래가 부족해 싣지 않았습니다.');
  assert.deepEqual([app.leftNote([]), app.leftNote(null), app.leftNote(undefined, 8)], [null, null, '주변 시세와 비교하지 못한 공고 8곳은 여기에 없습니다.']);
  assert.deepEqual(['반포124', '래미안', '아크로', 'A-10', '센텀(A3)', '포레 SK'].map(app.withTopic), ['반포124는', '래미안은', '아크로는', 'A-10은', '센텀(A3)은', '포레 SK는']);
});

test('rates: highest first, at most 8, under one applicant per home is 미달', () => {
  const row = (name, rate, date = '2026-11-12') => ({ name, rate, announceDate: date, noticeId: name });
  const h = app.homeRates([row('가', 0.78, '2026-10-23'), row('나', 129.5), row('다', NaN), row('라', 3), ...Array.from({ length: 9 }, (_, i) => row(`x${i}`, 10 + i))]);
  assert.equal(h.rows.length, app.HOME_RATES_MAX);
  assert.deepEqual([h.rows[0].name, h.rows[0].width], ['나', 1]);
  assert.equal(app.cleanRates([row('가', 0.78)])[0].shortfall, true);
  const priced = (extra) => app.cleanRates([{ ...row('가', 2), market: { estimate: 90000, ...extra } }])[0].market.fetchedOn;
  assert.deepEqual([priced({}), priced({ staleTrades: { months: 2, fetchedOn: '2026-12-28' } })], [null, '2026-12-28']);
  const [, , market] = resultLines({ rate: { rate: 3, price: 64000, market: { estimate: 90000, discountRate: 0.2, scopeLabel: '하남시', period: '2026-06~2026-11', confidence: '중', fetchedOn: '2026-12-28' } } }, TODAY);
  assert.deepEqual(market, ['지금 주변 시세', '9억 원 대비 분양가 20% 낮음 (하남시, 2026년 6~11월, 신뢰도 중, 12월 28일에 받은 실거래)']);
  assert.equal(app.rateLabel(77.836), '77.84 대 1');
  assert.deepEqual(app.homeRates(undefined).rows, []);
});

test('ended sales: past notices of the last six months, joined with the rate; rentals and leftovers are left out', () => {
  const past = notice({ announceDate: '2026-11-06', end: '2026-11-20', winnerDate: null, stages: [] });
  const p = seoul({ notices: [past, notice({ key: 'open' }), notice({ ...past, key: 'r', name: 'A-1 행복주택' }), notice({ ...past, key: 'l', typeLabel: '무순위' }), notice({ ...past, key: 'old', announceDate: '2026-01-02', end: '2026-01-20' })] });
  const list = app.endedSales([p], [{ name: '디에이치 반포124', rate: 27.89, announceDate: '2026-11-06', noticeId: 'n1', projectId: 'seoul-1' }], TODAY);
  assert.deepEqual(list.map((e) => [e.key, e.rate?.rate]), [['n1', 27.89]]);
  assert.deepEqual(app.endedSales(undefined, undefined, TODAY), []);
});

test('stars and compare: survive bad or blocked storage; at most three picks', () => {
  const map = new Map();
  const s = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) };
  assert.equal(app.writeStars(s, ['a', 'a', 'b']), true);
  assert.deepEqual(app.readStars(s), ['a', 'b']);
  map.set(app.STAR_KEY, '{bad');
  assert.deepEqual([app.readStars(s), app.readStars(null), app.writeStars(null, [])], [[], [], false]);
  assert.deepEqual(app.togglePick(['a', 'b', 'c'], 'd'), ['b', 'c', 'd']);
  assert.deepEqual(app.togglePick(['a', 'b'], 'a'), ['b']);
});

test('news line: every item shares one grid cell, and it stops for reduced motion, hover, focus and a hidden tab', () => {
  assert.match(read('style.css'), /\.news-stage \{[^}]*display: grid/);
  assert.match(read('style.css'), /\.news-item \{ grid-area: 1 \/ 1;/);
  const js = read('page-home.js');
  for (const word of ['reduceMotion()', 'document.hidden', "matches(':hover')", ":focus-visible"]) assert.ok(js.includes(word), word);
});

test('today cell: text on the light red background is at least 4.5:1 in both themes', () => {
  const css = read('style.css');
  assert.match(css, /\.cal-day\.is-today \{ background: var\(--bound-soft\); color: var\(--bound-ink\); \}/);
  const lum = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const pairs = [...css.matchAll(/--bound-soft: (#[0-9a-f]{6});\s*--bound-ink: (#[0-9a-f]{6});/g)];
  assert.equal(pairs.length, 3); // 라이트, 기기 다크, 고른 다크
  for (const [, back, ink] of pairs) {
    const [a, b] = [lum(back), lum(ink)].sort((x, y) => y - x);
    assert.ok((a + 0.05) / (b + 0.05) >= 4.5, `${ink} on ${back}`);
  }
});

test('version mix: every fixed part the scripts look up is checked before start, and the page never reloads itself', () => {
  const html = read('index.html');
  const js = read('app.js');
  const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
  for (const id of app.PAGE_PARTS) assert.ok(ids.has(id), `index.html 에 없음: ${id}`);
  const used = new Set([js, read('header.js'), read('nav.js'), read('ui.js')].flatMap((s) => [...s.matchAll(/\$\('([a-z-]+)'\)/g)].map((m) => m[1])));
  for (const id of used) if (ids.has(id)) assert.ok(app.PAGE_PARTS.includes(id), `PAGE_PARTS 에 없음: ${id}`);
  assert.ok(js.includes('새 버전이 나왔습니다.') && js.includes('새로고침해 주세요.'));
  assert.equal(js.split('location.reload(').length - 1, 1);
  assert.ok(js.includes("button.addEventListener('click', () => location.reload())"));
});

test('every screen module only writes text: no em dash, no internal words in Korean copy', () => {
  for (const f of ['page-home.js', 'page-schedule.js', 'page-news.js', 'page-region.js', 'page-detail.js', 'page-rent.js', 'index.html']) {
    const text = read(f).replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
    assert.equal(text.includes('—'), false, `${f} em dash`);
    assert.equal(/버킷|피드/.test(text), false, f);
  }
});
