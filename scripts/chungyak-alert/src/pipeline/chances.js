import { addMonths, monthsBetween } from './expected-window.js';

// "지금 이 단계인 곳 가운데 1년 안에 입주자모집공고를 낸 곳이 얼마나 됐나"(projects.json의 chances).
// 이어진 청약홈 공고로 빌드마다 센다. 겹치지 않는 1년 창 두 개(24개월 전부터, 12개월 전부터)를 더한다.
// - 대상: 서울 정비사업 중 분양(조합원 포함)이 30세대 이상인 곳. 창이 시작될 때 이미 공고한 곳은 뺀다.
// - 첫 공고는 청약홈 APT 공고 중 가장 이른 것(2차 이후 공고와 보류지는 첫 공고가 아니다). 직접 확인한 분양(sold)의 달도 첫 공고로 본다.
// - 공고가 이어졌지만 첫 공고를 모르는 곳은 뺀다. 단계는 창이 시작될 때 이미 날짜가 있던 단계 중 가장 뒤의 것이다.
// 공고 자료가 없거나 일부를 못 받은 빌드에서는 내지 않는다(못 받은 공고를 '공고 없음'으로 세게 되므로).

export const WINDOW_MONTHS = 12;
export const START_MAX_AGE = 30; // 착공은 이보다 오래되면 세지 않는다(대개 이미 분양했다)
export const MOVE_MIN_AGE = 12; // 이주는 1년을 경계로 나눠 센다
export const MIN_CASES = 10; // 이보다 적으면 비율을 내지 않는다
export const MIN_HOUSEHOLDS = 30;

const ORDER = ['사업시행인가', '관리처분인가', '이주', '착공'];
const LATER_NOTICE = /차\)|보류지/;

function firstNotice(project) {
  const months = (project.notices ?? []).filter((notice) => notice.typeLabel === 'APT' && !LATER_NOTICE.test(notice.name ?? ''))
    .map((notice) => notice.announceDate).filter(Boolean);
  if (project.sold) months.push(project.sold.month);
  return months.sort()[0] ?? null;
}

// at 달에 이미 들어 있던 가장 뒤 단계와 그 단계에 든 지 몇 달인지
function stageAt(project, at) {
  let found = null;
  for (const stage of ORDER) {
    const age = monthsBetween(project.stageDates?.[stage], at);
    if (age !== null && age >= 0) found = { stage, age };
  }
  return found;
}

function keyOf({ stage, age }) {
  if (stage === '착공') return age <= START_MAX_AGE ? stage : null;
  if (stage === '이주') return age < MOVE_MIN_AGE ? '이주 1년 미만' : stage;
  return stage;
}

const LIMITS = { 착공: { maxAgeMonths: START_MAX_AGE }, 이주: { minAgeMonths: MOVE_MIN_AGE } };
const STAGE_KEYS = ['착공', '이주', '이주 1년 미만', '관리처분인가', '사업시행인가'];

export function stageChances(projects, today) {
  const pool = projects.filter((project) => project.region === '서울' && (project.saleHouseholds ?? 0) >= MIN_HOUSEHOLDS)
    .map((project) => ({ project, first: firstNotice(project) }))
    .filter(({ project, first }) => first || (project.notices ?? []).length === 0);
  const tally = {};
  for (const back of [2 * WINDOW_MONTHS, WINDOW_MONTHS]) {
    const at = addMonths(today, -back);
    for (const { project, first } of pool) {
      const until = first ? monthsBetween(at, first) : null;
      const state = stageAt(project, at);
      const key = state && keyOf(state);
      if (!key || (until !== null && until <= 0)) continue;
      tally[key] ??= { hit: 0, total: 0 };
      tally[key].total += 1;
      if (until !== null && until <= WINDOW_MONTHS) tally[key].hit += 1;
    }
  }
  const stages = Object.fromEntries(STAGE_KEYS.filter((key) => tally[key]?.total >= MIN_CASES)
    .map((key) => [key, { ...tally[key], ...LIMITS[key] }]));
  return Object.keys(stages).length ? { asOf: today, windowMonths: WINDOW_MONTHS, stages } : null;
}

// 공고 자료를 온전히 받은 빌드에서만 낸다
export function buildChances(projects, today, { skipped = null, errors = [] } = {}) {
  if (skipped || errors.length) return null;
  try {
    return stageChances(projects, today);
  } catch {
    return null;
  }
}

export function chancesLine(chances) {
  if (!chances) return 'map chances skipped';
  return `map chances ${Object.entries(chances.stages).map(([stage, { hit, total }]) => `${stage.replace(/ /g, '')}=${hit}/${total}`).join(' ')}`;
}
