// 분양 예정 지도: 홈. 오늘의 소식 한 줄, 5주 청약 일정, 신청을 앞둔 곳의 가격, 최근 경쟁률만 보인다.

import { NEWS_CREDIT, entriesOf, linkFor } from './core.js';
import { CAL_LANES, DEFAULT_COND, EVENT_LABEL, calendarWeeks, condMatches, eventDates, eventText, noticeCount } from './calendar-core.js';
import { NEWS_STEP_MS, dayLabel, homeNews, homeRates, leftNote, longDay, newsSource, priceHeading, priceItems, rateLabel } from './home-core.js';
import { capNote } from './rent-core.js';
import { $, announce, condBar, extLink, h, keepFocus, navLink, pageTitle, reduceMotion, reduceQuery, section, setView, state, wideQuery } from './ui.js';

const matches = (e) => condMatches(e, state.cond);

export function renderHome() {
  setView(
    pageTitle(longDay(state.today)),
    newsBox(),
    h('section', { class: 'cal-box', id: 'home-cal', 'aria-labelledby': 'cal-h' }),
    h('div', { class: 'home-cols' }, h('div', { id: 'home-price' }), h('div', {}, ratesBox())),
  );
  renderCalendar();
  renderPrice();
}

/** 조건(모집 대상, 종류)이나 화면 폭이 바뀌면 달력과 가격만 다시 그린다 */
export function renderHomeCond() {
  if (!$('home-cal')) return;
  keepFocus($('home-cal'), renderCalendar);
  renderPrice();
}

// --- 오늘의 소식 -------------------------------------------------------------------

let newsTimer = 0;
let onReduceChange = null;

/** 소식 제목 아래 줄: 매체와 날짜, 네이버로 찾은 기사면 그 표시 */
const newsMeta = (x) => [newsSource(x), x.naver ? [' ', h('small', { class: 'news-credit' }, NEWS_CREDIT)] : null];

function newsBox() {
  clearInterval(newsTimer);
  onReduceChange = null;
  const { heading, items } = homeNews({ news: state.data.home?.news, feed: state.feed, byId: state.byId, today: state.today });
  if (!items.length) return h('section', { class: 'news-box', 'aria-label': '소식' }, h('p', { class: 'news-none' }, '최근 소식이 없습니다. ', navLink('#news', '지난 소식 보기')));

  let at = 0;
  let open = false;
  let paused = reduceMotion();
  let waited = 0;
  // 모든 소식을 한 칸에 겹쳐 두어 가장 긴 소식에 맞춘 높이가 그대로 유지된다(아래 달력이 움직이지 않게)
  const slides = items.map((x) => h('div', { class: 'news-item' },
    extLink(x.url, x.title, { class: 'news-title' }),
    x.facts ? h('p', { class: 'news-facts' }, x.projectName && !x.title.includes(x.projectName) ? `${x.projectName}, ${x.facts}` : x.facts) : null,
    h('p', { class: 'news-meta' }, newsMeta(x))));
  const pos = h('span', { class: 'news-pos' });
  const play = h('button', { type: 'button', 'data-news': 'play' });
  const more = h('button', { type: 'button', class: 'news-more', 'data-news': 'open', 'aria-controls': 'news-all' });
  const list = h('ul', { class: 'news-all', id: 'news-all', hidden: true }, items.map((x) => h('li', {},
    extLink(x.url, x.title, { class: 'strong' }), ' ', h('span', { class: 'sub' }, newsMeta(x)),
    x.projectId ? [' ', navLink(linkFor(state.byId.get(x.projectId)), `${x.projectName} 보기`, { class: 'small', key: `hn:${x.id}` })] : null,
    x.similar.length ? h('ul', { class: 'news-similar', 'aria-label': '비슷한 소식' }, x.similar.map((s) => h('li', {},
      extLink(s.url, s.title), ' ', h('span', { class: 'sub' }, [s.outlet, s.date ? dayLabel(s.date) : null].filter(Boolean).join(', '))))) : null)));
  const show = () => {
    slides.forEach((el, i) => el.classList.toggle('is-on', i === at));
    pos.textContent = `${at + 1} / ${items.length}`;
    play.textContent = paused ? '재생' : '멈춤';
    more.textContent = open ? '접기' : '모두 보기';
    more.setAttribute('aria-expanded', String(open));
    list.hidden = !open;
  };
  const step = (d) => {
    at = (at + d + items.length) % items.length;
    waited = 0;
    show();
  };
  const box = h('section', { class: 'news-box', 'aria-labelledby': 'news-h' },
    h('div', { class: 'news-line' },
      h('h2', { id: 'news-h' }, heading),
      h('div', { class: 'news-stage' }, slides),
      h('div', { class: 'news-ctrl' },
        items.length > 1 ? [
          h('button', { type: 'button', 'data-news': 'prev', 'aria-label': '이전 소식' }, '이전'), pos,
          h('button', { type: 'button', 'data-news': 'next', 'aria-label': '다음 소식' }, '다음'), play,
        ] : null, more)),
    list);
  box.addEventListener('click', (e) => {
    const act = e.target instanceof Element ? e.target.closest('[data-news]')?.getAttribute('data-news') : null;
    if (!act) return;
    if (act === 'prev' || act === 'next') {
      step(act === 'next' ? 1 : -1);
      // 저절로 넘어갈 때는 읽지 않고, 직접 넘겼을 때만 읽는다
      announce(`${at + 1} / ${items.length}, ${items[at].title}`);
    } else if (act === 'play') paused = !paused;
    else open = !open;
    waited = 0;
    show();
  });
  show();
  if (items.length < 2) return box;
  onReduceChange = (on) => {
    paused = on;
    show();
  };
  // 1초마다 센다. 멈춤, 펼침, 마우스, 키보드 포커스, 가려진 탭에서는 처음부터 다시 센다
  newsTimer = setInterval(() => {
    if (!box.isConnected) {
      clearInterval(newsTimer);
      return;
    }
    if (paused || open || document.hidden || box.matches(':hover') || box.querySelector(':focus-visible')) {
      waited = 0;
      return;
    }
    waited += 1000;
    if (waited >= NEWS_STEP_MS) step(1);
  }, 1000);
  return box;
}
// 움직임 줄이기 설정이 바뀌면 바로 따른다
reduceQuery.addEventListener?.('change', () => onReduceChange?.(reduceQuery.matches));

// --- 5주 청약 일정 ------------------------------------------------------------------

const DOW = ['월', '화', '수', '목', '금', '토', '일'];
const weekName = (w) => `${dayLabel(w.start)}부터 ${dayLabel(w.end)}까지`;
const barPlace = (b) => ({ gridColumn: `${b.from} / ${b.to + 1}`, gridRow: String(b.lane + 2) });
const barName = (e) => `${eventDates(e)} ${EVENT_LABEL[e.kind]}, ${eventText(e)}`;

const dayCells = (w) => w.days.map((d, i) => h('span', {
  class: ['cal-day', d.isToday ? 'is-today' : '', d.weekend ? 'is-weekend' : '', d.red ? 'is-red' : ''].filter(Boolean).join(' '),
  style: { gridColumn: String(i + 1), gridRow: `1 / span ${w.lanes + 2}` }, 'aria-hidden': 'true',
}, h('b', {}, d.label), d.isToday ? h('small', { class: 'cal-today' }, '오늘') : null, d.holiday ? h('small', { class: 'cal-holiday' }, d.holiday) : null));

/** 넓은 화면의 한 주: 막대 안에 이름. 조건에 맞지 않는 막대는 흐리게 두고 누를 수 없다 */
function wideWeek(w) {
  return h('div', { class: 'cal-week', role: 'group', 'aria-label': `${weekName(w)} 일정`, style: { gridTemplateRows: `34px repeat(${w.lanes || 1}, auto) minmax(${w.lanes ? 8 : 0}px, 1fr)` } },
    dayCells(w),
    w.bars.map((b) => {
      const props = { class: `cal-bar k-${b.event.kind}${b.on ? '' : ' is-off'}`, style: barPlace(b) };
      return b.on && b.event.href
        ? h('a', { ...props, href: b.event.href, 'data-nav': '', 'data-key': `ev:${b.event.id}`, 'aria-label': barName(b.event) }, eventText(b.event))
        : h('span', { ...props, 'aria-hidden': b.on ? null : 'true' }, eventText(b.event));
    }));
}

/** 좁은 화면의 한 주: 색 띠와 그 주의 목록 */
function tightWeek(w) {
  const rows = w.bars.filter((b) => b.on).sort((a, b) => a.event.start.localeCompare(b.event.start) || a.lane - b.lane);
  return h('div', { class: 'cal-tight' },
    h('div', { class: 'cal-week', style: { gridTemplateRows: `28px repeat(${w.lanes || 1}, auto) 4px` }, 'aria-hidden': 'true' },
      dayCells(w), w.bars.map((b) => h('span', { class: `cal-band k-${b.event.kind}${b.on ? '' : ' is-off'}`, style: barPlace(b) }))),
    rows.length ? h('ul', { class: 'cal-rows', 'aria-label': `${weekName(w)} 일정` }, rows.map((b) => h('li', {},
      navLink(b.event.href, [h('i', { class: `cal-key k-${b.event.kind}`, 'aria-hidden': 'true' }), h('b', {}, eventDates(b.event)),
        h('span', {}, eventText(b.event), h('span', { class: 'visually-hidden' }, `, ${EVENT_LABEL[b.event.kind]}`))], { class: 'cal-row', key: `ev:${b.event.id}` })))) : null);
}

function renderCalendar() {
  const box = $('home-cal');
  if (!box) return;
  const events = state.events.filter((e) => !e.social);
  const weeks = calendarWeeks(events, state.today, { matches, maxLanes: CAL_LANES });
  const inRange = events.filter((e) => e.start <= weeks.at(-1).end && e.end >= weeks[0].start);
  const wide = wideQuery.matches;
  const rest = weeks.flatMap((w) => w.days).filter((d) => d.holiday).map((d) => `${dayLabel(d.date)} ${d.holiday}`);
  box.classList.toggle('is-wide', wide);
  box.replaceChildren(
    h('div', { class: 'cal-head' },
      h('h2', { id: 'cal-h' }, `앞으로 ${weeks.length}주 청약 일정`),
      h('p', { class: 'legend', 'aria-hidden': 'true' }, Object.entries(EVENT_LABEL).map(([k, label]) => h('span', {}, h('i', { class: `k-${k}` }), label)))),
    h('div', { class: 'cond' }, condBar(), h('p', { class: 'sub' }, inRange.length
      ? `공고 ${noticeCount(inRange, matches)}곳. 소득, 자산, 청약통장 조건은 공고문에서 확인하세요.` : '이 기간에 날짜가 나온 공고가 없습니다.')),
    h('div', { class: 'cal' },
      h('div', { class: 'cal-dow', 'aria-hidden': 'true' }, DOW.map((x) => h('span', {}, x))),
      weeks.flatMap((w) => [
        (wide ? wideWeek : tightWeek)(w),
        w.more ? h('p', { class: 'cal-more' }, navLink('#schedule', `${dayLabel(w.start)} 주 외 ${w.more}건`, { key: `more:${w.start}` })) : null,
      ]),
      rest.length ? h('p', { class: 'visually-hidden' }, `공휴일: ${rest.join(', ')}`) : null),
  );
}

// --- 얼마나 싼가, 얼마나 몰렸나 -----------------------------------------------------------

function renderPrice() {
  const box = $('home-price');
  if (!box) return;
  // 접수가 끝난 공고는 싣지 않는다
  const active = new Set(state.events.filter((e) => e.kind !== 'win' && e.end >= state.today).map((e) => e.noticeId));
  const ended = new Set(state.events.filter((e) => !active.has(e.noticeId)).map((e) => e.noticeId));
  const given = state.data.home?.price;
  const rows = priceItems(given, { byId: state.byId, rentals: state.rentals, ended, today: state.today }).filter(matches);
  const { priceLeft, priceSkipped } = state.data.home ?? {};
  const left = Array.isArray(priceLeft) ? entriesOf(priceLeft).filter((x) => !ended.has(x.noticeId)
    && matches({ saleKind: x.kind, who: Array.isArray(x.audience) ? x.audience : [] })) : null;
  const notes = [
    rows.length ? null : Array.isArray(given) ? '이 조건에서는 가격을 비교할 수 있는 공고가 없습니다.' : '가격과 주변 시세를 비교한 자료가 아직 없습니다. 가격은 공고문에서 확인하세요.',
    // 이름이 없는 예전 자료의 수는 분양과 임대를 합친 수라 조건을 걸면 맞지 않는다
    leftNote(left, Object.entries(DEFAULT_COND).every(([k, v]) => state.cond[k] === v) ? Number(priceSkipped) || 0 : 0),
  ].filter(Boolean);
  const caps = [...new Set(rows.map((r) => capNote(r.cap)).filter(Boolean))];
  box.replaceChildren(section('price-h', priceHeading(new Set(rows.length ? rows.map((r) => r.noticeId) : state.events.filter((e) => active.has(e.noticeId) && matches(e)).map((e) => e.noticeId)), state.events, state.today), rows.some((r) => r.gap) ? '막대 전체가 주변 시세이고, 노란 칸이 싼 만큼입니다.' : null,
    caps.map((text) => h('p', { class: 'sub cap-note' }, `임대: ${text}`)),
    rows.length ? h('ul', { class: 'price-list' }, rows.map(priceRow)) : null,
    notes.length ? h('p', { class: 'sub foot-note' }, notes.join(' ')) : null));
}

function priceRow(x) {
  const name = { class: 'strong', key: `pr:${x.name}|${x.area}` };
  return h('li', {},
    h('div', { class: 'price-top' },
      h('span', {}, x.href ? navLink(x.href, x.name, name) : extLink(x.url, x.name, { class: 'strong' }),
        x.area ? [' ', h('span', { class: 'sub nowrap' }, `${Math.floor(x.area)}㎡`)] : null, ' ', h('span', { class: `tag k-${x.saleKind === '임대' ? 'rent' : 'sale'}` }, x.saleKind)),
      x.gap ? h('b', { class: 'price-gap' }, x.gap) : null),
    x.gap ? h('div', { class: 'price-bar', 'aria-hidden': 'true' },
      h('span', { class: 'is-price', style: { width: `${Math.round(x.width * 1000) / 10}%` } }), x.width < 1 ? h('span', { class: 'is-gap' }) : null) : null,
    h('div', { class: 'price-foot' }, h('span', {}, x.price), h('span', { class: 'sub' }, x.official ? extLink(x.official.url, x.official.text) : x.compare)),
    x.official ? h('p', { class: 'price-basis' }, x.unchecked) : null,
    x.basis ? h('p', { class: 'price-basis' }, x.basis) : null);
}

function ratesBox() {
  const title = '최근 분양에 얼마나 몰렸나';
  const { when, rows } = homeRates(state.data.home?.rates);
  if (!rows.length) return section('rate-h', title, null, h('p', { class: 'sub foot-note' }, '경쟁률 자료가 아직 없습니다. 접수가 끝난 분양은 ', navLink('#schedule', '청약 일정'), ' 아래쪽에 있습니다.'));
  return section('rate-h', title, `${when} 공고한 단지의 1순위 경쟁률입니다.`,
    h('ul', { class: 'rate-list' }, rows.map((r) => {
      const p = r.projectId ? state.byId.get(r.projectId) : null;
      return h('li', { class: r.shortfall ? 'is-short' : null },
        h('span', { class: 'rate-name' },
          p ? navLink(linkFor(p), r.name, { class: 'strong', key: `rt:${r.name}|${r.date}` }) : extLink(r.url, r.name, { class: 'strong' }), ' ',
          h('span', { class: 'sub' }, [r.district, r.month].filter(Boolean).join(', ')),
          r.households && r.applicants !== null ? h('span', { class: 'rate-basis' }, `${r.households.toLocaleString('ko-KR')}세대에 ${r.applicants.toLocaleString('ko-KR')}명 신청`) : null),
        h('span', { class: 'rate-bar', 'aria-hidden': 'true' }, h('span', { style: { width: `${Math.round(r.width * 1000) / 10}%` } })),
        h('b', {}, r.shortfall ? '미달' : rateLabel(r.rate)));
    })),
    h('p', { class: 'sub foot-note' }, '자료: 청약홈 실시간 집계이며 최종 발표와 다를 수 있습니다.'));
}
