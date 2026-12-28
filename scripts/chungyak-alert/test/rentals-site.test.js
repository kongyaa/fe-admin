// 임대 화면(site/app.js, #rent)의 순수 함수 검사. DOM 없이 import 되어야 한다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const app = await import('../site/app.js');
const read = (name) => readFileSync(new URL(`../site/${name}`, import.meta.url), 'utf8');

const TODAY = '2026-12-29';
const P = (label, start, end = start) => ({ label, start, end });
const raw = (over = {}) => ({
  id: 'sh-1', agency: 'SH', name: '미리내집 9차', title: '원문 제목', type: '장기전세2(미리내집)', tier: 'main', sizeOk: true,
  region: '서울', district: null, audience: ['신혼부부'], audienceText: null, households: 823, householdsText: null,
  noticeDate: '2026-12-21', periods: [P('인터넷', '2027-01-04', '2027-01-06')], winnerDate: null, summary: null, facts: [], conditions: null,
  complexes: [], url: 'https://www.i-sh.co.kr/x', sources: [], ...over,
});
const clean = (...list) => app.cleanRentals({ asOf: TODAY, notices: list }).notices;
const one = (over) => clean(raw(over))[0];
const names = (list) => list.map((n) => n.name);

test('#rent / #rent=<id>: parse, format, route, and old hashes keep their shape', () => {
  assert.equal(app.parseHash('#rent').rent, '');
  assert.equal(app.parseHash('#rent=').rent, '');
  assert.equal(app.parseHash('#rent=%E0').rent, ''); // 깨진 값이면 목록으로
  assert.equal(app.parseHash('#rent=sh-315160').rent, 'sh-315160');
  assert.equal(app.parseHash('#rent=a&rent=b').rent, 'b');
  assert.equal('rent' in app.parseHash('#rental'), false);
  assert.equal('rent' in app.parseHash('#p=x'), false);
  assert.equal(app.hashFor({ rent: '' }), '#rent');
  assert.equal(app.hashFor({ rent: 'sh-1' }), '#rent=sh-1');
  assert.equal(app.hashFor({ district: '중구', rent: '' }), '#gu=%EC%A4%91%EA%B5%AC&rent');
  for (const s of [{ rent: '' }, { rent: '가 나&b=1' }, { district: '중구', rent: 'x' }]) {
    const back = app.parseHash(app.hashFor(s));
    assert.equal(back.rent, s.rent);
    assert.equal(back.district, s.district ?? null);
  }
  assert.equal(app.isStateHash('#rent'), true);
  assert.equal(app.isStateHash('#rent=sh-1'), true);
  assert.equal(app.isStateHash('#rental'), false);
  assert.deepEqual(app.routeOf(app.parseHash('#rent')), { kind: 'rent', id: null });
  assert.deepEqual(app.routeOf(app.parseHash('#gu=%EC%A4%91%EA%B5%AC&rent=sh-1')), { kind: 'rent', id: 'sh-1' });
  assert.deepEqual(app.routeOf(app.parseHash('#p=seoul-1')), { kind: 'project', id: 'seoul-1' });
});

test('cleanRentals: missing or wrong shapes give null; bad rows are dropped one by one', () => {
  for (const bad of [undefined, null, 'x', 5, []]) assert.equal(app.cleanRentals(bad), null);
  assert.deepEqual(app.cleanRentals({}), { asOf: null, carried: [], sources: { sh: 'unknown', myhome: 'unknown' }, lhFailed: ['서울', '하남'], notices: [], hanam: [] });
  const r = app.cleanRentals({
    asOf: '2026-13-40', sources: 'x', hanamBlocks: [null, {}, { block: 'A20' }],
    notices: [null, 3, {}, { id: 'a' }, { id: 'a', name: '이름' }, { id: 'a', name: '같은 id' },
      { id: 'b', title: '제목만', url: 'javascript:alert(1)', audience: '신혼부부', periods: 'x', complexes: [null, {}, { name: '단지', units: [null, {}, { area: 'x' }] }], facts: [{ label: '보증금' }] }],
  });
  assert.equal(r.asOf, null);
  assert.deepEqual(names(r.notices), ['이름', '제목만']);
  assert.equal(r.notices[1].url, null);
  assert.deepEqual([r.notices[1].audience, r.notices[1].periods, r.notices[1].facts], [[], [], []]);
  assert.deepEqual(r.notices[1].complexes, [{ name: '단지', district: null, dong: null, households: null, units: [] }]);
  assert.equal(r.hanam.length, 1);
  // 자료가 없어도 화면 함수는 그대로 쓸 수 있다
  assert.deepEqual(app.rentGroups(undefined, TODAY), { open: [], soon: [], unknown: [], folded: [] });
  assert.equal(app.rentStampText(null), 'SH·LH 공고는 이번에 확인하지 못했습니다');
});

test('periods: invalid dates, reversed ranges and a missing end are dropped, start/end is the fallback', () => {
  assert.deepEqual(one({ periods: [P('a', '2027-02-30'), P('b', '2027-01-05', '2027-01-04'), P('c', '2027-01-08', 'x'), { start: '2027-01-07' }, P('d', '2027-01-03')] }).periods,
    [{ label: 'd', start: '2027-01-03', end: '2027-01-03' }]);
  // 마감을 모르는 기간을 하루짜리로 보여 주지 않는다
  assert.deepEqual(one({ periods: [{ label: '접수', start: '2027-01-07', end: null }], start: '2027-01-07', end: null }).periods, []);
  assert.deepEqual(one({ periods: [], start: '2027-01-04', end: '2027-01-06' }).periods, [{ label: null, start: '2027-01-04', end: '2027-01-06' }]);
  assert.equal(app.isRealYmd('2028-02-29'), true);
  assert.equal(app.isRealYmd('2027-02-29'), false);
  assert.equal(app.isRealYmd('2027-00-10'), false);
});

test('D-day and phase follow the KST date', () => {
  const n = one();
  assert.equal(app.rentDday(n, app.kstYmd(new Date('2026-12-29T14:59:00Z'))), 'D-6');
  assert.equal(app.rentDday(n, app.kstYmd(new Date('2026-12-29T15:00:00Z'))), 'D-5');
  assert.equal(app.rentDday(n, '2027-01-03'), 'D-1');
  assert.equal(app.rentDday(n, '2027-01-04'), '마감 D-2');
  assert.equal(app.rentDday(n, '2027-01-06'), '오늘 마감, 시각은 공고문 확인');
  assert.equal(app.rentPhase(n, '2027-01-07').state, 'closed');
  assert.equal(app.rentDday(one({ periods: [] }), TODAY), '공고문 확인');
  // 순위별 접수: 1순위와 2순위 사이의 날은 다음 순위를 기다린다
  const ranks = one({ periods: [P('1순위', '2027-01-14', '2027-01-15'), P('2순위', '2027-01-18'), P('3·4순위', '2027-01-19')] });
  assert.deepEqual([app.rentWhen(ranks, TODAY), app.rentDday(ranks, TODAY)], ['1순위 1/14~1/15', 'D-16']);
  assert.deepEqual([app.rentPhase(ranks, '2027-01-16').state, app.rentWhen(ranks, '2027-01-16'), app.rentDday(ranks, '2027-01-16')], ['soon', '2순위 1/18', 'D-2']);
  assert.deepEqual([app.rentWhen(ranks, '2027-01-19'), app.rentDday(ranks, '2027-01-19')], ['3·4순위 1/19', '오늘 마감, 시각은 공고문 확인']);
  // 겹치는 기간(인터넷·방문)은 늦은 마감으로
  assert.equal(app.rentDday(one({ periods: [P('방문', '2027-01-11', '2027-01-12'), P('인터넷', '2027-01-11', '2027-01-13')] }), '2027-01-12'), '마감 D-1');
});

test('times: the last day names the closing hour only when it is known and the same for every way to apply', () => {
  const T = (p, startTime, endTime) => ({ ...p, startTime, endTime });
  const last = (...periods) => app.rentDday(one({ periods }), '2027-01-06');
  assert.equal(last(T(P('인터넷', '2027-01-04', '2027-01-06'), '10:00', '17:00')), '오늘 17시 마감');
  assert.equal(last(T(P('인터넷', '2027-01-04', '2027-01-06'), null, '17:30')), '오늘 17시 30분 마감');
  assert.equal(last(T(P('인터넷', '2027-01-04', '2027-01-06'), '10:00', '25:00')), '오늘 마감, 시각은 공고문 확인');
  assert.equal(last(T(P('인터넷', '2027-01-04', '2027-01-06'), '10:00', '17:00'), T(P('방문', '2027-01-05', '2027-01-06'), '10:00', '17:00')), '오늘 17시 마감');
  assert.equal(last(T(P('인터넷', '2027-01-04', '2027-01-06'), '10:00', '17:00'), T(P('방문', '2027-01-05', '2027-01-06'), '10:00', '16:00')), '오늘 마감, 시각은 공고문 확인');
  assert.equal(last(T(P('인터넷', '2027-01-04', '2027-01-06'), '10:00', '17:00'), P('방문', '2027-01-05', '2027-01-06')), '오늘 마감, 시각은 공고문 확인');
  const text = (p, startTime, endTime) => app.rentPeriodText(one({ periods: [T(p, startTime, endTime)] }).periods[0]);
  assert.equal(text(P(null, '2027-01-04', '2027-01-06'), '10:00', '17:00'), '1/4(월) 10시~1/6(수) 17시');
  assert.equal(text(P(null, '2027-01-04', '2027-01-06')), '1/4(월)~1/6(수)');
  assert.equal(text(P(null, '2027-01-18'), '10:00', '17:00'), '1/18(월) 10시~17시');
  assert.equal(text(P(null, '2027-01-18'), '10:00'), '1/18(월) 10시부터');
  assert.equal(text(P(null, '2027-01-18'), undefined, '17:00'), '1/18(월) 17시까지');
});

test('carried and corrected notices say so; old JSON without the fields does not', () => {
  assert.deepEqual(app.rentWarnings(one()), []);
  assert.deepEqual(app.rentWarnings(one({ carried: true, lastSeen: '2026-12-28' })), ['최근 SH 목록에서는 확인되지 않음(마지막 확인 12/28), 원문 확인']);
  assert.deepEqual(app.rentWarnings(one({ carried: true, lastSeen: 'x' })), ['최근 SH 목록에서는 확인되지 않음, 원문 확인']);
  assert.deepEqual(app.rentWarnings(one({ agency: 'LH', carried: true, lastSeen: '2026-12-28' })), ['LH 목록을 이번에 확인하지 못함(마지막 확인 12/28), 원문 확인']);
  assert.deepEqual(app.rentWarnings(one({ carried: 'yes', correction: 'x' })), []);
  // 접수와 상관없는 추가 안내는 경고가 아니라 주소로만 보인다
  const updates = [{ title: '제61차 장기전세주택 당첨자 발표일 변경 안내', url: 'https://e.com/u', date: '2026-12-28' }, { title: '주소 없음' }, { url: 'https://e.com/v' }, { title: 'x', url: 'javascript:alert(1)' }, null];
  assert.deepEqual([one({ updates }).updates.map((u) => u.url), app.rentWarnings(one({ updates })), one().updates, one({ updates: 'x' }).updates], [['https://e.com/u'], [], [], []]);
  assert.equal(app.rentUpdateLabel(updates[0]), '제61차 장기전세주택 당첨자 발표일 변경 안내 12-28');
  assert.equal(app.rentUpdateLabel({ title: '제61차 장기전세주택 입주자 모집공고(2026.12.21. 공고) 중 고덕강일 공급 취소 안내', date: null }), '고덕강일 공급 취소 안내');
  const correction = { title: '접수기간 변경 안내', url: 'https://e.com', date: '2026-12-24' };
  assert.deepEqual(app.rentWarnings(one({ periods: [], correction })), ['정정·변경 공고(12/24)가 올라왔습니다. 바뀐 접수일은 원문을 확인하세요.']);
  assert.deepEqual(app.rentWarnings(one({ correction: { title: 't' } })), ['정정·변경 공고의 접수일입니다. 원문을 확인하세요.']);
});

test('rentGroups: open, soon, unknown and folded, each in order; closed notices are gone', () => {
  const list = clean(
    raw({ id: '1', name: '늦은 곧', periods: [P(null, '2027-01-14')] }),
    raw({ id: '2', name: '빠른 곧', periods: [P(null, '2027-01-04')] }),
    raw({ id: '3', name: '접수 중', periods: [P(null, '2026-12-28', '2026-12-30')] }),
    raw({ id: '4', name: '끝남', periods: [P(null, '2026-12-20', '2026-12-28')] }),
    raw({ id: '5', name: '모름 옛', periods: [], noticeDate: '2026-12-01' }),
    raw({ id: '6', name: '모름 새', periods: [], noticeDate: '2026-12-20' }),
    raw({ id: '7', name: '청년 매입임대 2차', tier: 'folded', type: '매입임대', audience: ['청년'], sizeOk: null }),
    raw({ id: '8', name: '일반주택형 미리내집', tier: 'folded', type: '매입임대', sizeOk: null }),
  );
  const g = app.rentGroups(list, TODAY);
  assert.deepEqual(names(g.open), ['접수 중']);
  assert.deepEqual(names(g.soon), ['빠른 곧', '늦은 곧']);
  assert.deepEqual(names(g.unknown), ['모름 새', '모름 옛']);
  assert.equal(g.folded.length, 2);
  assert.equal(app.rentFoldKinds(g.folded), '매입임대, 청년 전용');
  assert.equal(app.rentFoldKinds(clean(raw({ tier: 'folded', type: '국민임대', sizeOk: false }))), '49㎡ 미만');
});

test('filters: 지역, 대상 (general notices also show for newlyweds, unknown audience is never hidden)', () => {
  const list = clean(
    raw({ id: '1', name: '신혼', audience: ['신혼부부'] }),
    raw({ id: '2', name: '일반', audience: ['일반'] }),
    raw({ id: '3', name: '모름', audience: [] }),
    raw({ id: '4', name: '하남', audience: ['청년'], region: '하남' }),
  );
  const pick = (f) => names(app.rentGroups(list, TODAY, f).soon).sort();
  assert.deepEqual(pick({}), ['모름', '신혼', '일반', '하남']);
  assert.deepEqual(pick({ area: '하남' }), ['하남']);
  assert.deepEqual(pick({ area: '서울', who: '신혼부부' }), ['모름', '신혼', '일반']);
  assert.deepEqual(pick({ who: '일반' }), ['모름', '일반']);
  assert.deepEqual(pick({ area: '하남', who: '신혼부부' }), []);
  assert.equal(app.rentArea({ region: '경기', district: '하남시' }), '하남');
});

test('rentPick: first by default, folded by link, first when hidden by a filter, missing when unknown or closed', () => {
  const list = clean(raw({ id: 'a', name: 'A' }), raw({ id: 'b', name: 'B', audience: ['일반'] }), raw({ id: 'f', name: 'F', tier: 'folded' }), raw({ id: 'z', periods: [P(null, '2026-12-01')] }));
  const at = (id, filter) => app.rentPick(app.rentGroups(list, TODAY, filter), list, id, TODAY);
  assert.equal(at(null).notice.id, 'a');
  assert.equal(at('b').notice.id, 'b');
  assert.equal(at('f').notice.id, 'f');
  assert.deepEqual([at('a', { who: '일반' }).notice.id, at('a', { who: '일반' }).missing], ['b', false]);
  for (const id of ['nope', 'z']) assert.deepEqual(at(id), { notice: null, missing: true });
  assert.deepEqual(app.rentPick(app.rentGroups([], TODAY), [], null, TODAY), { notice: null, missing: false });
});

test('calendar months: only months with a period that is not over, nearest first', () => {
  const list = clean(
    raw({ id: '1', periods: [P(null, '2026-11-20', '2027-01-06')] }),
    raw({ id: '2', periods: [P(null, '2027-01-28', '2027-02-03'), P(null, '2026-12-01')] }),
    raw({ id: '3', periods: [P(null, '2027-04-01')] }),
    raw({ id: '4', periods: [] }),
  );
  assert.deepEqual(app.rentMonths(list, TODAY), ['2026-12', '2027-01', '2027-02', '2027-04']);
  assert.deepEqual(app.rentMonths(list, '2027-02-04'), ['2027-04']);
  assert.deepEqual(app.rentMonths([], TODAY), []);
  assert.equal(app.rentMonths(clean(raw({ periods: [P(null, '2027-01-01', '2099-01-01')] })), TODAY).length, 12);
  assert.deepEqual(['2027-01', '2027-02', '2028-02', '2027-04', '2026-12'].map((m) => app.rentDays(m, TODAY).length), [31, 28, 29, 30, 31]);
  const days = app.rentDays('2026-12', TODAY);
  assert.deepEqual(days[28], { n: 29, weekend: false, isToday: true });
  assert.equal(days[25].weekend, true); // 12-26 토요일
});

test('calendar bars: clip across month ends, merge overlaps, keep 순위 periods apart', () => {
  const over = one({ periods: [P(null, '2027-01-28', '2027-02-03')] });
  assert.deepEqual(app.rentBar(over, '2027-01'), { from: 28, to: 31, segs: [{ from: 28, to: 31 }], cutStart: false, cutEnd: true, label: 'before' });
  assert.deepEqual(app.rentBar(over, '2027-02'), { from: 1, to: 3, segs: [{ from: 1, to: 3 }], cutStart: true, cutEnd: false, label: 'after' });
  assert.equal(app.rentBar(over, '2027-03'), null);
  const whole = app.rentBar(one({ periods: [P(null, '2027-01-28', '2027-03-03')] }), '2027-02');
  assert.deepEqual([whole.from, whole.to, whole.cutStart, whole.cutEnd, whole.label], [1, 28, true, true, 'below']);
  assert.equal(app.rentBar(one({ periods: [P(null, '2027-01-31')] }), '2027-01').to, 31); // 말일은 잘리지 않는다
  assert.equal(app.rentBar(one({ periods: [P(null, '2027-01-31')] }), '2027-01').cutEnd, false);
  const ranks = one({ periods: [P('1순위', '2027-01-14', '2027-01-15'), P('2순위', '2027-01-18'), P('3·4순위', '2027-01-19')] });
  assert.deepEqual(app.rentBar(ranks, '2027-01').segs, [{ from: 14, to: 15 }, { from: 18, to: 18 }, { from: 19, to: 19 }]);
  assert.equal(app.rentCalText(ranks), '1/14~1/19 순위별');
  const both = one({ periods: [P('인터넷', '2027-01-11', '2027-01-13'), P('방문', '2027-01-12', '2027-01-13')] });
  assert.deepEqual(app.rentBar(both, '2027-01').segs, [{ from: 11, to: 13 }]);
  assert.equal(app.rentCalText(both), '1/11~1/13');
});

test('facts: one period is 접수, several carry their label, 당첨자 발표 is not doubled', () => {
  assert.deepEqual(app.rentFacts(one({ winnerDate: '2027-05-31', facts: [{ label: '보증금', value: '시세의 80% 이하' }] })), [
    { label: '접수', value: '1/4(월)~1/6(수)' }, { label: '보증금', value: '시세의 80% 이하' }, { label: '당첨자 발표', value: '2027-05-31' },
  ]);
  assert.deepEqual(app.rentFacts(one({ periods: [P('1순위', '2027-01-14', '2027-01-15'), P('2순위', '2027-01-18')] })), [
    { label: '1순위 접수', value: '1/14(목)~1/15(금)' }, { label: '2순위 접수', value: '1/18(월)' },
  ]);
  assert.deepEqual(app.rentFacts(one({ periods: [] })), [{ label: '접수', value: '공고문 확인' }]);
  assert.equal(app.rentFacts(one({ winnerDate: '2027-05-31', facts: [{ label: '당첨자 발표', value: '5월 말' }] })).length, 2);
  assert.equal(app.rentHouseholds(one({ households: 1609, householdsText: '1,609세대' })), '1,609세대');
  assert.equal(app.rentHouseholds(one({ households: 486, householdsText: '재공급 486호(예비 포함)' })), '486호');
  assert.equal(app.rentHouseholds(one({ households: null })), null);
});

test('unit lines: money, monthly rent, unknown areas, LH rows without an area', () => {
  const units = (...u) => one({ complexes: [{ name: '단지', units: u }] }).complexes[0].units;
  assert.deepEqual(['0', '9000', '48360', '60000', '6.5', '1234'].map((v) => app.rentMoney(Number(v))), ['없음', '9,000만', '4억 8,360만', '6억', '6.5만', '1,234만']);
  const mixed = units({ area: 73, deposit: null }, { area: 59, deposit: 64662 }, { area: 44, deposit: null });
  assert.deepEqual(app.rentUnitLines(mixed).map((l) => l.text), ['59㎡ 6억 4,662만', '44·73㎡ 공고문 확인']);
  assert.deepEqual(app.rentUnitLines(units({ area: 44 }, { area: 59 }), false), [{ text: '44·59㎡', muted: false, diff: null }]);
  assert.deepEqual(app.rentUnitLines(units({ area: null, deposit: 2345, rent: 6.5 }, { area: null, deposit: 2345, rent: 6.5 }, { area: null, deposit: 3000, rent: null }, { area: null })).map((l) => l.text),
    ['보증금 2,345만, 월세 6.5만', '보증금 3,000만']);
  assert.deepEqual(app.rentUnitLines([]).map((l) => l.text), ['공고문 확인']);
  const place = (c) => app.rentPlace(one({ complexes: [{ name: '단지', ...c }] }).complexes[0]);
  assert.equal(place({ district: '서초구', dong: '방배동', units: [{ area: 44, deposit: 1 }] }), '서초구 방배동 · 49㎡보다 작음');
  assert.equal(place({ district: '강서구', dong: null, units: [{ area: 44 }, { area: 59 }] }), '강서구');
  assert.equal(place({ units: [{ area: null, deposit: 1 }] }), '');
});

test('주변 전세 comparison: computed from the two amounts, no blank parts, reason when there is none', () => {
  const j = { median: 61000, diffRate: 0.9, scope: 'dong', scopeLabel: '마곡동', samples: 12, complexes: ['가', '나'], period: '2026-06~2026-11' };
  // 비율은 기관이 보증금 상한을 발표한 공고에만 싣는다
  const depositCap = { share: 0.8, by: '서울시', source: { title: '서울시', url: 'https://e.com/cap', date: '2026-12-21' } };
  const full = (...units) => app.rentCompare(one({ depositCap, complexes: [{ name: '마곡 16단지', units }] }));
  const cmp = (...units) => (({ lines, reason }) => ({ lines, official: null, reason }))(full(...units));
  const bare = (...units) => app.rentCompare(one({ complexes: [{ name: '마곡 16단지', units }] }));
  assert.deepEqual(cmp({ area: 59, deposit: 48360, rent: null, jeonse: j }), {
    lines: [{
      head: '마곡 16단지 59㎡ 4억 8,360만', text: '공고 보증금이 주변 전세 중간값 6억 1,000만보다 21% 낮음',
      basis: '마곡동, 거래 12건, 2026-06~2026-11, 비교 단지 가·나',
    }],
    official: null,
    reason: null,
  });
  const text = (deposit, extra = {}) => cmp({ area: 59, deposit, rent: null, jeonse: { median: 60000, ...extra } }).lines[0];
  assert.equal(text(66000).text, '공고 보증금이 주변 전세 중간값 6억보다 10% 높음');
  assert.equal(text(59900).text, '공고 보증금이 주변 전세 중간값 6억과 비슷함');
  assert.equal(text(59900).basis, '');
  // 지난번 계산을 보여 줄 때만 계산한 날을 밝힌다
  assert.equal(text(48000, { scopeLabel: '마곡동', asOf: '2026-12-20', carried: true }).basis, '마곡동, 2026-12-20에 계산한 값(이번에는 실거래를 조회하지 못함)');
  assert.equal(text(48000, { scopeLabel: '마곡동', asOf: '2026-12-20' }).basis, '마곡동');
  assert.equal(text(48000, { scopeLabel: '마곡동', asOf: 'x', carried: true }).basis, '마곡동');
  // 준공연도 제한은 자료에 있을 때만 적는다
  assert.equal(text(48000, { scopeLabel: '마곡동', maxAge: 15 }).basis, '마곡동 준공 15년 이내');
  const caveat = (jeonse) => app.rentCaveat(one({ depositCap, complexes: [{ name: 'x', units: [{ area: 59, deposit: 48360, jeonse }] }] }));
  assert.equal(caveat({ ...j, maxAge: 15 }), '전월세 신고 자료의 전세 계약 중 준공 15년 이내 단지만 골라 계산했습니다. 층과 정확한 준공연도는 맞추지 않았고 공공임대 전세 계약이 섞일 수 있습니다.');
  assert.equal(caveat(j), '전월세 신고 자료의 전세 계약으로 계산했습니다. 층·준공연도는 맞추지 않았고 공공임대 전세 계약이 섞일 수 있습니다.');
  // 일부 주택형만 비교했으면 못 한 것을 밝히고, 보증금을 모르는 전세 공고는 그 이유를 적는다
  assert.deepEqual(full({ area: 59, deposit: 48360, jeonse: j }, { area: 51, deposit: 42666, jeonse: null, jeonseReason: '거래 부족' }).unchecked,
    [{ names: '마곡 16단지 51㎡', text: '비교할 거래가 부족해 확인하지 못했습니다' }]);
  assert.equal(cmp({ area: 59, deposit: null }).reason, '단지별 보증금을 확인하지 못해 비교하지 않았습니다');
  assert.equal(app.rentCompare(one({ type: '행복주택', complexes: [{ name: 'x', units: [{ area: 59, deposit: null }] }] })).reason, null);
  for (const l of [text(66000), text(59900)]) assert.ok(!/\(\)|\[|null|undefined|NaN/.test(l.text + l.basis));
  assert.deepEqual(bare({ area: 59, deposit: 48360, jeonse: null, jeonseReason: '거래 부족' }, { area: 84, deposit: 1, jeonse: null, jeonseReason: '거래 부족' }), { lines: [], official: null, unchecked: [], reason: '거래 부족' });
  assert.deepEqual(cmp({ area: 59, deposit: 48360, jeonse: null }), { lines: [], official: null, reason: null });
  assert.deepEqual(cmp({ area: 59, deposit: 48360, rent: 20, jeonse: j }).lines, []); // 월세가 있으면 전세와 견주지 않는다
  assert.deepEqual(cmp({ area: 59, deposit: 48360, jeonse: { median: 0 } }).lines, []);
  const unit = one({ depositCap, complexes: [{ name: 'x', units: [{ area: 59, deposit: 48360, jeonse: j }] }] }).complexes[0].units;
  assert.equal(app.rentUnitLines(unit)[0].diff, '주변 전세보다 21% 낮음');
  // 상한 발표가 없는 공고(예전 자료 포함)는 비율도 비교 금액도 싣지 않는다
  const old = one({ complexes: [{ name: '마곡 16단지', units: [{ area: 59, deposit: 48360, jeonse: j }] }] });
  assert.deepEqual(app.rentCompare(old).lines, []);
  assert.equal(app.rentUnitLines(old.complexes[0].units)[0].diff, null);
  assert.equal(app.capNote(old.depositCap), null);
  assert.equal(app.capNote(one({ depositCap }).depositCap), '서울시가 확인한 것은 주변 전세보다 20% 이상 낮다는 것까지이고, 정확한 비율은 이 사이트가 계산한 값입니다.');
  assert.ok(read('page-rent.js').includes('capNote(n.depositCap)') && read('page-home.js').includes('capNote('));
});

test('official deposit share: shown with its source when a unit has no comparison of ours, never next to a contradicting one', () => {
  const source = { title: '서울시 내 손안에 서울', url: 'https://mediahub.seoul.go.kr/archives/2020433', date: '2026-12-21' };
  const jeonse = { median: 78000, scopeLabel: '마곡동', samples: 12 };
  const rejected = { area: 59, deposit: 48360, jeonse: null, jeonseReason: '공식 발표와 맞지 않음', jeonseHeld: { median: 49374, samples: 12, check: 'contradict' } };
  const cmp = (units, depositCap = { share: 0.8, by: '서울시', source }) => app.rentCompare(one({ depositCap, complexes: [{ name: '마곡', units }] }));
  const mixed = cmp([{ area: 84, deposit: 61932, jeonse }, rejected]);
  assert.deepEqual([mixed.lines.map((l) => l.head), mixed.official.text, mixed.official.source.url, mixed.unchecked, mixed.reason],
    [['마곡 84㎡ 6억 1,932만'], '서울시 발표: 주변 전세의 80% 이하', source.url, [{ names: '마곡 59㎡', text: '이 사이트 계산으로는 확인하지 못했습니다' }], null]);
  // 까닭이 다르면 나눠 적고, 조회 실패를 거래 부족이라고 하지 않는다. 보증금을 모르거나 월세가 있으면 견주지 않는다
  assert.deepEqual(cmp([rejected, { ...rejected, area: 51 }, { area: 73, deposit: 7, jeonseReason: '전월세 실거래를 조회하지 못해 비교하지 않았습니다' }, { area: 74, deposit: 7 }, { area: 75 }, { area: 76, deposit: 7, rent: 3 }]).unchecked, [
    { names: '마곡 51·59㎡', text: '이 사이트 계산으로는 확인하지 못했습니다' }, { names: '마곡 73㎡', text: '실거래를 조회하지 못해 확인하지 못했습니다' },
    { names: '마곡 74㎡', text: '비교할 거래가 부족해 확인하지 못했습니다' },
  ]);
  assert.ok(!JSON.stringify(mixed).includes('49'));
  assert.equal(app.rentUnitLines(one({ complexes: [{ name: 'x', units: [rejected] }] }).complexes[0].units)[0].diff, null);
  // 공식 발표가 없어 확인하지 못한 비교: 비율과 금액 없이 한 줄만
  const plain = one({ complexes: [{ name: '마곡', units: [{ ...rejected, jeonseReason: '아직 비교하지 않습니다', jeonseHeld: { median: 60000, samples: 12, check: 'unconfirmed' } }] }] });
  assert.deepEqual(app.rentCompare(plain), { lines: [], official: null, unchecked: [], reason: '아직 비교하지 않습니다' });
  assert.ok(!JSON.stringify(plain).includes('60000'));
  // 모두 맞으면 우리 비교만, 하나도 없으면 발표만
  assert.equal(cmp([{ area: 84, deposit: 61932, jeonse }]).official, null);
  assert.equal(cmp([{ area: 84, deposit: 61932 }]).official.text, '서울시 발표: 주변 전세의 80% 이하');
  for (const bad of [null, 'x', { share: 0.8, by: '서울시' }, { share: 80, by: '서울시', source }, { share: 0.8, source }, { share: 0.8, by: '서울시', source: { title: 'x', url: 'javascript:alert(1)' } }]) assert.equal(cmp([rejected], bad).official, null);
});

test('source labels: the outlet name and date, the host when only a long title is given', () => {
  assert.equal(app.rentSourceLabel({ title: '이투데이', url: 'https://www.etoday.co.kr/x', date: '2026-12-21' }), '이투데이 12-21');
  assert.equal(app.rentSourceLabel({ title: '신아일보', url: 'https://www.shinailbo.co.kr/x', date: null }), '신아일보');
  assert.equal(app.rentSourceLabel({ title: '아주 길어서 줄에 다 넣을 수 없는 기사 제목', url: 'https://www.etoday.co.kr/x', date: null }), 'etoday.co.kr');
});

test('stamp and 하남 text never claim more than what was checked', () => {
  const stamp = (sources) => app.rentStampText(app.cleanRentals({ asOf: TODAY, sources }));
  const ok = { skipped: null };
  assert.equal(stamp({ sh: ok, myhome: ok }), 'SH·LH 공고 12-29 기준');
  assert.equal(stamp({ sh: ok, myhome: { skipped: 'no_key' } }), 'SH 공고 12-29 기준, LH 공고는 이번에 확인하지 못했습니다');
  assert.equal(stamp({ sh: { skipped: 'sh_timeout', carried: 3 }, myhome: ok }), 'LH 공고 12-29 기준, SH 공고는 이번에 확인하지 못했습니다(지난 수집분을 보여 줍니다)');
  assert.equal(stamp({ sh: ok, myhome: { skipped: 'myhome_network', carried: 2 } }), 'SH 공고 12-29 기준, LH 공고는 이번에 확인하지 못했습니다(지난 수집분을 보여 줍니다)');
  // SH 가 확인됐으면 밀려난 SH 공고가 있어도 LH 의 지난 자료라고 하지 않는다
  assert.equal(stamp({ sh: { skipped: null, carried: 1 }, myhome: { skipped: 'no_key', carried: 0 } }), 'SH 공고 12-29 기준, LH 공고는 이번에 확인하지 못했습니다');
  // LH 는 지역마다 따로 확인한다
  assert.equal(stamp({ sh: ok, myhome: { skipped: 'myhome_timeout', failed: ['서울'] } }), 'SH 공고 12-29 기준, LH 서울 공고는 이번에 확인하지 못했습니다');
  const failed = (myhome) => app.cleanRentals({ sources: { myhome } }).lhFailed;
  assert.deepEqual([failed(ok), failed({ skipped: 'x', failed: ['서울'] }), failed({ skipped: 'x' }), failed({ skipped: 'x', failed: 3 })], [[], ['서울'], ['서울', '하남'], ['서울', '하남']]);
  const t = (o) => app.rentHanamText({ total: 0, shown: 0, checked: true, towns: ['하남교산'], ...o });
  assert.equal(t(), 'LH 공고 기준으로 지금 접수하는 하남 공고는 찾지 못했습니다. 하남교산에 임대로 계획된 블록입니다.');
  assert.match(t({ checked: false }), /확인하지 못해 .* 알 수 없습니다/);
  assert.equal(t({ total: 2, shown: 1, towns: [] }), '하남 공고 1건은 위 목록에 있습니다.');
  assert.equal(t({ total: 2, shown: 1, towns: [], checked: false }), '하남 공고 1건은 위 목록에 있습니다. LH 공고를 이번에 확인하지 못해 빠진 공고가 있을 수 있습니다.');
  assert.match(t({ total: 2 }), /^고른 대상에 맞는 하남 공고가 없습니다\(전체 2건\)/);
});

test('하남 blocks: planned first, then newest and largest; approval vs report date; passed plans', () => {
  const src = (date) => [{ title: 't', url: 'https://e.com', date }];
  const plan = { expected: '2026-하반기', from: '2026-07', to: '2026-12' };
  const blocks = [
    { town: '하남교산', block: 'A1', type: '통합공공임대', households: 723, status: '사업승인', statusDate: '2025-11-24', sources: src('2025-11-24') },
    { town: '하남교산', block: 'A16', type: null, households: 1146, status: '사업승인', statusDate: '2025-11-24', sources: src('2025-11-24') },
    { town: '하남교산', block: 'A3', type: '통합공공임대(GH)', households: 1100, status: '사업승인', statusDate: '2026-04-23', sources: src('2026-04-27') },
    { town: '하남교산', block: 'A20', type: '통합공공임대', households: 249, status: '다음 예정(보도)', statusDate: '2025-12-13', plan, sources: src('2025-12-13') },
  ];
  const rows = app.rentHanamRows(blocks, TODAY);
  assert.deepEqual(rows.map((r) => [r.block, r.progress, r.plan]), [
    ['A20', '2026년 하반기 예정(보도)', true], ['A3', '사업승인 2026-04', false], ['A16', '사업승인(2025-11 보도)', false], ['A1', '사업승인(2025-11 보도)', false],
  ]);
  assert.equal(rows[2].type, app.UNKNOWN_BLOCK_TYPE);
  assert.equal(app.rentHanamRows(blocks, '2027-01-02')[0].progress, '2026년 하반기 예정 지남(보도)');
  assert.equal(app.rentHanamRows([...blocks, { town: '하남감일', block: 'B1' }], TODAY).at(-1).block, '하남감일 B1');
  assert.equal(app.rentHanamRows([{ block: 'C1', status: '접수 중', statusDate: '2027-01-05' }], TODAY)[0].progress, '접수 중, 마감 2027-01-05');
});

test('index.html: 임대 is in the header nav, and the CSP is unchanged', () => {
  const html = read('index.html');
  assert.equal((html.match(/<a href="#rent" data-nav>임대<\/a>/g) ?? []).length, 1);
  assert.ok(html.includes("default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; script-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'"));
  assert.equal(/ style="/.test(html), false);
});

test('sample-projects.json: rentals are clearly 예시 and cover main, unknown, folded and 하남 blocks', () => {
  const r = app.cleanRentals(JSON.parse(read('sample-projects.json')).rentals);
  assert.ok(r.notices.length >= 4 && r.notices.every((n) => n.name.startsWith('예시')));
  const g = app.rentGroups(r.notices, '2026-11-10');
  assert.ok(g.soon.length && g.unknown.length && g.folded.length && r.hanam.length);
  assert.equal(app.rentCompare(g.soon[0]).lines.length, 1);
});
