// 분양 예정 지도: 사업 상세(#p=)와 지구 상세(#t=). 맨 위에 언제 분양하는지와 그 근거를 두고, 아래에 단계, 공고, 소식, 자료를 보인다.

import {
  BLOCK_STATUS_CLASS, NEWS_CREDIT, NEWS_NOTE, RENTAL_SUFFIX, WHOLE_TOWN, WINNER_LABEL, blockDateLabel, blockKey, blockLatestText, blockRows, blockSel, blockSteps, blockTotalText,
  blockTypeLabel, briefView, cleanLinks, entriesOf, fmtManwon, hashFor, inBlock, isNaverItem, isRentalNotice, isYmd, monthLabel, naturalBlock, receivingNow, receptionStages, sameBlock, splitBlocks, stageShort, toYm,
  townGroupCounts, townGroupOf,
} from './core.js';
import { mergePeriods } from './calendar-core.js';
import { cleanRates, dayLabel, endedSales, outletName, priceItems, projectChance, rateLabel, stageAge, stageMonths, townPlan } from './home-core.js';
import { md } from './rent-core.js';
import {
  $, announce, extLink, fmtCount, h, isNew, joinLinks, keepFocus, narrow, pageTitle, performanceBox, placeLabel, reduceMotion, section, setView, stagesOf, state, timelineItem,
} from './ui.js';
import { backLink, replaceHash } from './nav.js';
import { endedCard } from './page-schedule.js';

const dated = (src) => [outletName(src), src.date ? dayLabel(src.date) : null].filter(Boolean).join(', ');
const starButton = (id) => {
  const on = state.stars.includes(id);
  return h('button', { type: 'button', class: 'star-btn', 'data-star': id, 'data-key': `star:${id}`, 'aria-pressed': String(on) }, on ? '관심 사업에 담음' : '관심 사업에 담기');
};

function renderMissing(id, fallback) {
  setView(backLink(fallback), pageTitle('사업을 찾지 못했습니다'),
    h('p', { class: 'sub' }, `링크의 사업(${id})이 이번 자료에 없습니다. 구역 정리나 이름 변경으로 빠졌을 수 있습니다.`));
}

/** 접수 단계와 당첨자 발표 한 줄: '특별공급 1/4, 1순위 1/5~1/6, 2순위 1/7, 당첨자 발표 1/13' */
export function noticeSchedule(n) {
  const steps = mergePeriods(receptionStages(n).map((s) => ({ label: stageShort(s.name) || '접수', start: s.start, end: s.end })));
  const parts = steps.map((s) => `${s.label} ${md(s.start)}${s.end !== s.start ? `~${md(s.end)}` : ''}`);
  if (isYmd(n?.winnerDate)) parts.push(`${WINNER_LABEL} ${md(n.winnerDate)}`);
  return parts.join(', ');
}

// --- 사업 상세 ------------------------------------------------------------------------

/** 맨 위 답 상자: 언제 분양하는지, 왜 그렇게 보는지 */
function answer(p) {
  const t = state.timing.get(p.id);
  const ym = toYm(p.stageDates?.[p.stage]);
  const asOf = toYm(p.asOf);
  const stageText = p.stage ? `${p.stage} 단계${ym ? `(${monthLabel(ym)})` : ''}입니다${asOf ? `. 서울시 ${monthLabel(asOf)} 자료 기준입니다` : ''}.` : '';
  const chance = projectChance(p, state.data.chances, state.todayYm);
  if (t.kind === 'live') {
    const n = t.notice;
    const when = noticeSchedule(n);
    return [`지금 ${t.label}`, [h('p', {}, h('b', {}, n.name || '청약 공고'), when ? `, ${when}` : `, 접수 마감 ${dayLabel(n.end)}`), h('p', {}, '접수일과 분양가는 공고문에서 확인하세요.')], extLink(n.url, '청약홈 공고 보기', { class: 'btn-solid' })];
  }
  if (t.kind === 'sold') {
    return [`${monthLabel(t.sold.month)}에 분양`, h('p', {}, t.sold.name ? `${t.sold.name}(으)로 분양한 것으로 보도됐습니다. ` : '이미 분양한 것으로 보도됐습니다. ', extLink(t.sold.url, dated(t.sold)))];
  }
  if (t.kind === 'plan') {
    const { plan } = t;
    const who = plan.builder ? `${plan.builder} 계획이라` : '보도된 계획이라';
    return [`${plan.label} 분양 계획`, h('p', {}, t.late ? '계획한 시기가 지났지만 이 사이트가 확인한 공고는 아직 없습니다. ' : `${who} 늦어질 수 있습니다. 입주자모집공고는 아직 없습니다. `,
      stageText, plan.saleHouseholds ? ` 일반분양은 ${fmtCount(plan.saleHouseholds)}로 보도됐습니다.` : null, ' 계획 출처: ', extLink(plan.url, dated(plan)))];
  }
  if (t.kind === 'announced') return [t.label, h('p', {}, t.notice.name ? `${t.notice.name} 공고가 있었고 접수는 끝났습니다. ` : '공고가 있었고 접수는 끝났습니다. ', stageText)];
  if (t.kind === 'done') return ['준공한 사업', h('p', {}, stageText)];
  if (t.kind === 'likely') return ['이미 분양했을 가능성', h('p', {}, `${stageText} 착공한 지 2년 6개월이 넘었지만 이 사이트가 이은 공고가 없습니다. 분양을 마쳤는지는 청약홈에서 확인하세요.`)];
  return ['분양 시기 모름', h('p', {}, `분양 계획 보도를 찾지 못했습니다. ${t.nonApt ? `${t.nonApt} 공고는 있었지만 아파트 공고는 아직 찾지 못했습니다. ` : ''}${stageText}`, chance ? ` ${chance}` : null)];
}

export function renderProject(id) {
  const p = state.byId.get(id);
  if (!p) {
    renderMissing(id, 'list');
    return;
  }
  const seoul = p.region === '서울';
  const t = state.timing.get(p.id);
  const [headline, body, action] = answer(p);
  const kindName = p.subKind && p.subKind !== p.kind ? `${p.kind ?? ''} (${p.subKind})` : p.kind;
  const place = [t.plan?.brand, `${placeLabel(p)} ${kindName ?? ''}`.trim(), p.address || p.roadAddress].filter(Boolean).join(', ');
  const notices = entriesOf(p.notices);
  const news = state.feed.filter((f) => f.projectId === p.id && f.date <= state.today);
  const cell = (label, value) => h('div', {}, h('dt', {}, label), h('dd', { class: value === null ? 'is-none' : null }, value ?? '자료 없음'));
  const size = (n) => (typeof n === 'number' ? fmtCount(n) : null);
  setView(
    h('div', { class: 'page-lead' }, backLink(seoul ? 'list' : 'region'), pageTitle(p.name ?? '', ' ', h('small', {}, place))),
    h('section', { class: 'answer', 'aria-labelledby': 'ans-h' }, h('h2', { id: 'ans-h' }, headline), body, h('div', { class: 'answer-act' }, action ?? null, starButton(p.id))),
    h('dl', { class: 'cells' },
      cell('전체', size(p.households)),
      seoul ? cell('분양 (조합원 포함)', size(p.saleHouseholds)) : null,
      seoul && typeof p.rentalHouseholds === 'number' ? cell('임대', size(p.rentalHouseholds)) : null,
      cell('일반분양', size(p.generalSupply) ?? (t.plan?.saleHouseholds ? `${fmtCount(t.plan.saleHouseholds)} (보도)` : t.kind === 'live' ? '공고문 확인' : ['unknown', 'plan'].includes(t.kind) ? '공고 때 확정' : null))),
    stepsSection(p, t),
    priceSection(p),
    noticesSection(notices),
    newsSection(news),
    sourcesSection(p, t),
  );
}

function stepsSection(p, t) {
  const stages = stagesOf(p);
  let idx = Number.isInteger(p.stageIndex) ? p.stageIndex : stages.indexOf(p.stage);
  if (idx < 0 || idx >= stages.length) idx = stages.indexOf(p.stage);
  if (idx < 0) return null;
  const dates = p.stageDates && typeof p.stageDates === 'object' ? p.stageDates : {};
  const months = stageMonths(p, state.todayYm);
  const sale = { plan: ['분양', t.label], live: ['분양', '공고 중'], sold: ['분양', t.sold ? monthLabel(t.sold.month) : null], announced: ['분양', t.label] }[t.kind] ?? null;
  return section('hist-h', '지나온 단계', null,
    h('ol', { class: 'steps' }, stages.slice(0, idx + 1).map((name, i) => h('li', { 'aria-current': i === idx ? 'step' : null },
      h('b', {}, name), h('span', { class: 'sub block' }, monthLabel(toYm(dates[name])) ?? '날짜 자료 없음', i === idx && months ? `, ${stageAge(p, state.todayYm).replace(`${p.stage} `, '')}` : null))),
    sale && stages[idx] !== '일반분양' ? h('li', { class: 'is-sale' }, h('b', {}, sale[0]), h('span', { class: 'sub block' }, sale[1])) : null));
}

/** 이 사업의 시세 비교와 경쟁률, 같은 구의 최근 분양. 자료가 하나도 없으면 구역을 두지 않는다 */
function priceSection(p) {
  const price = priceItems(state.data.home?.price, { byId: state.byId, rentals: state.rentals, today: state.today }).filter((x) => x.projectId === p.id && x.gap);
  const rates = cleanRates(state.data.home?.rates).filter((r) => r.projectId === p.id);
  const near = endedSales(state.projects, state.data.home?.rates, state.today).filter((e) => e.place && e.place === p.district && e.project?.id !== p.id && (e.rate || e.performance)).slice(0, 4);
  if (!price.length && !rates.length && !near.length) return null;
  return section('price-h', '가격 가늠', null,
    price.length || rates.length ? h('ul', { class: 'ended' },
      price.map((x) => h('li', { class: 'ended-card' }, h('b', {}, `${x.name}${x.area ? ` ${Math.floor(x.area)}㎡` : ''}, 주변 시세보다 ${x.gap}`), h('span', { class: 'block' }, x.price), h('span', { class: 'block' }, x.compare), x.basis ? h('span', { class: 'sub block' }, x.basis) : null)),
      rates.map((r) => h('li', { class: 'ended-card' }, h('b', {}, `1순위 ${r.shortfall ? '미달, ' : ''}${rateLabel(r.rate)}`), h('span', { class: 'block' }, `${r.name}, ${monthLabel(r.date.slice(0, 7))} 공고`),
        r.price ? h('span', { class: 'block' }, `분양가 최고 ${fmtManwon(r.price)}${r.area ? ` (${Math.floor(r.area)}㎡)` : ''}`) : null,
        h('span', { class: 'sub block' }, '청약홈 실시간 집계이며 최종 발표와 다를 수 있습니다.')))) : null,
    near.length ? h('h3', {}, '같은 구의 최근 분양') : null,
    near.length ? h('ul', { class: 'ended' }, near.map((e) => endedCard(e, { key: 'near' }))) : null);
}

function noticesSection(notices) {
  if (!notices.length) return null;
  const list = [...notices].sort((a, b) => String(b.announceDate ?? '').localeCompare(String(a.announceDate ?? '')));
  return section('notice-h', '이 사업의 공고', null, h('ul', { class: 'plain-list' }, list.map((n) => h('li', {},
    extLink(n.url, n.name || '청약 공고', { class: 'strong' }),
    h('span', { class: 'sub block' }, [n.typeLabel, isRentalNotice(n) ? '임대' : null, isYmd(n.announceDate) ? `${n.announceDate} 공고` : null, noticeSchedule(n) || (isYmd(n.end) ? `접수 마감 ${dayLabel(n.end)}` : null)].filter(Boolean).join(', '))))));
}

function newsSection(news) {
  return section('pj-news-h', `이 사업의 소식${news.length ? ` ${news.length}건` : ''}`, null,
    news.length ? h('ol', { class: 'tline' }, news.map((f) => timelineItem(f)))
      : h('p', { class: 'sub' }, '이 사업으로 모은 소식이 아직 없습니다. 청약홈 공고나 단계 변경, 기사가 나오면 여기에 쌓입니다.'),
    news.some(isNaverItem) ? h('p', { class: 'sub small' }, NEWS_NOTE, ' ', h('small', { class: 'news-credit' }, NEWS_CREDIT)) : null);
}

function sourcesSection(p, t) {
  const links = entriesOf(p.sources).map((src) => h('li', {}, extLink(src.url, src.title || '출처'), h('span', { class: 'sub' }, `, ${src.date || p.asOf || '날짜 모름'} 기준`)));
  if (t?.plan) links.push(h('li', {}, extLink(t.plan.url, `분양 계획: ${dated(t.plan)}`)));
  if (t?.sold) links.push(h('li', {}, extLink(t.sold.url, `분양한 달: ${dated(t.sold)}`)));
  links.push(h('li', {}, extLink('https://www.applyhome.co.kr/', '청약홈 분양정보')));
  return h('section', { class: 'sec is-light', 'aria-labelledby': 'src-h' }, h('h2', { id: 'src-h' }, '이 화면에 쓴 자료'), h('ul', { class: 'src-list' }, links),
    typeof p.notes === 'string' && p.notes.trim() ? h('details', { class: 'memo' }, h('summary', {}, '조사 메모'), h('p', {}, p.notes)) : null);
}

// --- 지구 상세 ------------------------------------------------------------------------

/** 지구 브리핑 글(briefView). 없으면 null. 글자는 모두 textContent */
function briefArticle(key) {
  const briefs = state.data?.briefs && typeof state.data.briefs === 'object' ? state.data.briefs : {};
  const v = briefView(Object.hasOwn(briefs, key) ? briefs[key] : null, state.data?.generatedAt);
  if (!v) return null;
  return h('article', { class: 'brief', 'aria-labelledby': 'brief-h' },
    h('h2', { id: 'brief-h' }, v.headline),
    v.paras.map((para) => h('p', {}, para.map((seg) => {
      if (seg.note) return h('sup', { class: 'brief-note' }, h('span', { class: 'visually-hidden' }, '출처 '), seg.text);
      return seg.bold ? h('b', {}, seg.text) : seg.text;
    }))),
    v.foot.length ? h('ol', { class: 'brief-foot', 'aria-label': '출처' }, v.foot.map((f) => h('li', {}, f.url ? extLink(f.url, f.label) : f.label))) : null,
    v.basis ? h('p', { class: 'sub small' }, v.basis) : null);
}

/** 지구의 답 상자: 접수 중 > 앞으로 잡힌 일정 > 보도된 다음 계획 > 계획 없음 */
function townAnswer(p) {
  const live = receivingNow([p], state.today)[0];
  const plan = townPlan(p, state.today);
  const planLine = h('p', {}, plan.plan ? `다음 분양 계획은 ${plan.text}입니다. 보도된 계획이라 늦어질 수 있습니다.` : '보도된 다음 분양 계획을 찾지 못했습니다.');
  if (live) {
    const until = live.winnerDate ? `${WINNER_LABEL}는 ${dayLabel(live.winnerDate)}입니다` : `${dayLabel(live.end)}에 마감합니다`;
    return [`${[live.block, live.stage].filter(Boolean).join(' ')} 접수 중`, [h('p', {}, `${live.rental ? '임대 공고입니다. ' : ''}${until}.`), planLine]];
  }
  const next = state.events.find((e) => e.projectId === p.id && e.end >= state.today);
  if (next) return [`${next.what} ${dayLabel(next.start)}`, [h('p', {}, `${next.name}${next.saleKind === '임대' ? ' (임대)' : ''} 일정입니다.`), planLine]];
  if (plan.plan) return [plan.late ? '계획한 시기가 지남' : `다음 분양 ${plan.text}`, h('p', {}, plan.late ? `${plan.text}. ` : '보도된 계획이라 늦어질 수 있습니다. ', '블록별 출처는 아래 카드에 있습니다.')];
  return [plan.text === '분양 계획 없음' ? '분양 계획 없음' : '다음 계획 없음', h('p', {}, plan.text === '분양 계획 없음' ? '보도된 다음 계획은 임대 블록뿐입니다.' : '보도된 다음 분양 계획을 찾지 못했습니다.')];
}

export function renderTown(id, block) {
  const p = state.byId.get(id);
  if (!p) {
    renderMissing(id, 'region');
    return;
  }
  state.townBlock = block ?? null;
  const rows = blockRows(p, state.today);
  const totalText = blockTotalText(p.blockTotal);
  const totalSrc = cleanLinks(p.blockTotal?.sources)[0] ?? null;
  const groups = townGroupCounts(rows);
  const [headline, body] = townAnswer(p);
  setView(
    h('div', { class: 'page-lead' }, backLink('region'),
      pageTitle(p.name ?? '', ' ', h('small', {}, [`${placeLabel(p)} ${p.subKind ?? p.kind ?? ''}`.trim(), typeof p.households === 'number' ? `계획 ${fmtCount(p.households)}` : null, p.stage].filter(Boolean).join(', '))),
      totalText ? h('p', { class: 'sub' }, totalSrc ? extLink(totalSrc.url, totalText) : totalText) : null),
    h('section', { class: 'answer', 'aria-labelledby': 'ans-h' }, h('h2', { id: 'ans-h' }, headline), body, h('div', { class: 'answer-act' }, starButton(p.id))),
    briefArticle(p.id),
    groups.length ? h('ul', { class: 'gcounts', 'aria-label': '묶음별 블록 수' }, groups.map((g) => h('li', { class: `gc g-${g.key}` }, h('b', {}, String(g.n)), h('span', {}, g.label)))) : null,
    h('div', { class: 'town-cols' },
      h('section', { class: 'blocks-sec', 'aria-labelledby': 'blk-title' },
        h('h2', { id: 'blk-title' }, rows.length ? `블록 ${new Set(rows.map((r) => blockKey(r.block))).size}곳` : '블록'),
        rows.length ? h('p', { class: 'sub' }, '블록을 누르면 그 블록 소식만 보입니다.') : null,
        h('ul', { class: 'bgrid', id: 'bgrid' }),
        rows.length ? h('details', { class: 'memo' }, h('summary', {}, '블록 자료를 읽는 법'),
          h('p', {}, '출처로 확인한 블록만 보여 줍니다. 사업승인 날짜는 승인일을 모르면 보도일이고, 유형이 출처에 없으면 "유형 미확인"입니다. '
            + '분양과 임대가 함께 있는 블록은 카드를 나누지만 소식은 블록 이름으로 묶습니다.'
            + (rows.some((r) => r.performance) ? ' 분양 성과의 시세 비교는 주변 단지 실거래로 추정한 신축 환산 값이며, 신뢰도가 낮거나 차익 공유 유형이면 숫자를 보이지 않습니다.' : '')
            + (totalText ? ' 위 전체 블록 수 문구는 그 출처가 보도한 수치라 카드 수와 같은 기준이 아닙니다.' : ''))) : null),
      h('section', { class: 'tnews', 'aria-labelledby': 'tnews-title' },
        h('div', { class: 'tnews-head' }, h('h2', { id: 'tnews-title', tabindex: '-1' }), h('span', { id: 'tnews-reset' })),
        h('div', { class: 'chips', id: 'tnews-chips', role: 'group', 'aria-label': '블록으로 소식 거르기' }),
        h('ol', { class: 'tline', id: 'tnews-list' }),
        h('p', { class: 'sub small' }, '소식은 하루 두 번 모읍니다. "검색: NAVER" 표시 기사는 언론사 제목 그대로이며 제목에서 블록 이름을 읽지 못하면 지구 전체로 묶습니다.'))),
    sourcesSection(p, null),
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

/** 주소만 바뀌어 블록이 달라졌을 때(뒤로·앞으로 가기) */
export function showBlock(block) {
  state.townBlock = block;
  keepFocus($('view'), () => {
    renderTownBlocks();
    renderTownNews();
  });
}

/** 블록 카드·칩: 같은 블록을 다시 누르면 지구 소식 전체로 */
export function pickBlock(block, { fromCard = false } = {}) {
  const r = state.route;
  if (r?.kind !== 'town') return;
  const next = block && !sameBlock(state.townBlock, block) ? block : null;
  state.route = { ...r, block: next };
  replaceHash(hashFor({ town: r.id, block: next }));
  showBlock(next);
  announce($('tnews-title').textContent);
  // 좁은 화면에서는 소식이 카드 아래에 있어 카드를 누르면 소식으로 내려간다
  if (fromCard && next && narrow.matches) $('tnews-title').scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
}

/** 관심 사업 단추를 지금 값으로 */
export function syncStar(btn, id) {
  const next = starButton(id);
  btn.replaceWith(next);
  next.focus();
}
