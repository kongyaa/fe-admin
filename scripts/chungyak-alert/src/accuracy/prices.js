import { median } from '../util.js';
import { blockKey } from '../pipeline/expected-window.js';
import { MIN_CASES, createPart, objectsOf, won } from './part.js';
import { REASON, isGone } from './predictions.js';
import { priceProblem } from './site-shape.js';

// 주변 시세 추정과 그 블록의 실제 거래. 자기 거래가 없는 블록은 주변 단지로 추정하고(범위가 동·시군구),
// 그 블록의 거래가 쌓이면 now 자리에 자기 거래로 잰 값(범위가 '같은 단지')이 나온다. 그 값을 답으로 보고 두 추정을 따로 채점한다.
// - now: 답이 나오기 전 마지막으로 보여 준 '오늘 기준' 추정
// - atNotice: 공고일 기준 추정. 화면의 '공고 당시' 할인율이 이 값으로 나온다
// 추정과 답은 서로 다른 거래로 계산하므로 같은 값을 두 번 계산하는 것이 아니다. 다만 그 사이의 시세 변동도 오차에 들어간다.

export const OWN_SCOPE = '같은 단지';
export const CLOSE = 0.1;
// 대표 주택형이 바뀌어 면적이 이만큼(전용㎡) 넘게 다르면 견주지 않는다
const AREA_GAP = 3;

const TRACKS = {
  now: { id: 'price', title: '주변 시세 추정(오늘 기준)과 실제 거래', note: '추정한 날부터 실제 거래가 쌓일 때까지의 시세 변동도 오차에 들어 있습니다.' },
  atNotice: { id: 'priceNotice', title: '공고 당시 시세 추정(할인율의 근거)과 실제 거래', note: '공고일부터 실제 거래가 쌓일 때까지의 시세 변동이 오차에 들어 있어, 오래된 공고일수록 크게 나옵니다.' },
};
const LATE = '처음 볼 때 이미 자기 거래로 잰 블록';

const percent = (value) => `${value > 0 ? '+' : ''}${Math.round(value * 1000) / 10}%`;

function judge(open, actual, date) {
  const base = {
    name: open.name, estimate: open.estimate, area: open.area, asOf: open.asOf, scope: open.scope, confidence: open.confidence,
    actual: actual.estimate, actualArea: actual.area, samples: actual.samples, recordedAt: date,
  };
  if (Math.abs(open.area - actual.area) > AREA_GAP) return { ...base, reason: '대표 면적이 바뀌어 견줄 수 없음' };
  const error = (open.estimate / open.area) / (actual.estimate / actual.area) - 1;
  return { ...base, error: Math.round(error * 1000) / 1000 };
}

function pointOf(performance, which) {
  const point = performance?.market?.[which];
  const area = performance?.representative?.area;
  if (!(point?.estimate > 0) || !(area > 0)) return null;
  return {
    estimate: point.estimate, area, own: point.scope === OWN_SCOPE, samples: point.samples ?? null, scope: point.scopeLabel ?? point.scope ?? null, confidence: point.confidence ?? null,
  };
}

const estimateOf = (name, point, asOf, date) => ({
  name, estimate: point.estimate, area: point.area, scope: point.scope, confidence: point.confidence, asOf, lastSeen: date,
});

/**
 * open: 아직 자기 거래가 없는 블록의 마지막 추정. 이번에 추정이 숨었거나 조회에 실패했으면 지난 추정을 그대로 둔다.
 * done: 견줘 본 블록과, 처음 볼 때 이미 자기 거래가 있어 견줄 추정이 없던 블록(late).
 */
function trackPrices(which, site, state, date, skip) {
  const open = { ...state.open };
  const done = { ...state.done };
  const cases = [...state.cases];
  for (const project of site.projects) {
    for (const row of objectsOf(project.blocks)) {
      if (row.rental) continue;
      const id = `${project.id}|${blockKey(row.block)}`;
      if (done[id]) continue;
      if (open[id]?.lastSeen < date) open[id] = { ...open[id], lastSeen: date };
      const { performance } = row;
      if (!performance) continue;
      const point = pointOf(performance, which);
      const now = pointOf(performance, 'now');
      const asOf = which === 'atNotice' ? performance.market?.atNotice?.asOf ?? performance.noticeDate ?? null : date;
      const usable = point && !point.own && asOf ? estimateOf(`${project.name} ${row.block}`, point, asOf, date) : null;
      if (now?.own) {
        // 공고 당시 추정은 자료에 계속 실려 있으므로 처음 보는 블록도 채점할 수 있다
        const estimate = open[id] ?? (which === 'atNotice' ? usable : null);
        if (estimate) cases.push(judge(estimate, now, date));
        done[id] = { at: date, ...(estimate ? {} : { late: true }) };
        delete open[id];
      } else if (usable) {
        // 지난 기록보다 오래된 사이트 자료로는 덮지 않는다
        if (!open[id] || open[id].lastSeen <= date) open[id] = usable;
      } else if (!open[id]) skip(performance.market ? '추정이 없음(비교 단지 부족, 낮은 신뢰도, 조회 실패)' : '시세 비교를 하지 않는 블록(수익공유형, 공고 정보 없음 등)');
    }
  }
  for (const [id, item] of Object.entries(open)) {
    if (!isGone(item, date)) continue;
    cases.push({ name: item.name, recordedAt: date, reason: REASON.gone });
    delete open[id];
  }
  return { open, done, cases };
}

// which: 'now' 또는 'atNotice'. state: 기록의 prices 또는 noticePrices. 반환 { part, state, alert }
export function checkPrices(which, site, state, date) {
  const { id, title, note } = TRACKS[which];
  const { check, skip, finish } = createPart(id, title);
  const alert = priceProblem(site);
  const next = alert ? state : trackPrices(which, site, state, date, skip);
  const judged = next.cases.filter((item) => item.reason === undefined);
  for (const item of judged) {
    check(Math.abs(item.error) <= CLOSE, `${item.name}: 추정 ${won(item.estimate)}(${item.asOf}, ${item.scope ?? '범위 모름'}), `
      + `실제 거래 ${won(item.actual)}(${item.recordedAt}), 오차 ${percent(item.error)}`);
  }
  for (const item of next.cases) if (item.reason !== undefined) skip(item.reason);
  skip(LATE, Object.values(next.done).filter((item) => item.late).length);
  const enough = judged.length >= MIN_CASES;
  const waiting = Object.values(next.open);
  return {
    part: finish({
      waiting: waiting.length,
      gone: waiting.filter((item) => item.lastSeen < date).length,
      notes: judged.length ? [note] : [],
      ...(enough ? { medianError: median(judged.map((item) => Math.abs(item.error))), withinShare: judged.filter((item) => Math.abs(item.error) <= CLOSE).length / judged.length } : {}),
    }),
    state: next,
    alert,
  };
}
