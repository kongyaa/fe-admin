import { AppError, addDays, normalizeDate } from '../util.js';

// 정확도 점검의 기록: 주마다의 결과, 아직 맞춰 보지 못한 예측, 맞춰 본 결과.
// 예측(open)은 답이 나올 때까지 나이와 상관없이 이어 가고(사이트에서 8주 넘게 사라진 것만 까닭을 적고 닫는다), 주별 결과와 맞춰 본 결과(cases)는 60주까지만 둔다.
// 공개 저장소의 아티팩트로 남으므로 공개된 이름과 숫자만 담는다.

export const HISTORY_SCHEMA = 1;
export const MAX_WEEKS = 60;
// 기록을 만든 실행의 종류. main 실행은 main에서 만든 기록만 이어받는다
export const MAIN_ORIGIN = 'main';
export const PREVIEW_ORIGIN = 'preview';

const emptySection = () => ({ open: {}, done: {}, cases: [] });

export function emptyHistory(today, origin = PREVIEW_ORIGIN) {
  return {
    schema: HISTORY_SCHEMA,
    origin,
    startedAt: today,
    updatedAt: null,
    weeks: [],
    ...Object.fromEntries(Object.keys(SECTIONS).map((key) => [key, emptySection()])),
  };
}

export const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
export const isDay = (value) => typeof value === 'string' && value.length === 10 && normalizeDate(value) === value;

const isMonth = (value) => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const isEntry = (entry) => isObject(entry) && isDay(entry.since) && isDay(entry.until)
  && (entry.far === true || (isMonth(entry.from) && isMonth(entry.to)));

const isWeek = (week) => isObject(week) && isDay(week.date) && isObject(week.parts) && Object.values(week.parts).every(isObject);
const isDone = (item) => isObject(item) && isDay(item.at);
const isCase = (item, answered) => isObject(item) && isDay(item.recordedAt) && (typeof item.reason === 'string' || answered(item));
const isChance = (item) => typeof item.key === 'string' && item.p >= 0 && item.p <= 1;

const PRICE = {
  open: (item) => isObject(item) && item.estimate > 0 && item.area > 0 && isDay(item.asOf) && isDay(item.lastSeen),
  answered: (item) => Number.isFinite(item.error),
};
const WINDOW = {
  open: (item) => isObject(item) && isDay(item.lastSeen) && Array.isArray(item.known) && Array.isArray(item.entries) && item.entries.length > 0 && item.entries.every(isEntry),
  answered: (item) => Number.isFinite(item.missMonths) && (item.far === true || typeof item.inside === 'boolean'),
};
// 기록의 부분들과 각 항목의 꼴. 모두 { open, done, cases }다
const SECTIONS = {
  prices: PRICE,
  noticePrices: PRICE,
  windows: WINDOW,
  plans: { ...WINDOW, open: (item) => WINDOW.open(item) && isMonth(item.firstFrom) && isMonth(item.firstTo) },
  chances: {
    open: (item) => isObject(item) && isChance(item) && [item.since, item.due, item.lastSeen].every(isDay) && (item.hit === null || isDay(item.hit)),
    answered: (item) => isChance(item) && typeof item.hit === 'boolean',
  },
};

/**
 * 읽은 기록의 꼴 검사. 큰 틀이 다르면 던진다(history_shape, 모르는 판이면 history_version).
 * 부분(SECTIONS) 하나가 없거나 읽을 수 없으면 그 부분만 비우고 reset에 이름을 적는다(점검 항목이 늘 때마다 기록 전체를 버리지 않게).
 * 항목 하나가 깨졌으면 그것만 빼고 몇 개인지 돌려준다(조용히 사라지지 않게 보고서에 적는다).
 */
export function checkHistory(data) {
  if (!isObject(data)) throw new AppError('history_shape');
  if (data.schema !== HISTORY_SCHEMA) throw new AppError('history_version');
  const readable = (part) => isObject(part) && isObject(part.open) && isObject(part.done) && Array.isArray(part.cases);
  const reset = Object.keys(SECTIONS).filter((key) => !readable(data[key]));
  if (!isDay(data.startedAt) || !Array.isArray(data.weeks) || reset.length === Object.keys(SECTIONS).length) throw new AppError('history_shape');
  const sectionOf = (key) => (reset.includes(key) ? emptySection() : data[key]);
  let dropped = 0;
  const list = (items, valid) => {
    const kept = items.filter(valid);
    dropped += items.length - kept.length;
    return kept;
  };
  const map = (items, valid) => Object.fromEntries(list(Object.entries(items), ([, item]) => valid(item)));
  const history = {
    schema: HISTORY_SCHEMA,
    origin: data.origin === MAIN_ORIGIN ? MAIN_ORIGIN : PREVIEW_ORIGIN,
    startedAt: data.startedAt,
    updatedAt: isDay(data.updatedAt) ? data.updatedAt : null,
    weeks: list(data.weeks, isWeek),
    ...Object.fromEntries(Object.entries(SECTIONS).map(([key, { open, answered }]) => [key, {
      open: map(sectionOf(key).open, open), done: map(sectionOf(key).done, isDone), cases: list(sectionOf(key).cases, (item) => isCase(item, answered)),
    }])),
  };
  return { history, dropped, reset };
}

export function parseHistory(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AppError('history_json');
  }
  return checkHistory(data);
}

// 이번 주 결과를 더하고 오래된 것을 뺀다. 같은 날 다시 돌리면 그날 결과를 바꾼다. open과 done은 줄이지 않는다
export function closeWeek(history, { today, week, origin }) {
  const oldest = addDays(today, -7 * MAX_WEEKS);
  const recent = (part) => ({ ...part, cases: part.cases.filter((item) => item.recordedAt > oldest) });
  return {
    ...history,
    origin,
    updatedAt: today,
    weeks: [...history.weeks.filter((item) => item.date !== today), week].filter((item) => item.date > oldest)
      .sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX_WEEKS),
    ...Object.fromEntries(Object.keys(SECTIONS).map((key) => [key, recent(history[key])])),
  };
}
