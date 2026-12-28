import { addDays, safeHttpUrl } from '../util.js';
import { reportedBy } from './plans.js';

// 새 홈의 '오늘의 소식'(projects.json의 home.news). 새 소식(feed)에서 고르고, 같은 이야기(storyId)는 한 줄로 묶는다.
// 둘째 줄(facts)은 우리 자료에 있는 사실만 적는다. 네이버 검색의 요약문은 받지도 싣지도 않고, 기사 제목은 고치지 않는다.

export const NEWS_ITEMS = 8;
export const NEWS_DAYS = 1; // 오늘과 어제(날짜만 있어 24~48시간)
export const NEWS_FALLBACK = 5; // 이틀 안의 소식이 없으면 최근 소식을 이만큼
// 분기마다 서울 자료가 바뀌면 단계 소식이 한꺼번에 생긴다. 다른 소식이 밀려나지 않게 막는다
export const NEWS_STAGE_MAX = 3;

// 소식 구분. 접수 소식은 달력에 있어 넣지 않는다
export function newsKind(entry) {
  if (entry.kind === '뉴스') return '기사';
  if (entry.kind === '공고') return '공고';
  if (entry.kind === '단계') return '사업 진행';
  // 일정: 지구의 분양 이력(…공고)과 보도된 블록 계획(…공급 예정 보도)
  if (entry.kind === '일정') return /공고(?: \([\d,]+세대\))?$/.test(entry.title) ? '공고' : '기사';
  return null;
}

// 접수 중이거나 앞으로 접수할 공고의 접수 기간 { start, end }. 없으면 null.
// 글로 굳히지 않고 날짜로 준다: 빌드가 며칠 멈춰도 화면이 마감 뒤에는 보이지 않게 한다.
// 공고 소식(entry)에는 그 공고의 기간만 준다. 같은 지구의 다른 블록 접수일을 붙이지 않고, 어느 공고인지 모르면(지난 분양 이력) null
export function receiptOf(project, today, entry = null) {
  const own = entry && newsKind(entry) === '공고'
    ? (notice) => entry.kind === '공고' && safeHttpUrl(notice.url) === entry.source?.url && notice.announceDate === entry.date && entry.title.endsWith(notice.name)
    : () => true;
  return (project?.notices ?? []).filter((notice) => notice.end && notice.end >= today && notice.stages?.length && own(notice))
    .map((notice) => ({ start: notice.stages.map((stage) => stage.start).sort()[0], end: notice.end }))
    .sort((a, b) => a.start.localeCompare(b.start))[0] ?? null;
}

// 사업의 사실: 구·시, 전체 세대수(지구는 계획 세대수), 단계(서울은 자료의 기준월), 보도된 분양 계획. 공고가 접수를 앞뒀으면 계획은 빼고 receipt로 준다
export function projectFacts(project, { today, seoulAsOf = null } = {}) {
  if (!project) return null;
  const month = /^(\d{4})-(\d{2})/.exec(String(seoulAsOf ?? ''));
  const stageNote = project.region === '서울' && month ? `(${month[1]}년 ${Number(month[2])}월 기준)` : '';
  const { plan } = project;
  const sale = receiptOf(project, today) ? null
    : (plan && !plan.late ? `${plan.label} 분양 계획(${reportedBy(plan)})` : null)
    ?? (project.sold ? `${project.sold.month.slice(0, 4)}년 ${Number(project.sold.month.slice(5))}월에 분양` : null);
  return [
    project.district,
    project.households > 0 ? `${project.kind === '공공주택지구' ? '계획' : '전체'} ${project.households.toLocaleString('ko-KR')}세대` : null,
    project.stage ? `${project.stage}${stageNote}` : null,
    sale,
  ].filter(Boolean).join(', ') || null;
}

const TRUNCATED = /(?:\.{3}|…)\s*$/;

const article = ({ title, date, source }) => ({
  title, outlet: source?.title || null, date, url: source?.url ?? null,
});

/**
 * feed는 storyId가 붙은 새 소식(최신순). 오늘과 어제 소식만, 없으면 가장 최근 소식 몇 건(날짜는 그대로라 화면이 '오늘'이 아님을 안다).
 * 묶음의 대표는 가장 최근 기사이고, 제목이 잘린 기사는 온전한 제목이 있으면 양보한다. 같은 주소의 기사는 similar에 넣지 않는다.
 */
export function buildHomeNews(feed, projects, today, { seoulAsOf = null } = {}) {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const stories = new Map();
  for (const entry of feed) {
    if (!newsKind(entry) || entry.date > today || !entry.source?.url) continue;
    stories.set(entry.storyId, [...(stories.get(entry.storyId) ?? []), entry]);
  }
  const items = [...stories].map(([id, entries]) => {
    const lead = entries.find((entry) => !TRUNCATED.test(entry.title)) ?? entries[0];
    const project = byId.get(lead.projectId);
    const urls = new Set([lead.source.url]);
    return {
      latest: entries[0].date,
      item: {
        id,
        kind: newsKind(lead),
        ...article(lead),
        projectId: lead.projectId,
        projectName: project?.name ?? null,
        facts: projectFacts(project, { today, seoulAsOf }),
        receipt: receiptOf(project, today, lead),
        similar: entries.filter((entry) => entry !== lead && !urls.has(entry.source.url) && urls.add(entry.source.url)).map(article),
      },
    };
  });
  const from = addDays(today, -NEWS_DAYS);
  const recent = items.filter(({ latest }) => latest >= from);
  let stages = 0;
  return (recent.length ? recent : items).filter(({ item }) => item.kind !== '사업 진행' || (stages += 1) <= NEWS_STAGE_MAX)
    .slice(0, recent.length ? NEWS_ITEMS : NEWS_FALLBACK).map(({ item }) => item);
}
