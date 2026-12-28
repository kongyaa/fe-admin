// 분양 예정 지도: 서울·하남 임대(#rent, #rent=<공고 id>).

import { cleanLinks, entriesOf, hashFor, monthLabel, positive, sourceOutlet, textOrNull } from './core.js';
import {
  RENT_AREAS, RENT_EMPTY, RENT_MIN_AREA, RENT_ROWS, RENT_TITLE, RENT_WHOS, capNote, rentBar, rentCalText, rentCarriedText, rentCaveat, rentCompare, rentDays, rentDday, rentFacts, rentFoldKinds, rentGroups,
  rentHanamRows, rentHanamText, rentHouseholds, rentMatches, rentMonths, rentPhase, rentPick, rentPlace, rentRange, rentSourceLabel, rentStampText, rentUnitLines, rentUpdateLabel, rentWarnings, rentWhen,
} from './rent-core.js';
import { $, announce, choice, extLink, h, icon, keepFocus, narrow, pageTitle, reduceMotion, setView, state } from './ui.js';
import { replaceHash } from './nav.js';

const rentGroupsNow = () => rentGroups(state.rentals?.notices, state.today, state.rent);

export function renderRent(id) {
  const r = state.rentals;
  state.rent.id = id;
  revealRent(id);
  setView(
    h('div', { class: 'page-head' },
      h('div', { class: 'page-lead' }, pageTitle(RENT_TITLE),
        h('p', { class: 'sub lead' }, `전용 ${RENT_MIN_AREA}㎡ 이상 아파트가 있는 장기 거주형 공고를 먼저 보여 줍니다. 원룸형, 매입임대, 청년 전용은 아래에 접어 둡니다.`),
        r ? h('p', { class: 'sub small' }, rentStampText(r)) : null),
      r ? h('div', { class: 'cond' }, choice('지역', 'data-rent-area', RENT_AREAS, state.rent.area), choice('신청 대상', 'data-rent-who', RENT_WHOS, state.rent.who)) : null),
    r ? h('div', { class: 'rent-body', id: 'rent-body' }) : h('p', { class: 'status' }, RENT_EMPTY),
    h('p', { class: 'sub rent-foot' }, '공개 사이트라 내 소득이나 자격에 맞는지는 판단하지 않습니다. 신청 전에 공고문을 꼭 확인하세요.'),
  );
  if (r) renderRentBody();
}

/** 임대 화면 안에서 공고만 바뀐 경우(주소를 고쳤거나 뒤로·앞으로) */
export function showRent(id) {
  state.rent.id = id;
  revealRent(id);
  keepFocus($('view'), renderRentBody);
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
  return h('section', { class: 'rcal', 'aria-labelledby': 'rent-cal-title' },
    h('div', { class: 'rcal-head' },
      h('h2', { id: 'rent-cal-title' }, name),
      h('span', { class: 'sub' }, '누르면 아래에 조건이 열립니다'),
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
            h('span', { class: 'rcal-label', style: { gridColumn: place }, 'aria-hidden': 'true' }, h('b', {}, n.name), ' ', h('span', { class: 'sub' }, rentCalText(n))));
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
  const block = (title, list) => (list.length ? [h('h2', {}, title), h('ul', { class: 'rlist' }, list.map(item))] : []);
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
  const panel = (...children) => h('section', { class: 'rdetail', id: 'rent-detail', 'aria-labelledby': 'rent-title' }, children);
  const title = (text) => h('h2', { class: 'rdetail-title', id: 'rent-title', tabindex: '-1' }, text);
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
    h('h3', {}, anyPrice ? '단지별 보증금' : anyArea ? '단지별 면적' : '단지'),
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
    h('div', { class: 'rdetail-head' }, title(n.name), sub ? h('p', { class: 'sub' }, sub) : null),
    rentWarnings(n).map((text) => h('p', { class: 'rwarn' }, text)),
    h('dl', { class: 'rfacts' }, rentFacts(n).map((f) => h('div', {}, h('dt', {}, f.label), h('dd', {}, f.value)))),
    table,
    cmp.lines.length || cmp.official || cmp.reason ? h('div', { class: 'rcompare' },
      h('h3', {}, '주변 전세와 비교'),
      cmp.lines.map((l) => h('p', {}, h('b', {}, l.head), h('span', {}, l.text), l.basis ? h('small', {}, l.basis) : null)),
      cmp.official ? h('p', {}, h('b', {}, cmp.official.text), h('small', {}, '출처: ', extLink(cmp.official.source.url, rentSourceLabel(cmp.official.source)))) : null,
      cmp.unchecked.map((x) => h('p', {}, h('span', {}, x.names), h('small', {}, x.text))),
      cmp.reason ? h('p', {}, cmp.reason) : null,
      cmp.lines.length ? h('p', { class: 'rcaveat' }, capNote(n.depositCap), ' ', rentCaveat(n)) : null) : null,
    h('div', { class: 'rpart' }, h('h3', {}, '신청 조건'), h('p', { class: 'rcond' }, conditions ?? '신청 조건은 공고문을 확인하세요.')),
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
      h('h2', { id: 'rent-hanam-title' }, '하남'),
      h('p', { class: 'sub' }, rentHanamText({
        total: inArea({ area: '하남' }), shown: inArea({ area: '하남', who: state.rent.who }), checked: !r.lhFailed.includes('하남'), towns,
      }))),
    rows.length ? h('div', { class: 'rtable-wrap is-box', tabindex: '0', role: 'region', 'aria-label': `${towns.join('·') || '하남'} 임대 블록 표` },
      h('table', { class: 'rtable rblocks' },
        h('thead', {}, h('tr', {}, ['블록', '유형', '세대', '진행'].map((t) => h('th', { scope: 'col', class: t === '세대' ? 'num' : null }, t)))),
        h('tbody', {}, rows.map((b) => h('tr', {},
          h('th', { scope: 'row' }, b.block), h('td', {}, b.type),
          h('td', { class: 'num' }, b.households !== null ? b.households.toLocaleString('ko-KR') : '-'),
          h('td', {}, b.plan ? h('b', { class: 'rplan' }, b.progress) : b.progress)))))) : null,
    h('p', { class: 'sub' }, sources.length ? ['출처: ', sources.flatMap((s, i) => (i ? [', ', extLink(s.url, sourceOutlet(s), { title: s.title })] : [extLink(s.url, sourceOutlet(s), { title: s.title })])), '. '] : null,
      '감일·미사처럼 이미 입주한 단지의 예비입주자 모집은 LH 공고로 확인되면 위 목록에 보입니다. GH 등 다른 기관의 공고는 확인하지 않습니다.'));
}

/** 고른 공고를 주소에 바꿔 쓴다(기록을 늘리지 않아 뒤로 가기는 임대 화면에 오기 전으로) */
function setRentId(id) {
  state.rent.id = id;
  state.route = { kind: 'rent', id };
  replaceHash(hashFor({ rent: id ?? '' }));
}

/** 막대·목록의 공고를 고른다. 상세가 화면 밖이면(휴대폰, 긴 목록) 그 자리로 옮긴다 */
export function pickRent(id) {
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

export function setRentFilter(key, value) {
  state.rent[key] = value;
  // 고른 공고가 필터에 가려지면 첫 공고로
  const g = rentGroupsNow();
  if (state.rent.id && ![...g.open, ...g.soon, ...g.unknown, ...g.folded].some((n) => n.id === state.rent.id)) setRentId(null);
  keepFocus($('view'), renderRentBody);
  const main = g.open.length + g.soon.length + g.unknown.length;
  announce(`장기 거주형 공고 ${main}건${g.folded.length ? `, 접어 둔 공고 ${g.folded.length}건` : ''}`);
}

export function setRentMonth(ym) {
  if (!ym) return;
  state.rent.month = ym;
  keepFocus($('view'), renderRentBody);
  announce(`${monthLabel(ym)} 접수 일정`);
}

/** 단지 표를 모두 펼치고 새로 보인 첫 줄로 포커스 */
export function showAllRentRows(id) {
  state.rent.allRows = id;
  renderRentBody();
  const row = $('rent-detail')?.querySelectorAll('tbody th')[RENT_ROWS];
  if (!row) return;
  row.setAttribute('tabindex', '-1');
  row.focus();
}

