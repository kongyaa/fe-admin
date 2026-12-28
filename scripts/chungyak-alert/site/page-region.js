// 분양 예정 지도: 지역. 서울 구별 분양 후보 지도, 후보 목록과 비교, 전체 사업, 신도시와 공공택지의 다음 계획을 보인다.

import {
  DEFAULT_FILTERS, PAGE_SIZE, TOWN_AREA, emptyState, hashFor, kindLocked, latestSale, linkFor, matchesFilters, nextFilters, receivingNow, shortDistrict, stageGroup,
} from './core.js';
import {
  SEOUL_MAP, candidates, chanceOf, chanceSentence, dayLabel, districtCandidates, mapShade, outletName, stageAge, timing, togglePick, totalText, townPlan, writeStars,
} from './home-core.js';
import { $, announce, choice, fmtCount, h, keepFocus, narrow, navLink, pageTitle, placeLabel, reduceMotion, section, setView, state, storageOf } from './ui.js';
import { replaceHash } from './nav.js';

const DISTRICTS = Object.keys(SEOUL_MAP);
const BIG = 500;
const ROWS_SHOWN = { plan: 11, wait: 6, sold: 6, star: 11 };
const SHADES = [[3, '3,000세대 이상'], [2, '1,000~2,999'], [1, '999 이하'], [0, '없음']];

/** 두 가지 세대수의 뜻. 화면마다 제목 아래에 한 번만 적는다 */
const SIZE_NOTE = "'조합원 포함'은 서울시 자료의 수로 조합원 몫이 들어 있고, '일반분양'은 청약으로 나오는 수입니다.";

const kindText = (p) => p.kind ?? '';
const tag = (t) => h('span', { class: `tag ${t.kind === 'plan' ? 't-plan' : 't-none'}` }, t.label);

// --- 지역 지도 -------------------------------------------------------------------------

export function renderRegion(r) {
  const cells = districtCandidates(state.found);
  const best = [...cells].sort((a, b) => b[1].households - a[1].households)[0]?.[0] ?? '강남구';
  state.regionGu = Object.hasOwn(SEOUL_MAP, r.district ?? '') ? r.district : best;
  setView(
    h('div', { class: 'region-cols' },
      h('section', { class: 'map-sec', 'aria-labelledby': 'view-title' },
        h('div', {}, pageTitle('지역'),
          h('p', { class: 'sub lead' }, `착공했거나 이주한 지 1년이 넘었거나 분양 계획이 보도됐고, 아직 아파트 공고가 없는 서울 ${state.found.plan.length + state.found.wait.length}곳입니다. 색이 진할수록 세대가 많습니다. ${SIZE_NOTE}`),
          h('p', {}, navLink('#region/list', '지도 대신 목록으로 보기', { class: 'text-link', key: 'to-list' }))),
        h('div', { class: 'gu-map', id: 'gu-map', role: 'group', 'aria-label': '서울 자치구' }),
        h('p', { class: 'legend', 'aria-hidden': 'true' }, SHADES.map(([n, label]) => h('span', {}, h('i', { class: `shade-${n}` }), label))),
        h('p', { class: 'sub small' }, '구의 실제 위치를 칸으로 단순하게 옮긴 그림입니다.')),
      h('section', { class: 'gu-panel', id: 'gu-panel', 'aria-labelledby': 'gu-h' })),
    townsSection(),
  );
  renderMap();
}

function renderMap() {
  const cells = districtCandidates(state.found);
  $('gu-map').replaceChildren(...DISTRICTS.map((g) => {
    const cell = cells.get(g);
    const n = cell?.rows.length ?? 0;
    const [col, row] = SEOUL_MAP[g];
    return h('button', {
      type: 'button', class: `gu shade-${mapShade(cell)}`, 'data-gu': g, 'data-key': `gu:${g}`, 'aria-pressed': String(g === state.regionGu), style: { gridColumn: String(col), gridRow: String(row) },
      'aria-label': n ? `${g} ${n}곳, 조합원 포함 ${cell.households.toLocaleString('ko-KR')}세대` : `${g} 후보 없음`,
    }, h('b', {}, shortDistrict(g)), h('span', {}, n ? `${n}곳` : '없음'));
  }));
  const gu = state.regionGu;
  const cell = cells.get(gu);
  const total = state.projects.filter((p) => p.region === '서울' && p.district === gu).length;
  $('gu-panel').replaceChildren(
    h('h2', { id: 'gu-h' }, gu, ' ', h('span', { class: 'light' }, cell ? `${cell.rows.length}곳, 조합원 포함 ${fmtCount(cell.households)}` : '후보 없음')),
    cell ? h('ul', {}, cell.rows.map(({ project: p, timing: t }) => h('li', {},
      h('div', { class: 'gp-name' }, navLink(linkFor(p), p.name ?? '', { class: 'strong big', key: `gp:${p.id}` }),
        h('span', { class: 'sub block' }, [kindText(p), stageAge(p, state.todayYm), t.nonApt ? `${t.nonApt} 공고 있음` : null].filter(Boolean).join(', '))),
      h('div', { class: 'gp-size' }, Number.isFinite(p.saleHouseholds) ? [h('span', { class: 'sub' }, '조합원 포함 '), h('b', { class: 'big' }, fmtCount(p.saleHouseholds))] : h('span', { class: 'sub' }, '세대수 자료 없음'), h('br'), tag(t))))) : h('p', { class: 'gp-none sub' }, '지금 가까운 후보가 없습니다.'),
    total ? h('p', { class: 'gp-all' }, navLink(hashFor({ page: 'region/all', district: gu }), `${gu} 전체 사업 ${total}곳 보기`, { class: 'text-link', key: 'gp-all' })) : null,
  );
}

export function pickGu(gu) {
  state.regionGu = gu;
  state.route = { ...state.route, district: gu, section: null };
  replaceHash(hashFor({ page: 'region', district: gu }));
  keepFocus($('gu-map'), renderMap);
  announce($('gu-h').textContent);
  // 좁은 화면에서는 고른 구의 목록이 지도 아래에 있어, 보이지 않으면 그 자리로 옮긴다
  const panel = $('gu-panel');
  if (narrow.matches && panel.getBoundingClientRect().top > window.innerHeight - 120) panel.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
}

/** 관심 지구(watchlist)와 자료에 있는 나머지 지구. 접수 중인 곳, 계획이 있는 곳, 나머지 순 */
function townRows() {
  const seen = new Set(state.watch.map((w) => w.projectId).filter(Boolean));
  const rest = state.projects.filter((p) => stageGroup(p) === 'town' && !seen.has(p.id)).map((p) => ({ name: p.name, tracked: true, projectId: p.id }));
  return [...state.watch, ...rest].map((w) => {
    const p = w.tracked && w.projectId ? state.byId.get(w.projectId) ?? null : null;
    if (!p) return { name: w.name, project: null, text: '아직 자료를 모으지 않았습니다', plan: false, live: false };
    return { name: w.name, project: p, live: receivingNow([p], state.today).some((r) => !r.rental), ...townPlan(p, state.today) };
  }).sort((a, b) => Number(b.live) - Number(a.live) || Number(b.plan) - Number(a.plan));
}

function townsSection() {
  const rows = townRows();
  if (!rows.length) return null;
  return h('section', { class: 'sec', 'aria-labelledby': 'towns-h' },
    h('h2', { id: 'towns-h', tabindex: '-1' }, '신도시와 공공택지'),
    h('ul', { class: 'town-grid' }, rows.map((t) => h('li', {},
      t.project ? navLink(linkFor(t.project), t.name, { class: 'strong', key: `tw:${t.project.id}` }) : h('b', {}, t.name),
      h('span', { class: t.plan ? null : 'sub' }, t.live ? [h('span', { class: 'tag is-open' }, '접수 중'), ' '] : null, t.text)))),
    h('p', { class: 'sub small' }, '다음 분양 시기는 보도된 계획입니다. 이름을 누르면 블록별 현황과 소식이 나옵니다.'));
}

// --- 후보 목록 -------------------------------------------------------------------------

export function renderCandidates(r) {
  state.listGu = Object.hasOwn(SEOUL_MAP, r.district ?? '') ? r.district : null;
  const { found } = state;
  setView(
    h('div', { class: 'page-head' },
      h('div', { class: 'page-lead' }, navLink('#region', '지역 지도로 보기', { class: 'text-link', key: 'to-map' }), pageTitle('서울 분양 후보'),
        h('p', { class: 'sub lead' }, `아직 아파트 공고가 나오지 않은 ${found.plan.length + found.wait.length}곳입니다.${found.plan.length ? ' 분양 계획이 보도된 곳을 먼저 보여 줍니다.' : ''}`),
        h('p', { class: 'sub lead' }, SIZE_NOTE)),
      h('div', { class: 'cond' },
        h('label', { class: 'field' }, '지역', guSelect('list-gu', state.listGu, candidateGus())),
        h('div', { class: 'picks' }, h('button', { type: 'button', 'data-list-big': '', 'aria-pressed': String(state.list.big) }, `${BIG}세대 이상만`)))),
    h('div', { class: 'stack', id: 'cand' }),
  );
  renderCandidateBody();
}

const candidateGus = () => {
  const { plan, wait, sold } = state.found;
  return [...new Set([...plan, ...wait, ...sold].map((x) => x.project.district).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
};

function guSelect(id, value, list) {
  const options = value && !list.includes(value) ? [value, ...list] : list;
  return h('select', { id, 'data-key': id }, h('option', { value: '' }, '서울 전체'), options.map((g) => h('option', { value: g, selected: g === value }, g)));
}

const okRow = ({ project: p }) => (!state.listGu || p.district === state.listGu) && (!state.list.big || (p.saleHouseholds ?? 0) >= BIG);

function candidateRow({ project: p, timing: t }, group) {
  const on = state.picks.includes(p.id);
  const age = stageAge(p, state.todayYm);
  // '시기를 아직 모르는 곳' 묶음은 제목이 이미 말하므로 단계와 지난 기간만 굵게
  const when = group === 'wait' && age ? h('b', {}, age) : [h('b', {}, t.label), age && ['unknown', 'likely'].includes(t.kind) ? h('span', { class: 'sub' }, ` ${age}`) : null];
  return h('li', { class: 'cand-row' },
    h('div', { class: 'cand-name' }, navLink(linkFor(p), p.name ?? '', { class: 'strong big', key: `cd:${group}:${p.id}` }), ' ', h('span', { class: 'sub nowrap' }, `${p.district ?? ''} ${kindText(p)}`.trim())),
    h('div', { class: 'cand-when' }, when, t.nonApt ? h('span', { class: 'sub block' }, `${t.nonApt} 공고 있음`) : null),
    h('div', { class: 'cand-size sub' }, sizeText(p, t)),
    h('button', { type: 'button', class: 'pick-btn', 'data-pick': p.id, 'data-key': `pk:${group}:${p.id}`, 'aria-pressed': String(on), 'aria-label': `${p.name} ${on ? '비교에서 빼기' : '비교에 담기'}` }, on ? '담음' : '비교 담기'));
}

function candidateGroup(key, title, desc, rows) {
  const list = rows.filter(okRow);
  const max = list.length - ROWS_SHOWN[key] > 2 ? ROWS_SHOWN[key] : list.length; // 한두 곳만 남으면 접지 않는다
  const open = Boolean(state.list.open[key]);
  return h('section', { class: 'cand-group', 'aria-labelledby': `cg-${key}` },
    h('h2', { id: `cg-${key}` }, title, ' ', h('span', { class: 'light' }, `${list.length}곳`)),
    desc ? h('p', { class: 'sub' }, desc) : null,
    list.length ? h('ul', { class: 'cand-list' }, (open ? list : list.slice(0, max)).map((x) => candidateRow(x, key))) : h('p', { class: 'empty' }, '고른 조건에 맞는 곳이 없습니다.'),
    list.length > max ? h('button', { type: 'button', class: 'btn ghost', 'data-list-open': key, 'data-key': `lo:${key}`, 'aria-expanded': String(open) }, open ? '접기' : `${list.length - max}곳 더 보기`) : null);
}

/** 계획 보도의 출처 한 줄: '머니투데이 12월 28일 기사 11곳, 한국경제 …' 처럼 매체별로 */
function planDesc(rows) {
  const outlets = [...new Set(rows.map((r) => [outletName(r.timing.plan), r.timing.plan.date ? dayLabel(r.timing.plan.date) : null].filter(Boolean).join(' ')))];
  return `건설사 계획이라 늦어질 수 있습니다.${outlets.length === 1 ? ` ${outlets[0]} 보도 기준입니다.` : ' 출처는 사업마다 상세 화면에 있습니다.'}`;
}

function renderCandidateBody() {
  const box = $('cand');
  if (!box) return;
  const { plan, wait, sold, unsized, far } = state.found;
  const stars = state.stars.map((id) => state.byId.get(id)).filter(Boolean).map((p) => ({ project: p, timing: state.timing.get(p.id) }));
  const chances = state.data.chances;
  const waitDesc = [chanceSentence(chances) ?? '착공했거나 이주한 지 1년이 넘은 곳입니다. 분양 계획 보도를 찾지 못해 시기를 적지 않았습니다.',
    unsized.length ? `가까운 단계이지만 분양 세대수가 자료에 없는 ${unsized.length}곳은 전체 사업에 있습니다.` : null].filter(Boolean).join(' ');
  const farStages = { '이주 1년 미만': '이주', 관리처분인가: '관리처분인가', 사업시행인가: '사업시행인가' };
  const picks = state.picks.map((id) => state.byId.get(id)).filter(Boolean);
  keepFocus(box, () => box.replaceChildren(...[
    stars.length ? candidateGroup('star', '관심 사업', '상세 화면에서 담은 사업입니다. 이 브라우저에만 저장됩니다.', stars) : null,
    plan.length ? candidateGroup('plan', '분양 계획이 보도된 곳', planDesc(plan), plan) : null,
    candidateGroup('wait', '시기를 아직 모르는 곳', waitDesc, wait),
    sold.length ? candidateGroup('sold', '이미 분양했거나 그랬을 가능성이 있는 곳', '보도로 확인한 곳은 분양한 달을 적었습니다. 나머지는 착공한 지 2년 6개월이 넘었는데 이어진 공고가 없는 곳입니다.', sold) : null,
    section('far-h', '아직 먼 곳', null, h('ul', { class: 'far-grid' }, Object.entries(far).map(([key, rows]) => {
      const list = rows.filter(okRow);
      const c = chanceOf(chances, key);
      return h('li', {}, navLink(hashFor({ page: 'region/all', district: state.listGu, stage: `seoul:${farStages[key]}` }), `${key} ${list.length}곳`, { class: 'strong', key: `far:${key}` }),
        c ? h('span', { class: 'sub block' }, `1년 안에 공고한 경우가 ${c.total}건 중 ${c.hit}건`) : null);
    }))),
    h('p', { class: 'sub all-link' }, '모든 단계의 사업은 ', navLink(hashFor({ page: 'region/all', district: state.listGu }), '전체 사업', { key: 'to-all' }), '에서 찾을 수 있습니다.'),
    picks.length ? h('section', { class: 'compare', 'aria-labelledby': 'cmp-h' },
      h('h2', { id: 'cmp-h' }, `비교 ${picks.length}곳 `, h('span', { class: 'light' }, '세 곳까지 담을 수 있습니다')),
      h('ul', {}, picks.map((p) => h('li', {}, h('b', {}, p.name), h('span', {}, state.timing.get(p.id).label), h('span', {}, `${p.district ?? ''}, ${stageAge(p, state.todayYm)}`),
        h('span', {}, [sizeText(p, state.timing.get(p.id)), totalText(p)].filter(Boolean).join(', ')),
        h('button', { type: 'button', class: 'linkish', 'data-pick': p.id, 'data-key': `cp:${p.id}`, 'aria-label': `${p.name} 비교에서 빼기` }, '빼기'))))) : null,
  ].filter(Boolean)));
}

export function setListGu(gu) {
  state.listGu = gu || null;
  state.route = { ...state.route, district: state.listGu };
  replaceHash(hashFor({ page: 'region/list', district: state.listGu }));
  renderCandidateBody();
  announceCandidates();
}

const announceCandidates = () => announce(`계획이 보도된 곳 ${state.found.plan.filter(okRow).length}곳, 시기를 모르는 곳 ${state.found.wait.filter(okRow).length}곳`);

export function toggleBig(btn) {
  state.list.big = !state.list.big;
  btn.setAttribute('aria-pressed', String(state.list.big));
  renderCandidateBody();
  announceCandidates();
}

export function toggleGroup(key) {
  state.list.open[key] = !state.list.open[key];
  renderCandidateBody();
}

export function pickProject(id) {
  state.picks = togglePick(state.picks, id);
  renderCandidateBody();
  // '빼기'로 사라진 단추에 있던 포커스는 비교 상자나 목록으로
  if (document.activeElement === document.body) ($('cand').querySelector('.compare button') ?? $('view-title')).focus({ preventScroll: true });
  announce(`비교 ${state.picks.length}곳`);
}

/** 관심 사업에 담거나 뺀다. 저장하지 못하면 false */
export function toggleStar(id) {
  state.stars = state.stars.includes(id) ? state.stars.filter((x) => x !== id) : [...state.stars, id];
  return writeStars(storageOf('localStorage'), state.stars);
}

// --- 전체 사업 -------------------------------------------------------------------------

export function renderAll(r, { rerender = false } = {}) {
  if (!rerender) state.shown = PAGE_SIZE;
  state.filters = { ...(r.district || r.stage ? DEFAULT_FILTERS : state.filters), district: r.district, stage: r.stage ?? (r.district ? '' : state.filters.stage) };
  const f = state.filters;
  const stageOptions = [['seoul', '서울 재개발·재건축'], ['town', '경기·인천 공공주택지구']].map(([key, label]) => h('optgroup', { label },
    state.stages[key].map((name) => h('option', { value: `${key}:${name}`, selected: f.stage === `${key}:${name}` }, name))));
  setView(
    h('div', { class: 'page-lead' }, navLink('#region', '지역 지도로 보기', { class: 'text-link', key: 'to-map' }), pageTitle('전체 사업'),
      h('p', { class: 'sub lead' }, '자료에 있는 서울 재개발·재건축과 경기·인천 공공주택지구를 모두 봅니다.')),
    h('div', { class: 'filters', id: 'filters', role: 'group', 'aria-label': '거르기' },
      choice('지역', 'data-area', [['all', '전체'], ['서울', '서울'], [TOWN_AREA, TOWN_AREA]], f.area),
      choice('유형', 'data-kind', [['all', '모든 유형'], ['재개발', '재개발'], ['재건축', '재건축']], f.kind),
      choice('분양 시기', 'data-when', [['all', '모든 시기'], ['plan', '공고나 계획이 있는 곳']], f.when),
      h('span', { class: 'visually-hidden', id: 'kind-locked-note' }, '경기·인천은 공공주택지구만 있어 유형을 고를 수 없습니다.'),
      h('label', { class: 'field' }, '구', guSelect('all-gu', f.district, [...DISTRICTS].sort((a, b) => a.localeCompare(b, 'ko')))),
      h('label', { class: 'field' }, '단계', h('select', { id: 'all-stage' }, h('option', { value: '' }, '모든 단계'), stageOptions)),
      h('label', { class: 'field' }, '이름', h('input', { type: 'search', id: 'all-q', placeholder: '구역명, 구, 동', autocomplete: 'off', spellcheck: 'false', value: f.q || null })),
      h('button', { type: 'button', class: 'btn ghost', 'data-all-reset': '' }, '조건 지우기')),
    h('p', { class: 'sub', id: 'all-count' }),
    h('ul', { class: 'cand-list', id: 'all-list' }),
    h('button', { type: 'button', class: 'btn more', id: 'all-more', 'data-all-more': '', hidden: true }),
  );
  applyFilters({ keepPage: true });
}

/** 공고 중이거나 분양 계획이 보도된 사업인지(지구는 블록의 계획) */
function isPlanned(p) {
  if (['live', 'plan'].includes(state.timing.get(p.id)?.kind)) return true;
  const plan = stageGroup(p) === 'town' ? townPlan(p, state.today) : null;
  return Boolean(plan?.plan) && !plan.late;
}

/** 목록과 비교에 적는 세대수. 보도된 일반분양이 있으면 그 수, 없으면 서울시 자료의 조합원 몫을 포함한 수. 둘은 다른 수라 늘 이름을 붙인다 */
function sizeText(p, t) {
  if (t.plan?.saleHouseholds) return `일반분양 ${fmtCount(t.plan.saleHouseholds)}`;
  if (p.region !== '서울' || p.kind === '공공주택지구') return totalText(p) ?? '세대수 자료 없음';
  return Number.isFinite(p.saleHouseholds) ? `조합원 포함 ${fmtCount(p.saleHouseholds)}` : '세대수 자료 없음';
}

function applyFilters({ keepPage = false } = {}) {
  const f = state.filters;
  if (!keepPage) state.shown = PAGE_SIZE;
  state.visible = state.projects.filter((p) => matchesFilters(p, f, { planned: isPlanned(p), hay: state.hay.get(p.id) }));
  const locked = kindLocked(f);
  for (const [name, value] of [['area', f.area], ['kind', f.kind], ['when', f.when]]) {
    for (const btn of $('filters').querySelectorAll(`[data-${name}]`)) btn.setAttribute('aria-pressed', String(btn.getAttribute(`data-${name}`) === value));
  }
  // disabled 대신 aria-disabled: 포커스가 남고 화면 읽기 프로그램이 이유(kind-locked-note)를 읽는다. 누르면 nextFilters 가 무시한다
  for (const btn of $('filters').querySelectorAll('[data-kind]')) {
    if (locked) {
      btn.setAttribute('aria-disabled', 'true');
      btn.setAttribute('aria-describedby', 'kind-locked-note');
    } else {
      btn.removeAttribute('aria-disabled');
      btn.removeAttribute('aria-describedby');
    }
  }
  $('all-gu').value = f.district ?? '';
  $('all-stage').value = f.stage;
  if ($('all-q').value.trim() !== f.q) $('all-q').value = f.q;
  renderAllList();
}

function renderAllList() {
  const total = state.visible.length;
  const shown = state.visible.slice(0, state.shown);
  $('all-count').textContent = `${total.toLocaleString('ko-KR')}곳`;
  $('all-list').hidden = !total;
  $('all-list').replaceChildren(...shown.map(allRow));
  $('all-empty')?.remove();
  if (!total) $('all-list').before(emptyBlock());
  $('all-more').hidden = shown.length >= total;
  $('all-more').textContent = `더 보기 (${shown.length}/${total})`;
}

function allRow(p) {
  const t = state.timing.get(p.id);
  const town = stageGroup(p) === 'town';
  const plan = town ? townPlan(p, state.today) : null;
  const sale = town ? latestSale(p) : null;
  return h('li', { class: 'cand-row' },
    h('div', { class: 'cand-name' }, navLink(linkFor(p), p.name ?? '', { class: 'strong big', key: `al:${p.id}` }), ' ', h('span', { class: 'sub' }, `${p.region === '서울' ? p.district ?? '' : placeLabel(p)} ${kindText(p)}`.trim())),
    h('div', { class: 'cand-when' }, h('b', {}, town && t.kind !== 'live' ? plan.text : t.label), h('span', { class: 'sub' }, ` ${stageAge(p, state.todayYm)}`)),
    h('div', { class: 'cand-size sub' }, sale ? `최근 분양 ${sale}` : totalText(p) ?? '세대수 자료 없음'));
}

/** 결과가 없을 때의 안내 하나: 걸린 조건과 되돌릴 단추 */
function emptyBlock() {
  const e = emptyState(state.filters);
  return h('div', { class: 'empty', id: 'all-empty' },
    h('p', {}, e.title), e.conditions.length ? h('p', { class: 'sub' }, `고른 조건: ${e.conditions.join(', ')}`) : null,
    e.clearQuery ? h('button', { type: 'button', class: 'btn', 'data-all-clear-q': '' }, '검색어 지우기') : null);
}

function filtersChanged() {
  const { district, stage } = state.filters;
  state.route = { kind: 'all', district, stage: stage || null };
  replaceHash(hashFor({ page: 'region/all', district, stage: stage || null }));
  applyFilters();
  announce(`${state.visible.length}곳`);
}

export function setFilter(key, value) {
  state.filters = nextFilters(state.filters, key, value);
  filtersChanged();
}

export function resetFilters() {
  state.filters = { ...DEFAULT_FILTERS };
  filtersChanged();
}

export function clearQuery() {
  setFilter('q', '');
  $('all-q').focus();
}

export function showMoreAll() {
  const first = state.shown;
  state.shown += PAGE_SIZE;
  renderAllList();
  $('all-list').children[first]?.querySelector('a')?.focus();
}

/** 자료가 바뀔 때 한 번: 분양 시기와 서울 후보 */
export function prepareRegion() {
  state.timing = new Map(state.projects.map((p) => [p.id, timing(p, state.today)]));
  state.found = candidates(state.projects, state.today);
}

