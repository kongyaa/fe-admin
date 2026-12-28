// 분양 예정 지도: 정적 사이트 스크립트의 시작점(프레임워크·빌드 단계 없음).
// projects.json 하나만 읽어 화면을 그린다. 순수 함수는 core·rent-core·calendar-core·home-core 에 있고 여기서 모두 다시 내보내 node --test 로 검사한다
// (DOM 이 없으면 화면 코드는 실행하지 않는다). 화면은 page-*.js, 주소와 기록은 nav.js, 머리말은 header.js.

import {
  DEFAULT_STAGES, buildSearchIndex, cleanCalendar, cleanFeed, cleanWatchlist, dataFile, kstYmd, monthLabel, readSeen, readVisit, safeHttpUrl, searchText,
  stageGroup, stampLabel, stampLine, toYm, visibleFeed, visitBaseline, writeSeen, writeVisit,
} from './core.js';
import { calendarEvents, cleanCond, readCond, writeCond } from './calendar-core.js';
import { readStars, sortByTiming, stories, townPlan } from './home-core.js';
import { cleanRentals } from './rent-core.js';
import { $, announce, extLink, h, state, storageOf, wideQuery } from './ui.js';
import { leaveView, onDraw, openLink, rememberPlace, route, syncFromHash } from './nav.js';
import { closeSearch, closeSheet, initHeader, initTheme } from './header.js';
import { renderHome, renderHomeCond } from './page-home.js';
import { renderSchedule, renderScheduleBody } from './page-schedule.js';
import { renderNews, setNewsKind, showMoreNews, toggleOnlyNew, unseenStories } from './page-news.js';
import {
  clearQuery, pickGu, pickProject, prepareRegion, renderAll, renderCandidates, renderRegion, resetFilters, setFilter, setListGu, showMoreAll, toggleBig, toggleGroup, toggleStar,
} from './page-region.js';
import { pickBlock, renderProject, renderTown, showBlock, syncStar } from './page-detail.js';
import { pickRent, renderRent, setRentFilter, setRentMonth, showAllRentRows, showRent } from './page-rent.js';

export * from './core.js';
export * from './rent-core.js';
export * from './calendar-core.js';
export * from './home-core.js';

// --- 불러오기·새로고침 ---------------------------------------------------------

async function fetchData(bust) {
  const file = dataFile(location.search);
  const res = await fetch(bust ? `${file}?ts=${Date.now()}` : file, { cache: bust ? 'no-store' : 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error('JSON 형식 오류');
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.projects)) throw new Error('projects 항목 없음');
  return data;
}

// 이 스크립트가 처음부터 찾는 칸. 하나라도 없으면 브라우저가 저장해 둔 다른 판의 index.html 이다
export const PAGE_PARTS = Object.freeze([
  'announce', 'app', 'bell', 'bell-badge', 'menu-btn', 'menu-close', 'menu-sheet', 'q', 'refresh', 'refresh-text', 'sample-banner', 'search', 'search-back', 'search-empty',
  'search-pop', 'search-results', 'sheet-backdrop', 'sheet-refresh', 'sheet-stamp', 'source-list', 'sources', 'stamp', 'status', 'theme', 'theme-btn', 'view',
]);

/** 화면과 스크립트의 판이 다를 때의 안내. 스스로 새로고침하지 않는다(같은 일이 되풀이될 수 있다) */
function showOutdated() {
  if ($('stamp')) $('stamp').textContent = ''; // '자료를 불러오는 중…'이 남지 않게
  const button = h('button', { type: 'button', class: 'btn' }, '새로고침');
  button.addEventListener('click', () => location.reload());
  const box = $('status') ?? document.body.insertBefore(h('div', { id: 'status' }), document.body.firstChild);
  box.className = 'status error';
  box.setAttribute('role', 'alert');
  box.hidden = false;
  box.replaceChildren(h('b', {}, '새 버전이 나왔습니다.'), h('span', {}, '새로고침해 주세요.'), h('div', {}, button));
}

async function load() {
  const status = $('status');
  status.className = 'status';
  status.setAttribute('role', 'status');
  status.replaceChildren('사업 목록을 불러오는 중…');
  status.hidden = false;
  let data;
  try {
    data = await fetchData(false);
  } catch (err) {
    showError(err instanceof Error && err.message.length < 60 ? err.message : '네트워크 오류');
    return;
  }
  try {
    start(data);
    status.hidden = true;
  } catch (err) {
    // 자료는 받았으니 연결 탓이라고 하지 않는다
    showError(err instanceof Error ? err.message.slice(0, 120) : '화면 오류', { title: '화면을 그리지 못했습니다.', advice: '새로고침하거나 잠시 뒤 다시 열어 주세요.' });
  }
}

function showError(kind, { title = '사업 목록을 불러오지 못했습니다.', advice = '연결을 확인하고 다시 시도해 주세요.' } = {}) {
  const status = $('status');
  status.className = 'status error';
  status.setAttribute('role', 'alert');
  const retry = h('button', { type: 'button', class: 'btn' }, '다시 시도');
  retry.addEventListener('click', load);
  // 파일 이름·HTTP 코드는 화면 첫 줄에 두지 않고 접힌 '자세한 오류'와 콘솔에만 남긴다
  const detail = `${dataFile(location.search)} · ${kind}`;
  console.warn(`${title} ${detail}`);
  status.replaceChildren(
    h('b', {}, title),
    h('span', {}, advice),
    h('div', {}, retry),
    h('details', { class: 'err-detail' }, h('summary', {}, '자세한 오류'), h('p', {}, detail)),
  );
  $('app').hidden = true;
  $('refresh-text').textContent = title;
}

/** 새로고침: 자료를 다시 받아 수집 시각이 바뀌었으면 다시 그리고, 새로 생긴 소식 수를 알린다 */
async function refresh() {
  if (state.refreshing) return;
  if (!state.data) {
    load();
    return;
  }
  const btn = $('refresh');
  state.refreshing = true;
  btn.setAttribute('aria-busy', 'true');
  btn.classList.add('spinning');
  $('refresh-text').textContent = '새 소식을 확인하는 중…';
  let message;
  try {
    const data = await fetchData(true);
    const before = state.data.generatedAt;
    if (data.generatedAt !== before) {
      const oldIds = new Set(state.feed.map((f) => f.id));
      start(data, { refreshed: true });
      const n = state.feed.filter((f) => !oldIds.has(f.id)).length;
      message = n ? `새 소식 ${n}건을 받았습니다 (${stampLabel(data.generatedAt) ?? '수집 시각 모름'} 수집분)`
        : `새 자료를 받았지만 새 소식은 없습니다 (${stampLabel(data.generatedAt) ?? '수집 시각 모름'} 수집분)`;
    } else {
      message = `새로 받은 소식은 없습니다 (${stampLabel(before) ?? '수집 시각 모름'} 수집분)`;
    }
  } catch {
    message = '새 소식을 받지 못했습니다. 연결을 확인하고 다시 눌러 주세요.';
  } finally {
    state.refreshing = false;
    btn.removeAttribute('aria-busy');
    btn.classList.remove('spinning');
  }
  $('refresh-text').textContent = message;
  // 알림 줄은 잠시 보이고 사라진다(화면 읽기 프로그램은 aria-live 로 바로 읽는다)
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { $('refresh-text').textContent = ''; }, 10000);
}

let refreshTimer = 0;

/** 이번 방문의 NEW 기준: 같은 탭에서 이미 정했으면 그대로, 아니면 지난 기록으로 정하고 탭에 둔다 */
function loadBaseline() {
  const session = storageOf('sessionStorage');
  const visit = readVisit(session);
  if (visit) return visit;
  const baseline = visitBaseline(readSeen(storageOf('localStorage')), state.today);
  writeVisit(session, baseline);
  return baseline;
}

function start(data, { refreshed = false } = {}) {
  state.data = data;
  state.today = kstYmd();
  state.todayYm = state.today.slice(0, 7);
  state.stages = {
    seoul: Array.isArray(data.stages?.seoul) && data.stages.seoul.length ? data.stages.seoul : DEFAULT_STAGES.seoul,
    town: Array.isArray(data.stages?.town) && data.stages.town.length ? data.stages.town : DEFAULT_STAGES.town,
  };
  const valid = data.projects.filter((p) => p && typeof p === 'object' && p.id !== undefined && p.id !== null);
  for (const p of valid) p.id = String(p.id);
  state.projects = sortByTiming(valid, state.today);
  state.byId = new Map(state.projects.map((p) => [p.id, p]));
  state.hay = new Map(state.projects.map((p) => [p.id, searchText(p)]));
  prepareRegion();
  state.feed = visibleFeed(cleanFeed(data.feed), state.today);
  state.stories = stories(state.feed, state.today);
  state.calendar = cleanCalendar(data.calendar);
  state.watch = cleanWatchlist(data.watchlist);
  state.rentals = cleanRentals(data.rentals);
  state.events = calendarEvents({ projects: state.projects, rentals: state.rentals, calendar: state.calendar });
  state.searchIndex = buildSearchIndex(state.projects, state.feed, { today: state.today, townText: (p) => townPlan(p, state.today).text });
  const local = storageOf('localStorage');
  if (!refreshed) {
    state.baseline = loadBaseline();
    state.cond = readCond(local);
    state.stars = readStars(local);
  }
  // 이번에 보여 준 소식은 다음 방문 때 새 소식이 아니다
  writeSeen(local, { ids: state.feed.map((f) => f.id), lastVisit: new Date().toISOString() });

  renderStamp();
  renderBell();
  renderSources();
  $('sample-banner').hidden = data.sample !== true;
  $('app').hidden = false;
  route(refreshed ? { rerender: true } : { fresh: true });
  // 출처로 바로 온 링크: 자료를 그린 뒤에야 자리가 정해진다
  if (!refreshed && location.hash === '#sources' && !history.state?.y) jumpTo('sources');
}

/** 메뉴 줄의 자료 기준: '정비사업 2026년 6월 자료, 공고 12-29 기준' */
function renderStamp() {
  const asOf = toYm(state.data.sources?.seoul?.asOf);
  const when = stampLabel(state.data.generatedAt);
  const line = [asOf ? `정비사업 ${monthLabel(asOf)} 자료` : null, when ? `공고 ${when.slice(0, 5)} 기준` : null].filter(Boolean).join(', ') || '자료 기준일 정보 없음';
  $('stamp').textContent = line;
  $('sheet-stamp').textContent = `${line}. ${stampLine(state.data.generatedAt)}`;
}

/** 머리말 종의 새 소식 수 */
function renderBell() {
  const n = unseenStories();
  const badge = $('bell-badge');
  badge.hidden = n === 0;
  badge.textContent = n > 99 ? '99+' : String(n);
  $('bell').setAttribute('aria-label', n ? `새 소식 ${n}건` : '소식');
}

function renderSources() {
  const s = state.data.sources ?? {};
  const items = [];
  if (s.seoul) {
    items.push(h('li', {},
      extLink(s.seoul.url, s.seoul.title || '서울 열린데이터광장 정비사업 추진현황'),
      h('span', { class: 'muted' }, ` · ${s.seoul.asOf ?? '-'} 기준`, typeof s.seoul.count === 'number' ? ` · ${s.seoul.count.toLocaleString('ko-KR')}곳` : '')));
  }
  const townSources = new Map();
  for (const p of state.projects) {
    if (stageGroup(p) !== 'town' || !Array.isArray(p.sources)) continue;
    for (const src of p.sources) {
      const url = safeHttpUrl(src?.url);
      if (url && !townSources.has(url)) townSources.set(url, src);
    }
  }
  if (s.newtowns || townSources.size) {
    items.push(h('li', {},
      h('span', {}, '경기 공공주택지구: 보도·지자체 자료로 정리한 목록'),
      h('span', { class: 'muted' }, s.newtowns?.asOf ? ` · ${s.newtowns.asOf} 확인` : '', typeof s.newtowns?.count === 'number' ? ` · ${s.newtowns.count}곳` : ''),
      townSources.size
        ? h('details', { class: 'memo' }, h('summary', {}, `출처 ${townSources.size}건 보기`),
          h('ul', {}, [...townSources.values()].map((src) => h('li', {}, extLink(src.url, src.title || src.url), src.date ? h('span', { class: 'muted' }, ` · ${src.date}`) : null))))
        : null));
  }
  const curated = s.curatedNews;
  if (curated && !curated.skipped && Number(curated.count) > 0) {
    items.push(h('li', {},
      h('span', {}, '뉴스: 보도 기사를 읽고 한 줄로 요약해 정리한 목록(원문 링크)'),
      h('span', { class: 'muted' }, curated.asOf ? ` · ${curated.asOf} 확인` : '', ` · ${Number(curated.count).toLocaleString('ko-KR')}건`)));
  }
  const naver = s.news;
  if (naver && !naver.skipped) {
    items.push(h('li', {},
      extLink('https://search.naver.com/', '네이버 뉴스 검색'),
      h('span', { class: 'muted' }, ` · 관련 소식: 제목에 사업명이 들어간 최근 2주 기사의 제목·언론사·날짜·링크만 보여 줍니다`,
        typeof naver.matched === 'number' ? ` · 이번 생성에서 ${naver.matched.toLocaleString('ko-KR')}곳` : '')));
  }
  const n = s.notices;
  items.push(h('li', {},
    extLink('https://www.applyhome.co.kr/', '청약홈 분양정보'),
    h('span', { class: 'muted' }, n?.skipped
      ? ` · 이번 생성에서는 공고 연결을 건너뜀(${n.skipped})`
      : n ? ` · 최근 공고 ${Number(n.checked ?? 0).toLocaleString('ko-KR')}건 확인, ${Number(n.linked ?? 0).toLocaleString('ko-KR')}곳 연결` : '')));
  if (state.rentals) {
    items.push(h('li', {},
      h('span', {}, '임대 공고: 서울주택도시개발공사(SH) 공고 목록, '),
      extLink('https://www.data.go.kr/data/15108420/openapi.do', '마이홈 공공주택 모집공고'),
      ', ',
      extLink('https://www.data.go.kr/data/15126474/openapi.do', '아파트 전월세 실거래가'),
      h('span', { class: 'muted' }, state.rentals.asOf ? ` · ${state.rentals.asOf} 확인` : '')));
  }
  $('source-list').replaceChildren(...items);
}

// --- 화면 그리기와 누르기 --------------------------------------------------------

function draw(r, { prev, rerender }) {
  // 같은 지구에서 블록만, 임대 화면에서 공고만 바뀐 경우는 그 부분만 바꾼다
  if (!rerender && r.kind === 'town' && prev?.kind === 'town' && prev.id === r.id) return showBlock(r.block);
  if (!rerender && r.kind === 'rent' && prev?.kind === 'rent' && state.rentals) return showRent(r.id);
  switch (r.kind) {
    case 'schedule': return renderSchedule();
    case 'region': return renderRegion(r);
    case 'list': return renderCandidates(r);
    case 'all': return renderAll(r, { rerender });
    case 'news': return renderNews();
    case 'rent': return renderRent(r.id);
    case 'town': return renderTown(r.id, r.block);
    case 'project': return renderProject(r.id);
    default: return renderHome();
  }
}

/** 모집 대상·종류: 홈의 달력과 가격, 청약 일정이 같은 값을 쓴다 */
function setCond(key, value) {
  state.cond = cleanCond({ ...state.cond, [key]: value });
  writeCond(storageOf('localStorage'), state.cond);
  if (state.route?.kind === 'schedule') renderScheduleBody();
  else renderHomeCond();
  announce($('view').querySelector('.cond > .sub')?.textContent ?? '');
}

function markAllRead() {
  state.baseline = { ids: new Set(state.feed.map((f) => f.id)), since: null, lastVisit: state.baseline.lastVisit };
  writeVisit(storageOf('sessionStorage'), state.baseline);
  state.news = { ...state.news, onlyNew: false };
  renderBell();
  renderNews();
  $('view-title').focus();
  announce('모든 소식을 읽음으로 표시했습니다');
}

function star(btn, id) {
  const saved = toggleStar(id);
  syncStar(btn, id);
  announce(`${state.stars.includes(id) ? '관심 사업에 담았습니다. 후보 목록 맨 위에서 볼 수 있습니다' : '관심 사업에서 뺐습니다'}${saved ? '' : '. 이 브라우저에는 저장되지 않습니다'}`);
}

// 단추의 data 속성 → 할 일(값, 단추)
const ACTIONS = {
  'data-cond-who': (v) => setCond('who', v),
  'data-cond-kind': (v) => setCond('kind', v),
  'data-news-kind': setNewsKind,
  'data-news-new': toggleOnlyNew,
  'data-news-read': markAllRead,
  'data-news-more': showMoreNews,
  'data-gu': pickGu,
  'data-list-big': (_, btn) => toggleBig(btn),
  'data-list-open': toggleGroup,
  'data-pick': pickProject,
  'data-star': (v, btn) => star(btn, v),
  'data-area': (v) => setFilter('area', v),
  'data-kind': (v, btn) => (btn.getAttribute('aria-disabled') === 'true' ? announce($('kind-locked-note').textContent) : setFilter('kind', v)),
  'data-when': (v) => setFilter('when', v),
  'data-all-reset': resetFilters,
  'data-all-clear-q': clearQuery,
  'data-all-more': showMoreAll,
  'data-block': (v, btn) => pickBlock(v || null, { fromCard: btn.classList.contains('bcard-hit') }),
  'data-rent': pickRent,
  'data-rent-area': (v) => setRentFilter('area', v),
  'data-rent-who': (v) => setRentFilter('who', v),
  'data-rent-month': setRentMonth,
  'data-rent-all': showAllRentRows,
};

/** 문서 안의 자리로: 주소를 바꾸지 않고 스크롤과 포커스만 옮긴다(건너뛰기 링크, 자료 출처) */
function jumpTo(id) {
  const el = $(id);
  if (!el) return;
  el.scrollIntoView({ block: 'start' });
  el.focus({ preventScroll: true });
}

function onClick(e) {
  const target = e.target instanceof Element ? e.target : null;
  if (!target || !state.data) return; // 자료가 없으면 브라우저의 보통 동작에 맡긴다
  const link = target.closest('a[data-nav], a[data-leave], a[data-jump]');
  if (link) {
    // 새 탭·새 창(수정 키, 가운데 버튼)은 브라우저에 맡긴다
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    closeSearch();
    if (link.hasAttribute('data-jump')) jumpTo(link.getAttribute('data-jump') || ($('view-title') ? 'view-title' : 'view'));
    else if (link.hasAttribute('data-leave')) leaveView(link.getAttribute('href'));
    else openLink(link.getAttribute('href'), { key: link.getAttribute('data-key') });
    return;
  }
  const btn = target.closest('button');
  const name = btn && Object.keys(ACTIONS).find((k) => btn.hasAttribute(k));
  if (name) ACTIONS[name](btn.getAttribute(name), btn);
}

let queryTimer = 0;

function onInput(e) {
  if (e.target.id !== 'all-q') return;
  clearTimeout(queryTimer);
  queryTimer = setTimeout(() => setFilter('q', e.target.value.trim()), 150);
}

function onChange(e) {
  if (e.target.id === 'list-gu') setListGu(e.target.value);
  else if (e.target.id === 'all-gu') setFilter('district', e.target.value || null);
  else if (e.target.id === 'all-stage') setFilter('stage', e.target.value);
}

function init() {
  if (PAGE_PARTS.some((id) => !$(id))) {
    showOutdated();
    return;
  }
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; // 돌아올 자리는 nav.js 가 되돌린다
  onDraw(draw);
  initTheme();
  initHeader({ refresh });
  $('refresh').addEventListener('click', refresh);
  document.addEventListener('click', onClick);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  wideQuery.addEventListener?.('change', () => renderHomeCond());
  // 뒤로·앞으로 가기(popstate)와 주소창에서 해시를 바꾼 경우(hashchange). 둘 다 와도 한 번만 바꾼다
  for (const type of ['popstate', 'hashchange']) {
    window.addEventListener(type, (e) => {
      // 화면이 바뀌면 휴대폰 검색 화면·설정 시트는 닫는다(그 위에 남지 않게, 스크롤 잠금도 풀린다)
      closeSearch({ blur: true });
      closeSheet({ restore: false });
      syncFromHash(e);
    });
  }
  // 새로 고침해도 보던 자리로
  window.addEventListener('pagehide', () => { if (state.data) rememberPlace(history.state?.key ?? null); });
  load();
}

if (typeof document !== 'undefined') init();
