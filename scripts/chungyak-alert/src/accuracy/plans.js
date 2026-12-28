import { toMonth } from '../pipeline/expected-window.js';
import { isDay } from './history.js';
import { isFinished, summarize, track } from './predictions.js';
import { noticeProblem } from './site-shape.js';

// 보도된 분양 계획(projects[].plan)과 실제 공고. 예측한 날은 기사 날짜다.
// 계획이 미뤄지면 처음 보도한 기간으로 채점하고, 마지막 보도로 본 결과는 따로 적는다.

const NO_PLANS = '사이트 자료에 보도된 분양 계획(plan)이 아직 없습니다';

export function planOf(project, date) {
  const from = toMonth(project.plan?.from);
  const to = toMonth(project.plan?.to);
  if (!from || !to) return null;
  const reported = isDay(project.plan.date) && project.plan.date < date ? project.plan.date : date;
  return {
    since: reported, until: date, stage: project.stage ?? '단계 모름', rule: `${project.plan.outlet ?? '보도'} ${project.plan.date ?? ''}`.trim(), from, to,
  };
}

export function checkPlans(site, state, date) {
  const exists = site.projects.some((project) => planOf(project, date));
  const recorded = Object.keys(state.open).length + state.cases.length > 0;
  const title = '보도된 분양 계획과 실제 공고';
  if (!exists && !recorded) return { part: summarize({ id: 'plan', title, state, date, extra: { missing: NO_PLANS } }), state, alert: null };
  const pending = site.projects.some((project) => state.open[project.id] && !isFinished(project));
  const alert = noticeProblem(site) ?? (exists || !pending ? null : '전에 있던 보도된 분양 계획(plan)이 자료에서 모두 사라졌습니다. 꼴이 바뀌었는지 확인하세요. 지난 기록은 그대로 두었습니다.');
  const next = alert ? state : track({
    site, state, date, dated: true, predict: (project) => planOf(project, date),
  });
  const postponed = Object.values(next.open).filter(({ entries, firstTo }) => entries.at(-1).to > firstTo).length;
  return { part: summarize({ id: 'plan', title, state: next, date, extra: { postponed } }), state: next, alert };
}
