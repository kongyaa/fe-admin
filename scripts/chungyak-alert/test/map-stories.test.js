import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildHomeNews, newsKind, projectFacts, receiptOf } from '../src/pipeline/home-news.js';
import { storyWords, withStories } from '../src/pipeline/stories.js';

const PROJECTS = [
  { id: 'gyeyang', name: '인천계양', district: '계양구', region: '인천', stage: '블록별 분양' },
  { id: 'gyosan', name: '하남교산', district: '하남시', region: '경기', stage: '블록별 분양', households: 36697 },
  { id: 'siheung', name: '광명시흥', district: '광명시', region: '경기', stage: '지구계획승인' },
  { id: 'bulgwang', name: '불광5', district: '은평구', region: '서울', stage: '이주', households: 2387 },
  { id: 'dongseon', name: '동선2', district: '성북구', region: '서울', stage: '착공' },
  { id: 'cheong', name: '청량리6', district: '동대문구', region: '서울', stage: '조합설립' },
  { id: 'gajaeul', name: '가재울7', district: '서대문구', region: '서울', stage: '조합설립' },
  { id: 'banpo', name: '신반포12차', district: '서초구', region: '서울', stage: '이주' },
];
let serial = 0;
const news = (date, projectId, title, extra = {}) => {
  serial += 1;
  return {
    id: `n${serial}`, kind: '뉴스', date, projectId, block: null, title, source: { title: '예시', url: `https://example.com/${serial}`, date, provider: 'naver' }, ...extra,
  };
};
// 묶음마다 제목들을 돌려준다
function groups(feed) {
  const found = new Map();
  for (const entry of withStories(feed, PROJECTS)) found.set(entry.storyId, [...(found.get(entry.storyId) ?? []), entry.title]);
  return [...found.values()];
}

// 2026-12-28, 29의 실제 기사 제목
const LINE = [
  news('2026-12-29', 'gyeyang', '대장홍대선, 인천계양까지 연장된다'),
  news('2026-12-28', 'gyeyang', '대장홍대선, 인천 계양역까지 연장 추진…3기 신도시 교통망 확충'),
  news('2026-12-28', 'gyeyang', '인천 계양지구 광역교통 해법은? 대장홍대선 연장으로 선회'),
  news('2026-12-28', 'gyeyang', '인천계양 지구에 ‘대장홍대선 연장’ 추진'),
  news('2026-12-28', 'gyeyang', '정부 "입주율 80% 때 광역교통망 준공"… 계양신도시 대장홍대선 연장 ...'),
];

test('five articles on the 대장홍대선 extension are one story', () => {
  const feed = withStories(LINE, PROJECTS);
  assert.equal(new Set(feed.map((entry) => entry.storyId)).size, 1);
  // 값은 가장 먼저 난 기사의 id라 뒤에 기사가 늘어도 그대로다
  assert.equal(feed[0].storyId, LINE.at(-1).id);
  assert.deepEqual(feed.map((entry) => entry.id), LINE.map((entry) => entry.id));
});

test('separate stories stay separate', () => {
  const list = [
    news('2026-12-28', 'bulgwang', '불광5구역, 재개발 사업시행변경인가 받았다'),
    news('2026-12-28', 'dongseon', '계룡건설산업, 동선2구역 재개발 변경계약'),
    // 같은 사람이 나오지만 다른 이야기
    news('2026-12-23', 'gajaeul', '허선경 서대문구의원, 가재울7구역 주민설명회 촉구'),
    news('2026-12-22', 'gajaeul', '허선경 서대문구의원, 가재울7구역 수사 의뢰 1091일 지연 규명 촉구'),
    // 같은 노선이라도 반대 기사는 따로
    ...LINE.slice(0, 1),
    news('2026-12-29', 'gyeyang', '대장홍대선 연장 반대 집회'),
    // 블록이나 세대수가 다르면 따로
    news('2026-12-28', 'gyosan', '하남교산 A2블록 본청약 경쟁률 집계 발표'),
    news('2026-12-28', 'gyosan', '하남교산 A5블록 본청약 경쟁률 집계 발표'),
    news('2026-12-28', 'banpo', '통합심의위 문턱 넘은 신반포12차, 464가구로 탈바꿈'),
    news('2026-12-28', 'banpo', '통합심의위 문턱 넘은 단지, 521가구로 탈바꿈'),
  ];
  assert.equal(groups(list).length, list.length);
});

test('the same words days apart are not one story', () => {
  assert.equal(groups([LINE[0], news('2026-12-26', 'gyeyang', '대장홍대선, 인천계양까지 연장된다는 소문')]).length, 2);
});

test('same event with the same words, and the same article under two projects', () => {
  assert.equal(groups([
    news('2026-12-22', 'cheong', "동대문구 청량리6구역 조합, 서울시 '공정촉진 모범조합' 선정"),
    news('2026-12-22', 'cheong', "동대문구 청량리6구역, 서울시 '신통 2.0 공정촉진 모범조합' 선정"),
  ]).length, 1);
  const url = { source: { title: '연합뉴스TV', url: 'http://www.example.com/v1', date: '2026-12-28' } };
  assert.equal(groups([
    news('2026-12-28', 'siheung', '3기 신도시를 가다2 : 교산·왕숙·광명시흥', url),
    news('2026-12-28', 'gyosan', '3기 신도시를 가다2 : 교산·왕숙·광명시흥', { source: { ...url.source, url: 'https://example.com/v1' } }),
  ]).length, 1);
});

test('notices, stages and receptions are never grouped; words leave out names', () => {
  const same = { kind: '공고', title: '청약홈 공고: 가상 단지' };
  assert.equal(groups([news('2026-12-28', 'gyosan', '', same), news('2026-12-28', 'gyosan', '', same)]).length, 2);
  assert.deepEqual(storyWords("[단독] 신반포12차 재건축, '상가 특화안' 1,061세대로 재탄생 확...", ['신반포12차']), ['상가', '특화안', '1061세대', '재탄생']);
});

// --- 홈의 소식 ---------------------------------------------------------------

const ordered = (list) => withStories([...list].sort((a, b) => b.date.localeCompare(a.date)), PROJECTS);

test('buildHomeNews: today and yesterday, one line a story, no summary from Naver', () => {
  const feed = ordered([
    ...LINE,
    news('2026-12-28', 'bulgwang', '불광5구역, 재개발 사업시행변경인가 받았다', { source: { title: '아유뉴스', url: 'https://example.com/b', date: '2026-12-28', description: '요약문' } }),
    news('2026-12-27', 'dongseon', '이틀 전 기사'),
    news('2027-01-05', 'banpo', '특별공급 접수, 전체 마감 2027-01-07', { kind: '접수' }),
  ]);
  const items = buildHomeNews(feed, PROJECTS, '2026-12-29', { seoulAsOf: '2026-06' });
  assert.deepEqual(items.map((item) => [item.title, item.similar.length]), [['대장홍대선, 인천계양까지 연장된다', 4], ['불광5구역, 재개발 사업시행변경인가 받았다', 0]]);
  assert.equal(items[1].facts, '은평구, 전체 2,387세대, 이주(2026년 6월 기준)');
  assert.equal(items[1].outlet, '아유뉴스');
  assert.equal(JSON.stringify(items).includes('요약문'), false);
  assert.equal(items[0].id, LINE.at(-1).id);
  assert.deepEqual(Object.keys(items[0].similar[0]), ['title', 'outlet', 'date', 'url']);
});

test('buildHomeNews: a whole title leads over a cut one, 8 at most, 3 stage changes at most', () => {
  const cut = [
    news('2026-12-29', 'cheong', "청량리6구역 조합, 서울시 '공정촉진 모범조합' 선..."),
    news('2026-12-29', 'cheong', "청량리6구역, 서울시 '공정촉진 모범조합' 선정"),
  ];
  assert.equal(buildHomeNews(ordered(cut), PROJECTS, '2026-12-29')[0].title, "청량리6구역, 서울시 '공정촉진 모범조합' 선정");
  const stages = Array.from({ length: 5 }, (_, i) => news('2026-12-29', 'dongseon', `단계 변경: 이주 → 착공 ${i}`, { kind: '단계' }));
  const topics = '도로 공원 학교 병원 도서관 상가 소음 보상 하천 철도'.split(' ').map((word) => news('2026-12-29', 'gyosan', `${word} 이야기`));
  const items = buildHomeNews(ordered([...stages, ...topics]), PROJECTS, '2026-12-29');
  assert.equal(items.length, 8);
  assert.equal(items.filter((item) => item.kind === '사업 진행').length, 3);
});

test('buildHomeNews: with nothing recent, the latest few with their own dates', () => {
  const old = Array.from({ length: 7 }, (_, i) => news(`2026-12-0${i + 1}`, 'gyosan', `${'가나다라마바사'[i]}소식 ${i}번째`));
  const items = buildHomeNews(ordered(old), PROJECTS, '2026-12-29');
  assert.deepEqual(items.map((item) => item.date), ['2026-12-07', '2026-12-06', '2026-12-05', '2026-12-04', '2026-12-03']);
  assert.deepEqual(buildHomeNews([], PROJECTS, '2026-12-29'), []);
});

test('buildHomeNews: a notice carries its own reception dates, not another block\'s', () => {
  const url = (no) => `https://www.applyhome.co.kr/x?houseManageNo=${no}`;
  const notice = (name, no, announceDate, start, end) => ({ name, url: url(no), announceDate, end, stages: [{ name: '접수', start, end }] });
  const town = { ...PROJECTS[1], notices: [
    notice('가상 AC3', 1, '2026-12-28', '2026-12-18', '2026-12-20'), notice('가상 A9', 2, '2026-12-28', '2027-01-12', '2027-01-14'), notice('가상 A7', 3, '2026-12-29', '2027-01-18', '2027-01-20'),
  ] };
  const entry = (n) => news(n.announceDate, town.id, `청약홈 공고: ${n.name}`, { kind: '공고', source: { title: '청약홈', url: n.url, date: n.announceDate } });
  const past = news('2026-12-28', town.id, 'A5 공공분양 본청약 공고 (500세대)', { kind: '일정' });
  const article = news('2026-12-28', town.id, '도서관 짓는다');
  const items = buildHomeNews(ordered([...town.notices.map(entry), past, article]), [town], '2026-12-29');
  const by = Object.fromEntries(items.map((item) => [item.title, item.receipt]));
  assert.deepEqual(by, {
    '청약홈 공고: 가상 AC3': null,
    '청약홈 공고: 가상 A9': { start: '2027-01-12', end: '2027-01-14' },
    '청약홈 공고: 가상 A7': { start: '2027-01-18', end: '2027-01-20' },
    'A5 공공분양 본청약 공고 (500세대)': null,
    '도서관 짓는다': { start: '2027-01-12', end: '2027-01-14' },
  });
});

test('newsKind and projectFacts', () => {
  assert.deepEqual(['뉴스', '공고', '단계', '접수'].map((kind) => newsKind({ kind, title: '' })), ['기사', '공고', '사업 진행', null]);
  assert.equal(newsKind({ kind: '일정', title: 'A2 공공분양 본청약 공고 (1,115세대)' }), '공고');
  assert.equal(newsKind({ kind: '일정', title: 'A20 통합공공임대 2026-하반기 공급 예정 보도' }), '기사');
  const plan = { label: '2027년 5월', outlet: '머니투데이', late: false };
  assert.equal(projectFacts({ ...PROJECTS[3], plan }, { today: '2026-12-29' }), '은평구, 전체 2,387세대, 이주, 2027년 5월 분양 계획(머니투데이 보도)');
  assert.match(projectFacts({ ...PROJECTS[3], plan: { ...plan, via: '서플' } }, { today: '2026-12-29' }), /분양 계획\(머니투데이 보도, 서플 게재\)$/);
  // 지구의 세대수는 계획한 수다
  assert.equal(projectFacts({ ...PROJECTS[1], kind: '공공주택지구' }, { today: '2026-12-29' }), '하남시, 계획 36,697세대, 블록별 분양');
  assert.equal(projectFacts({ ...PROJECTS[3], plan: { ...plan, late: true } }, { today: '2026-12-29' }), '은평구, 전체 2,387세대, 이주');
  const live = { ...PROJECTS[4], plan, notices: [{ end: '2027-01-07', stages: [{ name: '1순위 해당', start: '2027-01-05' }, { name: '특별공급', start: '2027-01-04' }] }] };
  // 접수 기간은 글에 굳히지 않고 날짜로 준다
  assert.equal(projectFacts(live, { today: '2026-12-29' }), '성북구, 착공');
  assert.deepEqual(receiptOf(live, '2026-12-29'), { start: '2027-01-04', end: '2027-01-07' });
  assert.deepEqual(receiptOf(live, '2027-01-07'), { start: '2027-01-04', end: '2027-01-07' });
  assert.equal(receiptOf(live, '2027-01-08'), null);
  assert.equal(receiptOf(null, '2026-12-29'), null);
  const [item] = buildHomeNews(withStories([news('2026-12-29', 'dongseon', '동선2 소식')], PROJECTS), [live], '2026-12-29');
  assert.deepEqual([item.receipt, item.facts.includes('접수')], [{ start: '2027-01-04', end: '2027-01-07' }, false]);
  assert.equal(projectFacts(null), null);
});
