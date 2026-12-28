import {
  AppError, addDays, fetchWithRetry, kstToday, normalizeDate, safeHttpUrl,
} from '../../util.js';
import {
  EXCLUDED, audienceOf, cancelsWhole, classifyRental, correctionKind, matchesTitle, shDisplayName,
} from './classify.js';
import { BULLET, dateRanges, readPeriods } from './sh-periods.js';
import { decodeEntities, htmlLines, squash } from './sh-text.js';

export { dateRanges, mergePeriods, parsePeriods, periodLabel, readPeriods } from './sh-periods.js';
export { decodeEntities, htmlLines } from './sh-text.js';

// SH(서울주택도시개발공사) '공고 및 공지' 공식 RSS에서 임대 모집공고를 읽는다. 최신 글 약 29건만 온다.
// 실행마다 한 번만 받고(재시도 없음), 공고문 PDF·첨부는 열지 않는다.

export const SH_RSS_URL = 'https://www.i-sh.co.kr/main/lay2/program/S1T294C295/www/rss/rssNoticeWrite.do';
export const SH_USER_AGENT = 'fe-admin-chungyak-map (+https://github.com/kongyaa/fe-admin)';
export const MAX_FEED_BYTES = 2 * 1024 * 1024;
export const MAX_AUDIENCE_TEXT = 160;
// 접수 기간을 읽지 못한 공고를 보여 주는 기간(공고일부터)
export const NO_PERIOD_DAYS = 45;
export const SCREENING_FACT = '서류심사 대상 발표';
// 끝이 '마감 시까지'처럼 적혀 시작일만 아는 공고의 항목(접수 기간으로는 싣지 않는다)
export const OPEN_START_FACT = '접수 시작';
// 공고일보다 이만큼 앞서 끝나거나 1년 넘게 뒤에 시작하는 접수 기간은 연도를 잘못 적은 것으로 본다
const MAX_DAYS_BEFORE_NOTICE = 30;

// 받은 바이트를 글자로. 원자료는 EUC-KR이다. 선언이 UTF-8이면 그대로 읽는다.
export function decodeFeed(bytes) {
  const buffer = Buffer.from(bytes);
  if (buffer.length > MAX_FEED_BYTES) throw new AppError('sh_too_large');
  const utf8 = /encoding=["']utf-?8["']/i.test(buffer.subarray(0, 200).toString('latin1'));
  return new TextDecoder(utf8 ? 'utf-8' : 'euc-kr').decode(buffer);
}

export async function fetchShFeed({ fetch, url = SH_RSS_URL, sleep }) {
  const response = await fetchWithRetry(fetch, url, {
    headers: { 'user-agent': SH_USER_AGENT, accept: 'application/rss+xml, application/xml, text/xml' },
  }, { kind: 'sh', retries: 0, timeoutMs: 20000, sleep });
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > MAX_FEED_BYTES) {
    await response.body?.cancel?.();
    throw new AppError('sh_too_large');
  }
  try {
    return decodeFeed(await response.arrayBuffer());
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(error?.name === 'TimeoutError' ? 'sh_timeout' : 'sh_read');
  }
}

const readTag = (xml, name) => {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  if (!match) return '';
  const cdata = /^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/.exec(match[1]);
  return cdata ? cdata[1] : decodeEntities(match[1]);
};

// 날짜 줄의 이름 길이 상한
const MAX_LABEL = 50;
const NOTE = /^[※*→☞]/;

// 이름이 pattern인 줄의 첫 날짜
function labelledDate(lines, matches) {
  for (const line of lines) {
    if (NOTE.test(line)) continue;
    const range = dateRanges(line)[0];
    if (!range?.start) continue;
    const name = squash(line.slice(0, range.index).replace(BULLET, ''));
    if (name.length <= MAX_LABEL && matches(name)) return range.start;
  }
  return null;
}

function noticeDateOf({ title, lines, pubDate }) {
  const labelled = labelledDate(lines, (name) => /^(입주자)?모집공고일:?$/.test(name));
  if (labelled) return labelled;
  const inTitle = dateRanges(String(title)).find((range) => range.start);
  if (inTitle) return inTitle.start;
  const time = Date.parse(pubDate);
  return Number.isNaN(time) ? null : kstToday(new Date(time));
}

// '■ 공급호수 : 총 823세대(…)' 의 글과 수. '306호 (총 1호)'처럼 총수가 따로 있으면 총수를 쓴다.
function householdsOf(lines) {
  const at = lines.findIndex((line) => /^(공급호수|공급세대수?|모집세대수?|모집호수|공급규모|공급물량)(:|$)/.test(squash(line.replace(BULLET, ''))));
  if (at < 0) return { households: null, householdsText: null };
  const body = /:\s*(.+)$/.exec(lines[at])?.[1] ?? lines[at + 1]?.replace(BULLET, '') ?? '';
  const hit = /총\s*([\d,]+)\s*(?:세대|호|실)/.exec(body) ?? /([\d,]+)\s*(?:세대|호|실)/.exec(body);
  const number = hit ? Number(hit[1].replace(/,/g, '')) : null;
  return { households: number > 0 ? number : null, householdsText: hit ? body.slice(0, 80) : null };
}

// 신청자격 첫 문장(160자까지). 항목 안에서 나뉜 줄은 다음 글머리 전까지 잇는다. '공고문 참조'뿐이면 null.
function audienceTextOf(lines) {
  const at = lines.findIndex((line) => /^신청자격(:|$|\()/.test(squash(line.replace(BULLET, ''))));
  if (at < 0) return null;
  const parts = [/:\s*(.+)$/.exec(lines[at])?.[1] ?? ''];
  for (const line of lines.slice(at + 1)) {
    if (/^[■□▣◆▶▷●※]/.test(line) || (BULLET.test(line) && parts.some(Boolean))) break;
    parts.push(line.replace(BULLET, ''));
  }
  const text = parts.filter(Boolean).join(' ').trim();
  if (!text || /공고문\s*(을|를)?\s*(참조|참고|확인)/.test(text)) return null;
  const sentence = /^.*?다\.(?=\s|$)/.exec(text)?.[0] ?? text;
  return sentence.length > MAX_AUDIENCE_TEXT ? `${sentence.slice(0, MAX_AUDIENCE_TEXT - 1)}…` : sentence;
}

// RSS의 http 주소는 RSS와 같은 호스트(https로 받는 곳)일 때만 https로 바꾼다
function noticeUrl(link) {
  const safe = safeHttpUrl(link);
  if (!safe) return null;
  const url = new URL(safe);
  if (url.protocol === 'http:' && url.host === new URL(SH_RSS_URL).host) url.protocol = 'https:';
  return url.href;
}

// 접수 기간의 처음과 끝
export function overall(periods) {
  return {
    start: periods.map((period) => period.start).sort()[0] ?? null,
    end: periods.map((period) => period.end).sort().at(-1) ?? null,
  };
}

// RSS 전체 → [{ seq, title, link, html, pubDate }]. 항목이 하나도 없으면 형식이 바뀐 것으로 본다.
export function parseFeed(xml) {
  const items = [...String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)].flatMap(([, item]) => {
    const link = readTag(item, 'link').trim();
    const seq = /[?&]seq=(\d{1,12})(?!\d)/.exec(link)?.[1];
    const title = decodeEntities(readTag(item, 'title')).replace(/\s+/g, ' ').trim();
    return seq && title ? [{
      seq, title, link, html: readTag(item, 'content:encoded'), pubDate: readTag(item, 'pubDate').trim(),
    }] : [];
  });
  if (items.length === 0) throw new AppError('sh_parse');
  return items;
}

// 공고일과 견줘 연도가 맞지 않는 기간
const misdated = (period, noticeDate) => Boolean(noticeDate)
  && (period.end < addDays(noticeDate, -MAX_DAYS_BEFORE_NOTICE) || period.start > addDays(noticeDate, 365));

const factsOf = (screening, openStart) => [
  ...(openStart ? [{ label: OPEN_START_FACT, value: openStart }] : []),
  ...(screening ? [{ label: SCREENING_FACT, value: screening }] : []),
];

// 글 하나의 공고일과 접수 기간. 확실하지 않으면 periods는 빈 배열
function readSchedule(item) {
  const lines = htmlLines(item.html);
  const noticeDate = noticeDateOf({ title: item.title, lines, pubDate: item.pubDate });
  const { periods, openStart } = readPeriods(lines, { noticeDate });
  return {
    lines, noticeDate, openStart, periods: periods.some((period) => misdated(period, noticeDate)) ? [] : periods,
  };
}

// 글 하나 → 공고. 분류가 excluded면 null.
export function shNotice(item) {
  const { tier, type } = classifyRental({ title: item.title });
  if (tier === EXCLUDED) return null;
  const {
    lines, noticeDate, periods, openStart,
  } = readSchedule(item);
  const audienceText = audienceTextOf(lines);
  const screening = labelledDate(lines, (name) => /서류심사대상자발표|서류심사발표/.test(name));
  return {
    id: `sh-${item.seq}`,
    agency: 'SH',
    name: shDisplayName(item.title, type),
    title: item.title,
    type,
    tier,
    sizeOk: null,
    region: '서울',
    district: null,
    audience: audienceOf({ title: item.title, text: audienceText, type }),
    audienceText,
    ...householdsOf(lines),
    noticeDate,
    periods,
    ...overall(periods),
    winnerDate: labelledDate(lines, (name) => /발표/.test(name) && /당첨|대상자|최종/.test(name) && !/서류|심사/.test(name)),
    summary: null,
    facts: factsOf(screening, openStart),
    conditions: null,
    complexes: [],
    url: noticeUrl(item.link),
    sources: [],
  };
}

// 아직 보여 줄 공고인지: 접수가 오늘 이후까지이거나, 기간을 모르면 공고일(정정된 공고는 정정 글의 날짜)이 45일 안
export function isOpen(notice, today) {
  if (notice.end) return notice.end >= today;
  const since = [notice.noticeDate, notice.correction?.date].filter(Boolean).sort().at(-1);
  return Boolean(since) && since >= addDays(today, -NO_PERIOD_DAYS);
}

const isTime = (value) => typeof value === 'string' && /^([01]\d|2[0-4]):[0-5]\d$/.test(value);
export const isoDate = (value) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? normalizeDate(value) : null);
export const textOrNull = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

// 이전 배포의 접수 기간. 꼴이 다른 것은 버린다
export const carriedPeriods = (periods) => (Array.isArray(periods) ? periods : []).flatMap((period) => {
  const start = isoDate(period?.start);
  const end = isoDate(period?.end);
  return start && end && start <= end ? [{
    label: textOrNull(period.label) ?? '접수',
    start,
    end,
    ...(isTime(period.startTime) ? { startTime: period.startTime } : {}),
    ...(isTime(period.endTime) ? { endTime: period.endTime } : {}),
  }] : [];
});

const carriedLink = (link) => (textOrNull(link?.title) && isoDate(link.date)
  ? { title: textOrNull(link.title), url: safeHttpUrl(link.url), date: link.date } : null);

/**
 * 이전 배포의 SH 공고 하나를 다시 쓴다. RSS에서 읽은 값만 가져오고, rentals.yaml 상세와 시세 비교는 이번 빌드에서 다시 붙인다.
 * 분류·이름은 지금 규칙으로 다시 정한다. 꼴이 다르거나 이제 빼는 공고면 null.
 */
export function carriedNotice(old) {
  const id = String(old?.id ?? '');
  const title = textOrNull(old?.title);
  if (!/^sh-\d{1,12}$/.test(id) || !title) return null;
  const { tier, type } = classifyRental({ title });
  if (tier === EXCLUDED) return null;
  const periods = carriedPeriods(old.periods);
  const audienceText = textOrNull(old.audienceText);
  const factDate = (label) => (Array.isArray(old.facts) ? old.facts : []).find((fact) => fact?.label === label && isoDate(fact.value))?.value;
  const correction = carriedLink(old.correction);
  const clearedLabels = (Array.isArray(old.clearedLabels) ? old.clearedLabels : []).filter((label) => /^(?:\d|[가-힣]{2,6})$/.test(label));
  const updates = (Array.isArray(old.updates) ? old.updates : []).map(carriedLink).filter((link) => link?.url);
  return {
    id,
    agency: 'SH',
    name: shDisplayName(title, type),
    title,
    type,
    tier,
    sizeOk: null,
    region: '서울',
    district: null,
    audience: audienceOf({ title, text: audienceText, type }),
    audienceText,
    households: Number.isInteger(old.households) && old.households > 0 ? old.households : null,
    householdsText: textOrNull(old.householdsText),
    noticeDate: isoDate(old.noticeDate),
    periods,
    ...overall(periods),
    winnerDate: isoDate(old.winnerDate),
    summary: null,
    facts: factsOf(factDate(SCREENING_FACT), factDate(OPEN_START_FACT)),
    conditions: null,
    complexes: [],
    url: safeHttpUrl(old.url),
    sources: [],
    ...(correction ? { correction } : {}),
    ...(clearedLabels.length ? { clearedLabels } : {}),
    ...(updates.length ? { updates } : {}),
    ...(/^sh-\d{1,12}$/.test(old.replaces) ? { replaces: old.replaces } : {}),
  };
}

const labelsOf = (periods) => new Set(periods.flatMap((period) => period.label.replace(/순위$/, '').split('·')));
const receiptLabels = (notice) => (notice.periods.length ? [...labelsOf(notice.periods)] : notice.clearedLabels ?? []);

// 정정·변경 글이 가리키는 공고의 접수 기간을 지운다. 바뀐 일정은 새 글에서 확인하게 하고 주소도 새 글로 바꾼다
const withoutPeriods = (notice, correction) => ({
  ...notice,
  periods: [],
  start: null,
  end: null,
  facts: notice.facts.filter((fact) => fact.label !== OPEN_START_FACT),
  url: correction.url ?? notice.url,
  correction,
  // 지우기 전의 접수 이름. 뒤에 온 글이 일부 순위만 적었는지 견준다
  ...(notice.periods.length ? { clearedLabels: [...labelsOf(notice.periods)] } : {}),
});

// 접수와 상관없는 변경 글(발표일·서류·붙임파일·일부 단지 취소 등): 기간과 원문 주소는 두고 새 글의 주소만 붙인다
const MAX_UPDATES = 5;
const withUpdate = (notice, link) => (!link.url || notice.updates?.some((other) => other.url === link.url)
  ? notice : { ...notice, updates: [...(notice.updates ?? []), link].slice(-MAX_UPDATES) });

// 새 글의 기간이 앞 공고의 접수 이름을 모두 담는지. '2순위만', '방문접수만' 다시 적은 글로 나머지 기간을 지우거나 바꾸지 않는다.
// wanted: 앞 공고의 접수 이름. 모르면(없음, '접수'뿐) '접수'나 1순위, 순위 없는 인터넷 접수를 적은 글만 전체로 본다
function covers(periods, wanted) {
  if (periods.length === 0) return false;
  const labels = labelsOf(periods);
  if (wanted.length === 0 || (wanted.length === 1 && wanted[0] === '접수')) {
    return labels.has('접수') || labels.has('1') || (labels.has('인터넷') && ![...labels].some((label) => /^\d/.test(label)));
  }
  return wanted.every((label) => labels.has(label)) || (wanted.length === 1 && labels.has('접수'));
}

const timeOf = (item) => Date.parse(item.pubDate) || 0;
const postedOn = (item) => (timeOf(item) ? kstToday(new Date(timeOf(item))) : null);
const olderFirst = (a, b) => timeOf(a) - timeOf(b) || Number(a.seq) - Number(b.seq);

/**
 * 정정·변경·연기·취소 글을 앞 공고에 반영한다. entries는 [{ notice, order }](order는 items에서의 자리, RSS에 없는 공고는 -1), items는 오래된 글부터.
 * - 모집 전체의 취소: 앞 공고를 뺀다(취소 글은 분류에서 이미 빠진다). 일부 단지만 취소한 글이면 주소만 붙인다.
 * - 접수 기간을 확실히 읽었고 앞 공고의 접수 이름을 모두 담은 정정공고: 그 글이 앞 공고를 대신한다(replaces). 안내 글이면 앞 공고의 기간만 바꾼다.
 * - 접수 일정을 바꿨는데 그렇게 읽지 못했으면 앞 공고의 기간을 지우고 새 글로 잇는다(correction).
 * - 접수와 상관없는 변경이면 앞 공고는 그대로 두고 주소만 붙인다(updates).
 */
function applyCorrections(entries, items) {
  let current = entries;
  items.forEach((item, order) => {
    const kind = correctionKind(item.title);
    if (!kind) return;
    const id = `sh-${item.seq}`;
    const before = current.filter((entry) => entry.order < order && entry.notice.id !== id).map((entry) => entry.notice);
    const targets = new Set(matchesTitle(item.title, before, { date: postedOn(item) }));
    if (targets.size === 0) return;
    const own = current.find((entry) => entry.notice.id === id);
    const { periods, noticeDate } = own?.notice ?? readSchedule(item);
    const link = { title: item.title, url: noticeUrl(item.link), date: [noticeDate, postedOn(item)].filter(Boolean).sort().at(-1) ?? null };
    // 앞 빌드에서 이미 이 글을 반영해 기간을 지운 공고
    const applied = (notice) => Boolean(notice.correction?.url) && notice.correction.url === link.url;
    const covered = [...targets].every((notice) => !applied(notice) && covers(periods, receiptLabels(notice)));
    const replaces = Boolean(own) && kind !== 'cancel' && covered && !/안내/.test(item.title);
    current = current.flatMap((entry) => {
      const { notice } = entry;
      if (entry === own) {
        const last = [...targets].at(-1);
        return replaces ? [{ ...entry, notice: { ...notice, replaces: last.replaces ?? last.id } }] : [];
      }
      if (!targets.has(notice) || applied(notice)) return [entry];
      if (kind === 'cancel') return cancelsWhole(item.title, notice.title) ? [] : [{ ...entry, notice: withUpdate(notice, link) }];
      if (replaces) return [];
      if (kind === 'note') return [{ ...entry, notice: withUpdate(notice, link) }];
      const cleared = withoutPeriods(notice, link);
      return [{ ...entry, notice: receiptLabels(notice).length && covers(periods, receiptLabels(notice)) ? { ...cleared, periods, ...overall(periods) } : cleared }];
    });
  });
  return current;
}

/**
 * 같은 글을 고쳐 올린 경우: 제목에 정정·변경이 있는데 이전 배포의 접수 이름을 다 담지 못했으면(바뀐 순위만 남긴 글) 기간을 비운다.
 * old는 이전 배포의 같은 공고(없으면 null). 처음 보는 정정 글도 뒤 순위만 적었으면 비운다.
 */
function checkEdited(notice, item, old, today) {
  const kind = correctionKind(item.title);
  if (!kind || notice.periods.length === 0 || (old && old.title === item.title && old.periods.length > 0)) return notice;
  if (kind !== 'change' && !old) return notice;
  if (covers(notice.periods, old ? receiptLabels(old) : [])) return notice;
  const sameEdit = old?.correction?.title === item.title;
  const link = { title: item.title, url: notice.url, date: sameEdit ? old.correction.date : (old ? today : postedOn(item) ?? today) };
  return { ...withoutPeriods(notice, link), ...(old && receiptLabels(old).length ? { clearedLabels: receiptLabels(old) } : {}) };
}

/**
 * RSS 항목(없으면 null)과 이전 배포의 공고를 합친다.
 * - RSS는 최신 글만 오므로, RSS에 없는 이전 공고 중 접수가 안 끝난 것(기간을 모르면 공고일 45일 안)을 이어 싣는다(carried, lastSeen). RSS를 못 받았을 때도 같다.
 * - RSS에 있는 글은 RSS가 기준이다. 다만 제목이 바뀌어 분류에서 빠진 글은 사라지지 않게 이전 공고를 남긴다(모집 취소면 뺀다).
 *   접수와 상관없는 변경이면 기간도 두고, 아니면 기간을 비운다.
 * - 정정·변경·연기·취소 글은 앞 공고에 반영한다(applyCorrections).
 * previousAsOf: 이전 배포의 기준일(이어 온 공고를 마지막으로 확인한 날).
 * 반환 { notices, count, carried, excluded }
 */
export function mergeShNotices({
  items, previous = [], previousAsOf = null, today,
}) {
  const olds = new Map();
  for (const raw of Array.isArray(previous) ? previous : []) {
    const old = carriedNotice(raw);
    if (old && !olds.has(old.id)) olds.set(old.id, { old, lastSeen: isoDate(raw.lastSeen) ?? isoDate(previousAsOf) });
  }
  const sorted = [...(items ?? [])].sort(olderFirst);
  const parsed = sorted.map(shNotice);
  const entries = parsed.flatMap((notice, order) => (notice
    ? [{ notice: checkEdited(notice, sorted[order], olds.get(notice.id)?.old ?? null, today), order }] : []));
  const orderOf = new Map(sorted.map((item, order) => [`sh-${item.seq}`, order]));
  const used = new Set(entries.map((entry) => entry.notice.id));
  for (const [id, { old, lastSeen }] of olds) {
    if (used.has(id)) continue;
    const order = orderOf.get(id);
    const post = sorted[order];
    if (!post) entries.push({ notice: { ...old, carried: true, ...(lastSeen ? { lastSeen } : {}) }, order: -1 });
    else if (post.title !== old.title && !cancelsWhole(post.title, old.title)) {
      const link = { title: post.title, url: noticeUrl(post.link), date: today };
      const kept = ['note', 'cancel'].includes(correctionKind(post.title)) ? withUpdate(old, link) : withoutPeriods(old, old.correction ?? link);
      entries.push({ notice: kept, order });
    }
  }
  const notices = applyCorrections(entries, sorted).map((entry) => entry.notice).filter((notice) => isOpen(notice, today));
  const carried = notices.filter((notice) => notice.carried).length;
  return {
    notices, count: notices.length - carried, carried, excluded: parsed.filter((notice) => notice === null).length,
  };
}

// 임대 자료를 만들지 못했을 때, 이전 배포의 공고 중 아직 열려 있는 것을 그대로 남긴다(한 번 실패한 빌드로 공고를 잃지 않게)
export function keepPrevious({ previous, today }) {
  return (Array.isArray(previous?.notices) ? previous.notices : [])
    .filter((notice) => typeof notice?.id === 'string' && textOrNull(notice.title) && Array.isArray(notice.periods) && isOpen(notice, today))
    .map((notice) => {
      const lastSeen = isoDate(notice.lastSeen) ?? isoDate(previous.asOf);
      return { ...notice, carried: true, ...(lastSeen ? { lastSeen } : {}) };
    });
}
