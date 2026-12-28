// 분양 예정 지도 — 정적 사이트 스크립트 (프레임워크·빌드 단계 없음)
// projects.json 하나만 읽어 화면을 그린다. JSON 문자열은 모두 textContent 로 넣고 innerHTML 은 쓰지 않는다.
// 위쪽의 순수 함수는 export 해 두어 node --test 로 검사할 수 있다(DOM 이 없으면 화면 코드는 실행하지 않음).
// 화면: 첫 화면(요약판·새 소식·신도시·서울 요약·전체 사업), 지구 화면(#t=, 블록별 현황과 블록별 소식), 사업 화면(#p=), 임대 화면(#rent, #rent=<공고 id>).

import {
  PAGE_SIZE, FEED_PAGE, DEFAULT_STAGES, BUCKET_INFO, kstYmd, bucketOf, shortDistrict, stageGroup, searchText, matchesFilters,
  DEFAULT_FILTERS, AUTO_FOLD_IDS, TOWN_AREA, TOWN_AREA_LABEL, inArea, kindLocked, nextFilters, filterSummary, emptyState,
  sortProjects, safeHttpUrl, dataFile, windowRangeLabel, windowLabel, windowFactLabel, windowPrefix, entriesOf, blockKey,
  sourceOutlet, NEWS_NOTE, NEWS_CREDIT, newsMetaText, latestSale, BLOCK_STATUS_CLASS, textOrNull, cleanLinks, naturalBlock,
  blockRows, blockTotalText, blockTypeLabel, blockDateLabel, LIVE_COMPETITION_NOTE, positive, areaLabel, performancePriceText,
  competitionText, marketLines, tileStats, tileClass, tileCount, parseHash, hashFor, isStateHash, normalizeTheme, readTheme,
  writeTheme, isThemeStorageKey, applyTheme, isYmd, DOW_LABEL, stampLabel, shortDate, monthLabel, readSeen, writeSeen, visitBaseline,
  readVisit, writeVisit, isNewItem, FEED_KINDS, FEED_KIND_LABEL, FEED_KIND_CLASS, WHOLE_TOWN, cleanFeed, isNaverItem, visibleFeed,
  blockLatestText, windowBasisNote, projectNewsCount, RENTAL_SUFFIX, splitBlocks, blockSel, sameBlock, inBlock, filterFeed,
  feedKindCounts, kindBreakdown, feedSourceLabel, stageShort, receptionStages, receivingNow, sellingTowns, receivingText,
  plannedBlocks, plannedText, seoulSoon, WINNER_LABEL, calendarTone, cleanCalendar, calendarDays, calendarShort, agendaItems,
  townGroupOf, townGroupCounts, blockSteps, isTownView, townHeadline, cleanWatchlist, briefView, linkFor, routeOf, stampLine,
  liveProjectCount, isComposingKey, SEARCH_ANNOUNCE_MS, unseenCount, SEARCH_GROUPS, searchKey, buildSearchIndex, searchAll,
} from './core.js';
import {
  RENT_TITLE, RENT_EMPTY, RENT_AREAS, RENT_WHOS, RENT_MIN_AREA, RENT_ROWS, rentArea, cleanRentals, rentStampText, rentPhase,
  rentDday, rentMatches, rentGroups, rentFoldKinds, rentPick, rentRange, rentCarriedText, rentWarnings, rentWhen, rentCalText,
  rentHouseholds, rentMonths, rentDays, rentBar, rentFacts, rentUnitLines, rentPlace, rentCompare, rentCaveat, rentHanamRows,
  rentHanamText, rentSourceLabel, rentUpdateLabel, rentTile,
} from './rent-core.js';

export * from './core.js';
export * from './rent-core.js';

// ---------------------------------------------------------------------------
// 화면
// ---------------------------------------------------------------------------

// 서울 25개 구(대략 북→남, 서→동 순서)
const SEOUL_ORDER = [
  '강북구', '도봉구', '은평구', '종로구', '성북구', '노원구', '강서구', '마포구', '서대문구', '중구', '동대문구', '중랑구',
  '양천구', '영등포구', '용산구', '성동구', '광진구', '강동구', '구로구', '동작구', '서초구', '강남구', '송파구', '금천구', '관악구',
];
const SEOUL_DISTRICTS = new Set(SEOUL_ORDER);
const SOON_LIST_MAX = 8;
const GU_CHIPS_MAX = 12;
const REGION_LIST_MAX = 24;
// 이 단계부터는 분양에 가까운 단계로 막대를 칠한다(서울 단계 막대)
const NEAR_SALE_STAGE = '관리처분인가';

const state = {
  data: null,
  today: '',
  todayYm: '',
  projects: [], // 정렬된 전체 목록
  byId: new Map(),
  bucket: new Map(), // id → 구간
  hay: new Map(), // id → 검색 글자(searchText)
  stages: DEFAULT_STAGES,
  filters: { ...DEFAULT_FILTERS },
  base: [], // 구 선택을 뺀 필터 결과
  visible: [], // 구 선택까지 적용한 결과(전체 사업 목록)
  shown: PAGE_SIZE,
  feed: [],
  hasFeed: false,
  calendar: [],
  watch: [],
  baseline: { ids: null, since: null, lastVisit: null },
  feedFilter: { kind: 'all', onlyNew: false },
  feedShown: FEED_PAGE,
  soonGu: null,
  regionTown: null, // 지역 현황에서 고른 관심 지구 이름(구를 고르면 풀린다)
  searchIndex: [], // 머리말 검색 대상(buildSearchIndex)
  searchHits: [], // 지금 보이는 검색 결과
  searchActive: -1, // 키보드로 고른 결과 번호
  composing: false, // 검색창 한글 조합 중
  route: null,
  townBlock: null,
  rentals: null, // cleanRentals 결과(자료에 없으면 null)
  rent: { area: '전체', who: '전체', id: null, month: null, allRows: null }, // 임대 화면의 필터, 고른 공고, 달력의 달, 단지를 모두 펼친 공고
  quietPop: false, // toggleDistrict 가 부른 history.back() 의 popstate 인지
  refreshing: false,
};

const $ = (id) => document.getElementById(id);
const bucketFn = (p) => state.bucket.get(p.id);
const isNew = (item) => isNewItem(item, state.baseline);
const reduceMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** 안전한 DOM 생성기: 문자열 자식은 텍스트 노드, href 는 http(s) 또는 우리가 만든 '#…' 해시만 */
function h(tag, props = {}, ...children) {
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
const ICON_BACK = ['M10 3 5 8l5 5'];

/** 선 아이콘(16px, 글자색) */
function icon(paths) {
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
function extLink(url, text, props = {}) {
  const safe = safeHttpUrl(url);
  if (!safe) return h('span', {}, text);
  return h('a', { ...props, href: safe, target: '_blank', rel: 'noopener noreferrer' }, text);
}

function chip(bucket) {
  const info = BUCKET_INFO[bucket] ?? BUCKET_INFO.far;
  return h('span', { class: `chip ${info.cls}` }, info.label);
}

function fmtCount(n) {
  return typeof n === 'number' && Number.isFinite(n) ? `${n.toLocaleString('ko-KR')}세대` : '미정';
}

function placeLabel(p) {
  return [p.region, p.district].filter(Boolean).join(' ');
}

/** 소식·일정에 붙는 사업 이름: 서울은 '중랑구 중화3', 지구는 이름 */
function projectLabel(p) {
  if (!p) return null;
  return p.region === '서울' && p.district ? `${p.district} ${p.name ?? ''}` : (p.name ?? '');
}

const nameOf = (id) => state.byId.get(id)?.name ?? null;

function stagesOf(p) {
  const list = state.stages[stageGroup(p)];
  return Array.isArray(list) && list.length ? list : DEFAULT_STAGES[stageGroup(p)];
}

function announce(text) {
  $('announce').textContent = '';
  // 같은 글을 다시 알려도 읽히도록 한 박자 뒤에 넣는다(requestAnimationFrame 은 뒤에 있는 탭에서 멈추므로 setTimeout)
  setTimeout(() => { $('announce').textContent = text; }, 50);
}

/** 다시 그린 뒤에도 키보드 포커스가 같은 항목에 남도록 */
function keepFocus(container, render) {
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

/** 제목으로 화면을 옮기고 포커스(키보드·화면 읽기용) */
function jumpTo(id) {
  const el = $(id);
  if (!el) return;
  el.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
  el.focus({ preventScroll: true });
}

/** window.localStorage·sessionStorage 는 접근만으로도 예외가 날 수 있다(저장소 차단) */
function storageOf(kind) {
  try {
    return window[kind];
  } catch {
    return null;
  }
}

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

async function load() {
  const status = $('status');
  status.className = 'status';
  status.setAttribute('role', 'status');
  status.replaceChildren('사업 목록을 불러오는 중…');
  status.hidden = false;
  try {
    start(await fetchData(false));
    status.hidden = true;
  } catch (err) {
    showError(err instanceof Error && err.message.length < 60 ? err.message : '네트워크 오류');
  }
}

function showError(kind) {
  const status = $('status');
  status.className = 'status error';
  status.setAttribute('role', 'alert');
  const retry = h('button', { type: 'button', class: 'btn' }, '다시 시도');
  retry.addEventListener('click', load);
  // 파일 이름·HTTP 코드는 화면 첫 줄에 두지 않고 접힌 '자세한 오류'와 콘솔에만 남긴다
  const detail = `${dataFile(location.search)} · ${kind}`;
  console.warn(`사업 목록을 불러오지 못함: ${detail}`);
  status.replaceChildren(
    h('b', {}, '사업 목록을 불러오지 못했습니다.'),
    h('span', {}, '연결을 확인하고 다시 시도해 주세요.'),
    h('div', {}, retry),
    h('details', { class: 'err-detail' }, h('summary', {}, '자세한 오류'), h('p', {}, detail)),
  );
  $('app').hidden = true;
  $('refresh-text').textContent = '자료를 불러오지 못했습니다.';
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
  state.projects = sortProjects(valid, state.todayYm);
  state.byId = new Map(state.projects.map((p) => [p.id, p]));
  state.bucket = new Map(state.projects.map((p) => [p.id, bucketOf(p, state.todayYm)]));
  state.hay = new Map(state.projects.map((p) => [p.id, searchText(p)]));
  state.hasFeed = Array.isArray(data.feed);
  state.feed = visibleFeed(cleanFeed(data.feed), state.today);
  state.calendar = cleanCalendar(data.calendar);
  state.watch = cleanWatchlist(data.watchlist);
  state.rentals = cleanRentals(data.rentals);
  state.searchIndex = buildSearchIndex(state.projects, state.feed, { today: state.today, todayYm: state.todayYm });
  if (!refreshed) state.baseline = loadBaseline();
  // 이번에 보여 준 소식은 다음 방문 때 NEW 가 아니다
  writeSeen(storageOf('localStorage'), { ids: state.feed.map((f) => f.id), lastVisit: new Date().toISOString() });

  renderMeta();
  renderSources();
  buildStageSelect();
  $('sample-banner').hidden = data.sample !== true;
  $('app').hidden = false;

  if (!refreshed) {
    // '#gu=<구>' 링크로 들어오면 그 구를 펼친다
    const { district } = parseHash(location.hash);
    if (district && SEOUL_DISTRICTS.has(district)) state.filters = nextFilters(state.filters, 'district', district);
  }
  renderMain();
  applyFilters();
  route(refreshed ? { rerender: true } : { fresh: true });
}

/** 머리말의 수집 시각 줄(로고 아래, 휴대폰은 메뉴 줄) */
function renderMeta() {
  const line = stampLine(state.data.generatedAt);
  $('stamp').textContent = line;
  $('nav-stamp').textContent = line;
}

/** 머리말의 새 소식 수(종)와 '지금 접수 중 N곳' */
function renderHeader() {
  const n = unseenCount(state.feed, state.baseline);
  const badge = $('bell-badge');
  badge.hidden = n === 0;
  badge.textContent = n > 99 ? '99+' : String(n);
  $('bell').setAttribute('aria-label', n ? `새 소식 ${n}건` : '새 소식');
  const live = liveProjectCount(state.projects, state.today);
  const link = $('nav-live');
  link.hidden = live === 0;
  link.replaceChildren(h('span', { class: 'live-dot', 'aria-hidden': 'true' }), `지금 접수 중 ${live}곳`);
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
        ? h('ul', {}, [...townSources.values()].map((src) => h('li', {}, extLink(src.url, src.title || src.url), src.date ? h('span', { class: 'muted' }, ` · ${src.date}`) : null)))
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

function buildStageSelect() {
  const select = $('f-stage');
  const groups = [
    ['seoul', '서울 재개발·재건축'],
    ['town', '경기 공공주택지구'],
  ];
  select.replaceChildren(
    h('option', { value: '' }, '모든 단계'),
    ...groups.map(([key, label]) => h('optgroup', { label }, state.stages[key].map((name) => h('option', { value: `${key}:${name}` }, name)))),
  );
}

// --- 첫 화면 ----------------------------------------------------------------

function renderMain() {
  renderHeader();
  keepFocus($('dash-tiles'), renderTiles);
  keepFocus($('region-box'), renderRegion);
  renderCalendar();
  keepFocus($('feed'), renderFeed);
  keepFocus($('town-cards'), renderTownCards);
  keepFocus($('seoul-sec'), renderSeoul);
}

function renderTiles() {
  const live = receivingNow(state.projects, state.today);
  const liveCount = liveProjectCount(state.projects, state.today);
  const fresh = state.feed.filter(isNew);
  const planned = plannedBlocks(state.projects, state.today);
  const soon = seoulSoon(state.projects, bucketFn);
  const f = state.feedFilter;
  const tiles = [
    {
      key: 'live', label: '지금 접수 중', num: liveCount, unit: '곳', on: f.kind === '접수' && !f.onlyNew,
      detail: live.length ? live.map((r) => receivingText(r)).join(', ') : '오늘 접수하는 공고가 없습니다',
    },
    {
      key: 'new', label: state.baseline.ids ? '지난 방문 뒤 새 소식' : '최근 7일 새 소식', num: fresh.length, unit: '건', on: f.onlyNew,
      detail: fresh.length ? kindBreakdown(fresh) : '새로 들어온 소식이 없습니다',
    },
    {
      key: 'plan', label: '다음 예정 블록 (보도)', num: planned.length, unit: '곳', on: f.kind === '일정' && !f.onlyNew,
      detail: planned.length ? `${plannedText(planned)}. 보도만 있고 공고 전` : '보도된 다음 블록이 없습니다',
    },
    {
      key: 'soon', label: '1년 안 청약 예상', num: soon.total, unit: '곳', on: null,
      detail: soon.byDistrict.length
        ? `서울 재개발·재건축. ${soon.byDistrict.slice(0, 3).map(([d, n]) => `${shortDistrict(d)} ${n}`).join(', ')} 순`
        : '서울 재개발·재건축 중 1년 안 예상이 없습니다',
      go: '서울 목록 보기',
    },
  ];
  // 접수 중이거나 곧 접수하는 장기 임대가 있을 때만
  const rent = rentTile(state.rentals, state.today);
  if (rent) {
    tiles.push({
      key: 'rent', label: rent.soon ? (rent.open ? '접수 중·곧 접수 임대' : '곧 접수하는 임대') : '접수 중인 임대', num: rent.total, unit: '건', on: null, go: '임대 보기',
      // 'D-13'이 줄 끝에서 갈라지지 않게 공고마다 한 덩어리로
      detail: [rent.items.map((t, i) => [i ? ', ' : null, h('span', { class: 'nowrap' }, t)]), rent.more ? ` 외 ${rent.more}건` : null],
    });
  }
  $('dash-tiles').replaceChildren(...tiles.map((t) => h('button', {
    type: 'button', class: `dtile t-${t.key}`, 'data-tile': t.key, 'data-key': `tile:${t.key}`,
    'aria-pressed': t.on === null ? null : String(t.on),
  },
  h('span', { class: 'dtile-label' }, t.label),
  h('span', { class: 'dtile-num' }, h('b', {}, t.num.toLocaleString('ko-KR')), h('span', {}, t.unit)),
  h('span', { class: 'dtile-detail' }, t.detail),
  t.on === null ? h('span', { class: 'dtile-go' }, t.go) : null)));
}

function pickTile(key) {
  const f = state.feedFilter;
  if (key === 'rent') {
    openRent('tile:rent');
    return;
  }
  if (key === 'soon') {
    state.soonGu = null;
    keepFocus($('seoul-sec'), renderSeoul);
    jumpTo('seoul-title');
    return;
  }
  let on;
  if (key === 'new') {
    on = !f.onlyNew;
    state.feedFilter = { kind: 'all', onlyNew: on };
  } else {
    const kind = key === 'live' ? '접수' : '일정';
    on = !(f.kind === kind && !f.onlyNew);
    state.feedFilter = { kind: on ? kind : 'all', onlyNew: false };
  }
  state.feedShown = FEED_PAGE;
  keepFocus($('dash-tiles'), renderTiles);
  renderFeed();
  const n = filterFeed(state.feed, state.feedFilter, isNew).length;
  announce(on ? `새 소식 중 ${feedFilterName()} ${n}건` : `새 소식 전체 ${n}건`);
  if (on) jumpTo('feed-title');
}

function feedFilterName() {
  const f = state.feedFilter;
  return f.onlyNew ? '새 소식' : FEED_KIND_LABEL[f.kind] ?? '전체';
}

/** 지역 현황: 서울 25개 구 칸, 관심 지구 칸, 고른 구의 사업 목록 */
function renderRegion() {
  const stats = tileStats(state.projects, bucketFn);
  const freshProjects = new Set(state.feed.filter(isNew).map((f) => f.projectId));
  const newDistricts = new Set([...freshProjects].map((id) => state.byId.get(id)).filter((p) => p?.region === '서울').map((p) => p.district));
  $('gu-grid').replaceChildren(...SEOUL_ORDER.map((district) => {
    const st = stats.get(district) ?? { n: 0, soon: 0, mid: 0, live: 0 };
    const { main, total } = tileCount(st);
    const fresh = newDistricts.has(district);
    const label = `${district} 1년 안 ${main}곳, 전체 ${total}곳${st.live ? `, 공고 중 ${st.live}곳` : ''}${fresh ? ', 새 소식 있음' : ''}`;
    return h('button', {
      type: 'button', class: ['gu-cell', tileClass(st), total ? '' : 'zero'].filter(Boolean).join(' '),
      'data-district': district, 'data-key': `gu:${district}`, 'aria-pressed': String(state.filters.district === district), 'aria-label': label,
    },
    h('span', { class: 'gu-top' }, h('span', { class: 'gu-name' }, shortDistrict(district)), fresh ? h('span', { class: 'new-tag' }, 'NEW') : null),
    h('span', { class: 'gu-num' }, h('b', {}, String(main)), h('small', {}, `/${total}`)),
    h('span', { class: 'gu-bar', 'aria-hidden': 'true' }, h('span', { style: { width: `${total ? Math.round((main / total) * 100) : 0}%` } })),
    st.live ? h('span', { class: 'gu-live' }, '공고 중') : null);
  }));

  // 관심 지구 칸: 누르면 구처럼 골라져 아래에 지역 브리핑과 지구 화면 링크가 보인다
  $('watch-grid').replaceChildren(...watchEntries().map((w) => {
    const p = w.tracked && w.projectId ? state.byId.get(w.projectId) : null;
    const on = String(state.regionTown === w.name);
    const kind = [w.kind, w.region].filter(Boolean).join(', ');
    if (!p) {
      return h('div', { role: 'listitem' }, h('button', {
        type: 'button', class: 'watch-cell untracked', 'data-watch-town': w.name, 'data-key': `w:${w.name}`, 'aria-pressed': on,
      },
      h('span', { class: 'watch-name' }, w.name),
      h('span', { class: 'watch-kind' }, kind),
      h('span', { class: 'watch-state' }, w.tracked ? '자료 없음' : '아직 추적하지 않음')));
    }
    const head = townHeadline(p, state.calendar, state.today, state.todayYm);
    const fresh = freshProjects.has(p.id);
    return h('div', { role: 'listitem' }, h('button', {
      type: 'button', class: 'watch-cell', 'data-watch-town': w.name, 'data-key': `w:${w.name}`, 'aria-pressed': on,
    },
    h('span', { class: 'watch-top' }, h('span', { class: 'watch-name' }, w.name), fresh ? h('span', { class: 'new-tag' }, 'NEW') : null),
    h('span', { class: 'watch-kind' }, kind),
    h('span', { class: `watch-state tone-${head.tone}` }, headText(head))));
  }));
  renderRegionPanel();
}

const headText = (head) => (head.tone === 'live' && head.label === '지금 접수 중' ? `접수 중: ${head.text}` : `${head.label} ${head.text}`);

/** 관심 지구 칸 목록: 자료의 watchlist, 없으면 서울 밖 사업 */
function watchEntries() {
  return state.watch.length ? state.watch : state.projects.filter((p) => p.region !== '서울')
    .map((p) => ({ name: p.name, kind: p.subKind ?? p.kind ?? '', region: p.district ?? '', tracked: true, projectId: p.id }));
}

/** 지역 브리핑 글(briefView). 없으면 null. 글자는 모두 textContent */
function briefArticle(key) {
  const briefs = state.data?.briefs && typeof state.data.briefs === 'object' ? state.data.briefs : {};
  const v = briefView(Object.hasOwn(briefs, key) ? briefs[key] : null, state.data?.generatedAt);
  if (!v) return null;
  return h('article', { class: 'brief', 'aria-label': '지역 브리핑' },
    h('span', { class: 'brief-eyebrow' }, v.eyebrow),
    h('h4', { class: 'brief-head' }, v.headline),
    v.paras.map((para) => h('p', { class: 'brief-para' }, para.map((seg) => {
      if (seg.note) return h('sup', { class: 'brief-note' }, h('span', { class: 'visually-hidden' }, '출처 '), seg.text);
      return seg.bold ? h('b', {}, seg.text) : seg.text;
    }))),
    v.foot.length ? h('ol', { class: 'brief-foot', 'aria-label': '출처' }, v.foot.map((f) => h('li', {}, f.url ? extLink(f.url, f.label) : f.label))) : null,
    v.basis ? h('p', { class: 'brief-basis' }, v.basis) : null);
}

/** 고른 관심 지구: 제목, 지역 브리핑, 지구(사업) 화면 링크 */
function renderTownPanel(panel, name) {
  const w = watchEntries().find((x) => x.name === name);
  const p = w?.tracked && w.projectId ? state.byId.get(w.projectId) : null;
  const town = p ? isTownView(p) : false;
  let note = '아직 출처가 있는 일정 자료를 모으지 않았습니다. 신도시 목록에 추가하면 브리핑과 블록, 뉴스가 여기에 나옵니다.';
  if (p) note = town ? '블록별 현황과 블록별 뉴스는 지구 화면에서 봅니다.' : '단계와 소식은 사업 화면에서 봅니다. 블록은 지구계획 승인 뒤 정해집니다.';
  const head = p ? townHeadline(p, state.calendar, state.today, state.todayYm) : null;
  const link = p ? h('ul', { class: 'rp-list' }, h('li', {}, h('a', {
    class: 'rp-item', href: linkFor(p, { district: state.filters.district }), 'data-nav': '', 'data-key': `rp:${p.id}`, 'data-back': '첫 화면으로',
  },
  h('span', { class: 'rp-name' }, town ? `${name} 블록별 현황` : `${name} 사업 화면`),
  h('span', { class: `rp-when tone-${head.tone}` }, headText(head)),
  h('span', { class: 'rp-meta' }, [w.kind, p.stage].filter(Boolean).join(', '))))) : null;
  panel.hidden = false;
  panel.replaceChildren(...[
    h('div', { class: 'rp-head' },
      h('h3', { id: 'rp-title', tabindex: '-1' }, name),
      h('button', { type: 'button', class: 'linkish', 'data-close-region': '', 'data-key': 'rp-close' }, '닫기')),
    p ? briefArticle(p.id) : null,
    h('p', { class: 'note' }, note),
    link,
  ].filter(Boolean));
}

function renderRegionPanel() {
  const panel = $('region-panel');
  const district = state.filters.district;
  if (!district && state.regionTown) {
    renderTownPanel(panel, state.regionTown);
    return;
  }
  if (!district) {
    panel.hidden = true;
    panel.replaceChildren();
    return;
  }
  const all = state.projects.filter((p) => p.district === district && p.region === '서울');
  const soon = all.filter((p) => ['live', 'soon'].includes(state.bucket.get(p.id))).length;
  const shown = all.slice(0, REGION_LIST_MAX);
  panel.hidden = false;
  panel.replaceChildren(...[
    h('div', { class: 'rp-head' },
      h('h3', { id: 'rp-title', tabindex: '-1' }, `${district} 정비사업 ${all.length}곳 중 1년 안 ${soon}곳`),
      h('button', { type: 'button', class: 'linkish', 'data-close-region': '', 'data-key': 'rp-close' }, '닫기')),
    briefArticle(district),
    h('p', { class: 'note' }, all.length
      ? '예상 시기가 빠른 순입니다. 누르면 사업 화면으로 갑니다.'
      : '이 구에는 지금 자료에 잡힌 정비사업이 없습니다.'),
    all.length ? h('ul', { class: 'rp-list' }, shown.map((p) => {
      const bucket = state.bucket.get(p.id);
      return h('li', {}, h('a', {
        class: 'rp-item', href: linkFor(p, { district }), 'data-nav': '', 'data-key': `rp:${p.id}`, 'data-back': `${district} 사업 목록으로`,
      },
      h('span', { class: 'rp-name' }, p.name ?? ''),
      h('span', { class: `rp-when when-${bucket}` }, bucket === 'live' ? '공고 중' : windowLabel(p, state.todayYm)),
      h('span', { class: 'rp-meta' }, [p.kind, p.stage].filter(Boolean).join(', '))));
    })) : null,
    all.length > shown.length
      ? h('button', { type: 'button', class: 'btn ghost', 'data-show-list': '' }, `${shortDistrict(district)} 사업 ${all.length}곳 모두 목록에서 보기`)
      : null,
  ].filter(Boolean));
}

function renderCalendar() {
  const days = calendarDays(state.calendar, state.today);
  const name = (id) => nameOf(id);
  $('cal').replaceChildren(...days.map((d) => h('li', {
    class: ['cal-day', d.isToday ? 'today' : '', d.weekend ? 'weekend' : '', d.dow === 0 ? 'sun' : ''].filter(Boolean).join(' '),
  },
  h('span', { class: 'cal-num' }, d.label),
  h('span', { class: 'cal-dow' }, d.isToday ? '오늘' : DOW_LABEL[d.dow]),
  d.events.map((e) => h('span', {
    class: `cal-ev ev-${calendarTone(e)}`, title: [nameOf(e.projectId), e.block, e.label, e.title].filter(Boolean).join(' '),
  }, calendarShort(e, name))))));
  const agenda = agendaItems(days, name);
  $('agenda').replaceChildren(...(agenda.length
    ? agenda.map((a) => h('li', {}, h('b', {}, a.date), ` ${a.text}`))
    : [h('li', { class: 'muted' }, '앞으로 3주 안에 잡힌 청약 일정이 없습니다.')]));
}

// --- 새 소식 -------------------------------------------------------------------

function renderFeed() {
  const f = state.feedFilter;
  const counts = feedKindCounts(state.feed);
  const freshN = state.feed.filter(isNew).length;
  const badge = $('new-badge');
  badge.hidden = freshN === 0;
  badge.textContent = `${freshN}건`;
  $('mark-read').hidden = freshN === 0;

  $('feed-kinds').replaceChildren(
    ...['all', ...FEED_KINDS].map((k) => h('button', {
      type: 'button', class: 'fchip', 'data-kind': k, 'data-key': `kind:${k}`, 'aria-pressed': String(f.kind === k && !f.onlyNew),
    }, FEED_KIND_LABEL[k], h('span', { class: 'fchip-n' }, String(counts[k])))),
    h('button', {
      type: 'button', class: 'fchip only-new', 'data-only-new': '', 'data-key': 'only-new', 'aria-pressed': String(f.onlyNew),
    }, '새 소식만', h('span', { class: 'fchip-n' }, String(freshN))),
  );

  const list = filterFeed(state.feed, f, isNew);
  const shown = list.slice(0, state.feedShown);
  const box = $('feed-list');
  if (!state.feed.length) {
    box.replaceChildren(h('li', { class: 'feed-empty' }, state.hasFeed
      ? '최근 400일 안에 모은 소식이 없습니다.'
      : '이 자료에는 새 소식 목록이 없습니다. 자료를 새로 만들면 나타납니다.'));
  } else if (!list.length) {
    box.replaceChildren(h('li', { class: 'feed-empty' },
      h('p', {}, f.onlyNew ? '지난 방문 뒤 새로 들어온 소식이 없습니다.' : `${FEED_KIND_LABEL[f.kind]} 소식이 없습니다.`),
      h('button', { type: 'button', class: 'btn', 'data-feed-reset': '' }, '모든 소식 보기')));
  } else {
    box.replaceChildren(...shown.map(feedRow));
  }
  const more = $('feed-more');
  const rest = list.length - shown.length;
  more.hidden = rest <= 0;
  more.textContent = `더 보기 (${Math.min(FEED_PAGE, rest)}건 더 · ${shown.length}/${list.length})`;
}

/** 새 소식 한 줄: 날짜·종류 | NEW·사업·블록, 요약, 출처 */
function feedRow(f) {
  const p = state.byId.get(f.projectId);
  const fresh = isNew(f);
  return h('li', { class: `frow${fresh ? ' is-new' : ''}` },
    h('div', { class: 'frow-when' },
      h('span', { class: 'frow-date' }, shortDate(f.date, state.today)),
      h('span', { class: `ktag ${FEED_KIND_CLASS[f.kind]}` }, f.kind)),
    h('div', { class: 'frow-body' },
      h('span', { class: 'frow-meta' },
        fresh ? h('span', { class: 'new-tag' }, 'NEW') : null,
        p ? h('a', {
          class: 'frow-proj', href: linkFor(p, { block: itemBlockSel(f, p), district: state.filters.district }), 'data-nav': '', 'data-key': `f:${f.id}`, 'data-back': '새 소식으로',
        }, projectLabel(p)) : null,
        f.block ? h('span', { class: 'btag' }, f.block) : null,
        f.rental ? h('span', { class: 'rent-tag' }, '임대') : null),
      h('span', { class: 'frow-title' }, f.title),
      sourceLine(f, 'frow-src')));
}

/** 소식의 출처 줄: '메트로신문 2026-11-03'(링크), 지역지면 꼬리표. 네이버 관련 소식은 '언론사 · 날짜'(원문 링크)와 '검색: NAVER' */
function sourceLine(f, cls) {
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
function itemBlockSel(f, p) {
  const first = f.block ? f.block.split(/[·,/]/)[0].trim() : null;
  if (!first || !isTownView(p)) return null;
  return f.rental && splitBlocks(blockRows(p, state.today)).has(blockKey(first)) ? `${first}${RENTAL_SUFFIX}` : first;
}

/** 지구·사업 화면의 소식 줄(세로 선 위 점) */
function timelineItem(f, { showBlock = true } = {}) {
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

function markAllRead() {
  state.baseline = { ids: new Set(state.feed.map((f) => f.id)), since: null, lastVisit: state.baseline.lastVisit };
  writeVisit(storageOf('sessionStorage'), state.baseline);
  if (state.feedFilter.onlyNew) state.feedFilter = { kind: 'all', onlyNew: false };
  renderMain();
  if (state.route?.kind !== 'main') route({ rerender: true });
  $('feed-title').focus();
  announce('모든 소식을 읽음으로 표시했습니다');
}

/** 블록별로 분양 중인 신도시(sellingTowns): 접수 중인 지구 먼저, 그다음 다음 블록 예상 시기 순 */
function renderTownCards() {
  const towns = sellingTowns(state.projects, state.today);
  if (!towns.length) {
    $('town-cards').replaceChildren(h('p', { class: 'note' }, '지금 블록별로 분양 중인 신도시가 없습니다.'));
    return;
  }
  $('town-cards').replaceChildren(...towns.map((p) => {
    const rows = isTownView(p) ? blockRows(p, state.today) : [];
    const groups = townGroupCounts(rows);
    const blocks = new Set(rows.map((r) => blockKey(r.block))).size;
    const freshN = state.feed.filter((f) => f.projectId === p.id && isNew(f)).length;
    const head = townHeadline(p, state.calendar, state.today, state.todayYm);
    const meta = [placeLabel(p), typeof p.households === 'number' ? fmtCount(p.households) : null,
      blocks ? `출처가 있는 블록 ${blocks}곳` : `${p.stage ?? ''} 단계`].filter(Boolean).join(', ');
    return h('a', { class: 'tcard', href: linkFor(p, { district: state.filters.district }), 'data-nav': '', 'data-key': `tc:${p.id}`, 'data-back': '첫 화면으로' },
      h('span', { class: 'tcard-top' }, h('span', { class: 'tcard-name' }, p.name ?? ''), freshN ? h('span', { class: 'new-pill' }, `새 소식 ${freshN}`) : null),
      h('span', { class: 'tcard-meta' }, meta),
      groups.length
        ? [
          h('span', { class: 'segbar', 'aria-hidden': 'true' }, groups.map((g) => h('span', { class: `segpart g-${g.key}`, style: { flexGrow: String(g.n) } }))),
          h('span', { class: 'seglegend' }, groups.map((g) => h('span', {}, h('span', { class: `key g-${g.key}`, 'aria-hidden': 'true' }), `${g.label} ${g.n}`))),
        ]
        : h('span', { class: 'seglegend muted' }, isTownView(p) ? '출처가 있는 블록 정보가 아직 없습니다' : '블록 정보 없음 (블록은 지구계획 승인 뒤 정해짐)'),
      h('span', { class: `tcard-next tone-${head.tone}` }, `${head.label} ${head.text}`));
  }));
}

// --- 서울 요약 -----------------------------------------------------------------

function renderSeoul() {
  const seoul = state.projects.filter((p) => p.region === '서울');
  const src = state.data.sources?.seoul;
  $('seoul-title').textContent = `서울 재개발·재건축 ${seoul.length.toLocaleString('ko-KR')}곳`;
  $('seoul-asof').textContent = src?.asOf ? `서울시 정비사업 추진현황 ${monthLabel(src.asOf)} 기준 (분기마다 갱신)` : '서울시 정비사업 추진현황';

  const stages = state.stages.seoul;
  const counts = stages.map((name) => ({ name, n: seoul.filter((p) => p.stage === name).length }));
  const max = Math.max(1, ...counts.map((c) => c.n));
  const near = stages.indexOf(NEAR_SALE_STAGE);
  const pipe = $('pipe');
  pipe.setAttribute('aria-label', `단계별 사업 수: ${counts.map((c) => `${c.name} ${c.n}곳`).join(', ')}`);
  pipe.replaceChildren(...counts.map((c, i) => h('div', { class: 'pipe-col' },
    h('div', { class: 'pipe-box' }, h('span', { class: `pipe-bar${near >= 0 && i >= near ? ' near' : ''}`, style: { height: `${Math.round((c.n / max) * 100)}%` } })),
    h('span', { class: 'pipe-n' }, String(c.n)),
    h('span', { class: 'pipe-name' }, c.name))));

  const soonAll = seoul.filter((p) => ['live', 'soon'].includes(state.bucket.get(p.id)));
  const gu = state.soonGu;
  const soon = gu ? soonAll.filter((p) => p.district === gu) : soonAll;
  $('soon-title').textContent = `1년 안에 청약이 예상되는 사업 ${soonAll.length}곳${gu ? ` 중 ${gu} ${soon.length}곳` : ''}`;
  $('soon-list').replaceChildren(...(soon.length ? soon.slice(0, SOON_LIST_MAX).map((p) => {
    const bucket = state.bucket.get(p.id);
    return h('li', {}, h('a', { class: 'soon-item', href: linkFor(p, { district: state.filters.district }), 'data-nav': '', 'data-key': `soon:${p.id}`, 'data-back': '서울 목록으로' },
      h('span', { class: 'soon-name' }, p.name ?? ''),
      h('span', { class: `soon-when when-${bucket}` }, bucket === 'live' ? '공고 중' : (windowRangeLabel(p, state.todayYm) ?? '')),
      h('span', { class: 'soon-meta' }, [p.district, p.kind].filter(Boolean).join(' ') + (p.stage ? `, ${p.stage}` : '')),
      p.windowBasis ? h('span', { class: 'soon-basis' }, p.windowBasis) : null));
  }) : [h('li', { class: 'note' }, '1년 안에 청약이 예상되는 사업이 없습니다.')]));
  const moreSoon = $('soon-all');
  moreSoon.hidden = soon.length <= SOON_LIST_MAX;
  moreSoon.textContent = `${gu ? `${gu} ` : ''}1년 안 사업 ${soon.length}곳 모두 목록에서 보기`;

  const top = seoulSoon(state.projects, bucketFn).byDistrict.slice(0, GU_CHIPS_MAX);
  $('gu-chips').replaceChildren(...top.map(([d, n]) => h('button', {
    type: 'button', class: 'fchip', 'data-soon-gu': d, 'data-key': `sg:${d}`, 'aria-pressed': String(gu === d),
  }, d, ' ', h('b', {}, String(n)))));
}

function pickSoonGu(district) {
  state.soonGu = state.soonGu === district ? null : district;
  keepFocus($('seoul-sec'), renderSeoul);
  announce($('soon-title').textContent);
}

/** '모두 목록에서 보기': 전체 사업 목록을 서울·1년 안(골랐으면 그 구)으로 좁혀 보여 준다 */
function showSoonInList() {
  let f = nextFilters(DEFAULT_FILTERS, 'area', '서울');
  f = nextFilters(f, 'when', '12');
  state.filters = { ...f, district: state.soonGu ?? null };
  applyFilters();
  writeMainHash();
  jumpTo('list-title');
}

// --- 전체 사업 목록(필터) ---------------------------------------------------------

function applyFilters({ keepPage = false } = {}) {
  const { district, ...rest } = state.filters;
  state.base = state.projects.filter((p) => matchesFilters(p, rest, state.todayYm, state.bucket.get(p.id), state.hay.get(p.id)));
  state.visible = district ? state.base.filter((p) => p.district === district) : state.base;
  if (!keepPage) state.shown = PAGE_SIZE;
  syncFilterControls();
  keepFocus($('list'), renderList);
  keepFocus($('region-box'), renderRegion);
}

function syncFilterControls() {
  for (const btn of document.querySelectorAll('[data-filter]')) {
    btn.setAttribute('aria-pressed', String(state.filters[btn.dataset.filter] === btn.dataset.value));
  }
  // 경기·인천은 공공주택지구뿐이라 유형(재개발·재건축)을 고를 수 없다
  const locked = kindLocked(state.filters);
  // disabled 대신 aria-disabled: 포커스가 남고 화면 읽기 프로그램이 이유(kind-locked-note)를 읽는다. 누르면 nextFilters 가 무시한다
  for (const btn of document.querySelectorAll('[data-filter="kind"]')) {
    if (locked) {
      btn.setAttribute('aria-disabled', 'true');
      btn.setAttribute('aria-describedby', 'kind-locked-note');
    } else {
      btn.removeAttribute('aria-disabled');
      btn.removeAttribute('aria-describedby');
    }
  }
  $('f-stage').value = state.filters.stage;
  if ($('f-q').value !== state.filters.q) $('f-q').value = state.filters.q;
  $('filters-summary').textContent = filterSummary(state.filters);
}

function setFilter(key, value) {
  state.filters = nextFilters(state.filters, key, value);
  applyFilters();
  writeMainHash();
}

function resetFilters() {
  state.filters = { ...DEFAULT_FILTERS };
  applyFilters();
  writeMainHash();
  announce(`필터 초기화, ${state.visible.length}곳`);
}

function clearQuery() {
  state.filters = nextFilters(state.filters, 'q', '');
  applyFilters();
  $('list-title').focus({ preventScroll: true });
  announce(`검색어를 지웠습니다, ${state.visible.length}곳`);
}

function listItem(p) {
  const range = windowRangeLabel(p, state.todayYm);
  const sold = stageGroup(p) === 'town' ? latestSale(p) : null;
  const news = projectNewsCount(state.feed, p.id);
  return h('a', {
    class: 'item', href: linkFor(p, { district: state.filters.district }), 'data-nav': '', 'data-key': `li:${p.id}`, 'data-back': '사업 목록으로',
  },
  h('span', { class: 'item-name' }, p.name ?? ''),
  chip(state.bucket.get(p.id)),
  h('span', { class: 'meta' },
    h('span', {}, p.kind ?? ''),
    h('span', {}, p.region === '서울' ? shortDistrict(p.district) : placeLabel(p)),
    h('span', {}, p.stage ?? ''),
    range ? h('span', {}, `${windowPrefix(p)} ${range}`) : null,
    sold ? h('span', {}, `최근 분양 ${sold}`) : null,
    news ? h('span', {}, `소식 ${news}`) : null));
}

/** 결과가 없을 때의 안내 하나: 걸린 조건과 되돌릴 버튼 */
function emptyBlock() {
  const e = emptyState(state.filters);
  return h('div', { class: 'no-results' },
    h('p', { class: 'no-results-title' }, e.title),
    e.conditions.length ? h('p', { class: 'note' }, `걸린 조건: ${e.conditions.join(' · ')}`) : null,
    e.clearQuery || e.reset
      ? h('div', { class: 'no-results-actions' },
        e.clearQuery ? h('button', { type: 'button', class: 'btn', 'data-empty': 'clear-q' }, '검색어 지우기') : null,
        e.reset ? h('button', { type: 'button', class: e.clearQuery ? 'btn ghost' : 'btn', 'data-empty': 'reset' }, '필터 초기화') : null)
      : null);
}

function renderList() {
  const f = state.filters;
  const total = state.visible.length;
  const shown = state.visible.slice(0, state.shown);
  const areaLabel = f.area === '서울' ? '서울 사업' : f.area === TOWN_AREA ? TOWN_AREA_LABEL : '전체 사업';
  $('list-title').textContent = f.district ? `${f.district} 사업` : areaLabel;
  $('list-count').textContent = `${total.toLocaleString('ko-KR')}곳`;
  $('clear-district').hidden = !f.district;
  $('list').replaceChildren(...(total ? shown.map(listItem) : [emptyBlock()]));
  const more = $('more');
  const rest = total - shown.length;
  more.hidden = rest <= 0;
  more.textContent = `더 보기 (${Math.min(PAGE_SIZE, rest)}곳 더 · ${shown.length}/${total})`;
}

function showMore() {
  const first = state.shown;
  state.shown += PAGE_SIZE;
  renderList();
  const el = $('list').children[first];
  if (el) el.focus();
  else $('list-title').focus?.();
}

function showMoreFeed() {
  const first = state.feedShown;
  state.feedShown += FEED_PAGE;
  renderFeed();
  const link = $('feed-list').children[first]?.querySelector('a, button');
  if (link) link.focus();
}

// --- 주소 기록(뒤로 가기)과 화면 바꾸기 --------------------------------------------

/** 첫 화면 상태(구 선택)를 주소에 바꿔 쓴다(기록을 늘리지 않음) */
function writeMainHash() {
  if (state.route?.kind !== 'main') return;
  const hash = hashFor({ district: state.filters.district });
  if (hash === location.hash || (!hash && !location.hash)) return;
  history.replaceState(history.state, '', hash || `${location.pathname}${location.search}`);
}

/**
 * 사업·지구 화면으로 간다: 지금 기록에 돌아올 자리(data-key)를 남기고 새 기록을 쌓는다.
 * 휴대폰 뒤로 가기·'← …으로'가 사이트를 떠나지 않고 누른 자리로 돌아온다.
 */
/** replace: 지금 기록(휴대폰 검색 화면의 기록)을 이 화면 기록으로 바꿔 쓴다(뒤로 가기 한 번에 그 앞 화면으로) */
function openLink(href, { key = null, back = null, replace = false } = {}) {
  // 첫 화면에서 펼친 구는 돌아올 때 그대로 펼쳐 두도록 주소에 함께 담는다
  const parsed = { ...parseHash(href), district: state.filters.district };
  const url = hashFor(parsed) || `${location.pathname}${location.search}`;
  const entry = { pushed: 'view', back: back ?? '첫 화면으로', fromMain: state.route?.kind === 'main' };
  if (replace) history.replaceState(entry, '', url);
  else {
    if (state.route?.kind === 'main') history.replaceState({ ...(history.state ?? {}), returnKey: key }, '');
    history.pushState(entry, '', url);
  }
  route();
}

/** '← …으로': 우리가 쌓은 기록이면 브라우저 뒤로 가기와 같게, 아니면(링크로 바로 들어옴) 첫 화면으로 바꿔 쓴다 */
function leaveView() {
  if (history.state?.pushed === 'view') {
    history.back();
    return;
  }
  history.replaceState(null, '', hashFor({ district: state.filters.district }) || `${location.pathname}${location.search}`);
  route();
}

/** 지금 주소에 맞는 화면을 그린다. 같은 화면이면 다시 그리지 않는다(rerender 면 다시) */
function route({ fresh = false, rerender = false } = {}) {
  const parsed = parseHash(location.hash);
  const r = routeOf(parsed, (id) => isTownView(state.byId.get(id)));
  const prev = state.route;
  state.route = r;
  const view = $('view');
  for (const a of document.querySelectorAll('.top-nav a[href="#rent"], .sheet-nav a[href="#rent"]')) {
    if (r.kind === 'rent') a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  if (r.kind === 'main') {
    view.hidden = true;
    view.replaceChildren();
    $('main-view').hidden = false;
    document.title = '분양 예정 지도';
    if (prev && prev.kind !== 'main') restoreReturn();
    return;
  }
  markNav(null);
  const same = prev && prev.kind === r.kind && prev.id === r.id && !rerender;
  $('main-view').hidden = true;
  view.hidden = false;
  if (same && r.kind === 'town') {
    if (!sameBlock(state.townBlock, r.block)) {
      state.townBlock = r.block;
      keepFocus(view, () => { renderTownBlocks(); renderTownNews(); });
    }
    return;
  }
  if (same) return;
  // 임대 화면 안에서 공고만 바뀐 경우(주소를 고쳤거나 뒤로·앞으로)
  if (r.kind === 'rent' && prev?.kind === 'rent' && !rerender && state.rentals) {
    state.rent.id = r.id;
    revealRent(r.id);
    keepFocus(view, renderRentBody);
    return;
  }
  if (r.kind === 'town') renderTownView(r.id, r.block);
  else if (r.kind === 'rent') renderRentView(r.id);
  else renderProjectView(r.id);
  const name = r.kind === 'rent' ? '서울·하남 임대' : state.byId.get(r.id)?.name;
  document.title = name ? `${name} · 분양 예정 지도` : '분양 예정 지도';
  if (rerender) return;
  window.scrollTo(0, 0);
  // 새 화면의 제목으로 포커스를 옮긴다(화면 읽기 프로그램이 새 화면을 읽게). 링크로 처음 들어왔을 때는 그대로 둔다
  if (!fresh) $('view-title')?.focus({ preventScroll: true });
}

/** 첫 화면으로 돌아오면 누른 자리로 스크롤하고 포커스 */
function restoreReturn() {
  const key = history.state?.returnKey ?? null;
  const el = key ? [...$('main-view').querySelectorAll('[data-key]')].find((x) => x.getAttribute('data-key') === key) : null;
  if (el) {
    el.scrollIntoView({ block: 'center' });
    el.focus({ preventScroll: true });
  } else {
    window.scrollTo(0, 0);
  }
}

/** 뒤로·앞으로 가기(popstate)와 주소창에서 해시를 바꾼 경우(hashchange). 둘 다 와도 한 번만 바꾼다 */
function syncFromHash() {
  // 화면이 바뀌면 휴대폰 검색 화면·메뉴 시트는 닫는다(그 위에 남지 않게, 스크롤 잠금도 풀린다)
  if (typeof document !== 'undefined') {
    closeSearch({ blur: true });
    closeSheet({ restore: false });
  }
  if (!state.data || !isStateHash(location.hash)) return; // '#sources' 같은 문서 안 이동은 그대로 둔다
  const { district } = parseHash(location.hash);
  const gu = district && SEOUL_DISTRICTS.has(district) ? district : null;
  const quiet = state.quietPop;
  state.quietPop = false;
  const wasMain = state.route?.kind === 'main';
  if (gu !== state.filters.district) {
    state.filters = nextFilters(state.filters, 'district', gu);
    applyFilters();
    // 첫 화면에서 구 선택만 바뀌었으면(휴대폰 뒤로 가기) 지역 현황으로
    if (wasMain && !quiet && routeOf(parseHash(location.hash)).kind === 'main') {
      $('region-box').scrollIntoView({ block: 'start' });
    }
  }
  route();
}

/** 관심 지구 칸: 같은 지구를 다시 누르면 닫는다. 지구를 고르면 서울 구 선택은 푼다 */
function toggleTown(name) {
  const next = state.regionTown === name ? null : name;
  state.regionTown = next;
  if (state.filters.district) {
    state.filters = nextFilters(state.filters, 'district', null);
    applyFilters();
    writeMainHash();
  } else keepFocus($('region-box'), renderRegion);
  if (next && narrow.matches) {
    $('region-panel').scrollIntoView({ block: 'start' });
    $('rp-title')?.focus({ preventScroll: true });
  }
  announce(next ? `${next} 지역 브리핑을 펼쳤습니다` : '지구 브리핑을 닫았습니다');
}

/**
 * 구 칸을 누르면 그 구의 사업 목록을 펼친다(다시 누르면 접음). 좁은 화면에서는 펼칠 때 기록을 하나 남겨
 * 뒤로 가기가 목록을 접게 하고, 그 기록에서 접으면 기록을 하나 되돌린다(켜고 끄기를 반복해도 기록이 쌓이지 않게).
 */
function toggleDistrict(district) {
  const next = state.filters.district === district ? null : district;
  if (next) state.regionTown = null;
  state.filters = nextFilters(state.filters, 'district', next);
  applyFilters();
  const phone = narrow.matches;
  const url = hashFor({ district: next }) || `${location.pathname}${location.search}`;
  if (phone && !next && history.state?.pushed === 'district') {
    state.quietPop = true;
    history.back();
  } else if (phone && next && history.state?.pushed !== 'district') {
    history.pushState({ pushed: 'district' }, '', url);
  } else {
    history.replaceState(history.state, '', url);
  }
  if (next && phone) {
    $('region-panel').scrollIntoView({ block: 'start' });
    $('rp-title')?.focus({ preventScroll: true });
  }
  const n = state.projects.filter((p) => p.district === next).length;
  announce(next ? `${next} 사업 ${n}곳을 펼쳤습니다` : '구 목록을 닫았습니다');
}

const narrow = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 820px)') : { matches: false };

// --- 화면 공통 조각 ---------------------------------------------------------------

function backLink() {
  const label = history.state?.pushed === 'view' && typeof history.state.back === 'string' ? history.state.back : '첫 화면으로';
  return h('a', { class: 'back', href: hashFor({ district: state.filters.district }) || '#', 'data-leave': '' }, icon(ICON_BACK), label);
}

function sourceLink(src) {
  const label = `${sourceOutlet(src)}${src?.date ? ` ${src.date}` : ''}`;
  const url = safeHttpUrl(src?.url);
  return url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', title: src.title || null }, label) : h('span', {}, label);
}

const joinLinks = (sources) => sources.flatMap((src, i) => (i ? [' · ', sourceLink(src)] : [sourceLink(src)]));

/** 지구·사업 화면을 바꿔 그린다(없는 조각 null 은 뺀다) */
function setView(...nodes) {
  $('view').replaceChildren(...nodes.filter(Boolean));
}

/**
 * 블록 카드 안의 분양 성과: 대표 주택형 분양가, 경쟁률(출처), 주변 시세 비교(공고 당시·현재 기준)와 안내.
 * 숫자를 숨긴 항목은 사유를 보인다. 모든 글자는 텍스트 노드, 주소는 safeHttpUrl 을 거친다(h).
 */
function performanceBox(block, perf) {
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

function renderMissing(id) {
  setView(
    backLink(),
    h('header', { class: 'vhead' }, h('div', { class: 'vhead-main' },
      h('h2', { class: 'vtitle', tabindex: '-1', id: 'view-title' }, '사업을 찾지 못했습니다'),
      h('p', { class: 'note' }, `링크의 사업(${id})이 이번 자료에 없습니다. 구역 정리나 이름 변경으로 빠졌을 수 있습니다.`))));
}

// --- 지구 화면 --------------------------------------------------------------------

function renderTownView(id, block) {
  const p = state.byId.get(id);
  if (!p) {
    renderMissing(id);
    return;
  }
  state.townBlock = block ?? null;
  const rows = blockRows(p, state.today);
  const head = townHeadline(p, state.calendar, state.today, state.todayYm);
  const totalText = blockTotalText(p.blockTotal);
  const totalSrc = cleanLinks(p.blockTotal?.sources)[0] ?? null;
  const groups = townGroupCounts(rows);
  const blocks = new Set(rows.map((r) => blockKey(r.block))).size;
  setView(
    backLink(),
    h('header', { class: 'vhead' },
      h('div', { class: 'vhead-main' },
        h('p', { class: 'vmeta' }, [`${placeLabel(p)} ${p.subKind ?? p.kind ?? ''}`.trim(), typeof p.households === 'number' ? `계획 ${fmtCount(p.households)}` : null, p.stage ? `${p.stage} 단계` : null].filter(Boolean).join(', ')),
        h('h2', { class: 'vtitle', tabindex: '-1', id: 'view-title' }, p.name ?? ''),
        totalText ? h('p', { class: 'note' }, totalSrc ? extLink(totalSrc.url, totalText) : totalText) : null),
      h('div', { class: `vstatus tone-${head.tone}` },
        h('span', { class: 'vstatus-label' }, head.label),
        h('span', { class: 'vstatus-main' }, head.text),
        windowBasisNote(p) ? h('span', { class: 'vstatus-note' }, windowBasisNote(p)) : null)),
    groups.length ? h('ul', { class: 'gcounts', 'aria-label': '묶음별 블록 수' }, groups.map((g) => h('li', { class: `gc g-${g.key}` },
      h('b', {}, String(g.n)), h('span', {}, g.label)))) : null,
    h('div', { class: 'town-cols' },
      h('section', { class: 'blocks-sec', 'aria-labelledby': 'blk-title' },
        h('div', { class: 'sec-head' },
          h('h3', { id: 'blk-title' }, rows.length ? `블록 ${blocks}곳` : '블록'),
          rows.length ? h('p', { class: 'note' }, '블록을 누르면 그 블록 소식만 보입니다') : null),
        h('ul', { class: 'bgrid', id: 'bgrid' }),
        rows.length
          ? h('details', { class: 'fold note' },
            h('summary', {}, '출처로 확인한 블록만 보여 줍니다. ', h('span', { class: 'fold-more' }, '자세히')),
            h('p', {}, '사업승인 날짜는 승인일을 모르면 보도일이고, 유형이 출처에 없으면 "유형 미확인"입니다. '
              + '분양과 임대가 함께 있는 블록은 카드를 나누지만 소식은 블록 이름으로 묶습니다.'
              + (rows.some((r) => r.performance)
                ? ' 분양 성과의 시세 비교는 주변 단지 실거래로 추정한 신축 환산 값이며, 신뢰도가 낮거나 차익 공유 유형이면 숫자를 보이지 않습니다.'
                : '')
              + (totalText ? ' 위 전체 블록 수 문구는 그 출처가 보도한 수치라 카드 수와 같은 기준이 아닙니다.' : '')))
          : null),
      h('section', { class: 'tnews', 'aria-labelledby': 'tnews-title' },
        h('div', { class: 'sec-head' }, h('h3', { id: 'tnews-title', tabindex: '-1' }), h('span', { id: 'tnews-reset' })),
        h('div', { class: 'chips', id: 'tnews-chips', role: 'group', 'aria-label': '블록으로 소식 거르기' }),
        h('ol', { class: 'tline', id: 'tnews-list' }),
        h('p', { class: 'note' }, '소식은 하루 두 번 모읍니다. 뉴스 제목은 기사 내용을 요약한 것이고, 원문은 링크로 봅니다. ',
          '"검색: NAVER" 표시 기사는 언론사 제목 그대로이며 제목에서 블록 이름을 읽지 못하면 지구 전체로 묶습니다.'))),
    typeof p.notes === 'string' && p.notes.trim() ? h('details', { class: 'memo' }, h('summary', {}, '조사 메모'), h('p', {}, p.notes)) : null,
  );
  renderTownBlocks();
  renderTownNews();
}

function townProject() {
  return state.route?.kind === 'town' ? state.byId.get(state.route.id) : null;
}

function renderTownBlocks() {
  const p = townProject();
  const grid = $('bgrid');
  if (!p || !grid) return;
  const rows = blockRows(p, state.today);
  const split = splitBlocks(rows);
  const items = state.feed.filter((f) => f.projectId === p.id);
  if (!rows.length) {
    grid.replaceChildren(h('li', { class: 'note' }, '출처가 있는 블록 정보가 아직 없습니다.'));
    return;
  }
  grid.replaceChildren(...rows.map((r, i) => {
    const group = townGroupOf(r);
    const sel = blockSel(r, split);
    const mine = items.filter((f) => inBlock(f, sel, split));
    const freshN = mine.filter(isNew).length;
    const on = sameBlock(state.townBlock, sel);
    const what = [r.households !== null ? fmtCount(r.households) : null, r.rental ? '임대' : null, blockDateLabel(r) || null].filter(Boolean).join(', ');
    return h('li', { class: `bcard g-${group}${r.rental ? ' is-rent' : ''}${on ? ' is-on' : ''}` },
      h('button', {
        type: 'button', class: 'bcard-hit', 'data-block': sel, 'data-key': `b:${sel}#${i}`, 'aria-pressed': String(on),
      },
      h('span', { class: 'bcard-top' },
        h('span', { class: 'badge' }, r.block),
        h('span', { class: 'bcard-chips' }, h('span', { class: `chip ${BLOCK_STATUS_CLASS[r.status]}` }, r.status), r.rental ? h('span', { class: 'chip c-rent' }, '임대') : null)),
      h('span', { class: `bcard-title${r.type ? '' : ' muted'}` }, blockTypeLabel(r))),
      what ? h('p', { class: 'bcard-meta' }, what) : null,
      h('ol', { class: 'bsteps', 'aria-label': `${r.block} 진행` }, blockSteps(r).map((s) => h('li', { class: `st-${s.state}` },
        h('span', { class: 'visually-hidden' }, s.state === 'done' ? '지난 단계: ' : s.state === 'now' ? '지금: ' : '다음: '),
        s.label, s.date ? h('small', {}, s.date) : null))),
      r.performance ? performanceBox(r.block, r.performance) : null,
      r.note ? h('p', { class: 'bcard-note' }, r.note) : null,
      r.sources.length ? h('p', { class: 'bcard-src' }, '출처 ', joinLinks(r.sources)) : null,
      h('p', { class: 'bcard-foot' },
        h('span', { class: 'bcard-latest' }, blockLatestText(mine, state.today)),
        freshN ? h('span', { class: 'new-pill' }, `새 소식 ${freshN}`) : mine.length ? h('span', { class: 'muted' }, `소식 ${mine.length}`) : null));
  }));
}

function townNewsTitle(block, n) {
  if (block === WHOLE_TOWN) return `지구 전체 소식 ${n}건`;
  if (block) return `${block} 블록 소식 ${n}건`;
  return `지구 소식 ${n}건`;
}

function renderTownNews() {
  const p = townProject();
  if (!p || !$('tnews-list')) return;
  const sel = state.townBlock;
  const rows = blockRows(p, state.today);
  const split = splitBlocks(rows);
  const items = state.feed.filter((f) => f.projectId === p.id);
  const shown = items.filter((f) => inBlock(f, sel, split));
  $('tnews-title').textContent = townNewsTitle(sel, shown.length);
  $('tnews-reset').replaceChildren(sel ? h('button', { type: 'button', class: 'linkish', 'data-block': '', 'data-key': 'tn-reset' }, '모든 소식 보기') : '');
  const names = [];
  for (const r of rows) {
    const value = blockSel(r, split);
    if (!names.some((x) => sameBlock(x, value))) names.push(value);
  }
  for (const f of items) {
    for (const part of String(f.block ?? '').split(/[·,/]/).map((x) => x.trim()).filter(Boolean)) {
      const value = f.rental && split.has(blockKey(part)) ? `${part}${RENTAL_SUFFIX}` : part;
      if (!names.some((x) => sameBlock(x, value))) names.push(value);
    }
  }
  const chipFor = (value, label, n) => h('button', {
    type: 'button', class: 'fchip', 'data-block': value, 'data-key': `tc-chip:${value}`, 'aria-pressed': String(sameBlock(sel, value || null)),
  }, label, h('span', { class: 'fchip-n' }, String(n)));
  const whole = items.filter((f) => inBlock(f, WHOLE_TOWN)).length;
  $('tnews-chips').replaceChildren(...[
    chipFor('', '전체', items.length),
    ...[...names].sort(naturalBlock).map((b) => [b, items.filter((f) => inBlock(f, b, split)).length]).filter(([b, n]) => n > 0 || sameBlock(sel, b)).map(([b, n]) => chipFor(b, b, n)),
    whole || sel === WHOLE_TOWN ? chipFor(WHOLE_TOWN, '지구 전체', whole) : null,
  ].filter(Boolean));
  const empty = sel && sel !== WHOLE_TOWN ? (() => {
    const row = rows.find((r) => sameBlock(blockSel(r, split), sel));
    return h('li', { class: 'tl-empty' }, '이 블록으로 모은 소식이 아직 없습니다.', row?.sources.length ? [' 출처: ', joinLinks(row.sources)] : null);
  })() : h('li', { class: 'tl-empty' }, '이 지구로 모은 소식이 아직 없습니다.');
  $('tnews-list').replaceChildren(...(shown.length ? shown.map((f) => timelineItem(f, { showBlock: !sel || sel === WHOLE_TOWN })) : [empty]));
}

/** 블록 카드·칩: 같은 블록을 다시 누르면 지구 소식 전체로 */
function pickBlock(block, { fromCard = false } = {}) {
  const r = state.route;
  if (r?.kind !== 'town') return;
  const next = block && !sameBlock(state.townBlock, block) ? block : null;
  state.townBlock = next;
  state.route = { ...r, block: next };
  history.replaceState(history.state, '', hashFor({ district: state.filters.district, town: r.id, block: next }));
  keepFocus($('view'), () => {
    renderTownBlocks();
    renderTownNews();
  });
  announce($('tnews-title').textContent);
  // 휴대폰에서는 소식이 카드 아래에 있어 카드를 누르면 소식으로 내려간다
  if (fromCard && next && narrow.matches) $('tnews-title').scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
}

// --- 사업 화면 --------------------------------------------------------------------

function fact(label, value, { extra = null, muted = false } = {}) {
  return h('div', { class: 'fact' }, h('small', {}, label), h('b', { class: muted ? 'muted' : null }, value), extra ? h('span', { class: 'fact-extra' }, extra) : null);
}

/** 접수 단계와 당첨자 발표를 한 줄로: '특별공급 11-09 · 1순위 11-10 · 당첨자 발표 11-17' */
function noticeSchedule(n) {
  // '1순위 해당'·'1순위 기타'처럼 짧은 이름이 같은 단계는 한 칸으로(첫날~끝날)
  const merged = [];
  for (const s of receptionStages(n)) {
    const name = stageShort(s.name);
    const last = merged.at(-1);
    if (last && last.name === name) last.end = s.end > last.end ? s.end : last.end;
    else merged.push({ name, start: s.start, end: s.end });
  }
  const parts = merged.map((s) => `${s.name} ${s.start.slice(5)}${s.end !== s.start ? `~${s.end.slice(5)}` : ''}`);
  if (isYmd(n?.winnerDate)) parts.push(`${WINNER_LABEL} ${n.winnerDate.slice(5)}`);
  return parts.join(' · ');
}

function renderProjectView(id) {
  const p = state.byId.get(id);
  if (!p) {
    renderMissing(id);
    return;
  }
  const bucket = state.bucket.get(p.id);
  const stages = stagesOf(p);
  let idx = Number.isInteger(p.stageIndex) ? p.stageIndex : stages.indexOf(p.stage);
  if (idx < 0 || idx >= stages.length) idx = stages.indexOf(p.stage);
  const dates = p.stageDates && typeof p.stageDates === 'object' ? p.stageDates : {};
  const seoul = p.region === '서울';
  const notices = entriesOf(p.notices);
  const open = notices.filter((n) => isYmd(n.end) && n.end >= state.today);
  const kindText = p.subKind && p.subKind !== p.kind ? `${p.kind ?? ''} (${p.subKind})` : (p.kind ?? '');

  const status = p.live && open.length
    ? h('div', { class: 'vstatus tone-live' },
      h('span', { class: 'chip c-live' }, '공고 중'),
      h('span', { class: 'vstatus-main' }, `청약홈 공고 ${open[0].announceDate ?? ''}`.trim()))
    : h('div', { class: `vstatus tone-${['live', 'soon', 'mid'].includes(bucket) ? 'plan' : 'muted'}` },
      h('span', { class: 'vstatus-label' }, windowFactLabel(p)),
      h('span', { class: 'vstatus-main' }, windowLabel(p, state.todayYm)),
      chip(bucket));

  const noticeBox = open.length ? h('section', { class: 'notice-box', 'aria-labelledby': 'pj-notice' },
    h('h3', { id: 'pj-notice', class: 'visually-hidden' }, '접수 중이거나 곧 접수하는 공고'),
    open.map((n) => h('div', { class: 'notice-row' },
      h('div', { class: 'notice-text' },
        h('p', { class: 'notice-name' }, n.name || '청약 공고'),
        h('p', {}, seoul ? '이 구역의 일반분양 공고가 청약홈에 나왔습니다. 접수일과 분양가는 공고문에서 확인하세요.' : '청약홈에 공고가 나왔습니다. 접수일과 분양가는 공고문에서 확인하세요.'),
        noticeSchedule(n) ? h('p', { class: 'notice-sched' }, noticeSchedule(n)) : h('p', { class: 'notice-sched' }, `공고 ${n.announceDate ?? '-'}, 마감 ${n.end}`)),
      extLink(n.url, '청약홈 공고 보기', { class: 'btn-solid' })))) : null;

  const facts = [
    fact('총 세대', fmtCount(p.households)),
    seoul ? fact('분양 세대 (조합원 포함)', fmtCount(p.saleHouseholds)) : null,
    seoul && typeof p.rentalHouseholds === 'number' ? fact('임대', fmtCount(p.rentalHouseholds)) : null,
    typeof p.generalSupply === 'number' ? fact('일반분양', fmtCount(p.generalSupply))
      : open.length ? fact('일반분양', '공고문 확인', { muted: true }) : null,
  ].filter(Boolean);

  const last = stages.length - 1;
  const noticeOnLast = p.live && open.length && idx < last && stages[last] === '일반분양';
  const steps = h('ol', { class: 'steps', 'aria-label': '사업 단계' }, stages.map((name, i) => {
    const cls = i < idx ? 'done' : i === idx ? 'now' : noticeOnLast && i === last ? 'notice' : '';
    const date = typeof dates[name] === 'string' ? dates[name] : null;
    return h('li', { class: cls || null, 'aria-current': i === idx ? 'step' : null },
      h('span', { class: 'visually-hidden' }, i < idx ? '지난 단계: ' : i === idx ? '현재 단계: ' : '남은 단계: '),
      name,
      date ? h('small', {}, date) : i <= idx ? h('small', {}, '자료 없음') : cls === 'notice' ? h('small', {}, `공고 ${open[0].announceDate ?? ''}`) : null);
  }));

  const news = state.feed.filter((f) => f.projectId === p.id);
  const sources = entriesOf(p.sources);

  setView(
    backLink(),
    h('header', { class: 'vhead' },
      h('div', { class: 'vhead-main' },
        h('p', { class: 'vmeta' }, `${placeLabel(p)} ${kindText}`.trim()),
        h('h2', { class: 'vtitle', tabindex: '-1', id: 'view-title' }, p.name ?? ''),
        p.address || p.roadAddress
          ? h('p', { class: 'vmeta' }, p.address && p.roadAddress && p.roadAddress !== p.address ? `${p.address} (${p.roadAddress})` : (p.address || p.roadAddress))
          : null),
      status),
    noticeBox,
    h('div', { class: 'facts' }, facts),
    h('section', { class: 'steps-sec', 'aria-labelledby': 'pj-steps' },
      h('h3', { id: 'pj-steps' }, '사업 단계'),
      h('div', { class: 'steps-wrap', tabindex: '0', 'aria-label': '사업 단계, 가로로 스크롤' }, steps),
      h('p', { class: 'why' }, h('b', {}, '예상 근거 '), p.windowBasis || '근거 정보 없음')),
    h('div', { class: 'pj-cols' },
      h('section', { class: 'pj-news', 'aria-labelledby': 'pj-news' },
        h('h3', { id: 'pj-news' }, `이 사업 소식${news.length ? ` ${news.length}건` : ''}`),
        news.length ? h('ol', { class: 'tline' }, news.map((f) => timelineItem(f))) : null,
        h('p', { class: 'note' }, news.length
          ? '청약홈 공고, 단계 변경, 모은 기사를 날짜 순으로 보여 줍니다.'
          : '이 사업으로 모은 소식이 아직 없습니다. 청약홈 공고나 단계 변경이 생기면 여기에 쌓입니다.'),
        news.some(isNaverItem) ? h('p', { class: 'note news-note' }, NEWS_NOTE, ' ', h('small', { class: 'news-credit' }, NEWS_CREDIT)) : null),
      h('aside', { class: 'pj-src', 'aria-labelledby': 'pj-src' },
        h('h3', { id: 'pj-src' }, '출처와 기준일'),
        h('ul', {},
          sources.map((src) => h('li', {}, extLink(src.url, src.title || '출처'), h('span', { class: 'muted' }, ` · 기준일 ${src.date || p.asOf || '-'}`))),
          notices.map((n) => h('li', {}, extLink(n.url, n.name || '청약 공고'),
            h('span', { class: 'muted' }, [n.typeLabel, n.announceDate ? `공고 ${n.announceDate}` : null, n.end ? `마감 ${n.end}` : null].filter(Boolean).map((x) => ` · ${x}`).join('')))),
          notices.length ? null : h('li', {}, extLink('https://www.applyhome.co.kr/', '청약홈 분양정보'))),
        h('p', { class: 'note' }, '예상 시기는 단계와 인가일로 계산한 추정입니다.'))),
    typeof p.notes === 'string' && p.notes.trim() ? h('details', { class: 'memo' }, h('summary', {}, '조사 메모'), h('p', {}, p.notes)) : null,
  );
  // 단계가 많아 가로로 넘치면 현재 단계가 보이도록 스크롤, 넘칠 때만 양 끝을 흐리게(style.css .scrolls)
  const wrap = $('view').querySelector('.steps-wrap');
  const now = $('view').querySelector('.steps li.now');
  if (wrap && now && wrap.scrollWidth > wrap.clientWidth) wrap.scrollLeft = Math.max(0, now.offsetLeft - (wrap.clientWidth - now.offsetWidth) / 2);
  stepsObserver?.disconnect();
  if (wrap && typeof ResizeObserver === 'function') {
    stepsObserver = new ResizeObserver(() => wrap.classList.toggle('scrolls', wrap.scrollWidth > wrap.clientWidth + 1));
    stepsObserver.observe(wrap);
  }
}

let stepsObserver = null;

// --- 임대 화면(#rent) --------------------------------------------------------------

const RENT_HASH = '#rent';

const rentGroupsNow = () => rentGroups(state.rentals?.notices, state.today, state.rent);

function renderRentView(id) {
  const r = state.rentals;
  state.rent.id = id;
  revealRent(id);
  const seg = (label, key, options) => h('div', { class: 'seg', role: 'group', 'aria-label': label }, options.map(([value, text]) => h('button', {
    type: 'button', [`data-rent-${key}`]: value, 'data-key': `rent-${key}:${value}`, 'aria-pressed': String(state.rent[key] === value),
  }, text)));
  setView(
    backLink(),
    h('header', { class: 'vhead rent-head' },
      h('div', { class: 'vhead-main' },
        h('h2', { class: 'vtitle', tabindex: '-1', id: 'view-title' }, RENT_TITLE),
        h('p', { class: 'rent-intro' }, `전용 ${RENT_MIN_AREA}㎡ 이상 아파트가 있는 장기 거주형 공고를 먼저 보여 줍니다. 원룸형, 매입임대, 청년 전용은 아래에 접어 둡니다.`),
        r ? h('p', { class: 'note' }, rentStampText(r)) : null),
      r ? h('div', { class: 'rent-filters' }, seg('지역', 'area', RENT_AREAS), seg('신청 대상', 'who', RENT_WHOS)) : null),
    r ? h('div', { class: 'rent-body', id: 'rent-body' }) : h('p', { class: 'status' }, RENT_EMPTY),
    h('p', { class: 'note rent-foot' }, '공개 사이트라 내 소득이나 자격에 맞는지는 판단하지 않습니다. 신청 전에 공고문을 꼭 확인하세요.'),
  );
  if (r) renderRentBody();
}

/** 필터·고른 공고·달이 바뀔 때마다 다시 그리는 부분: 달력, 목록과 상세, 하남 블록 */
function renderRentBody() {
  const body = $('rent-body');
  if (!body) return;
  for (const btn of $('view').querySelectorAll('[data-rent-area], [data-rent-who]')) {
    btn.setAttribute('aria-pressed', String(state.rent.area === btn.dataset.rentArea || state.rent.who === btn.dataset.rentWho));
  }
  const groups = rentGroupsNow();
  const main = [...groups.open, ...groups.soon, ...groups.unknown];
  const { notice, missing } = rentPick(groups, state.rentals.notices, state.rent.id, state.today);
  // 하남만 볼 때 하남 공고가 없으면 블록 표만 보인다
  const showList = state.rent.area !== '하남' || main.length > 0 || groups.folded.length > 0 || missing;
  const foldWas = $('rent-folded')?.open ?? false;
  const calScroll = $('rent-cal-scroll')?.scrollLeft ?? null;
  body.replaceChildren(...[
    showList ? rentCalendar(main, notice) : null,
    showList ? h('div', { class: 'rent-cols' },
      rentList(groups, main, notice, foldWas || groups.folded.includes(notice)),
      rentDetail(notice, missing)) : null,
    state.rent.area === '서울' ? null : rentHanam(),
  ].filter(Boolean));
  const scroller = $('rent-cal-scroll');
  if (!scroller) return;
  // 고른 막대가 가로로 가려져 있으면 보이게. 같은 달을 다시 그린 것이면 보던 자리를 지킨다
  if (calScroll !== null) scroller.scrollLeft = calScroll;
  const bar = scroller.querySelector('.rcal-bar[aria-pressed="true"]') ?? scroller.querySelector('.rcal-bar');
  if (bar && (bar.offsetLeft < scroller.scrollLeft || bar.offsetLeft + bar.offsetWidth > scroller.scrollLeft + scroller.clientWidth)) {
    scroller.scrollLeft = Math.max(0, bar.offsetLeft - 16);
  }
}

/** 고른 공고가 보이게 맞춘다: 필터에 가려져 있으면(주소로 바로 온 경우) 필터를 풀고, 접수가 지금 보는 달에 없으면 그 공고의 달로 */
function revealRent(id) {
  const n = state.rentals?.notices.find((x) => x.id === id);
  if (n && !rentMatches(n, state.rent)) Object.assign(state.rent, { area: '전체', who: '전체' });
  const period = n ? rentPhase(n, state.today).period : null;
  if (period && !(state.rent.month && rentBar(n, state.rent.month))) state.rent.month = (period.start < state.today ? state.today : period.start).slice(0, 7);
}

function rentCalendar(list, current) {
  const months = rentMonths(list, state.today);
  if (!months.length) return null;
  if (!months.includes(state.rent.month)) state.rent.month = months[0];
  const ym = state.rent.month;
  const at = months.indexOf(ym);
  const days = rentDays(ym, state.today);
  const cols = { gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` };
  const bars = list.map((n) => ({ n, bar: rentBar(n, ym) })).filter((x) => x.bar);
  const step = (to, label, path) => h('button', {
    type: 'button', class: 'icon-btn', 'data-rent-month': months[to] ?? '', 'data-key': `rent-month:${label}`, 'aria-disabled': months[to] ? null : 'true',
    'aria-label': months[to] ? `${label}, ${monthLabel(months[to])}` : label,
  }, icon([path]));
  const name = `${monthLabel(ym)} 접수 일정`;
  return h('section', { class: 'box rcal', 'aria-labelledby': 'rent-cal-title' },
    h('div', { class: 'box-head' },
      h('h3', { id: 'rent-cal-title' }, name),
      h('span', { class: 'note' }, '누르면 아래에 조건이 열립니다'),
      months.length > 1 ? h('span', { class: 'rcal-nav' }, step(at - 1, '이전 달', 'M10 3 5 8l5 5'), step(at + 1, '다음 달', 'm6 3 5 5-5 5')) : null),
    h('div', { class: 'rcal-scroll', id: 'rent-cal-scroll', tabindex: '0', role: 'region', 'aria-label': `${name} 표` },
      h('div', { class: 'rcal-in' },
        h('div', { class: 'rcal-days', style: cols, 'aria-hidden': 'true' }, days.map((d) => h('span', {
          class: [d.weekend ? 'weekend' : '', d.isToday ? 'today' : ''].filter(Boolean).join(' ') || null,
        }, String(d.n)))),
        bars.map(({ n, bar }) => {
          const place = { after: `${bar.to + 1} / -1`, before: `1 / ${bar.from}`, below: '1 / -1' }[bar.label];
          return h('div', { class: `rcal-row at-${bar.label}`, style: cols },
            h('button', {
              type: 'button', class: ['rcal-bar', bar.cutStart ? 'cut-start' : '', bar.cutEnd ? 'cut-end' : ''].filter(Boolean).join(' '),
              style: { gridColumn: `${bar.from} / ${bar.to + 1}`, gridTemplateColumns: `repeat(${bar.to - bar.from + 1}, minmax(0, 1fr))` },
              'data-rent': n.id, 'data-key': `rent-bar:${n.id}`, 'aria-pressed': String(n === current),
              'aria-label': `${n.name} ${n.periods.map((p) => [n.periods.length > 1 ? p.label : null, rentRange(p)].filter(Boolean).join(' ')).join(', ')} 조건 보기`,
            }, bar.segs.map((s) => h('span', { style: { gridColumn: `${s.from - bar.from + 1} / ${s.to - bar.from + 2}` } }))),
            h('span', { class: 'rcal-label', style: { gridColumn: place }, 'aria-hidden': 'true' }, h('b', {}, n.name), ' ', h('span', { class: 'muted' }, rentCalText(n))));
        }))));
}

function rentList(groups, main, current, foldOpen) {
  const item = (n) => h('li', {}, h('button', { type: 'button', class: 'ritem', 'data-rent': n.id, 'data-key': `rent:${n.id}`, 'aria-pressed': String(n === current) },
    h('span', { class: 'ritem-top' }, h('b', { class: 'ritem-name' }, n.name), h('b', { class: `ritem-dday${groups.open.includes(n) ? ' is-open' : ''}` }, rentDday(n, state.today))),
    h('span', {}, [rentWhen(n, state.today), rentHouseholds(n)].filter(Boolean).join(' · ')),
    n.audienceText || n.audience.length ? h('span', { class: 'ritem-who' }, n.audienceText ?? n.audience.join('·')) : null,
    n.sizeOk === null ? h('span', { class: 'ritem-size' }, '면적 확인 안 됨') : null,
    n.correction ? h('span', { class: 'ritem-size' }, '정정·변경 공고 있음') : null,
    n.carried ? h('span', { class: 'ritem-size' }, rentCarriedText(n)) : null));
  const block = (title, list) => (list.length ? [h('h3', {}, title), h('ul', { class: 'rlist' }, list.map(item))] : []);
  return h('section', { class: 'rent-list', 'aria-label': '임대 공고 목록' },
    block('접수 중', groups.open), block('곧 접수', groups.soon), block('일정 확인 필요', groups.unknown),
    main.length ? null : h('p', { class: 'rent-none' }, '이 조건으로 곧 접수하는 장기 거주형 공고가 없습니다.'),
    groups.folded.length ? h('details', { class: 'rfold', id: 'rent-folded', open: foldOpen },
      h('summary', {}, `접어 둔 공고 ${groups.folded.length}건 (${rentFoldKinds(groups.folded)})`),
      h('ul', {}, groups.folded.map((n) => h('li', {}, h('button', { type: 'button', 'data-rent': n.id, 'data-key': `rent:${n.id}`, 'aria-pressed': String(n === current) },
        h('b', {}, n.name),
        h('span', {}, [rentPhase(n, state.today).state === 'open' ? '접수 중' : null, rentWhen(n, state.today), rentHouseholds(n), n.audience.join('·') || n.type].filter(Boolean).join(' · ')))))))
      : null);
}

function rentDetail(n, missing) {
  const panel = (...children) => h('section', { class: 'box rdetail', id: 'rent-detail', 'aria-labelledby': 'rent-title' }, children);
  const title = (text) => h('h3', { class: 'rdetail-title', id: 'rent-title', tabindex: '-1' }, text);
  if (missing) return panel(title('공고를 찾지 못했습니다'), h('p', {}, '링크의 공고가 이번 자료에 없습니다. 접수가 끝나 빠졌을 수 있습니다. 목록에서 다른 공고를 골라 보세요.'));
  if (!n) return null;
  const sub = n.summary ?? [n.agency, n.type, n.householdsText ?? rentHouseholds(n)].filter(Boolean).join(' · ');
  const anyPrice = n.complexes.some((c) => c.units.some((u) => u.deposit !== null || u.rent !== null));
  const anyArea = n.complexes.some((c) => c.units.some((u) => u.area !== null));
  const anyRent = n.complexes.some((c) => c.units.some((u) => positive(u.rent)));
  const priceHead = `보증금${anyRent ? '·월세' : ''}`;
  const unitHead = !anyPrice ? '전용면적' : anyArea ? `전용면적과 ${priceHead}` : priceHead;
  const rows = state.rent.allRows === n.id ? n.complexes : n.complexes.slice(0, RENT_ROWS);
  const table = n.complexes.length ? h('div', { class: 'rpart' },
    h('h4', {}, anyPrice ? '단지별 보증금' : anyArea ? '단지별 면적' : '단지'),
    h('div', { class: 'rtable-wrap', tabindex: '0', role: 'region', 'aria-label': `${n.name} 단지 표` },
      h('table', { class: 'rtable' },
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '단지'), h('th', { scope: 'col' }, unitHead), h('th', { scope: 'col', class: 'num' }, '물량'))),
        h('tbody', {}, rows.map((c) => h('tr', {},
          h('th', { scope: 'row' }, c.name, rentPlace(c) ? h('span', { class: 'rplace' }, rentPlace(c)) : null),
          h('td', {}, rentUnitLines(c.units, anyPrice).map((l) => h('span', { class: `runit${l.muted ? ' muted' : ''}` }, l.text, l.diff ? h('span', { class: 'rdiff' }, l.diff) : null))),
          h('td', { class: 'num' }, c.households !== null ? c.households.toLocaleString('ko-KR') : '-')))))),
    rows.length < n.complexes.length ? h('button', { type: 'button', class: 'linkish', 'data-rent-all': n.id, 'data-key': 'rent-all' }, `단지 ${n.complexes.length}곳 모두 보기`) : null) : null;
  const cmp = rentCompare(n);
  const conditions = n.conditions ?? n.audienceText;
  const links = [n.url ? extLink(n.url, `${n.agency ?? ''} 공고 원문`.trim(), { title: n.title }) : null, ...n.sources.map((s) => extLink(s.url, rentSourceLabel(s)))].filter(Boolean);
  return panel(
    h('div', { class: 'rdetail-head' }, title(n.name), sub ? h('p', { class: 'muted' }, sub) : null),
    rentWarnings(n).map((text) => h('p', { class: 'rwarn' }, text)),
    h('dl', { class: 'rfacts' }, rentFacts(n).map((f) => h('div', {}, h('dt', {}, f.label), h('dd', {}, f.value)))),
    table,
    cmp.lines.length || cmp.official || cmp.reason ? h('div', { class: 'rcompare' },
      h('h4', {}, '주변 전세와 비교'),
      cmp.lines.map((l) => h('p', {}, h('b', {}, l.head), h('span', {}, l.text), l.basis ? h('small', {}, l.basis) : null)),
      cmp.official ? h('p', {}, h('b', {}, cmp.official.text), h('small', {}, '출처: ', extLink(cmp.official.source.url, rentSourceLabel(cmp.official.source)))) : null,
      cmp.reason ? h('p', {}, cmp.reason) : null,
      cmp.lines.length ? h('p', { class: 'rcaveat' }, rentCaveat(n)) : null) : null,
    h('div', { class: 'rpart' }, h('h4', {}, '신청 조건'), h('p', { class: 'rcond' }, conditions ?? '신청 조건은 공고문을 확인하세요.')),
    n.sizeOk === null && !n.folded ? h('p', { class: 'rwarn' }, `단지별 면적을 아직 넣지 않아 ${RENT_MIN_AREA}㎡ 이상이 있는지 확인되지 않은 공고입니다.`) : null,
    links.length ? h('p', { class: 'rsrc' }, links.flatMap((a, i) => (i ? [' · ', a] : [a]))) : null,
    n.updates.length ? h('p', { class: 'rsrc' }, '추가 안내: ', n.updates.flatMap((s, i) => [i ? ' · ' : null, extLink(s.url, rentUpdateLabel(s), { title: s.title })])) : null);
}

function rentHanam() {
  const r = state.rentals;
  const inArea = (filter) => {
    const g = rentGroups(r.notices, state.today, filter);
    return g.open.length + g.soon.length + g.unknown.length + g.folded.length;
  };
  const rows = rentHanamRows(r.hanam, state.today);
  const towns = [...new Set(r.hanam.map((b) => textOrNull(b.town)).filter(Boolean))];
  const sources = [...new Map(r.hanam.flatMap((b) => cleanLinks([...entriesOf(b.sources), b.plan?.source])).map((s) => [s.url, s])).values()];
  return h('section', { class: 'rent-hanam', 'aria-labelledby': 'rent-hanam-title' },
    h('div', {},
      h('h3', { id: 'rent-hanam-title' }, '하남'),
      h('p', { class: 'muted' }, rentHanamText({
        total: inArea({ area: '하남' }), shown: inArea({ area: '하남', who: state.rent.who }), checked: !r.lhFailed.includes('하남'), towns,
      }))),
    rows.length ? h('div', { class: 'box rtable-wrap', tabindex: '0', role: 'region', 'aria-label': `${towns.join('·') || '하남'} 임대 블록 표` },
      h('table', { class: 'rtable rblocks' },
        h('thead', {}, h('tr', {}, ['블록', '유형', '세대', '진행'].map((t) => h('th', { scope: 'col', class: t === '세대' ? 'num' : null }, t)))),
        h('tbody', {}, rows.map((b) => h('tr', {},
          h('th', { scope: 'row' }, b.block), h('td', {}, b.type),
          h('td', { class: 'num' }, b.households !== null ? b.households.toLocaleString('ko-KR') : '-'),
          h('td', {}, b.plan ? h('b', { class: 'rplan' }, b.progress) : b.progress)))))) : null,
    h('p', { class: 'note' }, sources.length ? ['출처: ', sources.flatMap((s, i) => (i ? [', ', extLink(s.url, sourceOutlet(s), { title: s.title })] : [extLink(s.url, sourceOutlet(s), { title: s.title })])), '. '] : null,
      '감일·미사처럼 이미 입주한 단지의 예비입주자 모집은 LH 공고로 확인되면 위 목록에 보입니다. GH 등 다른 기관의 공고는 확인하지 않습니다.'));
}

/** 고른 공고를 주소에 바꿔 쓴다(기록을 늘리지 않아 뒤로 가기는 임대 화면에 오기 전으로) */
function setRentId(id) {
  state.rent.id = id;
  state.route = { kind: 'rent', id };
  history.replaceState(history.state, '', hashFor({ district: state.filters.district, rent: id ?? '' }));
}

/** 막대·목록의 공고를 고른다. 상세가 화면 밖이면(휴대폰, 긴 목록) 그 자리로 옮긴다 */
function pickRent(id) {
  if (state.route?.kind !== 'rent') return;
  setRentId(id);
  revealRent(id);
  keepFocus($('view'), renderRentBody);
  const detail = $('rent-detail');
  announce(`${$('rent-title').textContent} 조건을 열었습니다`);
  const top = detail.getBoundingClientRect().top;
  // 넓은 화면에서는 제목이 보이면 그대로 둔다(막대를 차례로 눌러 견줄 때 달력이 밀려나지 않게)
  if (top >= 0 && top < (narrow.matches ? window.innerHeight * 0.6 : window.innerHeight - 160)) return;
  detail.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
  if (narrow.matches) $('rent-title').focus({ preventScroll: true });
}

function setRentFilter(key, value) {
  state.rent[key] = value;
  // 고른 공고가 필터에 가려지면 첫 공고로
  const g = rentGroupsNow();
  if (state.rent.id && ![...g.open, ...g.soon, ...g.unknown, ...g.folded].some((n) => n.id === state.rent.id)) setRentId(null);
  keepFocus($('view'), renderRentBody);
  const main = g.open.length + g.soon.length + g.unknown.length;
  announce(`장기 거주형 공고 ${main}건${g.folded.length ? `, 접어 둔 공고 ${g.folded.length}건` : ''}`);
}

function setRentMonth(ym) {
  if (!ym) return;
  state.rent.month = ym;
  keepFocus($('view'), renderRentBody);
  announce(`${monthLabel(ym)} 접수 일정`);
}

/** 단지 표를 모두 펼치고 새로 보인 첫 줄로 포커스 */
function showAllRentRows(id) {
  state.rent.allRows = id;
  renderRentBody();
  const row = $('rent-detail')?.querySelectorAll('tbody th')[RENT_ROWS];
  if (!row) return;
  row.setAttribute('tabindex', '-1');
  row.focus();
}

/** 메뉴의 '임대'와 요약판 칸. 이미 임대 화면이면 맨 위로만 */
function openRent(key = null) {
  closeSearch();
  if (state.route?.kind === 'rent') {
    window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' });
    $('view-title')?.focus({ preventScroll: true });
    return;
  }
  openLink(RENT_HASH, { key, back: state.route?.kind === 'main' ? '첫 화면으로' : '이전 화면으로' });
}

// --- 화면 테마 ---------------------------------------------------------------

function themeDom() {
  return {
    root: document.documentElement,
    meta: document.querySelector('meta[name="color-scheme"]'),
    buttons: document.querySelectorAll('[data-theme-choice]'),
  };
}

let switchToken = 0;

/**
 * 처음 이후에 테마를 바꿀 때. 배경색만 전환 효과가 있어서 그대로 바꾸면 잠깐 글자색과 배경색이 어긋난다(어두운 글자에 어두운 배경).
 * 실제로 바뀔 때만 html.theme-switching 으로 전환 효과를 끄고, 두 프레임 뒤에 되돌린다.
 */
function switchTheme(theme) {
  const dom = themeDom();
  const t = normalizeTheme(theme);
  if (normalizeTheme(dom.root.getAttribute('data-theme')) !== t) {
    const token = ++switchToken;
    dom.root.classList.add('theme-switching');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (token === switchToken) dom.root.classList.remove('theme-switching');
    }));
  }
  return applyTheme(t, dom);
}

let storageWarned = false;

function initTheme() {
  // theme-init.js 가 먼저 붙인 값과 같지만, 버튼 상태까지 맞추려고 한 번 더 적용한다(처음에는 전환 효과를 끄지 않음)
  applyTheme(readTheme(storageOf('localStorage')), themeDom());
  // 자료를 못 불러와도 테마는 바꿀 수 있어야 하므로 아래 공통 click 처리와 따로 둔다(머리말 테마 메뉴와 휴대폰 메뉴의 버튼 모두)
  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-theme-choice]') : null;
    if (!btn) return;
    const saved = writeTheme(storageOf('localStorage'), switchTheme(btn.getAttribute('data-theme-choice')));
    if (!saved && !storageWarned) {
      storageWarned = true;
      announce('이 브라우저에는 테마 선택이 저장되지 않습니다');
    }
  });
  // 다른 탭에서 바꾸면 따라간다
  window.addEventListener('storage', (e) => {
    if (isThemeStorageKey(e.key)) switchTheme(readTheme(storageOf('localStorage')));
  });
}

// --- 머리말: 검색·메뉴·테마 메뉴 ---------------------------------------------------

const phoneQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 520px)') : { matches: false };

// 휴대폰 전체 화면 검색이나 메뉴 시트를 열면 기록을 하나 남긴다(history.state.overlay). 뒤로 가기는 그 화면을 닫는다.
// 닫은 뒤에 할 일(메뉴 링크로 이동 등)은 그 뒤로 가기가 끝난 다음에 한다.
let afterOverlayPop = null;

function pushOverlay(kind) {
  if (history.state?.overlay) return;
  history.pushState({ ...(history.state ?? {}), overlay: kind }, '');
}

/** 열어 둔 화면의 기록이 있으면 뒤로 가서 닫고(popstate 가 화면을 닫는다) then 을 부른다. 기록이 없으면 바로 */
function leaveOverlay(then = null) {
  if (history.state?.overlay) {
    afterOverlayPop = then;
    history.back();
    return true;
  }
  then?.();
  return false;
}

// 검색 화면·메뉴 시트가 떠 있는 동안 뒤의 화면은 inert(누르거나 읽히지 않게)
function setBackgroundInert(on, keep) {
  const parts = [$('app'), $('status'), $('sources'), document.querySelector('.skip'), document.querySelector('.top-nav'),
    $('disclaimer'), $('refresh-text'), document.querySelector('.brand'), document.querySelector('.top-actions'), $('search')];
  for (const el of parts) {
    if (!el || el === keep) continue;
    if (on) el.setAttribute('inert', '');
    else el.removeAttribute('inert');
  }
}

/** 휴대폰 전체 화면 검색을 연다(대화상자처럼: 기록 남김, 뒤 화면 inert) */
function openSearchOverlay() {
  if (document.body.classList.contains('search-open')) return;
  const box = $('search');
  document.body.classList.add('search-open');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', '검색');
  setBackgroundInert(true, box);
  pushOverlay('search');
}

/** 검색 결과 상자를 닫는다(휴대폰 전체 화면 검색이면 그 화면도). 기록은 건드리지 않는다 */
function closeSearch({ blur = false, clear = false } = {}) {
  const input = $('q');
  state.searchActive = -1;
  $('search-pop').hidden = true;
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
  if (clear) input.value = '';
  if (document.body.classList.contains('search-open')) {
    document.body.classList.remove('search-open');
    const box = $('search');
    box.removeAttribute('role');
    box.removeAttribute('aria-modal');
    box.removeAttribute('aria-label');
    setBackgroundInert(false);
  }
  if (blur) input.blur();
}

/** 휴대폰 검색 화면을 사용자가 닫을 때(뒤로 버튼·Esc): 남긴 기록이 있으면 뒤로 가서 닫는다 */
function exitSearchOverlay({ clear = false } = {}) {
  if (clear) $('q').value = '';
  if (history.state?.overlay === 'search') leaveOverlay();
  else closeSearch({ blur: true });
}

let announceTimer = 0;
let lastAnnounced = null;

/** 검색창 글자로 결과를 다시 그린다. 한글 조합 중에는 '결과 없음'을 띄우지 않는다 */
function renderSearch() {
  const input = $('q');
  const q = input.value;
  const hits = state.data ? searchAll(state.searchIndex, q) : [];
  state.searchHits = hits;
  state.searchActive = -1;
  input.removeAttribute('aria-activedescendant');
  const pop = $('search-pop');
  const empty = $('search-empty');
  if (!searchKey(q)) {
    $('search-results').replaceChildren();
    empty.hidden = true;
    pop.hidden = !document.body.classList.contains('search-open');
    input.setAttribute('aria-expanded', 'false');
    return;
  }
  $('search-results').replaceChildren(...hits.map((e, i) => h('li', {
    role: 'option', id: `sr-${i}`, class: 'sr-item', 'aria-selected': 'false', 'data-hit': String(i),
  },
  h('span', { class: `sr-group g-${SEARCH_GROUPS.findIndex(([g]) => g === e.group)}` }, e.group),
  h('span', { class: 'sr-label' }, e.label),
  e.meta ? h('span', { class: 'sr-meta' }, e.meta) : null)));
  const showEmpty = !hits.length && !state.composing;
  empty.hidden = !showEmpty;
  empty.textContent = showEmpty ? `‘${q.trim()}’에 맞는 결과가 없습니다. 구역명, 구 이름, 신도시, 블록(A2)으로 찾아 보세요.` : '';
  pop.hidden = !hits.length && !showEmpty && !document.body.classList.contains('search-open');
  input.setAttribute('aria-expanded', String(hits.length > 0));
  // 글자마다 읽지 않게 잠시 멈췄을 때, 결과 수가 바뀌었을 때만 알린다
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    if (state.composing || hits.length === lastAnnounced) return;
    lastAnnounced = hits.length;
    announce(hits.length ? `검색 결과 ${hits.length}건` : '검색 결과 없음');
  }, SEARCH_ANNOUNCE_MS);
}

function markActive(i) {
  const items = [...$('search-results').querySelectorAll('[role="option"]')];
  if (!items.length) return;
  state.searchActive = (i + items.length) % items.length;
  items.forEach((el, k) => el.setAttribute('aria-selected', String(k === state.searchActive)));
  const el = items[state.searchActive];
  $('q').setAttribute('aria-activedescendant', el.id);
  el.scrollIntoView({ block: 'nearest' });
}

/** 검색 결과 하나를 연다(지구·사업 화면으로). 휴대폰 검색 화면의 기록은 그 화면 기록으로 바꿔 쓴다(뒤로 가기 한 번에 첫 화면) */
function openHit(i) {
  const e = state.searchHits[i];
  if (!e) return;
  const replace = history.state?.overlay === 'search';
  closeSearch({ blur: true, clear: true });
  openLink(e.href, { back: '첫 화면으로', replace });
}

function initSearch() {
  const input = $('q');
  input.addEventListener('compositionstart', () => { state.composing = true; });
  input.addEventListener('compositionend', () => {
    state.composing = false;
    renderSearch();
  });
  input.addEventListener('input', renderSearch);
  input.addEventListener('focus', () => {
    // 휴대폰에서는 검색창을 누르면 전체 화면 검색으로
    if (phoneQuery.matches) openSearchOverlay();
    renderSearch();
  });
  input.addEventListener('keydown', (e) => {
    // 한글 조합 중의 키(조합을 끝내는 Enter·화살표 포함)는 검색창이 먼저 처리하게 둔다
    if (isComposingKey(e)) return;
    const open = !$('search-pop').hidden;
    const overlay = document.body.classList.contains('search-open');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!state.searchHits.length) return;
      e.preventDefault();
      if (!open) renderSearch();
      markActive(state.searchActive < 0 && e.key === 'ArrowUp' ? -1 : state.searchActive + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter') {
      if (!state.searchHits.length) return;
      e.preventDefault();
      openHit(Math.max(0, state.searchActive));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (overlay) exitSearchOverlay();
      // 결과가 열려 있으면 닫기만, 이미 닫혀 있으면 글자를 지우고 검색창을 나간다
      else if (open) closeSearch();
      else closeSearch({ blur: true, clear: true });
    }
  });
  // 결과를 누를 때 검색창이 먼저 포커스를 잃어 상자가 닫히지 않게
  $('search-results').addEventListener('mousedown', (e) => e.preventDefault());
  $('search-results').addEventListener('click', (e) => {
    const li = e.target instanceof Element ? e.target.closest('[data-hit]') : null;
    if (li) openHit(Number(li.dataset.hit));
  });
  $('search-back').addEventListener('click', () => exitSearchOverlay());
  // 넓은 화면: 검색 밖을 누르면 결과 상자를 닫는다
  document.addEventListener('mousedown', (e) => {
    if (document.body.classList.contains('search-open')) return;
    if (e.target instanceof Element && !e.target.closest('#search')) closeSearch();
  });
  input.addEventListener('blur', () => {
    if (!document.body.classList.contains('search-open')) setTimeout(() => { if (document.activeElement !== input) closeSearch(); }, 0);
  });
  // '/' 로 검색창에 바로 간다(글자를 쓰는 중이 아닐 때)
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || isComposingKey(e)) return;
    const t = e.target;
    if (t instanceof Element && (t.closest('input, textarea, select, [contenteditable="true"]'))) return;
    e.preventDefault();
    input.focus();
  });
  phoneQuery.addEventListener?.('change', () => {
    if (!phoneQuery.matches && document.body.classList.contains('search-open')) exitSearchOverlay();
  });
}

/** 넓은 화면의 테마 메뉴(시스템·라이트·다크). 고르면 닫고 테마 버튼으로 포커스를 돌린다 */
function setThemeMenu(open, { focus = false, restore = false } = {}) {
  const btn = $('theme-btn');
  const menu = $('theme');
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (open && focus) (menu.querySelector('[aria-pressed="true"]') ?? menu.querySelector('button'))?.focus();
  if (!open && restore) btn.focus();
}

/** 휴대폰 메뉴 시트를 연다(기록 남김, 뒤 화면 inert). 첫 링크로 포커스 */
function openSheet() {
  $('menu-sheet').hidden = false;
  $('sheet-backdrop').hidden = false;
  $('menu-btn').setAttribute('aria-expanded', 'true');
  document.body.classList.add('sheet-open');
  setBackgroundInert(true);
  pushOverlay('sheet');
  $('menu-sheet').querySelector('.sheet-nav a')?.focus();
}

/** 시트 화면만 닫는다(기록은 건드리지 않는다). restore 면 메뉴 버튼으로 포커스 */
function closeSheet({ restore = true } = {}) {
  if ($('menu-sheet').hidden) return;
  $('menu-sheet').hidden = true;
  $('sheet-backdrop').hidden = true;
  $('menu-btn').setAttribute('aria-expanded', 'false');
  document.body.classList.remove('sheet-open');
  setBackgroundInert(false);
  if (restore) $('menu-btn').focus();
}

/** 사용자가 시트를 닫을 때(닫기·Esc·바깥): 남긴 기록이 있으면 뒤로 가서 닫고, 닫은 뒤 then */
function exitSheet(then = null) {
  if (history.state?.overlay === 'sheet') leaveOverlay(then);
  else {
    closeSheet({ restore: !then });
    then?.();
  }
}

/** 머리말·메뉴의 구역 링크: 다른 화면이면 첫 화면으로 돌아간 뒤 그 구역으로 */
function jumpSection(id) {
  closeSearch();
  if (state.route && state.route.kind !== 'main') {
    history.pushState(null, '', hashFor({ district: state.filters.district }) || `${location.pathname}${location.search}`);
    route();
  }
  // route() 는 화면을 바로 바꾸므로 곧바로 옮겨도 된다
  jumpTo(id);
  markNav(id);
}

// 구역 링크의 aria-current: 지금 보이는 첫 화면 구역(맨 위에 가까운 것). 지구·사업 화면에서는 없음
const NAV_SECTIONS = ['dashboard', 'feed-title', 'region-box', 'towns-title', 'seoul-title', 'cal-box'];

function markNav(id) {
  for (const a of document.querySelectorAll('.top-nav a[data-jump], .sheet-nav a[data-jump]')) {
    if (!NAV_SECTIONS.includes(a.dataset.jump)) continue;
    if (id && a.dataset.jump === id) a.setAttribute('aria-current', 'location');
    else a.removeAttribute('aria-current');
  }
}

function initNavCurrent() {
  if (typeof IntersectionObserver === 'undefined') return;
  const visible = new Map();
  const observer = new IntersectionObserver((entries) => {
    for (const en of entries) visible.set(en.target.id, en.isIntersecting ? en.boundingClientRect.top : null);
    if (state.route && state.route.kind !== 'main') {
      markNav(null);
      return;
    }
    const top = [...visible].filter(([, y]) => y !== null).sort((a, b) => Math.abs(a[1]) - Math.abs(b[1]))[0];
    markNav(top ? top[0] : null);
  }, { rootMargin: '-10% 0px -60% 0px' });
  for (const id of NAV_SECTIONS) if ($(id)) observer.observe($(id));
}

function initHeader() {
  initSearch();
  initNavCurrent();
  $('theme-btn').addEventListener('click', () => setThemeMenu($('theme').hidden, { focus: true }));
  $('theme').addEventListener('click', (e) => {
    if (e.target instanceof Element && e.target.closest('[data-theme-choice]')) setThemeMenu(false, { restore: true });
  });
  // 테마 메뉴 밖으로 포커스가 나가면 닫는다
  $('theme').closest('.theme-wrap').addEventListener('focusout', (e) => {
    if (!$('theme').hidden && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setThemeMenu(false);
  });
  $('menu-btn').addEventListener('click', openSheet);
  $('menu-close').addEventListener('click', () => exitSheet());
  $('sheet-backdrop').addEventListener('click', () => exitSheet());
  $('sheet-refresh').addEventListener('click', () => exitSheet(refresh));
  document.addEventListener('mousedown', (e) => {
    if (!$('theme').hidden && e.target instanceof Element && !e.target.closest('.theme-wrap')) setThemeMenu(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('theme').hidden) {
      setThemeMenu(false, { restore: true });
    } else if (e.key === 'Escape' && !$('menu-sheet').hidden) {
      exitSheet();
    } else if (e.key === 'Tab' && !$('menu-sheet').hidden) {
      // 메뉴가 열려 있으면 Tab 이 메뉴 안에서만 돈다
      const items = [...$('menu-sheet').querySelectorAll('a, button')];
      const first = items[0];
      const last = items.at(-1);
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });
  // 뒤로 가기: 열어 둔 검색 화면·메뉴 시트를 닫고, 닫은 뒤 할 일이 있으면 한다(syncFromHash 보다 먼저 등록)
  window.addEventListener('popstate', () => {
    const wasSheet = !$('menu-sheet').hidden;
    closeSearch({ blur: true });
    closeSheet({ restore: false });
    const then = afterOverlayPop;
    afterOverlayPop = null;
    if (then) setTimeout(then, 0);
    else if (wasSheet) $('menu-btn').focus();
  });
  // 구역 링크(머리말 메뉴·휴대폰 메뉴·새 소식 종·지금 접수 중), 로고(첫 화면 맨 위로).
  // 자료가 없으면(불러오는 중·실패) 막지 않고 브라우저의 보통 링크 이동에 맡긴다
  document.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target || !state.data || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const jump = target.closest('a[data-jump]');
    const home = target.closest('a[data-home]');
    if (!jump && !home) return;
    e.preventDefault();
    const go = () => {
      if (jump) jumpSection(jump.dataset.jump);
      else {
        // 바로 앞이 첫 화면이 아니면(지구 화면 → 임대) 뒤로 가기 대신 첫 화면을 새로 연다
        if (history.state?.pushed === 'view' && history.state.fromMain === false) {
          history.pushState(null, '', hashFor({ district: state.filters.district }) || `${location.pathname}${location.search}`);
          route();
        } else if (state.route && state.route.kind !== 'main') leaveView();
        window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' });
      }
    };
    if (jump && jump.closest('#menu-sheet')) exitSheet(go);
    else go();
  });
  phoneQuery.addEventListener?.('change', () => {
    if (!phoneQuery.matches && !$('menu-sheet').hidden) exitSheet();
  });
}

// --- 이벤트 -----------------------------------------------------------------

/**
 * 휴대폰 폭(≤520px)에서는 필터와 안내문을 접어 첫 화면을 짧게 하고, 그보다 넓으면 펼쳐 둔다
 * (index.html 은 open 으로 두어 스크립트가 없어도 펼쳐져 있고, 넓은 화면에서는 CSS 가 .fold.auto 의 접기 제목을 숨긴다).
 */
function initFolds() {
  const phone = window.matchMedia('(max-width: 520px)');
  const folds = AUTO_FOLD_IDS.map((id) => $(id));
  const sync = () => {
    for (const el of folds) el.open = !phone.matches;
  };
  sync();
  phone.addEventListener('change', sync);
}

function onClick(e) {
  const target = e.target instanceof Element ? e.target : null;
  if (!target || !state.data) return;
  // 사이트 안 이동 링크: 새 탭·새 창(수정 키, 가운데 버튼)은 브라우저에 맡긴다
  const link = target.closest('a[data-nav], a[data-leave]');
  if (link) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (link.hasAttribute('data-leave')) leaveView();
    else if (link.getAttribute('href') === RENT_HASH) {
      if (link.closest('#menu-sheet')) exitSheet(() => openRent());
      else openRent();
    }
    else openLink(link.getAttribute('href'), { key: link.getAttribute('data-key'), back: link.getAttribute('data-back') });
    return;
  }
  const btn = target.closest('button');
  if (!btn) return;
  const d = btn.dataset;
  if (btn.getAttribute('aria-disabled') === 'true' && btn.hasAttribute('data-filter')) announce($('kind-locked-note').textContent); // 잠긴 유형 버튼
  else if (btn.hasAttribute('data-filter')) setFilter(d.filter, d.value);
  else if (btn.hasAttribute('data-district')) toggleDistrict(d.district);
  else if (btn.hasAttribute('data-watch-town')) toggleTown(d.watchTown);
  else if (btn.hasAttribute('data-close-region')) {
    if (state.filters.district) toggleDistrict(state.filters.district);
    else if (state.regionTown) toggleTown(state.regionTown);
  }
  else if (btn.hasAttribute('data-show-list')) jumpTo('list-title');
  else if (btn.hasAttribute('data-tile')) pickTile(d.tile);
  else if (btn.hasAttribute('data-rent')) pickRent(d.rent);
  else if (btn.hasAttribute('data-rent-area')) setRentFilter('area', d.rentArea);
  else if (btn.hasAttribute('data-rent-who')) setRentFilter('who', d.rentWho);
  else if (btn.hasAttribute('data-rent-month')) setRentMonth(d.rentMonth);
  else if (btn.hasAttribute('data-rent-all')) showAllRentRows(d.rentAll);
  else if (btn.hasAttribute('data-kind')) {
    state.feedFilter = { kind: d.kind, onlyNew: false };
    state.feedShown = FEED_PAGE;
    keepFocus($('dash-tiles'), renderTiles);
    keepFocus($('feed'), renderFeed);
    announce(`${FEED_KIND_LABEL[d.kind]} 소식 ${filterFeed(state.feed, state.feedFilter, isNew).length}건`);
  } else if (btn.hasAttribute('data-only-new')) {
    state.feedFilter = { kind: 'all', onlyNew: !state.feedFilter.onlyNew };
    state.feedShown = FEED_PAGE;
    keepFocus($('dash-tiles'), renderTiles);
    keepFocus($('feed'), renderFeed);
    announce(`${state.feedFilter.onlyNew ? '새 소식' : '모든 소식'} ${filterFeed(state.feed, state.feedFilter, isNew).length}건`);
  }
  else if (btn.hasAttribute('data-feed-reset')) {
    state.feedFilter = { kind: 'all', onlyNew: false };
    keepFocus($('dash-tiles'), renderTiles);
    renderFeed();
    $('feed-title').focus();
  } else if (btn.hasAttribute('data-soon-gu')) pickSoonGu(d.soonGu);
  else if (btn.hasAttribute('data-block')) pickBlock(d.block || null, { fromCard: btn.classList.contains('bcard-hit') });
  else if (btn.id === 'mark-read') markAllRead();
  else if (btn.id === 'feed-more') showMoreFeed();
  else if (btn.id === 'soon-all') showSoonInList();
  else if (btn.dataset.empty === 'clear-q') clearQuery();
  else if (btn.dataset.empty === 'reset' || btn.id === 'f-reset') resetFilters();
  else if (btn.id === 'more') showMore();
  else if (btn.id === 'clear-district') toggleDistrict(state.filters.district);
}

function init() {
  initTheme();
  initFolds();
  initHeader();
  $('refresh').addEventListener('click', refresh);
  document.addEventListener('click', onClick);
  $('f-stage').addEventListener('change', (e) => setFilter('stage', e.target.value));
  let timer = 0;
  $('f-q').addEventListener('input', (e) => {
    clearTimeout(timer);
    const value = e.target.value;
    timer = setTimeout(() => {
      state.filters = nextFilters(state.filters, 'q', value.trim());
      applyFilters();
      announce(`검색 결과 ${state.visible.length}곳`);
    }, 150);
  });
  // 뒤로·앞으로 가기(popstate)와 주소창에서 해시를 바꾼 경우(hashchange). 둘 다 와도 syncFromHash 는 한 번만 바꾼다
  window.addEventListener('popstate', syncFromHash);
  window.addEventListener('hashchange', syncFromHash);
  load();
}

if (typeof document !== 'undefined') init();
