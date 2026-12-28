import { median } from '../util.js';
import { blockKey } from '../pipeline/expected-window.js';
import { MIN_CASES, createPart, objectsOf, won } from './part.js';

// 주변 시세 추정과 그 블록의 실제 거래. 공고 때는 자기 거래가 없어 주변 단지로 추정하고(범위가 동·시군구),
// 나중에 그 블록의 거래가 쌓이면 같은 자리에 자기 거래로 잰 값(범위가 '같은 단지')이 나온다. 그 전주까지의 추정을 기록해 두었다가 견준다.
// 두 값은 서로 다른 거래로 계산하므로 같은 값을 두 번 계산하는 것이 아니다. 다만 그 사이의 시세 변동도 오차에 들어간다.

export const OWN_SCOPE = '같은 단지';
export const CLOSE = 0.1;
// 대표 주택형이 바뀌어 면적이 이만큼(전용㎡) 넘게 다르면 견주지 않는다
const AREA_GAP = 3;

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

function pointOf(performance) {
  const now = performance.market?.now;
  const area = performance.representative?.area;
  if (!(now?.estimate > 0) || !(area > 0)) return null;
  return {
    estimate: now.estimate, area, own: now.scope === OWN_SCOPE, samples: now.samples ?? null,
    scope: now.scopeLabel ?? now.scope ?? null, confidence: now.confidence ?? null,
  };
}

/**
 * state: 기록의 prices. date: 사이트 자료의 날짜. 반환 { part, state }(넘겨받은 state는 바꾸지 않는다).
 * open: 아직 자기 거래가 없는 블록의 마지막 추정. 이번에 추정이 숨었거나 조회에 실패했으면 지난 추정을 그대로 둔다.
 * done: 견줘 본 블록과, 처음 볼 때 이미 자기 거래가 있던 블록(견줄 추정이 없음).
 */
export function checkPrices(site, state, date) {
  const { check, skip, finish } = createPart('price', '주변 시세 추정과 그 블록의 실제 거래');
  const open = { ...state.open };
  const done = { ...state.done };
  const cases = [...state.cases];
  for (const project of site.projects) {
    for (const row of objectsOf(project.blocks)) {
      if (row.rental || !row.performance) continue;
      const id = `${project.id}|${blockKey(row.block)}`;
      const point = pointOf(row.performance);
      if (done[id]) continue;
      if (!point) {
        if (!open[id]) skip(row.performance.market ? '추정이 없음(비교 단지 부족, 낮은 신뢰도, 조회 실패)' : '시세 비교를 하지 않는 블록(수익공유형, 공고 정보 없음 등)');
      } else if (!point.own) {
        // 지난 기록보다 오래된 사이트 자료로는 덮지 않는다
        if (open[id] && open[id].asOf > date) continue;
        open[id] = {
          name: `${project.name} ${row.block}`, estimate: point.estimate, area: point.area, scope: point.scope, confidence: point.confidence, asOf: date,
        };
      } else {
        if (open[id]) {
          cases.push(judge(open[id], point, date));
          delete open[id];
          done[id] = { at: date };
        } else done[id] = { at: date, late: true };
      }
    }
  }
  const judged = cases.filter((item) => item.reason === undefined);
  for (const item of judged) {
    check(Math.abs(item.error) <= CLOSE, `${item.name}: 추정 ${won(item.estimate)}(${item.asOf}, ${item.scope ?? '범위 모름'}), `
      + `실제 거래 ${won(item.actual)}(${item.recordedAt}), 오차 ${percent(item.error)}`);
  }
  for (const item of cases) if (item.reason !== undefined) skip(item.reason);
  skip('처음 볼 때 이미 자기 거래로 잰 블록', Object.values(done).filter((item) => item.late).length);
  const enough = judged.length >= MIN_CASES;
  return {
    part: finish({
      waiting: Object.keys(open).length,
      few: judged.length < MIN_CASES,
      notes: judged.length ? ['추정한 날부터 실제 거래가 쌓일 때까지의 시세 변동도 오차에 들어 있습니다.'] : [],
      ...(enough ? { medianError: median(judged.map((item) => Math.abs(item.error))), withinShare: judged.filter((item) => Math.abs(item.error) <= CLOSE).length / judged.length } : {}),
    }),
    state: { open, done, cases },
  };
}
