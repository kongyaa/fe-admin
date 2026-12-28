// 분양 예정 지도: 소식. 공고, 사업 진행, 기사를 날짜별로 보이고 같은 소식은 한 건으로 묶는다.

import { FEED_PAGE, NEWS_CREDIT, NEWS_NOTE, isNaverItem, linkFor } from './core.js';
import { NEWS_KINDS, dayLabel, newsDays } from './home-core.js';
import { $, announce, choice, extLink, h, isNew, itemBlockSel, keepFocus, navLink, pageTitle, projectLabel, setView, state } from './ui.js';

const storyIsNew = (s) => isNew(s.item) || s.similar.some((x) => isNew(x.item));
/** 아직 보지 않은 소식 수(같은 소식은 한 건). 머리말의 종과 소식 화면이 같이 쓴다 */
export const unseenStories = () => state.stories.filter(storyIsNew).length;

const shownStories = () => state.stories.filter((s) => (state.news.kind === '전체' || s.kind === state.news.kind) && (!state.news.onlyNew || storyIsNew(s)));

export function renderNews() {
  setView(
    h('div', { class: 'page-head' }, pageTitle('소식'),
      h('div', { id: 'news-kinds' })),
    h('div', { class: 'stack', id: 'news-body' }),
    state.feed.some(isNaverItem) ? h('p', { class: 'sub' }, NEWS_NOTE, ' ', h('small', { class: 'news-credit' }, NEWS_CREDIT)) : null,
  );
  renderNewsBody();
}

function renderNewsBody() {
  const body = $('news-body');
  if (!body) return;
  const fresh = unseenStories();
  $('news-kinds').replaceChildren(choice('종류', 'data-news-kind', ['전체', ...NEWS_KINDS].map((k) => [k, k]), state.news.kind));
  const list = shownStories();
  const shown = list.slice(0, state.news.shown);
  body.replaceChildren(...[
    fresh || state.news.onlyNew ? h('div', { class: 'cond' },
      h('div', { class: 'picks' }, h('button', { type: 'button', 'data-news-new': '', 'data-key': 'news-new', 'aria-pressed': String(state.news.onlyNew) }, `새 소식만 ${fresh}건`)),
      fresh ? h('button', { type: 'button', class: 'linkish', 'data-news-read': '', 'data-key': 'news-read' }, '모두 읽음으로 표시') : null) : null,
    ...newsDays(shown, state.today).map((d) => h('section', { class: 'day-sec', 'aria-labelledby': `d-${d.date}` },
      h('h2', { id: `d-${d.date}` }, d.title), h('ul', {}, d.items.map(storyRow)))),
    list.length ? null : h('p', { class: 'empty' }, state.stories.length ? '고른 조건에 맞는 소식이 없습니다.' : '모은 소식이 아직 없습니다.'),
    shown.length < list.length ? h('button', { type: 'button', class: 'btn more', 'data-news-more': '', 'data-key': 'news-more' }, `더 보기 (${shown.length}/${list.length})`) : null,
  ].filter(Boolean));
}

const projectLink = (item, key) => {
  const p = state.byId.get(item.projectId);
  return p ? navLink(linkFor(p, { block: itemBlockSel(item, p) }), projectLabel(p), { key }) : null;
};

function storyRow(s) {
  const f = s.item;
  const proj = projectLink(f, `st:${s.id}`);
  return h('li', { class: 'story' },
    h('div', { class: 'story-body' },
      storyIsNew(s) ? [h('span', { class: 'new-tag' }, '새 소식'), ' '] : null,
      s.url ? extLink(s.url, s.title, { class: 'strong big' }) : h('b', { class: 'big' }, s.title),
      h('span', { class: 'sub block' }, proj, f.block ? ` ${f.block}` : null, f.rental ? ' 임대' : null, proj || f.block ? ', ' : null, s.outlet,
        isNaverItem(f) ? [' ', h('small', { class: 'news-credit' }, NEWS_CREDIT)] : null),
      s.similar.length ? h('details', { class: 'similar' }, h('summary', {}, `비슷한 소식 ${s.similar.length}건`), h('ul', {}, s.similar.map((x) => h('li', {},
        extLink(x.url, x.title), ' ', h('span', { class: 'sub' }, `${x.outlet}, ${dayLabel(x.date)}`))))) : null),
    h('span', { class: 'sub story-kind' }, s.kind));
}

const redraw = () => keepFocus($('view'), renderNewsBody);

export function setNewsKind(kind) {
  Object.assign(state.news, { kind, shown: FEED_PAGE });
  redraw();
  announce(`${kind} 소식 ${shownStories().length}건`);
}

export function toggleOnlyNew() {
  Object.assign(state.news, { onlyNew: !state.news.onlyNew, shown: FEED_PAGE });
  redraw();
  announce(`${state.news.onlyNew ? '새 소식' : '모든 소식'} ${shownStories().length}건`);
}

export function showMoreNews() {
  const first = state.news.shown;
  state.news.shown += FEED_PAGE;
  renderNewsBody();
  $('news-body').querySelectorAll('.story')[first]?.querySelector('a')?.focus();
}
