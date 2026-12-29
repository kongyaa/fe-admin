// 분양 예정 지도: 홈의 소식·가격·경쟁률과 지역 화면의 분양 시기·후보를 정리하는 순수 함수(화면 코드 없음).
// projects.json 의 새 값(home, plan, sold, chances, storyId)은 모두 없을 수 있다. 없으면 '모름'이라고 하고 짐작하지 않는다.

import {
  NEWS_SHOW_DAYS, NON_APT_NOTICE_TYPES, REMAINDER_NOTICE_TYPES, addDays, blockKey, blockRows, countOrNull, discountLabel, entriesOf,
  feedSourceLabel, fetchedText, finite, fmtManwon, isNaverItem, isRentalNotice, isTownView, isYmd, linkFor, monthLabel, monthsBetween, noticeBlock, positive,
  receptionStages, safeHttpUrl, textOrNull, toYm, weekdayOf,
} from './core.js';
import { SALE_AUDIENCE, shortNotice } from './calendar-core.js';
import { uncheckedText } from './rent-core.js';

/** '2026-12-29' → '12월 29일' */
export const dayLabel = (ymd) => (isYmd(ymd) ? `${Number(ymd.slice(5, 7))}월 ${Number(ymd.slice(8))}일` : String(ymd ?? ''));
/** '2026-12-29' → '12월 29일 화요일' */
export const longDay = (ymd) => `${dayLabel(ymd)} ${['일', '월', '화', '수', '목', '금', '토'][weekdayOf(ymd)]}요일`;
const households = (n) => (positive(n) ? `${n.toLocaleString('ko-KR')}세대` : null);

// --- 분양 시기: 보도된 계획이 먼저, 없으면 '시기 모름' ----------------------------------------

/** 착공하고 이만큼 지났는데 이어진 공고가 없으면 '이미 분양했을 가능성'(파이프라인 expected-window.js 와 같은 값) */
export const LIKELY_SOLD_MONTHS = 30;
export const LIKELY_SOLD_STAGES = ['착공', '일반분양'];
/** 이주하고 이만큼 지나야 가까운 후보로 본다 */
export const MOVED_MONTHS = 12;
/** 이보다 적은 표본의 비율은 보이지 않는다 */
export const MIN_CHANCE_TOTAL = 10;
/** 후보로 세는 분양 세대수(조합원 포함) 하한 */
export const MIN_SALE_HOUSEHOLDS = 30;

/** 몇 달째인지: 7 → '7개월째', 24 → '2년째', 25 → '2년 1개월째', 이번 달이면 '이번 달' */
export function agoLabel(months) {
  if (!finite(months) || months < 0) return null;
  if (months === 0) return '이번 달';
  if (months < 12) return `${months}개월째`;
  return `${Math.floor(months / 12)}년${months % 12 ? ` ${months % 12}개월째` : '째'}`;
}

/** 지금 단계에 든 지 몇 달인지. 날짜가 없으면 null */
export function stageMonths(project, todayYm) {
  const at = project?.stageDates?.[project?.stage];
  return at ? monthsBetween(at, todayYm) : null;
}

/** '이주 2년 1개월째', 날짜가 없으면 '이주' */
export function stageAge(project, todayYm) {
  const stage = textOrNull(project?.stage);
  if (!stage) return '단계 모름';
  return [stage, agoLabel(stageMonths(project, todayYm))].filter(Boolean).join(' ');
}

/** 매체 이름. 링크가 그 매체의 자기 지면이 아니면 옮겨 실은 곳(via)도 적는다: '머니투데이(서플 게재)' */
export const outletName = (src) => (src.via ? `${src.outlet}(${src.via} 게재)` : src.outlet);

/** 보도된 분양 계획. 출처(주소와 매체)가 없으면 쓰지 않는다 */
export function cleanPlan(plan) {
  const label = textOrNull(plan?.label);
  const url = safeHttpUrl(plan?.url);
  const outlet = textOrNull(plan?.outlet);
  if (!label || !url || !outlet) return null;
  return {
    label, url, outlet, via: textOrNull(plan.via), from: toYm(plan.from), to: toYm(plan.to) ?? toYm(plan.from), date: isYmd(plan.date) ? plan.date : null,
    saleHouseholds: positive(plan.saleHouseholds) ? plan.saleHouseholds : null, brand: textOrNull(plan.brand), builder: textOrNull(plan.builder),
  };
}

function cleanSold(sold) {
  const month = toYm(sold?.month);
  const url = safeHttpUrl(sold?.url);
  return month && url ? { month, url, name: textOrNull(sold.name), outlet: textOrNull(sold.outlet) ?? '출처', via: textOrNull(sold.via), date: isYmd(sold.date) ? sold.date : null } : null;
}

/** 아파트가 아닌 공고(오피스텔, 도시형생활주택)의 유형: '오피스텔·도시형생활주택'. 없으면 null */
const nonAptTypes = (notices) => [...new Set(notices.map((n) => n.typeLabel).filter((t) => NON_APT_NOTICE_TYPES.includes(t)))].join('·') || null;
const isApt = (n) => !NON_APT_NOTICE_TYPES.includes(n.typeLabel);

const isRemainder = (n) => REMAINDER_NOTICE_TYPES.includes(n?.typeLabel) || /잔여/.test(`${n?.typeLabel ?? ''} ${n?.name ?? ''}`);

/**
 * 한 사업의 분양 시기 { kind, label, plan, sold, notice, late, nonApt }. label 은 목록과 상세가 같이 쓰는 짧은 말이다.
 * live 공고 중 > sold 분양한 달(보도) > plan 보도된 계획 > announced 지난 공고 > done 준공 > likely 이미 분양했을 가능성 > unknown 시기 모름.
 * 계획을 보도한 뒤에 공고가 나왔으면 공고가 이긴다. 계획 기간이 지났으면 late.
 * 오피스텔·도시형생활주택 공고만 있었으면 아파트는 아직이므로 후보로 남기고, 그 유형을 nonApt 에 적는다.
 */
export function timing(project, today) {
  const p = project ?? {};
  const todayYm = toYm(today);
  const out = { kind: 'unknown', label: '시기 모름', plan: null, sold: null, notice: null, late: false, nonApt: null };
  const notices = entriesOf(p.notices).filter((n) => !isRentalNotice(n)).sort((a, b) => String(b.announceDate ?? '').localeCompare(String(a.announceDate ?? '')));
  const opens = notices.filter((n) => isYmd(n.end) && n.end >= today);
  const open = opens.find(isApt) ?? opens[0] ?? null;
  if (open) return { ...out, kind: 'live', label: isApt(open) ? '공고 중' : `${open.typeLabel} 공고 중`, notice: open };
  const sold = cleanSold(p.sold);
  if (sold) return { ...out, kind: 'sold', label: `${monthLabel(sold.month)} 분양`, sold };
  const past = notices.find((n) => !isRemainder(n) && isApt(n)) ?? notices.find(isApt) ?? null;
  if (!past) out.nonApt = nonAptTypes(notices);
  const plan = cleanPlan(p.plan);
  if (plan && !(past && plan.date && String(past.announceDate ?? '') > plan.date)) {
    const late = Boolean(plan.to) && monthsBetween(todayYm, plan.to) < 0;
    return { ...out, kind: 'plan', label: late ? `${plan.label} 계획, 아직 공고 없음` : `${plan.label} 계획`, plan, late, notice: past };
  }
  if (past) return { ...out, kind: 'announced', label: past.announceDate ? `${monthLabel(toYm(past.announceDate))} 공고` : '공고 있었음', notice: past };
  if (p.stage === '준공' || p.windowStatus === 'done') return { ...out, kind: 'done', label: '준공' };
  if (!out.nonApt && LIKELY_SOLD_STAGES.includes(p.stage) && (stageMonths(p, todayYm) ?? 0) > LIKELY_SOLD_MONTHS) return { ...out, kind: 'likely', label: '이미 분양했을 가능성' };
  return out;
}

const KIND_ORDER = ['live', 'plan', 'unknown', 'announced', 'sold', 'likely', 'done'];

/** 전체 사업의 순서: 공고 중, 계획이 보도된 곳(이른 순), 시기를 모르는 곳(뒤 단계 먼저), 이미 공고했거나 끝난 곳. 같으면 이름 순 */
export function sortByTiming(projects, today) {
  const rows = projects.map((p) => {
    const t = timing(p, today);
    const rank = KIND_ORDER.indexOf(t.kind);
    return { p, rank, when: t.plan?.from ?? '9999-99', stage: Number.isInteger(p.stageIndex) ? p.stageIndex : -1 };
  });
  return rows.sort((a, b) => a.rank - b.rank || a.when.localeCompare(b.when) || b.stage - a.stage || String(a.p.name ?? '').localeCompare(String(b.p.name ?? ''), 'ko')).map((r) => r.p);
}

const saleOf = (p) => (positive(p?.saleHouseholds) ? p.saleHouseholds : 0);

/**
 * 서울 분양 후보를 나눈다(공고 중이거나 공고가 있었던 곳은 뺀다).
 * plan 계획이 보도된 곳(이른 순) / wait 착공했거나 이주한 지 1년이 넘은 곳 / sold 이미 분양했거나 그랬을 가능성이 있는 곳 /
 * far { 이주 1년 미만, 관리처분인가, 사업시행인가 } / unsized 가까운 단계인데 분양 세대수가 자료에 없는 곳
 */
export function candidates(projects, today) {
  const todayYm = toYm(today);
  const out = { plan: [], wait: [], sold: [], unsized: [], far: { '이주 1년 미만': [], 관리처분인가: [], 사업시행인가: [] } };
  for (const p of Array.isArray(projects) ? projects : []) {
    if (p?.region !== '서울' || p.kind === '공공주택지구') continue;
    const t = timing(p, today);
    const months = stageMonths(p, todayYm);
    const row = { project: p, timing: t, months };
    if (t.kind === 'plan') out.plan.push(row);
    else if (t.kind === 'sold' || t.kind === 'likely') out.sold.push(row);
    else if (t.kind === 'unknown') {
      const near = p.stage === '착공' || (p.stage === '이주' && (months === null || months >= MOVED_MONTHS));
      const key = p.stage === '이주' ? '이주 1년 미만' : p.stage;
      if (near && saleOf(p) >= MIN_SALE_HOUSEHOLDS) out.wait.push(row);
      else if (near && !positive(p.saleHouseholds)) out.unsized.push(row);
      else if (!near && out.far[key]) out.far[key].push(row);
    }
  }
  const byName = (a, b) => String(a.project.name ?? '').localeCompare(String(b.project.name ?? ''), 'ko');
  const last = '9999-99';
  out.plan.sort((a, b) => (a.timing.plan.from ?? last).localeCompare(b.timing.plan.from ?? last) || (a.timing.plan.to ?? last).localeCompare(b.timing.plan.to ?? last) || byName(a, b));
  out.wait.sort((a, b) => (a.project.stage === b.project.stage ? saleOf(b.project) - saleOf(a.project) : a.project.stage === '착공' ? -1 : 1) || byName(a, b));
  out.sold.sort((a, b) => Number(b.timing.kind === 'sold') - Number(a.timing.kind === 'sold') || saleOf(b.project) - saleOf(a.project) || byName(a, b));
  return out;
}

/** 구별 후보 { 구: { rows, households } }. 지도 색과 오른쪽 목록이 같이 쓴다. 계획이 보도된 곳 먼저 */
export function districtCandidates(found) {
  const out = new Map();
  for (const row of [...found.plan, ...found.wait]) {
    const d = row.project.district ?? '';
    if (!out.has(d)) out.set(d, { rows: [], households: 0 });
    out.get(d).rows.push(row);
    out.get(d).households += saleOf(row.project);
  }
  return out;
}

/** 지도 칸의 색 단계: 3,000세대 이상 3, 1,000세대 이상 2, 그 아래 1, 후보 없음 0 */
export const mapShade = (cell) => (!cell?.rows.length ? 0 : cell.households >= 3000 ? 3 : cell.households >= 1000 ? 2 : 1);

/** 서울 25개 구를 칸으로 옮긴 자리 [열, 행] */
export const SEOUL_MAP = Object.freeze({
  도봉구: [6, 1], 노원구: [7, 1], 은평구: [4, 2], 강북구: [5, 2], 성북구: [6, 2], 중랑구: [7, 2], 강서구: [1, 3], 마포구: [2, 3], 서대문구: [3, 3], 종로구: [4, 3],
  중구: [5, 3], 동대문구: [6, 3], 광진구: [7, 3], 강동구: [8, 3], 양천구: [1, 4], 영등포구: [2, 4], 용산구: [4, 4], 성동구: [5, 4], 송파구: [7, 4], 구로구: [1, 5],
  금천구: [2, 5], 관악구: [3, 5], 동작구: [4, 5], 서초구: [5, 5], 강남구: [6, 5],
});

/** 빌드가 센 비율 { hit, total }. 한 사업을 해마다 한 번씩 세므로 '곳'이 아니라 '건'이다. 표본이 10건보다 적거나 값이 이상하면 null */
export function chanceOf(chances, key) {
  const c = chances?.stages?.[key];
  const hit = countOrNull(c?.hit);
  const total = countOrNull(c?.total);
  return hit !== null && total !== null && total >= MIN_CHANCE_TOTAL && hit >= 0 && hit <= total ? { hit, total } : null;
}

const CHANCE_WORDS = {
  착공: '착공 30개월 이내인 곳', 이주: '이주한 지 1년이 넘은 곳', '이주 1년 미만': '이주한 지 1년이 안 된 곳', 관리처분인가: '관리처분인가를 받은 곳', 사업시행인가: '사업시행인가를 받은 곳',
};

/** '시기를 아직 모르는 곳'의 설명: 단계별로 1년 안에 공고를 낸 비율. 비율이 없으면 null */
export function chanceSentence(chances) {
  const parts = ['착공', '이주'].flatMap((key) => {
    const c = chanceOf(chances, key);
    return c ? [`${CHANCE_WORDS[key]}은 ${c.total}건 중 ${c.hit}건`] : [];
  });
  return parts.length ? `최근 2년 기록으로는 ${parts.join(', ')}이 1년 안에 공고를 냈습니다.` : null;
}

/** 한 사업에 맞는 비율의 이름(chances.stages 의 키). 맞는 것이 없으면 null */
export function chanceKey(project, todayYm) {
  const months = stageMonths(project, todayYm);
  if (project?.stage === '착공') return months === null || months > LIKELY_SOLD_MONTHS ? null : '착공';
  if (project?.stage === '이주') return months === null ? null : months >= MOVED_MONTHS ? '이주' : '이주 1년 미만';
  return ['관리처분인가', '사업시행인가'].includes(project?.stage) ? project.stage : null;
}

/** 상세의 비율 한 문장. 비율이 없으면 null */
export function projectChance(project, chances, todayYm) {
  const key = chanceKey(project, todayYm);
  const c = key ? chanceOf(chances, key) : null;
  return c ? `최근 2년 기록으로는 ${CHANCE_WORDS[key]} ${c.total}건 중 ${c.hit}건이 1년 안에 공고를 냈습니다.` : null;
}

// --- 신도시와 공공택지의 다음 계획 ----------------------------------------------------------

/** 보도된 시기 '2027-상반기' → '2027년 상반기', '2027-04' → '2027년 4월' */
export function expectedLabel(expected) {
  const s = textOrNull(expected);
  if (!s) return null;
  const m = /^(\d{4})-(.+)$/.exec(s);
  if (!m) return s;
  return /^\d{1,2}$/.test(m[2]) ? `${m[1]}년 ${Number(m[2])}월` : `${m[1]}년 ${m[2]}`;
}

/**
 * 지구의 다음 분양 계획(보도) { text, plan: 있는지, late }: '2027년 상반기, 5개 블록 2,814세대', '2027년 4월, A6 429세대'.
 * 임대 블록은 빼고 가장 이른 시기만. 기간이 모두 지났으면 그렇다고 하고, 없으면 '계획 없음'
 */
export function townPlan(project, today) {
  const rows = blockRows(project, today).filter((r) => r.plan && ['다음 예정(보도)', '예정 지남(보도)'].includes(r.status));
  const sale = rows.filter((r) => !r.rental);
  if (!sale.length) return { text: rows.length ? '분양 계획 없음' : '계획 없음', plan: false, late: false };
  const next = sale.filter((r) => r.status === '다음 예정(보도)');
  const key = (r) => `${r.plan.from ?? '9999-99'}|${r.plan.expected}`;
  const pool = [...(next.length ? next : sale)].sort((a, b) => key(a).localeCompare(key(b)));
  const first = next.length ? pool[0] : pool.at(-1);
  const same = pool.filter((r) => key(r) === key(first));
  const blocks = same.length > 2 ? `${same.length}개 블록` : same.map((r) => r.block).join('·');
  const size = same.every((r) => r.households !== null) ? ` ${households(same.reduce((n, r) => n + r.households, 0))}` : '';
  const when = expectedLabel(first.plan.expected);
  return next.length ? { text: `${when}, ${blocks}${size}`, plan: true, late: false } : { text: `${when} 계획이 지났고 공고 없음, ${blocks}${size}`, plan: true, late: true };
}

// --- 소식 -------------------------------------------------------------------------------

export const NEWS_KINDS = Object.freeze(['공고', '사업 진행', '기사']);
/** 홈의 소식 줄: 최대 건수와 한 건을 보이는 시간 */
export const HOME_NEWS_MAX = 8;
export const NEWS_STEP_MS = 5000;

const STORY_KIND = { 공고: '공고', 접수: '공고', 단계: '사업 진행', 일정: '사업 진행', 뉴스: '기사' };

/** 소식 한 건의 매체 이름(날짜 없이) */
export function outletOf(item) {
  if (isNaverItem(item)) return textOrNull(item.source.title) ?? '원문';
  return feedSourceLabel({ ...item?.source, date: null });
}

/**
 * 같은 소식(storyId)을 한 건으로 묶는다. 가장 최근 것이 대표이고 나머지는 similar.
 * storyId 가 없으면 묶지 않는다(잘못 묶는 것보다 두 번 보이는 편이 낫다). 아직 오지 않은 접수 일정은 청약 일정에 있으므로 뺀다.
 * [{ id, kind, title, outlet, date, url, item, similar: [{ title, outlet, date, url, item }] }] 최근 순
 */
export function stories(feed, today) {
  const groups = new Map();
  for (const f of Array.isArray(feed) ? feed : []) {
    if (f.date > today) continue;
    const row = { title: f.title, outlet: outletOf(f), date: f.date, url: f.source?.url ?? null, item: f };
    const key = f.storyId ?? f.id;
    if (groups.has(key)) groups.get(key).similar.push(row);
    else groups.set(key, { id: key, kind: STORY_KIND[f.kind] ?? '기사', ...row, similar: [] });
  }
  return [...groups.values()];
}

/** 날짜별로 묶는다 [{ date, title: '12월 29일', items }] */
export function newsDays(list, today) {
  const days = new Map();
  for (const s of list) {
    if (!days.has(s.date)) days.set(s.date, []);
    days.get(s.date).push(s);
  }
  return [...days].map(([date, items]) => ({ date, title: `${date.slice(0, 4) === today.slice(0, 4) ? '' : `${date.slice(0, 4)}년 `}${dayLabel(date)}`, items }));
}

/** 전체 세대수. 지구는 아직 계획이라 그렇게 적는다: '전체 5,007세대', '계획 17,980세대'. 모르면 null */
export function totalText(project) {
  const n = households(project?.households);
  return n ? `${project.kind === '공공주택지구' ? '계획' : '전체'} ${n}` : null;
}

/** 사업에 대한 우리 자료의 사실 한 줄: '은평구, 전체 2,387세대, 이주(2026년 6월 자료), 2027년 5월 분양 계획(머니투데이 보도)' */
export function projectFacts(project, today) {
  if (!project) return null;
  const { plan } = timing(project, today);
  const asOf = project.region === '서울' ? toYm(project.asOf) : null;
  return [
    textOrNull(project.district), totalText(project), textOrNull(project.stage) ? `${project.stage}${asOf ? `(${monthLabel(asOf)} 자료)` : ''}` : null,
    plan ? `${plan.label} 분양 계획(${plan.outlet} 보도${plan.via ? `, ${plan.via} 게재` : ''})` : null,
  ].filter(Boolean).join(', ') || null;
}

// 접수일은 마감 전까지만 적는다: '청약 접수 1월 4일~1월 7일'
function receiptText(receipt, today) {
  const { start, end } = receipt ?? {};
  if (!isYmd(start) || !isYmd(end) || end < today || end < start) return null;
  return `청약 접수 ${dayLabel(start)}${end === start ? '' : `~${dayLabel(end)}`}`;
}

// 대표와 주소가 같은 기사는 비슷한 기사로 세지 않는다. 같은 주소가 두 번 와도 한 번만
const otherUrls = (list, url) => list.filter((x, i) => x.url && x.url !== url && list.findIndex((y) => y.url === x.url) === i);

/**
 * 홈의 소식 줄 { heading, items: [{ id, kind, title, outlet, date, url, projectId, projectName, facts, naver, similar }] }.
 * 빌드가 고른 home.news 를 쓰고, 없으면(예전 자료) 소식 목록에서 최근 이틀 치를, 그것도 없으면 최근 몇 건을 고른다.
 * 오늘이나 어제 소식이 하나도 없으면 제목에 '오늘'을 쓰지 않는다. 기사는 보관 한도(NEWS_SHOW_DAYS)가 지나면 뺀다.
 */
export function homeNews({ news = null, feed = [], byId = new Map(), today }) {
  const cutoff = addDays(today, -NEWS_SHOW_DAYS);
  const naverIds = new Set(feed.filter(isNaverItem).flatMap((f) => [f.id, f.storyId]).filter(Boolean));
  let items = entriesOf(news).flatMap((n) => {
    const title = textOrNull(n.title);
    const url = safeHttpUrl(n.url);
    if (!title || !url || !isYmd(n.date) || n.date > today || (n.kind === '기사' && n.date < cutoff)) return [];
    const p = byId.get(String(n.projectId ?? '')) ?? null;
    return [{
      id: String(n.id ?? url), kind: NEWS_KINDS.includes(n.kind) ? n.kind : '기사', title, url, date: n.date, outlet: textOrNull(n.outlet) ?? '원문',
      projectId: p ? String(p.id) : null, projectName: textOrNull(n.projectName) ?? textOrNull(p?.name), facts: [textOrNull(n.facts) ?? projectFacts(p, today), receiptText(n.receipt, today)].filter(Boolean).join(', ') || null,
      naver: naverIds.has(String(n.id)),
      similar: otherUrls(entriesOf(n.similar).flatMap((s) => (textOrNull(s.title)
        ? [{ title: s.title.trim(), outlet: textOrNull(s.outlet) ?? '원문', date: isYmd(s.date) ? s.date : null, url: safeHttpUrl(s.url) }] : [])), url),
    }];
  });
  if (!items.length) {
    const all = stories(feed, today).filter((s) => s.url);
    const fresh = all.filter((s) => s.date >= addDays(today, -1));
    items = (fresh.length ? fresh : all.slice(0, 5)).map((s) => {
      const p = byId.get(s.item.projectId) ?? null;
      return {
        id: s.id, kind: s.kind, title: s.title, url: s.url, date: s.date, outlet: s.outlet, projectId: p ? String(p.id) : null, projectName: textOrNull(p?.name),
        facts: projectFacts(p, today), naver: isNaverItem(s.item), similar: otherUrls(s.similar, s.url).map(({ item, ...x }) => x),
      };
    });
  }
  items = items.slice(0, HOME_NEWS_MAX);
  return { heading: items.some((x) => x.date >= addDays(today, -1)) ? '오늘의 소식' : '최근 소식', items };
}

/** 매체와 날짜: '디지털타임스 외 비슷한 기사 4건, 12월 28일' */
export const newsSource = (x) => `${x.outlet}${x.similar.length ? ` 외 비슷한 ${x.kind === '기사' ? '기사' : '소식'} ${x.similar.length}건` : ''}, ${dayLabel(x.date)}`;

// --- 얼마나 싼가 ---------------------------------------------------------------------------

/** '2026-05~2026-10' → '2026년 5~10월' */
export function periodLabel(period) {
  const m = /^(\d{4})-(\d{2})~(\d{4})-(\d{2})$/.exec(String(period ?? ''));
  if (!m) return textOrNull(period);
  const [, y1, a, y2, b] = m;
  return y1 === y2 ? `${y1}년 ${Number(a)}~${Number(b)}월` : `${y1}년 ${Number(a)}월~${y2}년 ${Number(b)}월`;
}

// 지난번에 계산한 값이면 언제 계산했는지, 저장해 둔 실거래로 쟀으면 언제 받은 것인지 밝힌다
function basisText(b, today) {
  return [
    positive(b.complexes) ? `비교 단지 ${b.complexes}곳` : null,
    `거래 ${b.samples.toLocaleString('ko-KR')}건`, periodLabel(b.period), textOrNull(b.confidence) ? `신뢰도 ${b.confidence}` : null,
    isYmd(b.asOf) && b.asOf !== today ? `${dayLabel(b.asOf)}에 계산한 값` : null, fetchedText(b.staleTrades?.fetchedOn, today || undefined),
  ].filter(Boolean).join(', ');
}

/**
 * 홈의 가격 비교 줄. 근거(지역, 거래 수)가 없는 비교는 빼고, 접수가 끝난 공고(ended)도 뺀다.
 * 임대의 비율은 기관이 보증금 상한을 발표한 공고(depositCap)만 보인다(발표한 상한만 적는 줄도 마찬가지).
 * [{ saleKind, who, name, area, href, gap: '35% 낮음', width(막대에서 가격이 차지하는 비율 0~1), price, compare, basis, official, cap }] 싼 순.
 * 발표만 있는 줄은 뒤에 두고 비율과 막대 없이(gap, width 는 null) 발표(official: { text, url })와 확인하지 못한 까닭(unchecked)만 적는다
 */
export function priceItems(list, { byId = new Map(), rentals = null, ended = new Set(), today = '' } = {}) {
  const notices = new Map(entriesOf(rentals?.notices).map((n) => [n.id, n]));
  return entriesOf(list).flatMap((x) => {
    const name = textOrNull(x.name);
    const rent = x.kind === '임대';
    if (!name || !['분양', '임대'].includes(x.kind) || !positive(x.price) || ended.has(x.noticeId)) return [];
    const notice = rent ? notices.get(x.noticeId) ?? null : null;
    const cap = notice?.depositCap ?? null;
    const official = textOrNull(x.official?.text) && textOrNull(x.official?.by) ? { text: x.official.text.trim(), by: x.official.by.trim(), url: safeHttpUrl(x.official.url) } : null;
    const p = byId.get(String(x.projectId ?? '')) ?? null;
    const base = {
      saleKind: x.kind, who: Array.isArray(x.audience) ? x.audience : rent ? notice?.audience ?? [] : [...SALE_AUDIENCE], name: shortNotice(name), area: positive(x.area) ? x.area : null,
      noticeId: x.noticeId ?? null, projectId: p ? String(p.id) : null, url: safeHttpUrl(x.url),
      href: rent ? `#rent=${encodeURIComponent(x.noticeId ?? '')}` : p ? linkFor(p, { block: isTownView(p) ? noticeBlock(x.name) : null }) : null,
      price: `${textOrNull(x.priceLabel) ?? (rent ? '보증금' : '분양가 최고')} ${fmtManwon(x.price)}`,
    };
    const b = x.basis;
    if (positive(x.compare) && textOrNull(b?.scopeLabel) && positive(b.samples) && (!rent || cap)) {
      const rate = (x.compare - x.price) / x.compare;
      return [{
        ...base, rate, gap: discountLabel(rate), width: Math.min(1, x.price / x.compare), official: null, cap,
        compare: `${b.scopeLabel.trim()} ${rent ? '전세 중간값' : '주변 시세'} ${fmtManwon(x.compare)}`, basis: basisText(b, today),
      }];
    }
    if (!cap || !official) return [];
    const unit = notice.complexes.find((c) => c.name && name.startsWith(`${c.name}, `))?.units.find((u) => u.area === x.area);
    return [{
      ...base, rate: null, gap: null, width: null, official: { text: `${official.by} 발표: ${official.text}`, url: official.url }, unchecked: uncheckedText(unit), cap: null, compare: null, basis: null,
    }];
  }).sort((a, b) => Number(Boolean(a.official)) - Number(Boolean(b.official)) || b.rate - a.rate);
}

// --- 얼마나 몰렸나 ---------------------------------------------------------------------------

export const HOME_RATES_MAX = 8;

/** 가격 비교의 제목. 이미 신청을 받는 공고가 하나라도 있는지로 가른다. ids: 제목 아래 줄들의 공고, events: 달력 일정 */
export function priceHeading(ids, events, today) {
  if (!ids.size) return '얼마나 싼가'; // 실을 곳이 없으면 '신청을 앞둔 곳'이라고 하지 않는다
  const open = events.some((e) => e.kind !== 'win' && ids.has(e.noticeId) && e.start <= today
    && events.some((x) => x.kind !== 'win' && x.noticeId === e.noticeId && x.end >= today));
  return `${open ? '신청 중이거나 앞둔 곳' : '신청을 앞둔 곳'}, 얼마나 싼가`;
}

/** 가격 줄이 하나도 없을 때의 글. 조건을 고르지 않았으면 조건 때문이라고 하지 않는다 */
export function priceEmpty(given, filtered) {
  if (!Array.isArray(given)) return '가격과 주변 시세를 비교한 자료가 아직 없습니다. 가격은 공고문에서 확인하세요.';
  return `${filtered ? '이 조건에서는' : '지금은'} 가격을 비교할 수 있는 공고가 없습니다.`;
}

/** 은·는을 붙인 이름: '디에이치 반포124' → '디에이치 반포124는' */
export function withTopic(name) {
  const last = name.replace(/\([^)]*\)\s*$/, '').trim().slice(-1);
  const code = last.charCodeAt(0) - 0xac00;
  const closed = code >= 0 && code <= 11171 ? code % 28 > 0 : /[013678LMNR]/i.test(last);
  return `${name}${closed ? '은' : '는'}`;
}

// 분양 공고를 싣지 못한 까닭(home.priceLeft 의 reason). 조회에 실패했거나 추정이 흔들린 것을 거래가 없는 것처럼 적지 않는다. 모르는 값은 LEFT_OTHER
const LEFT_SALE = {
  no_estimate: '비교할 주변 거래가 부족해', wide_scope: '같은 동에 비교할 거래가 부족해', low_confidence: '주변 시세 추정이 확실하지 않아',
  no_price: '분양가를 확인하지 못해', trades_failed: '실거래를 조회하지 못해', failed: '가격 자료를 조회하지 못해',
  restricted: '시세 차익을 나누는 등 조건이 달라',
};
const LEFT_OTHER = '주변 시세와 비교하지 못해';

/**
 * 비교를 싣지 못한 공고 한 줄. 분양은 이름과 까닭을, 임대는 수를 적는다.
 * left: 조건에 맞는 home.priceLeft, skipped: 이름이 없는 예전 자료의 수. 적을 것이 없으면 null
 */
export function leftNote(left, skipped = 0) {
  if (!Array.isArray(left)) return skipped > 0 ? `주변 시세와 비교하지 못한 공고 ${skipped}곳은 여기에 없습니다.` : null;
  const sales = new Map();
  for (const x of entriesOf(left)) {
    const name = textOrNull(x.name);
    if (x.kind !== '분양' || !name) continue;
    const why = LEFT_SALE[x.reason] ?? LEFT_OTHER;
    sales.set(why, [...(sales.get(why) ?? []), shortNotice(name)]);
  }
  const out = [...sales].map(([why, names]) => `${names.length > 3 ? `${names.slice(0, 3).join(', ')} 외 ${names.length - 3}곳은` : withTopic(names.join(', '))} ${why} 싣지 않았습니다.`);
  const rents = entriesOf(left).filter((x) => x.kind === '임대');
  if (rents.length) {
    const short = rents.every((x) => ['no_price', 'few'].includes(x.reason));
    const who = `임대 ${rents.length}곳${out.length ? '도' : '은'}`;
    out.push(!short ? `${who} 주변 전세와 비교하지 못해 싣지 않았습니다.` : `${who} 가격이나 거래가 ${out.length ? '부족합니다' : '부족해 싣지 않았습니다'}.`);
  }
  return out.join(' ') || null;
}

/** 경쟁률 값: 129.5 → '129.5 대 1' */
export const rateLabel = (rate) => `${Number(rate.toFixed(2)).toLocaleString('ko-KR')} 대 1`;

/** 1순위 경쟁률 줄. 값이 이상한 줄은 뺀다 */
export function cleanRates(list) {
  return entriesOf(list).flatMap((r) => {
    const name = textOrNull(r.name);
    if (!name || !finite(r.rate) || r.rate < 0 || !isYmd(r.announceDate)) return [];
    const m = r.market;
    return [{
      name: shortNotice(name), district: textOrNull(r.district), date: r.announceDate, rate: r.rate, shortfall: r.shortfall === true || r.rate < 1, noticeId: textOrNull(r.noticeId),
      applicants: countOrNull(r.applicants), households: countOrNull(r.households), projectId: r.projectId === null || r.projectId === undefined ? null : String(r.projectId),
      area: positive(r.area) ? r.area : null, price: positive(r.price) ? r.price : null, url: safeHttpUrl(r.url),
      market: positive(m?.estimate) ? {
        estimate: m.estimate, discountRate: finite(m.discountRate) ? m.discountRate : null, confidence: textOrNull(m.confidence), scopeLabel: textOrNull(m.scopeLabel), period: textOrNull(m.period), fetchedOn: m.staleTrades?.fetchedOn ?? null,
      } : null,
    }];
  });
}

/** 홈에 보일 줄(높은 순, 최대 8)과 '10월과 11월에', '9월부터 11월까지' 같은 기간 말 */
export function homeRates(list) {
  const rows = cleanRates(list).sort((a, b) => b.rate - a.rate).slice(0, HOME_RATES_MAX);
  const top = Math.max(1, ...rows.map((r) => r.rate));
  const months = [...new Set(rows.map((r) => r.date.slice(0, 7)))].sort().map((m) => Number(m.slice(5)));
  const when = months.length > 2 ? `${months[0]}월부터 ${months.at(-1)}월까지` : `${months.map((m) => `${m}월`).join('과 ')}에`;
  return { when, rows: rows.map((r) => ({ ...r, width: r.rate / top, month: `${Number(r.date.slice(5, 7))}월 공고` })) };
}

// --- 최근 끝난 분양 -------------------------------------------------------------------------

export const ENDED_DAYS = 183; // '최근 끝난 분양'에 두는 기간(공고일 기준, 여섯 달)

/**
 * 접수가 끝난 최근 분양 공고 [{ key, name, place, date, project, block, rate(cleanRates 줄), performance(블록 분양 성과), url }] 최근 공고 순.
 * 경쟁률 자료(home.rates)와 이어진 청약홈 공고를 합친다. 임대, 무순위 같은 잔여 공고, 사전청약, 아파트가 아닌 공고는 뺀다.
 */
export function endedSales(projects, rates, today) {
  const since = addDays(today, -ENDED_DAYS);
  const list = cleanRates(rates);
  const all = Array.isArray(projects) ? projects : [];
  const used = new Set();
  const out = [];
  for (const p of all) {
    const rows = isTownView(p) ? blockRows(p, today) : [];
    for (const n of entriesOf(p?.notices)) {
      if (!isYmd(n.announceDate) || n.announceDate < since || isRentalNotice(n) || isRemainder(n) || NON_APT_NOTICE_TYPES.includes(n.typeLabel) || /사전청약/.test(n.typeLabel ?? '')) continue;
      const end = [n.end, ...receptionStages(n).map((s) => s.end)].filter(isYmd).sort().at(-1);
      if (!end || end >= today) continue;
      const name = shortNotice(n.name);
      const at = list.findIndex((r, i) => !used.has(i) && ((r.noticeId && r.noticeId === n.key) || (r.projectId === String(p.id) && r.date === n.announceDate && r.name === name)));
      if (at >= 0) used.add(at);
      const block = noticeBlock(n.name);
      const row = block ? rows.find((r) => !r.rental && blockKey(r.block) === blockKey(block)) ?? null : null;
      out.push({
        key: textOrNull(n.key) ?? `${name}|${n.announceDate}`, name, place: textOrNull(p.district), date: n.announceDate, project: p, block: row?.block ?? null,
        rate: at >= 0 ? list[at] : null, performance: row?.performance ?? null, url: safeHttpUrl(n.url),
      });
    }
  }
  const byId = new Map(all.map((p) => [String(p?.id), p]));
  list.forEach((r, i) => {
    if (!used.has(i)) out.push({ key: r.noticeId ?? `${r.name}|${r.date}`, name: r.name, place: r.district, date: r.date, project: byId.get(r.projectId) ?? null, block: null, rate: r, performance: null, url: r.url });
  });
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name, 'ko'));
}

// --- 관심 사업, 비교 -----------------------------------------------------------------------------

export const STAR_KEY = 'bunyang-map-star';

/** 이 브라우저에 담아 둔 사업 id. 없거나 깨졌거나 저장소가 막혀 있으면 빈 목록 */
export function readStars(storage) {
  try {
    const v = JSON.parse(storage?.getItem(STAR_KEY) ?? '[]');
    return Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x))] : [];
  } catch {
    return [];
  }
}

export function writeStars(storage, ids) {
  try {
    if (!storage) return false;
    storage.setItem(STAR_KEY, JSON.stringify([...new Set(ids)]));
    return true;
  } catch {
    return false;
  }
}

/** 비교 칸(세 곳까지): 이미 있으면 빼고, 넘치면 먼저 담은 것을 뺀다 */
export const togglePick = (picks, id, max = 3) => (picks.includes(id) ? picks.filter((x) => x !== id) : [...picks, id].slice(-max));
