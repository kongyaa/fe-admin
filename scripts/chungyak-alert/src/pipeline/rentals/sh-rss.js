import {
  AppError, addDays, fetchWithRetry, kstToday, normalizeDate, safeHttpUrl,
} from '../../util.js';
import {
  EXCLUDED, audienceOf, baseTitle, classifyRental, isCorrection, shDisplayName,
} from './classify.js';

// SH(서울주택도시개발공사) '공고 및 공지' 공식 RSS에서 임대 모집공고를 읽는다. 최신 글 약 29건만 온다.
// 실행마다 한 번만 받고(재시도 없음), 공고문 PDF·첨부는 열지 않는다.

export const SH_RSS_URL = 'https://www.i-sh.co.kr/main/lay2/program/S1T294C295/www/rss/rssNoticeWrite.do';
export const SH_USER_AGENT = 'fe-admin-chungyak-map (+https://github.com/kongyaa/fe-admin)';
export const MAX_FEED_BYTES = 2 * 1024 * 1024;
export const MAX_AUDIENCE_TEXT = 160;
// 접수 기간을 읽지 못한 공고를 보여 주는 기간(공고일부터)
export const NO_PERIOD_DAYS = 45;
export const SCREENING_FACT = '서류심사 대상 발표';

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

const NAMED = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", middot: '·', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
  rarr: '→', ndash: '–', mdash: '—', hellip: '…', bull: '•', sim: '~', tilde: '~',
};

export function decodeEntities(value) {
  return String(value ?? '').replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));/gi, (whole, hex, dec, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? whole;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

// 편집기가 낱말마다 넣은 빈칸을 줄인다: '2027. 1. 14.( 목 )' → '2027. 1. 14.(목)', '1 순위' → '1순위', '486 호' → '486호'
function tidy(value) {
  return value
    .replace(/[\s\u00a0]+/g, ' ')
    .replace(/([([])\s+/g, '$1')
    .replace(/\s+([)\],.:])/g, '$1')
    .replace(/(\d)\s+(?=호|세대|순위|시|분|년|월|일|㎡)/g, '$1')
    .trim();
}

// 본문 HTML → 줄 목록. 표의 짧은 칸은 한 줄로 잇는다('접수기간' 칸과 날짜 칸).
export function htmlLines(html) {
  return decodeEntities(String(html ?? '')
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<t([dh])\b[^>]*>([\s\S]*?)<\/t\1>/gi, (cell, _tag, inner) => (
      inner.replace(/<[^>]+>/g, '').trim().length < 200 ? ` ${inner.replace(/<br\s*\/?>|<\/(p|div|li)>/gi, ' ')} ` : cell
    ))
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .split('\n').map(tidy).filter(Boolean);
}

const readTag = (xml, name) => {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  if (!match) return '';
  const cdata = /^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/.exec(match[1]);
  return cdata ? cdata[1] : decodeEntities(match[1]);
};

const iso = (year, month, day) => normalizeDate(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);

const DATE_TOKEN = /(?<![\d.:])(?:(\d{4}|[2-3]\d)\s*[.년/-]\s*(\d{1,2})\s*[.월/-]\s*(\d{1,2})(?![\d:])|(\d{1,2})\s*[.월/]\s*(\d{1,2})(?![\d:]))/g;
const RANGE_GAP = /^[^~∼～]*[~∼～]\s*$/;

/**
 * 한 줄의 날짜들. 연도가 없는 날짜(1. 20.)는 앞 날짜와 '~'로 이어질 때만 읽고 앞 날짜의 연도를 쓴다(달이 앞서면 다음 해).
 * 반환 [{ start, end, index, after }]. 하루짜리는 start와 end가 같다. single은 '~'로 이어진 끝 날짜가 없었다는 뜻이다.
 */
export function dateRanges(line) {
  const tokens = [...line.matchAll(DATE_TOKEN)].map((match) => ({
    index: match.index,
    after: match.index + match[0].length,
    year: match[1] ? Number(match[1].length === 2 ? `20${match[1]}` : match[1]) : null,
    month: Number(match[2] ?? match[4]),
    day: Number(match[3] ?? match[5]),
  }));
  const ranges = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const from = tokens[i];
    // '~' 뒤의 날짜가 여기까지 왔으면 시작일이 없거나 잘못된 기간의 끝이다
    if (/[~∼～]\s*$/.test(line.slice(0, from.index))) continue;
    const start = from.year ? iso(from.year, from.month, from.day) : null;
    if (!start) continue;
    const to = tokens[i + 1];
    let end = null;
    if (to && RANGE_GAP.test(line.slice(from.after, to.index))) {
      end = iso(to.year ?? (to.month < from.month ? from.year + 1 : from.year), to.month, to.day);
      i += 1;
      if (!end || end < start) continue;
    }
    ranges.push({
      start, end: end ?? start, single: !end, index: from.index, after: end ? to.after : from.after,
    });
  }
  return ranges;
}

const squash = (value) => String(value ?? '').replace(/\s+/g, '');
const RECEIPT_SECTION = /접수|청약신청|청약일정|청약기간|신청기간|신청일|모집기간/;
const RECEIPT_LABEL = /접수|청약|신청|순위|모집기간/;
// 접수가 아닌 일정(서류제출·계약·입주·발표 등)과 자격·기준일 문장
const OTHER_SCHEDULE = /서류|계약|입주(?!자|대기자|신청)|발표|결과|심사|문의|납부|열람|게시|선정|공고일|기준|자격|대상|수정|변경|확인|유효/;
const NOTE = /^[※*→☞]/;
const DASH = /^[-–]/;
const BULLET = /^[■□▣◆◇▶▷●◎○◦ㅇ•·\-–※*→☞\s]+/;
const MAX_LABEL = 50;

// 접수 이름: 순위(3·4순위) > 인터넷·방문 > 접수
export function periodLabel(value) {
  const text = squash(value);
  const rank = /(\d(?:[·ㆍ,~]\d)*)순위/.exec(text);
  if (rank) return `${rank[1].replace(/[ㆍ,]/g, '·')}순위`;
  const supply = /특별공급|우선공급|일반공급/.exec(text);
  if (supply) return supply[0];
  const ways = [/인터넷|온라인|모바일/.test(text) && '인터넷', /방문|현장/.test(text) && '방문', /우편/.test(text) && '우편'].filter(Boolean);
  return ways.length ? ways.join('·') : '접수';
}

// 본문 줄에서 접수 기간만 읽는다. 서류제출·계약·입주·발표 날짜는 줄 이름과 앞 항목 이름으로 거른다. 못 읽으면 빈 배열.
export function parsePeriods(lines) {
  let section = null;
  const found = [];
  for (const line of lines) {
    if (NOTE.test(line)) continue;
    const ranges = dateRanges(line);
    const text = line.replace(BULLET, '');
    const label = ranges.length ? line.slice(0, ranges[0].index).replace(BULLET, '') : text;
    const name = squash(label);
    const receipt = !OTHER_SCHEDULE.test(name) && RECEIPT_SECTION.test(name);
    const heading = !DASH.test(line) && name.length <= MAX_LABEL && (receipt || OTHER_SCHEDULE.test(name));
    if (ranges.length === 0) {
      if (heading) section = { receipt, label };
      // 새 큰 항목이 시작되면 앞 접수 항목은 끝난다
      else if (/^[■□▣◆▶▷●]/.test(line)) section = null;
      continue;
    }
    if (/^[■□▣◆▶▷●]/.test(line)) section = { receipt, label };
    if (name.length > MAX_LABEL || OTHER_SCHEDULE.test(name)) continue;
    if (!RECEIPT_LABEL.test(name) && !(section?.receipt && (name === '' || periodLabel(name) !== '접수' || /^\[|기간|일시|일정/.test(name)))) continue;
    let current = periodLabel(name) !== '접수' ? periodLabel(name) : periodLabel(name === '' ? section?.label : name);
    ranges.forEach((range, i) => {
      const between = i > 0 ? line.slice(ranges[i - 1].after, range.index) : '';
      if (i > 0 && OTHER_SCHEDULE.test(squash(between))) return;
      if (i > 0 && periodLabel(between) !== '접수') current = periodLabel(between);
      const rest = line.slice(range.after);
      if (range.single && /^[^~∼～\d]{0,8}(이후|부터|까지|예정)/.test(squash(rest))) return;
      found.push({ label: current, start: range.start, end: range.end });
    });
  }
  return mergePeriods(found);
}

// 같은 기간은 이름을 합친다(인터넷·방문). 날짜순.
export function mergePeriods(periods) {
  const merged = [];
  for (const period of periods) {
    const same = merged.find((item) => item.start === period.start && item.end === period.end);
    if (!same) merged.push({ ...period });
    else if (same.label === '접수') same.label = period.label;
    else if (period.label !== '접수' && !same.label.split('·').includes(period.label) && same.label !== period.label) {
      same.label = `${same.label}·${period.label}`;
    }
  }
  return merged.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
}

// 이름이 pattern인 줄의 첫 날짜
function labelledDate(lines, matches) {
  for (const line of lines) {
    if (NOTE.test(line)) continue;
    const range = dateRanges(line)[0];
    if (!range) continue;
    const name = squash(line.slice(0, range.index).replace(BULLET, ''));
    if (name.length <= MAX_LABEL && matches(name)) return range.start;
  }
  return null;
}

function noticeDateOf({ title, lines, pubDate }) {
  const labelled = labelledDate(lines, (name) => /^(입주자)?모집공고일:?$/.test(name));
  if (labelled) return labelled;
  const inTitle = dateRanges(String(title))[0];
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

// 글 하나 → 공고. 분류가 excluded면 null.
export function shNotice(item) {
  const { tier, type } = classifyRental({ title: item.title });
  if (tier === EXCLUDED) return null;
  const lines = htmlLines(item.html);
  const periods = parsePeriods(lines);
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
    noticeDate: noticeDateOf({ title: item.title, lines, pubDate: item.pubDate }),
    periods,
    ...overall(periods),
    winnerDate: labelledDate(lines, (name) => /발표/.test(name) && /당첨|대상자|최종/.test(name) && !/서류|심사/.test(name)),
    summary: null,
    facts: screening ? [{ label: SCREENING_FACT, value: screening }] : [],
    conditions: null,
    complexes: [],
    url: noticeUrl(item.link),
    sources: [],
  };
}

// 아직 보여 줄 공고인지: 접수가 오늘 이후까지이거나, 기간을 모르면 공고일이 45일 안
export function isOpen(notice, today) {
  if (notice.end) return notice.end >= today;
  return Boolean(notice.noticeDate) && notice.noticeDate >= addDays(today, -NO_PERIOD_DAYS);
}

const isoDate = (value) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? normalizeDate(value) : null);
const textOrNull = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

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
  const periods = (Array.isArray(old.periods) ? old.periods : []).flatMap((period) => {
    const start = isoDate(period?.start);
    const end = isoDate(period?.end);
    return start && end && start <= end ? [{ label: textOrNull(period.label) ?? '접수', start, end }] : [];
  });
  const audienceText = textOrNull(old.audienceText);
  const screening = (Array.isArray(old.facts) ? old.facts : []).find((fact) => fact?.label === SCREENING_FACT && isoDate(fact.value));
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
    facts: screening ? [{ label: SCREENING_FACT, value: screening.value }] : [],
    conditions: null,
    complexes: [],
    url: safeHttpUrl(old.url),
    sources: [],
  };
}

const seqOf = (notice) => Number(notice.id.slice(3));
const newerFirst = (a, b) => String(b.noticeDate ?? '').localeCompare(String(a.noticeDate ?? '')) || seqOf(b) - seqOf(a);

// 정정공고가 있으면 같은 이름(baseTitle)의 앞선 공고를 뺀다
export function dropCorrected(notices) {
  const sorted = [...notices].sort(newerFirst);
  return notices.filter((notice) => !sorted.slice(0, sorted.indexOf(notice))
    .some((newer) => isCorrection(newer.title) && baseTitle(newer.title) === baseTitle(notice.title)));
}

/**
 * RSS 항목(없으면 null)과 이전 배포의 공고를 합친다.
 * - RSS는 최신 글만 오므로, RSS에 없는 이전 공고 중 접수가 안 끝난 것(기간을 모르면 공고일 45일 안)을 이어 싣는다. RSS를 못 받았을 때도 같다.
 * - RSS에 있는 글은 RSS가 기준이다(접수가 끝났거나 분류에서 빠졌으면 이전 것을 되살리지 않는다).
 * 반환 { notices, count, carried, excluded }
 */
export function mergeShNotices({ items, previous = [], today }) {
  const seen = new Set((items ?? []).map((item) => `sh-${item.seq}`));
  const parsed = (items ?? []).map(shNotice);
  const fresh = parsed.filter(Boolean);
  const old = (Array.isArray(previous) ? previous : []).filter((notice) => !seen.has(notice?.id)).map(carriedNotice).filter(Boolean);
  const carriedIds = new Set(old.map((notice) => notice.id));
  const unique = [...new Map([...fresh, ...old].map((notice) => [notice.id, notice])).values()];
  const notices = dropCorrected(unique).filter((notice) => isOpen(notice, today));
  const carried = notices.filter((notice) => carriedIds.has(notice.id)).length;
  return {
    notices, count: notices.length - carried, carried, excluded: parsed.filter((notice) => notice === null).length,
  };
}
