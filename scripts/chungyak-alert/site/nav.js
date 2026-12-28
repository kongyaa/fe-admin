// 분양 예정 지도: 주소(해시)와 화면 바꾸기. 화면을 그리는 일은 app.js 가 넘겨 준 draw 가 한다.
// 기록(history.state): { pushed: 'view', from: 온 화면 종류, key, y }. key 와 y 는 그 화면을 떠날 때 남기는 자리다.

import { canonicalHash, hashFor, isStateHash, isTownView, parseHash, routeOf, sameBlock } from './core.js';
import { $, h, icon, ICON_BACK, reduceMotion, state } from './ui.js';

const SITE = '분양 예정 지도';
/** 화면 종류 → 문서 제목에 쓰는 이름 */
export const PAGE_NAME = Object.freeze({ schedule: '청약 일정', region: '지역', list: '서울 분양 후보', all: '전체 사업', news: '소식', rent: '서울·하남 임대' });
/** 화면 종류 → 메뉴에서 어느 칸인지(메뉴 링크의 주소) */
const MENU = { main: '#', schedule: '#schedule', region: '#region', list: '#region', all: '#region', town: '#region', project: '#region', rent: '#rent', news: '#news' };
const BACK_LABEL = {
  main: '홈으로', schedule: '청약 일정으로', region: '지역으로', list: '후보 목록으로', all: '전체 사업으로', news: '소식으로', rent: '임대로', project: '이전 사업으로', town: '이전 지구로',
};

let draw = () => {};
/** 화면을 그리는 함수를 등록한다: draw(route, { prev, rerender }) */
export function onDraw(fn) {
  draw = fn;
}

const urlOf = (hash) => (hash && hash !== '#' ? hash : `${location.pathname}${location.search}`);

/** 지금 화면을 떠나기 전에 돌아올 자리를 지금 기록에 남긴다 */
export function rememberPlace(key = null) {
  history.replaceState({ ...(history.state ?? {}), key, y: Math.round(window.scrollY) }, '');
}

/**
 * 사이트 안 링크로 화면을 연다. 지금과 같은 화면이면 맨 위로만 간다.
 * replace: 지금 기록(휴대폰 검색 화면의 기록)을 이 화면 기록으로 바꿔 쓴다(뒤로 가기 한 번에 그 앞 화면으로)
 */
export function openLink(href, { key = null, replace = false } = {}) {
  const hash = canonicalHash(href) ?? href;
  const url = urlOf(hash);
  if (!replace && hashFor(parseHash(hash)) === hashFor(parseHash(location.hash))) {
    window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' });
    $('view-title')?.focus({ preventScroll: true });
    return;
  }
  const entry = { pushed: 'view', from: state.route?.kind ?? 'main' };
  if (replace) history.replaceState(entry, '', url);
  else {
    rememberPlace(key);
    history.pushState(entry, '', url);
  }
  route();
}

/** 상세 화면의 돌아가기: 우리가 쌓은 기록이면 브라우저 뒤로 가기와 같게, 아니면(링크로 바로 들어옴) 목록 화면을 연다 */
export function leaveView(href) {
  if (history.state?.pushed === 'view') history.back();
  else openLink(href);
}

/** 상세 화면 맨 위의 돌아가기 링크. 온 화면을 모르면 fallback('list' | 'region') */
export function backLink(fallback) {
  const from = history.state?.pushed === 'view' && BACK_LABEL[history.state.from] ? history.state.from : fallback;
  return h('a', { class: 'back', href: fallback === 'list' ? '#region/list' : '#region', 'data-leave': '' }, icon(ICON_BACK), `${BACK_LABEL[from]} 돌아가기`);
}

/** 지금 화면의 주소만 바꿔 쓴다(기록을 늘리지 않는다) */
export function replaceHash(hash) {
  history.replaceState(history.state, '', urlOf(hash));
}

function markMenu(kind) {
  for (const a of document.querySelectorAll('.top-nav a')) {
    if (a.getAttribute('href') === MENU[kind]) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

/** 문서 제목: '흑석9 · 분양 예정 지도'. 홈은 사이트 이름만 */
export function pageName(r) {
  const name = PAGE_NAME[r.kind] ?? (r.id ? state.byId.get(r.id)?.name : null);
  return name ? `${name} · ${SITE}` : SITE;
}

const sameRoute = (a, b) => Boolean(a) && a.kind === b.kind && ['id', 'district', 'stage', 'section'].every((k) => (a[k] ?? null) === (b[k] ?? null))
  && (a.kind !== 'town' || sameBlock(a.block, b.block));

/** 뒤로·앞으로 가기로 온 화면: 떠날 때 누른 자리로 포커스와 스크롤을 되돌린다 */
function restorePlace() {
  const { key = null, y = 0 } = history.state ?? {};
  const el = key ? [...$('view').querySelectorAll('[data-key]')].find((x) => x.getAttribute('data-key') === key) : null;
  window.scrollTo(0, y);
  (el ?? $('view-title'))?.focus({ preventScroll: true });
  if (el) {
    const box = el.getBoundingClientRect();
    if (box.top < 0 || box.bottom > window.innerHeight) el.scrollIntoView({ block: 'center' });
  }
}

/**
 * 지금 주소에 맞는 화면을 그린다. 예전 주소는 새 주소로 바꿔 쓴 뒤 그린다.
 * fresh: 링크로 처음 들어옴(포커스를 옮기지 않는다) / rerender: 자료가 바뀌어 다시 그림(자리를 지킨다) / back: 뒤로·앞으로 가기
 */
export function route({ fresh = false, rerender = false, back = false } = {}) {
  const canonical = canonicalHash(location.hash);
  if (canonical !== null) replaceHash(canonical);
  const r = routeOf(parseHash(location.hash), (id) => isTownView(state.byId.get(id)));
  const prev = state.route;
  if (!rerender && sameRoute(prev, r)) return;
  state.route = r;
  markMenu(r.kind);
  document.title = pageName(r);
  draw(r, { prev, rerender });
  if (rerender) return;
  if (fresh && history.state?.y) window.scrollTo(0, history.state.y);
  else if (back) restorePlace();
  else if (r.section === 'towns') {
    $('towns-h')?.scrollIntoView({ block: 'start' });
    if (!fresh) $('towns-h')?.focus({ preventScroll: true });
  } else {
    window.scrollTo(0, 0);
    // 새 화면의 제목으로 포커스를 옮긴다(화면 읽기 프로그램이 새 화면을 읽게)
    if (!fresh) $('view-title')?.focus({ preventScroll: true });
  }
}

/** 뒤로·앞으로 가기(popstate)와 주소창에서 해시를 바꾼 경우(hashchange). 둘 다 와도 한 번만 바꾼다 */
export function syncFromHash(e) {
  if (!state.data || !isStateHash(location.hash)) return; // '#sources' 같은 문서 안 이동은 그대로 둔다
  route({ back: e?.type === 'popstate' && history.state !== null });
}
