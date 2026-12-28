// 분양 예정 지도: 청약 일정(분양 접수, 당첨자 발표, 임대 접수)을 한 달력에 놓는 순수 함수(화면 코드 없음).
// 날짜는 모두 한국 날짜 'YYYY-MM-DD' 문자열이다.

import {
  WINNER_LABEL, addDays, entriesOf, isRentalNotice, isTownView, isYmd, linkFor, nameHasBlock, noticeBlock, receptionStages, stageShort,
  safeHttpUrl, textOrNull, weekdayOf,
} from './core.js';
import { daysBetween, isRealYmd, md } from './rent-core.js';

/** 홈 달력의 주 수 */
export const CAL_WEEKS = 5;
/** 한 주에 보일 막대 줄 수. 넘치면 '외 n건' */
export const CAL_LANES = 5;

export const WHO_CHOICES = Object.freeze([['전체', '누구나'], ['신혼부부', '신혼부부'], ['청년', '청년'], ['일반', '일반']]);
export const KIND_CHOICES = Object.freeze([['전체', '분양+임대'], ['분양', '분양'], ['임대', '임대']]);
export const EVENT_LABEL = Object.freeze({ sale: '분양 접수', win: '당첨자 발표', rent: '임대 접수' });
/** 분양은 일반공급이 모두에게 열려 있어 모집 대상을 가리지 않는다 */
export const SALE_AUDIENCE = Object.freeze(['신혼부부', '청년', '일반']);

// --- 고른 조건(모집 대상, 종류) -----------------------------------------------------

export const COND_KEY = 'bunyang-map-cond';
export const DEFAULT_COND = Object.freeze({ who: '전체', kind: '전체' });

/** 조건 값을 정해진 것만 남긴다. 모르는 값은 '전체' */
export function cleanCond(value) {
  const has = (list, v) => list.some(([k]) => k === v);
  return { who: has(WHO_CHOICES, value?.who) ? value.who : '전체', kind: has(KIND_CHOICES, value?.kind) ? value.kind : '전체' };
}

/** 이 브라우저에 저장한 조건. 없거나 깨졌거나 저장소가 막혀 있으면 기본값 */
export function readCond(storage) {
  try {
    return cleanCond(JSON.parse(storage?.getItem(COND_KEY) ?? 'null'));
  } catch {
    return { ...DEFAULT_COND };
  }
}

export function writeCond(storage, cond) {
  try {
    if (!storage) return false;
    storage.setItem(COND_KEY, JSON.stringify(cleanCond(cond)));
    return true;
  } catch {
    return false;
  }
}

/**
 * 조건에 맞는지. item = { saleKind: '분양' | '임대', who: [대상] }.
 * 일반(무주택세대구성원) 공고에는 신혼부부도 신청하고, 대상을 모르는 공고는 빼지 않는다(임대 화면 rentMatches 와 같은 규칙).
 */
export function condMatches(item, cond = DEFAULT_COND) {
  const { who, kind } = cleanCond(cond);
  if (kind !== '전체' && item?.saleKind !== kind) return false;
  const list = Array.isArray(item?.who) ? item.who : [];
  if (who === '전체' || !list.length) return true;
  return list.includes(who) || (who === '신혼부부' && list.includes('일반'));
}

// --- 공휴일 ---------------------------------------------------------------------

// 해마다 같은 공휴일 [월-일, 이름, 대체공휴일이 붙는 요일]. 노동절과 제헌절은 2026년부터 관공서 공휴일이다(우주항공청 월력요항).
const FIXED_HOLIDAYS = [
  ['01-01', '신정', []], ['03-01', '삼일절', [0, 6]], ['05-01', '노동절', [0, 6]], ['05-05', '어린이날', [0, 6]], ['06-06', '현충일', []],
  ['07-17', '제헌절', [0, 6]], ['08-15', '광복절', [0, 6]], ['10-03', '개천절', [0, 6]], ['10-09', '한글날', [0, 6]], ['12-25', '성탄절', [0, 6]],
];

/** 음력 날짜(한국 음력)의 양력. 브라우저가 한국 음력을 모르면 빈 목록 */
function lunarDays(year, wanted) {
  try {
    const fmt = new Intl.DateTimeFormat('en-u-ca-dangi', { month: 'numeric', day: 'numeric', timeZone: 'UTC' });
    if (fmt.resolvedOptions().calendar !== 'dangi') return new Map();
    const out = new Map();
    for (let date = `${year}-01-15`; date <= `${year}-10-20`; date = addDays(date, 1)) {
      const parts = fmt.formatToParts(new Date(`${date}T00:00:00Z`));
      const key = ['month', 'day'].map((t) => parts.find((p) => p.type === t)?.value).join('/');
      if (wanted.includes(key) && !out.has(key)) out.set(key, date);
    }
    return out;
  } catch {
    return new Map();
  }
}

/**
 * 그해의 공휴일 Map(날짜 → 이름). 대체공휴일까지. 선거일과 임시공휴일은 들어 있지 않다.
 * 음력 계산을 못 하는 환경에서는 설날, 추석, 부처님오신날만 빠진다.
 */
export function koreanHolidays(year) {
  const y = Number(year);
  const lunar = lunarDays(y, ['1/1', '4/8', '8/15']);
  const groups = FIXED_HOLIDAYS.filter(([d]) => y >= 2026 || !['05-01', '07-17'].includes(d))
    .map(([d, name, sub]) => ({ name, days: [`${y}-${d}`], sub }));
  if (lunar.has('1/1')) groups.push({ name: '설날', days: [-1, 0, 1].map((n) => addDays(lunar.get('1/1'), n)), sub: [0] });
  if (lunar.has('4/8')) groups.push({ name: '부처님오신날', days: [lunar.get('4/8')], sub: [0, 6] });
  if (lunar.has('8/15')) groups.push({ name: '추석', days: [-1, 0, 1].map((n) => addDays(lunar.get('8/15'), n)), sub: [0] });
  groups.sort((a, b) => a.days[0].localeCompare(b.days[0]));
  const out = new Map();
  const owed = [];
  for (const g of groups) {
    // 주말과 겹치거나 다른 공휴일과 겹치면 다음 평일 하루를 쉰다
    if (g.sub.length && g.days.some((d) => g.sub.includes(weekdayOf(d)) || out.has(d))) owed.push(g.days.at(-1));
    for (const d of g.days) if (!out.has(d)) out.set(d, g.name);
  }
  for (const last of owed) {
    let d = addDays(last, 1);
    while (out.has(d) || [0, 6].includes(weekdayOf(d))) d = addDays(d, 1);
    out.set(d, '대체공휴일');
  }
  return out;
}

// --- 일정 모으기 -------------------------------------------------------------------

/** 겹치거나 바로 이어진 같은 이름의 기간을 하나로. [{ label, start, end }] 시작 순 */
export function mergePeriods(list) {
  const out = [];
  for (const p of [...list].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))) {
    const same = out.find((x) => x.label === p.label && p.start <= addDays(x.end, 1));
    if (same) same.end = p.end > same.end ? p.end : same.end;
    else out.push({ ...p });
  }
  return out;
}

/** 공고 이름에서 화면에 필요 없는 꼬리를 뺀다: '왕숙 한신더휴 센텀(남양주 왕숙 A-17BL) 공공분양주택' → '왕숙 한신더휴 센텀 A-17'. 블록 이름은 남긴다 */
export function shortNotice(name) {
  const s = textOrNull(name);
  if (!s) return '청약 공고';
  const out = s.replace(/\s*\([^()]*\)\s*(?=$|공공분양|민간분양|아파트)/g, ' ').replace(/\s*(공공분양주택|공공분양|입주자모집공고)\s*$/, '').replace(/\s+/g, ' ').trim();
  if (out.length < 2) return s;
  const block = noticeBlock(s);
  return block && !nameHasBlock(out, block) ? `${out} ${block}` : out;
}

const isSocial = (n) => /사회주택/.test(`${n?.type ?? ''} ${n?.name ?? ''}`);

function saleEvents(projects) {
  const out = [];
  for (const p of projects) {
    for (const n of entriesOf(p?.notices)) {
      const noticeId = textOrNull(n.key) ?? textOrNull(n.url) ?? `${p.id}:${n.name ?? ''}`;
      const rental = isRentalNotice(n);
      const name = shortNotice(n.name);
      const block = isTownView(p) ? noticeBlock(n.name) : null;
      const base = {
        noticeId, projectId: String(p.id), name, place: textOrNull(p.district), project: textOrNull(p.name), saleKind: rental ? '임대' : '분양', who: rental ? [] : [...SALE_AUDIENCE],
        type: textOrNull(n.typeLabel), social: false, href: linkFor(p, { block }), url: safeHttpUrl(n.url),
      };
      let stages = receptionStages(n).map((s) => ({ label: stageShort(s.name) || '접수', start: s.start, end: s.end }));
      // 접수 단계가 없는 공고는 마감일만 안다
      if (!stages.length && isRealYmd(n.end)) stages = [{ label: '접수 마감', start: n.end, end: n.end }];
      for (const s of mergePeriods(stages)) out.push({ ...base, kind: rental ? 'rent' : 'sale', what: s.label, start: s.start, end: s.end });
      if (isRealYmd(n.winnerDate)) out.push({ ...base, kind: 'win', what: WINNER_LABEL, start: n.winnerDate, end: n.winnerDate });
    }
  }
  return out;
}

/** 임대 공고의 접수 기간: 순위별 기간은 따로, 인터넷·방문처럼 겹치는 기간은 하나로 */
function rentEvents(notices) {
  const out = [];
  for (const n of entriesOf(notices)) {
    const base = {
      noticeId: n.id, projectId: null, name: n.name, place: null, project: null, saleKind: '임대', who: Array.isArray(n.audience) ? n.audience : [],
      type: n.type ?? null, agency: n.agency ?? null, social: isSocial(n), href: `#rent=${encodeURIComponent(n.id)}`, url: n.url ?? null,
    };
    const periods = entriesOf(n.periods).map((p) => ({ label: /순위/.test(p.label ?? '') ? p.label : '접수', start: p.start, end: p.end }));
    for (const p of mergePeriods(periods)) out.push({ ...base, kind: 'rent', what: p.label, start: p.start, end: p.end });
    if (isRealYmd(n.winnerDate)) out.push({ ...base, kind: 'win', what: WINNER_LABEL, start: n.winnerDate, end: n.winnerDate });
  }
  return out;
}

/** 공고에서 못 만든 일정만 자료의 calendar 에서 채운다(하루 한 줄이라 이어진 날은 하나로) */
function restEvents(calendar, projects, have) {
  const byId = new Map(projects.map((p) => [String(p?.id), p]));
  const groups = new Map();
  for (const e of entriesOf(calendar)) {
    if (!isYmd(e.date) || !textOrNull(e.label)) continue;
    const win = e.label === WINNER_LABEL;
    const what = win ? WINNER_LABEL : stageShort(e.label) || '접수';
    const covered = have.some((x) => x.projectId === e.projectId && x.start <= e.date && e.date <= x.end && (x.kind === 'win') === win
      && (!e.url || !x.url || x.url === e.url));
    if (covered) continue;
    const p = byId.get(String(e.projectId)) ?? null;
    const rental = e.rental === true;
    const name = shortNotice(e.title ?? [p?.name, e.block].filter(Boolean).join(' '));
    const key = [e.noticeId ?? e.url ?? '', e.projectId ?? '', name, what].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({
      label: what, start: e.date, end: e.date,
      ev: {
        noticeId: textOrNull(e.noticeId) ?? e.url ?? `${e.projectId}:${name}`, projectId: e.projectId ?? null, name, place: textOrNull(p?.district), project: textOrNull(p?.name),
        saleKind: rental ? '임대' : '분양', who: rental ? [] : [...SALE_AUDIENCE], type: null, social: false,
        href: p ? linkFor(p, { block: e.block ?? null }) : null, url: e.url ?? null, kind: win ? 'win' : rental ? 'rent' : 'sale', what,
      },
    });
  }
  return [...groups.values()].flatMap((list) => mergePeriods(list).map(({ ev, start, end }) => ({ ...ev, start, end })));
}

/** 막대에 쓰는 글: '디에이치 반포124 1순위', '디에이치 반포124 발표', '장기전세 52차 1순위, SH' */
export function eventText(e) {
  if (e.kind === 'win') return `${e.name} 발표`;
  const what = e.what === '접수' ? '' : ` ${e.what}`;
  const type = e.agency && e.type && !`${e.name}`.includes('임대') && e.type.length <= 8 && !e.name.includes(e.type) ? ` ${e.type}` : '';
  return `${e.name}${what}${e.agency ? `, ${e.agency}${type}` : e.saleKind === '임대' ? ', 임대' : ''}`;
}

/** 날짜 글: '1/4', '1/4~1/6' */
export const eventDates = (e) => (e.start === e.end ? md(e.start) : `${md(e.start)}~${md(e.end)}`);

/**
 * 달력에 놓을 일정: 분양 공고의 접수 단계와 당첨자 발표, 임대 공고의 접수 기간. 시작 순.
 * [{ id, noticeId, projectId, kind: 'sale'|'win'|'rent', saleKind, who, name, what, start, end, href, … }]
 */
export function calendarEvents({ projects = [], rentals = null, calendar = [] } = {}) {
  const list = Array.isArray(projects) ? projects : [];
  const own = saleEvents(list);
  const seen = new Set();
  return [...own, ...restEvents(calendar, list, own), ...rentEvents(rentals?.notices)]
    .filter((e) => isRealYmd(e.start) && isRealYmd(e.end) && e.start <= e.end)
    .map((e) => ({ ...e, id: [e.noticeId, e.what, e.start, e.end].join('|') }))
    .filter((e) => !seen.has(e.id) && seen.add(e.id))
    .sort((a, b) => a.start.localeCompare(b.start) || (a.saleKind === b.saleKind ? 0 : a.saleKind === '분양' ? -1 : 1) || b.end.localeCompare(a.end) || a.name.localeCompare(b.name, 'ko'));
}

// --- 주 단위 달력 -------------------------------------------------------------------

/** 그 날짜가 든 주의 월요일 */
export const mondayOf = (ymd) => addDays(ymd, -((weekdayOf(ymd) + 6) % 7));

/** 겹치지 않게 줄을 정한다. segs 는 놓을 순서대로. 각 조각에 lane(0부터)을 붙여 돌려준다 */
export function placeLanes(segs) {
  const lanes = [];
  return segs.map((s) => {
    let lane = lanes.findIndex((taken) => taken.every((t) => s.to < t.from || t.to < s.from));
    if (lane < 0) lane = lanes.push([]) - 1;
    lanes[lane].push(s);
    return { ...s, lane };
  });
}

/**
 * 오늘이 든 주의 월요일부터 n 주. 한 주는
 * { start, end, days: [{ date, label, isToday, weekend, holiday, red }], bars: [{ event, from, to(1~7), lane, on, cutStart, cutEnd }], lanes, more }.
 * 줄이 maxLanes 를 넘으면 조건에 맞는 일정을 먼저 놓고, 자리가 없는 공고 수(조건에 맞는 것만)를 more 로 알린다.
 */
export function calendarWeeks(events, today, { weeks = CAL_WEEKS, maxLanes = CAL_LANES, matches = () => true } = {}) {
  const first = mondayOf(today);
  const holidays = new Map();
  const holidayOf = (date) => {
    const y = date.slice(0, 4);
    if (!holidays.has(y)) holidays.set(y, koreanHolidays(y));
    return holidays.get(y).get(date) ?? null;
  };
  return Array.from({ length: weeks }, (_, w) => {
    const start = addDays(first, w * 7);
    const end = addDays(start, 6);
    const days = Array.from({ length: 7 }, (__, d) => {
      const date = addDays(start, d);
      const holiday = holidayOf(date);
      const showMonth = date === today || (w === 0 && d === 0) || date.endsWith('-01');
      return { date, label: showMonth ? md(date) : String(Number(date.slice(8))), isToday: date === today, weekend: d > 4, holiday, red: d === 6 || Boolean(holiday) };
    });
    const segs = events.filter((e) => e.start <= end && e.end >= start).map((event) => ({
      event, on: matches(event),
      from: event.start < start ? 1 : daysBetween(start, event.start) + 1, to: event.end > end ? 7 : daysBetween(start, event.end) + 1,
      cutStart: event.start < start, cutEnd: event.end > end,
    }));
    const order = (a, b) => a.from - b.from || (a.event.saleKind === b.event.saleKind ? 0 : a.event.saleKind === '분양' ? -1 : 1) || b.to - a.to;
    let placed = placeLanes([...segs].sort(order));
    let more = 0;
    if (placed.some((s) => s.lane >= maxLanes)) {
      placed = placeLanes([...segs].sort((a, b) => Number(b.on) - Number(a.on) || order(a, b)));
      // 같은 공고의 다른 순위가 보여도 가려진 기간은 '외 n건'에 센다
      more = placed.filter((s) => s.lane >= maxLanes && s.on).length;
      placed = placed.filter((s) => s.lane < maxLanes);
    }
    const bars = placed.sort((a, b) => a.lane - b.lane || a.from - b.from);
    return { start, end, days, bars, lanes: bars.reduce((n, s) => Math.max(n, s.lane + 1), 0), more };
  });
}

/** 조건에 맞는 공고 수(이 기간에 걸친 일정이 있는 공고) */
export const noticeCount = (events, matches = () => true) => new Set(events.filter(matches).map((e) => e.noticeId)).size;

/** 홈 달력 위의 글. 사회주택은 홈 달력에 넣지 않으므로, 청약 일정과 수가 다른 까닭을 같이 적는다. events 는 달력 기간의 일정 */
export function homeCalendarNote(events, today, matches) {
  const shown = events.filter((e) => !e.social);
  const social = noticeCount(events.filter((e) => e.social && e.end >= today), matches);
  return [
    shown.length ? `공고 ${noticeCount(shown, matches)}곳.` : '이 기간에 날짜가 나온 공고가 없습니다.',
    social ? `사회주택 ${social}곳은 청약 일정 메뉴에 있습니다.` : null,
    shown.length ? '소득, 자산, 청약통장 조건은 공고문에서 확인하세요.' : null,
  ].filter(Boolean).join(' ');
}

// --- 주별 목록(청약 일정) -------------------------------------------------------------

/** 날짜 범위의 글: '4~7일', 달이 바뀌면 '30일~2월 2일', 하루면 '13일' */
export function dayRange(start, end) {
  const day = (d) => Number(d.slice(8));
  if (start === end) return `${day(start)}일`;
  if (start.slice(0, 7) === end.slice(0, 7)) return `${day(start)}~${day(end)}일`;
  return `${day(start)}일~${Number(end.slice(5, 7))}월 ${day(end)}일`;
}

/** 주의 제목(월~금): '1월 4~8일', 달이 바뀌면 '12월 28일~1월 1일' */
export const weekTitle = (monday) => `${Number(monday.slice(5, 7))}월 ${dayRange(monday, addDays(monday, 4))}`;

/**
 * 오늘 이후 일정을 주마다 묶는다. 한 공고는 그 주에 한 줄이고, 단계가 여럿이면 steps 로 함께 보인다.
 * [{ start, title, rows: [{ noticeId, name, saleKind, kind, start, end, steps: [{ what, start, end }], open, href, … }] }]
 */
export function scheduleWeeks(events, today, matches = () => true) {
  const weeks = new Map();
  for (const e of events) {
    if (e.end < today || !matches(e)) continue;
    // 이미 시작한 일정은 이번 주에, 나머지는 시작하는 주에
    const monday = mondayOf(e.start < today ? today : e.start);
    if (!weeks.has(monday)) weeks.set(monday, new Map());
    const rows = weeks.get(monday);
    const key = `${e.noticeId}|${e.kind === 'win' ? 'win' : 'in'}`;
    const row = rows.get(key) ?? { ...e, steps: [], open: false };
    row.steps.push({ what: e.what, start: e.start, end: e.end });
    row.start = e.start < row.start ? e.start : row.start;
    row.end = e.end > row.end ? e.end : row.end;
    row.open = row.open || (e.kind !== 'win' && e.start <= today && today <= e.end);
    rows.set(key, row);
  }
  return [...weeks].sort(([a], [b]) => a.localeCompare(b)).map(([start, rows]) => ({
    start, title: weekTitle(start), rows: [...rows.values()]
      .sort((a, b) => a.start.localeCompare(b.start) || Number(a.saleKind === '임대') - Number(b.saleKind === '임대') || a.end.localeCompare(b.end)),
  }));
}

/** 목록 줄의 설명: '서초구, 특별공급 4일, 1순위 5~6일, 2순위 7일', '당첨자 발표', 'SH 장기전세2, 신혼부부' */
export function rowMeta(row) {
  const type = (row.type ?? '').replace(/\s*\(.*\)\s*$/, '');
  const who = [row.agency, row.agency && type && !row.name.includes(type) ? type : null].filter(Boolean).join(' ');
  const where = [row.place, row.project && !row.name.includes(row.project) ? row.project : null].filter(Boolean).join(' ');
  if (row.kind === 'win') return [where || who, WINNER_LABEL].filter(Boolean).join(', ');
  const steps = row.steps.length > 1 || row.steps[0].what !== '접수'
    ? row.steps.map((s) => (row.steps.length > 1 ? `${s.what} ${dayRange(s.start, s.end)}` : s.what)) : [];
  return [where || who, row.saleKind === '임대' && row.who.length ? row.who.join('·') : null, ...steps].filter(Boolean).join(', ');
}

