import { objectsOf } from './part.js';

// 사이트 자료의 꼴이 이 점검이 아는 것과 같은지 본다. 필드가 사라지거나 이름이 바뀌면 점검은 조용히 '맞춰 볼 것 없음'이 되고,
// 공고가 없어 보이는 사업에 새 예측을 적기 시작한다. 그래서 지도 빌드가 센 수(sources)와 여기서 센 수가 다르면
// 기록을 건드리지 않고 요약 맨 위에 적는다. 각 함수는 문제를 적은 한 줄 또는 null을 돌려준다.

export const PREDICTING = ['estimated', 'overdue', 'likely_sold', 'far'];
const STATUSES = [...PREDICTING, 'announced', 'done', 'unknown'];
const MAX_ODD_SHARE = 0.1;
const HELD = '이번에는 채점하지 않고 지난 기록을 그대로 두었습니다.';

const places = (count) => (Number.isFinite(count) ? `${count}곳` : '셀 수 없음');
const isMonth = (value) => /^\d{4}-\d{2}/.test(String(value ?? ''));

export function noticeProblem(site) {
  const notices = site.sources?.notices;
  if (notices?.skipped || notices?.errors?.length > 0) return `사이트가 청약홈 공고를 다 모으지 못한 날의 자료입니다. 공고로 채점하는 항목은 ${HELD}`;
  const found = site.projects.filter((project) => objectsOf(project.notices).length > 0).length;
  if (notices?.linked === found) return null;
  return `공고가 이어진 사업이 지도 빌드로는 ${places(notices?.linked)}인데 자료에서는 ${found}곳입니다(notices의 꼴이 바뀌었는지 확인). 공고로 채점하는 항목은 ${HELD}`;
}

export function windowProblem(site) {
  const odd = site.projects.filter((project) => !STATUSES.includes(project.windowStatus)
    || (['estimated', 'overdue', 'likely_sold'].includes(project.windowStatus) && !(isMonth(project.window?.from) && isMonth(project.window?.to)))).length;
  if (site.projects.length > 0 && odd / site.projects.length <= MAX_ODD_SHARE) return null;
  return `사업 ${site.projects.length}곳 중 ${odd}곳에서 예상 시기(windowStatus, window)를 읽지 못했습니다. 예상 시기는 ${HELD}`;
}

export function priceProblem(site) {
  const built = site.sources?.performance;
  const rows = site.projects.flatMap((project) => objectsOf(project.blocks)).map((row) => row.performance).filter(Boolean);
  const estimated = rows.filter(({ market }) => market?.now?.estimate > 0 || market?.atNotice?.estimate > 0).length;
  if (built?.blocks === rows.length && built?.estimated === estimated) return null;
  return `분양 성과가 지도 빌드로는 ${places(built?.blocks)}(추정 ${places(built?.estimated)})인데 자료에서는 ${places(rows.length)}(추정 ${places(estimated)})입니다(blocks, performance의 꼴이 바뀌었는지 확인). 시세는 ${HELD}`;
}
