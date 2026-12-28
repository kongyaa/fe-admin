// 분양 예정 지도: 화면이 함께 쓰는 상태와 조각. JSON 문자열은 모두 textContent 로 넣고 innerHTML 은 쓰지 않는다.

import {
  DEFAULT_FILTERS, DEFAULT_STAGES, FEED_KIND_CLASS, FEED_PAGE, LIVE_COMPETITION_NOTE, NEWS_CREDIT, PAGE_SIZE, RENTAL_SUFFIX, blockKey, blockRows, competitionText,
  feedSourceLabel, isNaverItem, isNewItem, isTownView, marketLines, newsMetaText, performancePriceText, safeHttpUrl, sourceOutlet, splitBlocks, stageGroup,
} from './core.js';
import { DEFAULT_COND, KIND_CHOICES, WHO_CHOICES } from './calendar-core.js';

export const state = {
  data: null,
  today: '',
  todayYm: '',
  projects: [], // 정렬된 전체 목록
  byId: new Map(),
  timing: new Map(), // id → 분양 시기(home-core timing)
  hay: new Map(), // id → 검색 글자(searchText)
  stages: DEFAULT_STAGES,
  found: null, // 서울 후보(candidates)
  events: [], // 분양·임대 일정(calendarEvents)
  cond: { ...DEFAULT_COND }, // 모집 대상과 종류. 홈과 청약 일정이 같이 쓴다
  feed: [],
  stories: [], // 같은 소식을 묶은 목록
  calendar: [],
  watch: [],
  rentals: null, // cleanRentals 결과(자료에 없으면 null)
  baseline: { ids: null, since: null, lastVisit: null },
  news: { kind: '전체', onlyNew: false, shown: FEED_PAGE }, // 소식 화면의 거르기
  stars: [], // 관심 사업 id
  picks: [], // 후보 목록에서 비교에 담은 사업 id
  list: { big: false, open: {} }, // 후보 목록: 500세대 이상만, 펼친 묶음
  filters: { ...DEFAULT_FILTERS }, // 전체 사업의 필터
  visible: [], // 전체 사업의 필터 결과
  shown: PAGE_SIZE,
  searchIndex: [], // 머리말 검색 대상(buildSearchIndex)
  searchHits: [], // 지금 보이는 검색 결과
  searchActive: -1, // 키보드로 고른 결과 번호
  composing: false, // 검색창 한글 조합 중
  route: null,
  townBlock: null,
  rent: { area: '전체', who: '전체', id: null, month: null, allRows: null }, // 임대 화면의 필터, 고른 공고, 달력의 달, 단지를 모두 펼친 공고
  refreshing: false,
};

export const $ = (id) => document.getElementById(id);
export const isNew = (item) => isNewItem(item, state.baseline);
const media = (query) => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query) : { matches: false });
export const reduceQuery = media('(prefers-reduced-motion: reduce)');
export const reduceMotion = () => reduceQuery.matches;
export const narrow = media('(max-width: 820px)');
export const phoneQuery = media('(max-width: 520px)');
// 달력을 이름이 든 막대로 그릴 수 있는 폭. 이보다 좁으면 색 띠와 그 아래 목록으로
export const wideQuery = media('(min-width: 900px)');

/** 안전한 DOM 생성기: 문자열 자식은 텍스트 노드, href 는 http(s) 또는 우리가 만든 '#…' 해시만 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'style') Object.assign(el.style, value); // CSSOM 은 CSP style-src 'self' 에 막히지 않음
    else if (key === 'href') {
      const url = String(value).startsWith('#') ? String(value) : safeHttpUrl(value);
      if (url) el.setAttribute('href', url);
    } else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === '') continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export const ICON_BACK = ['M10 3 5 8l5 5'];

/** 선 아이콘(16px, 글자색) */
export function icon(paths) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries({ 'aria-hidden': 'true', viewBox: '0 0 16 16', width: '16', height: '16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8' })) svg.setAttribute(k, v);
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/** 외부 링크. 주소가 http(s)가 아니면 링크 없이 글자만 */
export function extLink(url, text, props = {}) {
  const safe = safeHttpUrl(url);
  if (!safe) return h('span', {}, text);
  return h('a', { ...props, href: safe, target: '_blank', rel: 'noopener noreferrer' }, text);
}

export function fmtCount(n) {
  return typeof n === 'number' && Number.isFinite(n) ? `${n.toLocaleString('ko-KR')}세대` : '미정';
}

export function placeLabel(p) {
  return [p.region, p.district].filter(Boolean).join(' ');
}

/** 소식·일정에 붙는 사업 이름: 서울은 '중랑구 중화3', 지구는 이름 */
export function projectLabel(p) {
  if (!p) return null;
  return p.region === '서울' && p.district ? `${p.district} ${p.name ?? ''}` : (p.name ?? '');
}

export function stagesOf(p) {
  const list = state.stages[stageGroup(p)];
  return Array.isArray(list) && list.length ? list : DEFAULT_STAGES[stageGroup(p)];
}

export function announce(text) {
  $('announce').textContent = '';
  // 같은 글을 다시 알려도 읽히도록 한 박자 뒤에 넣는다(requestAnimationFrame 은 뒤에 있는 탭에서 멈추므로 setTimeout)
  setTimeout(() => { $('announce').textContent = text; }, 50);
}

/** 다시 그린 뒤에도 키보드 포커스가 같은 항목에 남도록 */
export function keepFocus(container, render) {
  const active = document.activeElement;
  const key = active && container.contains(active) ? active.getAttribute('data-key') : null;
  render();
  if (key) {
    for (const el of container.querySelectorAll('[data-key]')) {
      if (el.getAttribute('data-key') === key) {
        el.focus();
        break;
      }
    }
  }
}

/** window.localStorage·sessionStorage 는 접근만으로도 예외가 날 수 있다(저장소 차단) */
export function storageOf(kind) {
  try {
    return window[kind];
  } catch {
    return null;
  }
}

/** 사이트 안 이동 링크(app.js onClick 이 새로 고침 없이 연다). key 는 돌아왔을 때 포커스를 되찾을 자리 */
export function navLink(href, text, { key = null, ...props } = {}) {
  return href ? h('a', { ...props, href, 'data-nav': '', 'data-key': key }, text) : h('span', props, text);
}

/** 화면 제목. 새 화면을 열면 여기로 포커스가 온다 */
export const pageTitle = (text, ...rest) => h('h1', { class: 'page-title', id: 'view-title', tabindex: '-1' }, text, rest);

/** 구역: 굵은 줄 아래 제목과 설명. 제목이 구역의 이름이 된다 */
export function section(id, title, note, ...children) {
  return h('section', { class: 'sec', 'aria-labelledby': id },
    h('h2', { id }, title), note ? h('p', { class: 'sub' }, note) : null, children);
}

/** 골라 누르는 단추 묶음. data 는 단추에 붙는 속성 이름('data-cond-who') */
export function choice(label, data, options, value, { cls = 'seg' } = {}) {
  return h('div', { class: cls, role: 'group', 'aria-label': label }, options.map(([v, text]) => h('button', {
    type: 'button', [data]: v, 'data-key': `${data}:${v}`, 'aria-pressed': String(v === value),
  }, text)));
}

/** 모집 대상과 종류 단추. 홈 달력과 청약 일정이 같은 값을 쓴다 */
export const condBar = () => [
  choice('모집 대상', 'data-cond-who', WHO_CHOICES, state.cond.who, { cls: 'picks' }),
  choice('종류', 'data-cond-kind', KIND_CHOICES, state.cond.kind, { cls: 'picks' }),
];

/** 화면을 바꿔 그린다(없는 조각 null 은 뺀다) */
export function setView(...nodes) {
  $('view').replaceChildren(...nodes.flat().filter(Boolean));
}

export function sourceLink(src) {
  const label = `${sourceOutlet(src)}${src?.date ? ` ${src.date}` : ''}`;
  const url = safeHttpUrl(src?.url);
  return url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', title: src.title || null }, label) : h('span', {}, label);
}

export const joinLinks = (sources) => sources.flatMap((src, i) => (i ? [' · ', sourceLink(src)] : [sourceLink(src)]));

/**
 * 블록 카드 안의 분양 성과: 대표 주택형 분양가, 경쟁률(출처), 주변 시세 비교(공고 당시·현재 기준)와 안내.
 * 숫자를 숨긴 항목은 사유를 보인다. 모든 글자는 텍스트 노드, 주소는 safeHttpUrl 을 거친다(h).
 */
export function performanceBox(block, perf) {
  const muted = (text) => h('span', { class: 'muted' }, text);
  const price = performancePriceText(perf.representative);
  const comp = competitionText(perf.competition);
  const c = perf.competition;
  const compSource = !c ? null
    : c.api ? muted(` · ${LIVE_COMPETITION_NOTE}`)
      : [' · ', c.ref ? sourceLink(c.ref) : muted('보도')];
  const market = marketLines(perf);
  const points = market.points.map((pt) => h('li', { class: pt.shown ? null : 'muted' }, pt.text));
  const head = [perf.noticeDate ? `공고 ${perf.noticeDate}` : null, perf.name].filter(Boolean).join(' · ');
  return h('div', { class: 'perf', role: 'group', 'aria-label': `${block} 분양 성과` },
    h('p', { class: 'perf-head' },
      h('b', {}, '분양 성과'),
      head ? [' ', muted(head)] : null,
      perf.noticeUrl ? [' ', h('a', { href: perf.noticeUrl, target: '_blank', rel: 'noopener noreferrer' }, '청약홈 공고')] : null),
    h('dl', { class: 'perf-list' },
      h('dt', {}, '분양가'),
      h('dd', {}, price
        ? [price, perf.typeCount > 1 ? muted(` · 주택형 ${perf.typeCount}개 중`) : null]
        : muted(perf.pricesReason ?? '분양가 정보 없음')),
      h('dt', {}, '경쟁률'),
      h('dd', {}, comp ? [comp, compSource] : muted(perf.competitionReason ?? '경쟁률 정보 없음')),
      h('dt', {}, '주변 시세 비교'),
      h('dd', {},
        points.length ? h('ul', { class: 'perf-points' }, points) : muted(perf.marketReason ?? '시세 비교 없음'),
        market.caveat ? h('small', { class: 'perf-caveat' }, market.caveat) : null)));
}

/** 소식의 출처 줄: '메트로신문 2026-11-03'(링크), 지역지면 꼬리표. 네이버 관련 소식은 '언론사 · 날짜'(원문 링크)와 '검색: NAVER' */
export function sourceLine(f, cls) {
  if (isNaverItem(f)) {
    return h('span', { class: cls },
      extLink(f.source.url, newsMetaText({ outlet: f.source.title, date: f.source.date ?? f.date }) || '원문'),
      ' ', h('small', { class: 'news-credit' }, NEWS_CREDIT));
  }
  if (!f.source.url && !f.source.title) return null;
  const local = f.source.local && !/지역지/.test(`${f.source.title ?? ''} ${f.title}`);
  return h('span', { class: cls }, extLink(f.source.url, feedSourceLabel(f.source)), local ? h('span', { class: 'local-tag' }, '지역지') : null);
}

/** 소식에서 지구 화면으로 갈 때 고를 블록(첫 블록, 분양·임대가 함께 있는 블록이면 rental 로) */
export function itemBlockSel(f, p) {
  const first = f.block ? f.block.split(/[·,/]/)[0].trim() : null;
  if (!first || !isTownView(p)) return null;
  return f.rental && splitBlocks(blockRows(p, state.today)).has(blockKey(first)) ? `${first}${RENTAL_SUFFIX}` : first;
}

/** 지구·사업 화면의 소식 줄(세로 선 위 점) */
export function timelineItem(f, { showBlock = true } = {}) {
  const fresh = isNew(f);
  return h('li', { class: `tl-item${fresh ? ' is-new' : ''}` },
    h('span', { class: 'tl-dot', 'aria-hidden': 'true' }),
    h('span', { class: 'tl-meta' },
      fresh ? h('span', { class: 'new-tag' }, 'NEW') : null,
      h('b', {}, f.date.slice(2).replace(/-/g, '.')),
      h('span', { class: `ktag ${FEED_KIND_CLASS[f.kind]}` }, f.kind),
      showBlock && f.block ? h('span', { class: 'btag' }, f.block) : null,
      f.rental ? h('span', { class: 'rent-tag' }, '임대') : null),
    h('span', { class: 'tl-title' }, f.title),
    sourceLine(f, 'tl-src'));
}

