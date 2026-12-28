// 분양 예정 지도: 머리말. 검색, 화면 설정(테마, 새로고침)과 휴대폰의 전체 화면 검색·설정 시트.

import { SEARCH_ANNOUNCE_MS, SEARCH_GROUPS, applyTheme, isComposingKey, isThemeStorageKey, normalizeTheme, readTheme, searchAll, searchKey, writeTheme } from './core.js';
import { $, announce, h, phoneQuery, state, storageOf } from './ui.js';
import { openLink } from './nav.js';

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

export function initTheme() {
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

// --- 검색과 설정 시트 ---------------------------------------------------------

// 휴대폰 전체 화면 검색이나 설정 시트를 열면 기록을 하나 남긴다(history.state.overlay). 뒤로 가기는 그 화면을 닫는다.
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

// 검색 화면·설정 시트가 떠 있는 동안 뒤의 화면은 inert(누르거나 읽히지 않게)
function setBackgroundInert(on, keep) {
  const parts = [$('app'), $('status'), $('sources'), document.querySelector('.skip'), document.querySelector('.top-nav'),
    $('refresh-text'), document.querySelector('.brand'), document.querySelector('.top-actions'), $('search')];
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
export function closeSearch({ blur = false, clear = false } = {}) {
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
  openLink(e.href, { replace });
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

/** 휴대폰 화면 설정 시트를 연다(기록 남김, 뒤 화면 inert). 닫기 단추로 포커스 */
function openSheet() {
  $('menu-sheet').hidden = false;
  $('sheet-backdrop').hidden = false;
  $('menu-btn').setAttribute('aria-expanded', 'true');
  document.body.classList.add('sheet-open');
  setBackgroundInert(true);
  pushOverlay('sheet');
  $('menu-close').focus();
}

/** 시트 화면만 닫는다(기록은 건드리지 않는다). restore 면 메뉴 버튼으로 포커스 */
export function closeSheet({ restore = true } = {}) {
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

export function initHeader({ refresh }) {
  initSearch();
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
  // 뒤로 가기: 열어 둔 검색 화면·설정 시트를 닫고, 닫은 뒤 할 일이 있으면 한다(syncFromHash 보다 먼저 등록)
  window.addEventListener('popstate', () => {
    const wasSheet = !$('menu-sheet').hidden;
    closeSearch({ blur: true });
    closeSheet({ restore: false });
    const then = afterOverlayPop;
    afterOverlayPop = null;
    if (then) setTimeout(then, 0);
    else if (wasSheet) $('menu-btn').focus();
  });
  phoneQuery.addEventListener?.('change', () => {
    if (!phoneQuery.matches && !$('menu-sheet').hidden) exitSheet();
  });
}

