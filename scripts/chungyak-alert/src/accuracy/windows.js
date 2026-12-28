import { WINDOW_RULES, addMonths, toMonth } from '../pipeline/expected-window.js';
import { planOf } from './plans.js';
import {
  PLAN_LATE, isFinished, summarize, track,
} from './predictions.js';
import { PREDICTING, noticeProblem, windowProblem } from './site-shape.js';

// 지도가 보여 주는 예상 시기(단계별 규칙, 지구의 다음 블록 계획)와 실제 공고.

// 오늘부터 다시 잡는 기간인지. 매주 밀려서 어떤 공고든 '맞음'이 되므로 채점하지 않는다
function isRolling(project, date) {
  if (project.windowRule === PLAN_LATE) return true;
  const rule = WINDOW_RULES[project.kind]?.[project.stage];
  if (!rule || project.windowRule !== `${project.kind}:${project.stage}`) return false;
  return (rule.fromToday === true || !toMonth(project.stageDates?.[project.stage])) && project.window?.from === addMonths(date, rule.from);
}

// 지금 사이트가 보여 주는 예측. 예측이 아니면(이미 공고, 접수 중, 준공, 단계 모름) null
export function predictionOf(project, date) {
  // 보도된 계획(plan)이 있는 사업은 plans.js가 채점한다. 여기서는 그 전에 보여 주던 규칙의 예측이 있으면 그것만 남는다.
  // 규칙 이름(windowRule 'reported')으로 가르지 않는다: 계획 자료 없이 그 이름을 쓰는 지구가 있다
  if (!PREDICTING.includes(project.windowStatus) || planOf(project, date) || isFinished(project)) return null;
  const base = {
    since: date, until: date, stage: project.stage ?? '단계 모름', rule: project.windowRule ?? null,
  };
  if (project.windowStatus === 'far') return { ...base, far: true };
  const from = toMonth(project.window?.from);
  const to = toMonth(project.window?.to);
  if (!from || !to) return null;
  return { ...base, from, to, ...(isRolling(project, date) ? { rolling: true } : {}) };
}

/** state: 기록의 windows. date: 사이트 자료의 날짜. 반환 { part, state, alert(기록을 건드리지 않은 이유 또는 null) } */
export function checkWindows(site, state, date) {
  // 아직 분양하지 않은 사업인데 예측이 하나도 읽히지 않는 경우
  const pending = site.projects.filter((project) => state.open[project.id] && !isFinished(project) && project.windowStatus !== 'done' && !planOf(project, date));
  const vanished = pending.length > 0 && !pending.some((project) => predictionOf(project, date))
    ? '전에 있던 예상 시기가 자료에서 모두 사라졌습니다. 꼴이 바뀌었는지 확인하세요. 지난 기록은 그대로 두었습니다.' : null;
  const alert = noticeProblem(site) ?? windowProblem(site) ?? vanished;
  const next = alert ? state : track({
    site, state, date, predict: (project) => predictionOf(project, date),
  });
  const part = summarize({ id: 'window', title: '예상 시기와 실제 공고', state: next, date });
  if (part.checked || part.overdue) {
    part.notes.push('맞음/맞춰 봄은 공고가 난 예측만입니다. 기간이 끝났는데 공고가 없는 예측은 따로 셉니다. 이미 분양했는데 공고를 잇지 못한 사업이 섞여 있을 수 있습니다.');
  }
  return { part, state: next, alert };
}
