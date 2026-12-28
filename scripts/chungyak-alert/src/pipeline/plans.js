import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { AppError, normalizeDate, safeHttpUrl } from '../util.js';
import { applyWindow, monthsBetween, toMonth } from './expected-window.js';

// data/plans.yaml(직접 관리): 서울 정비사업의 보도된 분양 계획과, 공고 연결로 못 찾았지만 이미 분양한 사업.
// 보도된 계획은 단계 규칙으로 잡은 예상 시기보다 먼저다. 공고가 나오거나 계획한 때가 지나 2개월이 더 지나면 계획을 거둔다.
// 형식 오류는 news.yaml처럼 AppError로 멈춘다(손으로 고치는 파일이라 PR 실행에서 드러나게).

export const PLAN_CAUTION = '건설사 계획이라 늦어질 수 있습니다';
// 계획한 마지막 달이 끝난 뒤 이만큼(달)까지는 '지난 계획'으로 남기고, 그 뒤에는 거둔다
export const PLAN_GRACE_MONTHS = 2;
// 이보다 오래된 기사의 계획은 싣지 않는다(asOf 기준, 달)
export const PLAN_MAX_AGE_MONTHS = 6;

const SEOUL_ID = /^seoul-\d+$/;
// 자동으로 받거나 인용하지 않기로 한 곳
const BLOCKED_HOST = /(^|\.)(nate\.com|i-sh\.co\.kr)$/;

const isEmpty = (value) => value === null || value === undefined || (typeof value === 'string' && value.trim() === '');

function text(value, { required = false } = {}) {
  if (isEmpty(value)) {
    if (required) throw new AppError('plans_field');
    return null;
  }
  if (typeof value !== 'string') throw new AppError('plans_field');
  return value.trim();
}

function count(value) {
  if (isEmpty(value)) return null;
  if (!Number.isInteger(value) || value <= 0) throw new AppError('plans_field');
  return value;
}

function day(value) {
  const raw = String(value ?? '').trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? normalizeDate(raw) : null;
  if (!date) throw new AppError('plans_field');
  return date;
}

function sourceOf(raw, asOf) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AppError('plans_source');
  const url = safeHttpUrl(raw.url);
  if (!url || isEmpty(raw.outlet) || BLOCKED_HOST.test(new URL(url).hostname.toLowerCase())) throw new AppError('plans_source');
  const date = day(raw.date);
  if (date > asOf) throw new AppError('plans_field');
  return {
    outlet: text(raw.outlet), via: text(raw.via), date, url,
  };
}

// 누가 보도했는지. 주소가 원문이 아니라 옮겨 실은 곳(via)이면 함께 밝힌다: '머니투데이 보도, 서플 게재'
export const reportedBy = ({ outlet, via }, date = null) => `${[outlet, date].filter(Boolean).join(' ')} 보도${via ? `, ${via} 게재` : ''}`;

const pad = (month) => String(month).padStart(2, '0');

// '2027-05' → { label: '2027년 5월', from: '2027-05', to: '2027-05' }. 분기·반기도 읽는다. 아니면 null
export function planPeriod(expected) {
  const raw = String(expected ?? '').trim();
  const month = /^(\d{4})-(\d{2})$/.exec(raw);
  if (month) return toMonth(raw) ? { label: `${month[1]}년 ${Number(month[2])}월`, from: raw, to: raw } : null;
  const part = /^(\d{4})-(?:([1-4])분기|(상|하)반기)$/.exec(raw);
  if (!part) return null;
  const [, year, quarter, half] = part;
  const length = quarter ? 3 : 6;
  const start = quarter ? (Number(quarter) - 1) * 3 + 1 : (half === '상' ? 1 : 7);
  return { label: `${year}년 ${quarter ? `${quarter}분기` : `${half}반기`}`, from: `${year}-${pad(start)}`, to: `${year}-${pad(start + length - 1)}` };
}

function target(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AppError('plans_field');
  const projectId = text(raw.project, { required: true });
  if (!SEOUL_ID.test(projectId)) throw new AppError('plans_field');
  return { projectId, name: text(raw.name, { required: true }) };
}

function planEntry(raw, asOf) {
  const head = target(raw);
  const period = planPeriod(raw.expected);
  if (!period) throw new AppError('plans_field');
  const source = sourceOf(raw.source, asOf);
  const age = monthsBetween(source.date, asOf);
  if (age > PLAN_MAX_AGE_MONTHS || (age === PLAN_MAX_AGE_MONTHS && source.date.slice(8) < asOf.slice(8))) throw new AppError('plans_old');
  return {
    ...head,
    plan: {
      ...period, saleHouseholds: count(raw.saleHouseholds), brand: text(raw.brand), builder: text(raw.builder), ...source,
    },
  };
}

function soldEntry(raw, asOf) {
  const head = target(raw);
  const month = String(raw.month ?? '');
  if (!/^\d{4}-\d{2}$/.test(month) || !toMonth(month) || month > asOf.slice(0, 7)) throw new AppError('plans_field');
  return { ...head, sold: { month, name: text(raw.complex, { required: true }), ...sourceOf(raw.source, asOf) } };
}

export function parsePlans(source) {
  let doc;
  try {
    doc = parse(String(source ?? ''));
  } catch {
    throw new AppError('plans_yaml');
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new AppError('plans_shape');
  for (const list of [doc.plans, doc.sold]) if (!isEmpty(list) && !Array.isArray(list)) throw new AppError('plans_shape');
  const asOf = day(doc.asOf);
  const plans = (doc.plans ?? []).map((raw) => planEntry(raw, asOf));
  const sold = (doc.sold ?? []).map((raw) => soldEntry(raw, asOf));
  const ids = [...plans, ...sold].map((entry) => entry.projectId);
  if (new Set(ids).size !== ids.length) throw new AppError('plans_duplicate');
  return { asOf, plans, sold };
}

// 파일이 없으면 null
export function loadPlans(path, { exists = existsSync, read = (p) => readFileSync(p, 'utf8') } = {}) {
  if (!path || !exists(path)) return null;
  return parsePlans(read(path));
}

const squash = (value) => String(value ?? '').replace(/\s+/g, '');

/**
 * 사업에 잇는다. 반환 { byId: Map<사업 id, { plan } | { sold }>, unmatched }.
 * id가 서울 자료에 없거나 이름이 다르면 잇지 않고 센다(자료의 번호가 바뀌어 다른 사업에 붙는 일을 막는다).
 */
export function resolvePlans(parsed, projects) {
  const byProject = new Map(projects.map((project) => [project.id, project]));
  const byId = new Map();
  let unmatched = 0;
  for (const { projectId, name, ...value } of [...(parsed?.plans ?? []), ...(parsed?.sold ?? [])]) {
    const project = byProject.get(projectId);
    if (project && squash(project.name) === squash(name)) byId.set(projectId, value);
    else unmatched += 1;
  }
  return { byId, unmatched };
}

/**
 * 계획이 아직 살아 있는지: 'upcoming'(앞으로), 'late'(지났지만 2개월 안), null(거둠).
 * 접수 중이거나 이미 공고한 사업, 계획 기사와 같거나 뒤에 난 공고가 이어진 사업은 거둔다.
 */
export function planState(plan, project, today) {
  if (project.live || ['announced', 'done'].includes(project.windowStatus)) return null;
  if ((project.notices ?? []).some((notice) => String(notice.announceDate ?? '') >= plan.date)) return null;
  const passed = monthsBetween(plan.to, today);
  if (passed <= 0) return 'upcoming';
  return passed <= PLAN_GRACE_MONTHS ? 'late' : null;
}

/**
 * 공고 연결과 markAnnounced 뒤에 부른다. 살아 있는 계획은 예상 시기를 바꾸고 plan을 붙인다. 분양한 사업은 announced로 두고 sold를 붙인다.
 * 청약홈 공고가 이미 이어진 사업에는 sold를 붙이지 않는다(공고가 더 정확하다).
 */
export function applyPlan(project, entry, today) {
  if (!entry) return project;
  if (entry.sold) {
    const { sold } = entry;
    if (project.live || project.windowStatus === 'announced') return project;
    const [year, month] = sold.month.split('-');
    return {
      ...project,
      sold,
      windowStatus: 'announced',
      windowBasis: `${year}년 ${Number(month)}월에 분양했습니다(${sold.name}, ${reportedBy(sold, sold.date)})`,
    };
  }
  const state = planState(entry.plan, project, today);
  if (!state) return project;
  const { plan } = entry;
  const basis = `${plan.label} 분양(${reportedBy(plan, plan.date)}). ${PLAN_CAUTION}`;
  const planned = applyWindow({ ...project, expected: { from: plan.from, to: plan.to, basis } }, today);
  return { ...planned, plan: { ...plan, late: state === 'late' } };
}

// 로그 한 줄(건수만)
export function plansLine(stats) {
  if (stats.skipped) return `map plans skipped=${stats.skipped}`;
  return `map plans plans=${stats.plans} shown=${stats.shown} late=${stats.late} sold=${stats.sold} unmatched=${stats.unmatched}`;
}
