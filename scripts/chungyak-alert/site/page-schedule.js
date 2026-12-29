// 분양 예정 지도: 청약 일정. 오늘 이후의 분양·임대 접수와 발표를 주별로, 그 아래 최근 끝난 분양을 보인다.

import { PAGE_SIZE, discountLabel, fetchedText, fmtManwon, isTownView, kstYmd, linkFor, marketPointText, monthLabel } from './core.js';
import { condMatches, dayRange, noticeCount, rowMeta, scheduleWeeks } from './calendar-core.js';
import { endedSales, periodLabel, rateLabel } from './home-core.js';
import { rentGroups } from './rent-core.js';
import { $, condBar, extLink, h, keepFocus, navLink, pageTitle, section, setView, state } from './ui.js';

const matches = (e) => condMatches(e, state.cond);

export function renderSchedule() {
  setView(pageTitle('청약 일정'), h('div', { class: 'stack', id: 'sched' }), endedSection());
  renderScheduleBody();
}

/** 조건이 바뀔 때마다 다시 그리는 부분: 단추와 주별 목록 */
export function renderScheduleBody() {
  const box = $('sched');
  if (!box) return;
  keepFocus(box, () => {
    const ahead = state.events.filter((e) => e.end >= state.today);
    const weeks = scheduleWeeks(ahead, state.today, matches);
    const undated = state.cond.kind === '분양' ? [] : rentGroups(state.rentals?.notices, state.today).unknown.filter((n) => matches({ saleKind: '임대', who: n.audience }));
    box.replaceChildren(...[
      h('div', { class: 'cond' }, condBar(), h('p', { class: 'sub' }, `공고 ${noticeCount(ahead, matches)}곳. 소득, 자산, 청약통장 조건은 공고문에서 확인하세요.`)),
      ...weeks.map((w) => h('section', { class: 'day-sec', 'aria-labelledby': `w-${w.start}` },
        h('h2', { id: `w-${w.start}` }, w.title),
        h('ul', {}, w.rows.map((r) => h('li', { class: 'sched-row' },
          h('b', { class: 'sched-when' }, dayRange(r.start, r.end)),
          h('span', { class: 'sched-body' }, navLink(r.href, r.name, { class: 'strong big', key: `sc:${w.start}|${r.id}` }), h('span', { class: 'sub block' }, rowMeta(r))),
          h('span', { class: 'sched-tags' }, r.open ? h('span', { class: 'tag is-open' }, '접수 중') : null, h('span', { class: `tag k-${r.saleKind === '임대' ? 'rent' : 'sale'}` }, r.saleKind))))))),
      weeks.length ? null : h('p', { class: 'empty' }, ahead.length ? '고른 조건에 맞는 일정이 없습니다.' : '앞으로 날짜가 나온 공고가 없습니다.'),
      undated.length ? h('section', { class: 'day-sec', 'aria-labelledby': 'undated-h' },
        h('h2', { id: 'undated-h' }, '접수일을 모르는 임대 공고'),
        h('ul', {}, undated.map((n) => h('li', { class: 'sched-row' },
          h('span', { class: 'sched-body' }, navLink(`#rent=${encodeURIComponent(n.id)}`, n.name, { class: 'strong big', key: `un:${n.id}` }),
            h('span', { class: 'sub block' }, [n.agency, n.type].filter(Boolean).join(' '), '. 접수일은 공고문에서 확인하세요.')),
          h('span', { class: 'sched-tags' }, h('span', { class: 'tag k-rent' }, '임대')))))) : null,
    ].filter(Boolean));
  });
}

/** 한 단지의 결과 줄: 1순위 경쟁률, 분양가, 지금 시세. 있는 것만 */
export function resultLines(e, today = kstYmd()) {
  const rep = e.performance?.representative ?? null;
  const area = e.rate?.area ?? rep?.area ?? null;
  const price = e.rate?.price ?? rep?.topPrice ?? null;
  const now = e.performance?.now;
  const m = e.rate?.market;
  const out = [];
  if (e.rate) {
    out.push(['1순위 경쟁률', `${e.rate.shortfall ? '미달, ' : ''}${rateLabel(e.rate.rate)}`]);
  } else if (e.performance?.competition) out.push(['경쟁률', `${[e.performance.competition.scope, rateLabel(e.performance.competition.rate)].filter(Boolean).join(' ')}${e.performance.competition.api ? '' : ' (보도)'}`]);
  if (price) out.push(['분양가 최고', `${area ? `${Math.floor(area)}㎡ ` : ''}${fmtManwon(price)}`]);
  if (now?.shown) out.push(['지금 주변 시세', marketPointText(now, '지금', today).replace(/^지금 주변 신축 환산 시세 /, '')]);
  else if (m) {
    const basis = [m.scopeLabel, periodLabel(m.period), m.confidence ? `신뢰도 ${m.confidence}` : null, fetchedText(m.fetchedOn, today)].filter(Boolean).join(', ');
    out.push(['지금 주변 시세', `${fmtManwon(m.estimate)}${m.discountRate !== null ? ` 대비 분양가 ${discountLabel(m.discountRate)}` : ''}${basis ? ` (${basis})` : ''}`]);
  }
  return out;
}

export function endedCard(e, { key = 'en' } = {}) {
  const lines = resultLines(e);
  const href = e.project ? linkFor(e.project, { block: isTownView(e.project) ? e.block : null }) : null;
  return h('li', { class: 'ended-card' },
    href ? navLink(href, e.name, { class: 'strong', key: `${key}:${e.key}` }) : extLink(e.url, e.name, { class: 'strong' }),
    h('span', { class: 'sub block' }, [e.place, `${monthLabel(e.date.slice(0, 7))} 공고`].filter(Boolean).join(', ')),
    lines.length ? h('dl', { class: 'mini' }, lines.map(([t, v]) => h('div', {}, h('dt', {}, t), h('dd', {}, v)))) : null);
}

const ENDED_SHOWN = 6; // 처음 보이는 끝난 분양 수

function endedSection() {
  const list = endedSales(state.projects, state.data.home?.rates, state.today).slice(0, PAGE_SIZE);
  return section('end-h', '최근 끝난 분양', list.length ? '지난 여섯 달 동안 접수가 끝난 공고입니다. 확인된 경쟁률과 분양가, 지금 시세만 적었습니다.' : null,
    list.length ? h('ul', { class: 'ended' }, list.slice(0, ENDED_SHOWN).map((e) => endedCard(e))) : h('p', { class: 'empty' }, '지난 여섯 달 동안 접수가 끝난 분양 공고가 자료에 없습니다.'),
    list.length > ENDED_SHOWN ? h('details', { class: 'memo' }, h('summary', {}, `${list.length - ENDED_SHOWN}곳 더 보기`),
      h('ul', { class: 'ended' }, list.slice(ENDED_SHOWN).map((e) => endedCard(e)))) : null,
    list.some((e) => e.rate) ? h('p', { class: 'sub foot-note' }, '경쟁률 자료: 청약홈 실시간 집계이며 최종 발표와 다를 수 있습니다.') : null);
}
