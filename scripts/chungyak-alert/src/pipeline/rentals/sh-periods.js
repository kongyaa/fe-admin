import { addDays, normalizeDate } from '../../util.js';
import { CELL, squash } from './sh-text.js';

// SH 글의 줄에서 접수 기간을 읽는다. 이 날짜를 보고 신청하므로, 확실하게 읽지 못하면 기간을 내지 않는다(화면은 '공고문 확인').
// 접수 줄은 '아는 이름 + 날짜 + (시각·덧붙임)'의 되풀이로 줄 전체가 맞을 때만 읽는다. 모르는 말, 모르는 구분 기호, 날짜 뒤의 이름,
// 남는 날짜가 하나라도 있으면 읽지 못한 줄이다. 접수 줄 하나라도 읽지 못하면 나머지 기간도 버린다.
// 일부만 보여 주면 마감이 앞당겨 보이거나 순위가 빠지기 때문이다.

export const MAX_PERIOD_DAYS = 60;
// 줄 이름의 길이. 이보다 길면 문장으로 본다
const MAX_LABEL = 50;
// 한 줄에서 보는 길이. 이보다 긴 접수 줄은 읽지 못한 것으로 둔다
export const MAX_LINE = 400;
// 연도 없는 날짜는 공고일부터 이 안에 있을 때만 연도를 정한다
const MAX_DAYS_AFTER_NOTICE = 180;

// 물결표·줄표·전각 기호를 한 글자로 맞춘다(글자 수는 그대로)
const normalizeMarks = (line) => String(line ?? '').replace(/[∼～〜∽˜]/g, '~').replace(/[‐‑‒–—―−－ㅡ]/g, '-')
  .replace(/：/g, ':').replace(/．/g, '.').replace(/[|┃∣｜]/g, CELL);

const FULL = /['‘’`]?(20\d{2}|[23]\d)\s*[.년/-]\s*(\d{1,2})\s*[.월/-]\s*(\d{1,2})(?![\d:]|\s*시)\s*[.일]?/y;
const MONTH_DAY = /(\d{1,2})\s*([.월/])\s*(\d{1,2})(?![\d:]|\s*[시분]|\.\d{2}(?![\d.:시]))\s*([.일]?)/y;
const DAY = /(\d{1,2})(?:\s*일(?!\s*간|\s*이내)|\s*\.(?!\s*\d)|\s*\.(?=\s*\d{1,2}\s*[:시])|(?=\s*\(\s*[월화수목금토일]))/y;
const WEEKDAY = /\s*[([]\s*([월화수목금토일])(?:요일)?\s*[)\]]|\s*([월화수목금토일])요일/y;
const CLOCK = /\s*,?\s*(오전|오후|낮)?\s*(\d{1,2})(?:\s*:\s*(\d{2})(?!\d)|\s*시(?!\s*간)(?:\s*(\d{1,2})\s*분)?)/y;
const DOTTED_CLOCK = /\s*,?\s*(오전|오후|낮)?\s*(\d{1,2})\.(\d{2})(?!\d|\.|\s*\(|\s*[월일])/y;
const TO = /\s*,?\s*(?:부터\s*,?\s*~?|~)\s*/y;
const DASH_TO = /\s*-\s*/y;
const UNTIL = /\s*(?:까지|마감(?!\s*[가-힣]))/y;
const OPEN_END = /^(?:$|선착순|모집|접수|마감|완료|소진|상시|별도|추후|계약|잔여|공가|입주)/;

function match(regex, text, at) {
  regex.lastIndex = at;
  return regex.exec(text);
}

const iso = (year, month, day) => normalizeDate(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
const weekdayOf = (date) => '일월화수목금토'[new Date(`${date}T00:00:00Z`).getUTCDay()];

function clockValue(half, hourText, minuteText) {
  let hour = Number(hourText);
  const minute = Number(minuteText ?? 0);
  if (half === '오전' && hour === 12) return null;
  if ((half === '오후' && hour < 12) || (half === '낮' && hour < 5)) hour += 12;
  if (hour > 24 || minute > 59 || (hour === 24 && minute > 0)) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

// 시각 '10:00', '오후 5시 30분', '10.00'. 점으로 쓴 시각은 날짜와 헷갈리지 않게 6~24시만 본다
function timeAt(text, at) {
  const clock = match(CLOCK, text, at);
  if (clock) return { value: clockValue(clock[1], clock[2], clock[3] ?? clock[4]), after: at + clock[0].length, dotted: false };
  const dotted = match(DOTTED_CLOCK, text, at);
  if (dotted && Number(dotted[2]) >= 6 && Number(dotted[2]) <= 24 && Number(dotted[3]) < 60) {
    return { value: clockValue(dotted[1], dotted[2], dotted[3]), after: at + dotted[0].length, dotted: true };
  }
  return null;
}

// 날짜 뒤 요일. 적힌 요일이 날짜와 다르면 원문에 오타가 있는 것이다(연도를 잘못 쓴 경우 등)
function weekAt(text, at, date) {
  const found = match(WEEKDAY, text, at);
  const written = found?.[1] ?? found?.[2] ?? null;
  return { written, after: found ? at + found[0].length : at, wrong: Boolean(written && date && weekdayOf(date) !== written) };
}

// 매일 같은 시각 '10:00 ~ 17:00', '(10:00~17:00)', '[10:00~17:00까지]'. 점심시간 표시는 아니다
function dailyAt(text, at) {
  const open = match(/\s*[,/]?\s*(?:매일|각\s*일)?\s*([([]?)\s*/y, text, at);
  const from = timeAt(text, at + open[0].length);
  const to = from && (match(TO, text, from.after) ?? match(DASH_TO, text, from.after));
  const end = to && timeAt(text, from.after + to[0].length);
  if (!end) return null;
  const close = match(open[1] ? /\s*(?:까지)?\s*[)\]]/y : /(?:\s*까지)?(?!\s*(?:점심|제외|휴게))/y, text, end.after);
  return close ? { start: from, end, after: end.after + close[0].length } : null;
}

// 구분 기호 뒤의 끝: { date } 또는 같은 날의 { time }. 날짜인지 시각인지 갈리면 null
function endAt(text, at, start, startTime) {
  const full = match(FULL, text, at);
  if (full) return { date: iso(full[1].length === 2 ? `20${full[1]}` : full[1], full[2], full[3]), after: at + full[0].length };
  const [year, month] = start ? start.split('-').map(Number) : [];
  const short = match(MONTH_DAY, text, at);
  const shortDate = short && start ? iso(Number(short[1]) < month ? year + 1 : year, short[1], short[3]) : null;
  const time = timeAt(text, at);
  if (time?.dotted && (!shortDate || startTime?.dotted)) return shortDate ? null : { time, after: time.after };
  if (short) return { date: shortDate, after: at + short[0].length };
  if (time) return { time, after: time.after };
  const day = match(DAY, text, at);
  return day ? { date: start ? iso(year, month, day[1]) : null, after: at + day[0].length } : null;
}

// 시작 날짜 뒤를 읽어 { ok, range, end, startTime, endTime, after, open }. ok가 false면 접수 기간으로 쓰지 않는다.
// 읽은 자리(after) 뒤에 무엇이 남았는지는 여기서 보지 않는다. needWeek: 연도를 짐작한 날짜라 끝에도 맞는 요일이 있어야 한다
function readFrom(text, at, start, needWeek) {
  const week = weekAt(text, at, start);
  let { after } = week;
  const startTime = timeAt(text, after);
  if (startTime) after = startTime.after;
  const sure = match(TO, text, after);
  const dash = sure ? null : match(DASH_TO, text, after);
  const mark = sure ?? dash;
  const next = mark ? endAt(text, after + mark[0].length, start, startTime) : null;
  // 줄표 뒤의 시각은 앞에 시작 시각이 있을 때만 끝 시각이다
  const end = dash && next?.time && !startTime ? null : next;
  if (sure && !end) {
    after += sure[0].length;
    return { ok: false, range: true, after, open: Boolean(start) && !week.wrong && OPEN_END.test(text.slice(after, after + 10)) };
  }
  if (end && 'date' in end) {
    const endWeek = weekAt(text, end.after, end.date);
    after = endWeek.after;
    let endTime = timeAt(text, after);
    let from = startTime;
    const daily = dailyAt(text, after);
    if (daily) {
      from = startTime ?? daily.start;
      endTime = daily.end;
      after = daily.after;
    } else if (endTime) after = endTime.after;
    after += match(UNTIL, text, after)?.[0].length ?? 0;
    return {
      ok: Boolean(start && end.date) && !week.wrong && !endWeek.wrong && (!needWeek || Boolean(endWeek.written))
        && end.date >= start && end.date <= addDays(start, MAX_PERIOD_DAYS),
      range: true,
      end: end.date,
      startTime: from?.value ?? null,
      endTime: endTime?.value ?? null,
      after,
    };
  }
  // 하루짜리. 시각이 하나뿐이면 시작인지 마감인지 모른다
  const daily = end || startTime ? null : dailyAt(text, after);
  const endTime = end?.time ?? daily?.end;
  if (end) after = end.after;
  if (daily) after = daily.after;
  if (endTime) after += match(UNTIL, text, after)?.[0].length ?? 0;
  return {
    ok: Boolean(start) && !week.wrong && Boolean(startTime) === Boolean(end),
    range: false,
    end: start,
    startTime: (startTime ?? daily?.start)?.value ?? null,
    endTime: endTime?.value ?? null,
    after,
  };
}

// 연도 없는 '1. 11.(월)'의 연도: 공고일부터 180일 안의 날짜이고 적힌 요일이 맞을 때만 정한다
function inferDate(month, day, written, noticeDate) {
  if (!noticeDate || !written) return null;
  const year = Number(noticeDate.slice(0, 4));
  return [year, year + 1].map((y) => iso(y, month, day))
    .find((date) => date && date >= noticeDate && date <= addDays(noticeDate, MAX_DAYS_AFTER_NOTICE) && weekdayOf(date) === written) ?? null;
}

/**
 * 한 줄의 날짜들 [{ index, after, start, end, startTime, endTime, range, ok, open }]. 하루짜리는 range false. 줄의 앞 400자만 본다.
 * start는 연도까지 적힌 날짜, 또는 noticeDate(공고일)와 요일로 연도를 정할 수 있는 날짜만(모르면 null).
 * ok가 false면 기간으로 믿을 수 없다: 끝이 없음, 없는 날짜, 거꾸로, 60일 초과, 요일 불일치, 시각 하나뿐인 하루.
 */
export function dateRanges(line, noticeDate = null) {
  const text = normalizeMarks(String(line ?? '').slice(0, MAX_LINE));
  const items = [];
  for (let at = 0; at < text.length; at += 1) {
    if (!/\d/.test(text[at]) || /[\d:]/.test(text[at - 1] ?? '') || /\d\.$/.test(text.slice(Math.max(0, at - 2), at))) continue;
    const full = match(FULL, text, at);
    const short = full ? null : match(MONTH_DAY, text, at);
    if (!full && !(short && iso(2028, short[1], short[3]))) continue;
    const after = at + (full ?? short)[0].length;
    const start = full ? iso(full[1].length === 2 ? `20${full[1]}` : full[1], full[2], full[3])
      : inferDate(short[1], short[3], weekAt(text, after, null).written, noticeDate);
    const read = readFrom(text, after, start, !full);
    // 연도 없는 '1.2'는 기간이거나 요일·'월 일'이 있을 때만 날짜로 본다
    if (short && !read.range && !(short[2] === '월' && short[4] === '일') && !weekAt(text, after, null).written) continue;
    // '~' 뒤의 날짜가 여기까지 왔으면 시작일이 없는 기간의 끝이다
    const tail = /(?:~|부터)\s*$/.test(text.slice(Math.max(0, at - 10), at));
    items.push({
      index: at, ...read, start: tail ? null : start, ok: read.ok && !tail,
    });
    at = Math.max(at, read.after - 1);
  }
  return items;
}

// --- 줄 이름 ---

// 접수 줄의 이름으로 받아들이는 말. 이 말들로만 이루어진 이름만 읽는다('청약 연습', '접수증 출력', '접수기한' 등은 읽지 않는다)
const TOKEN = [
  '일반공급', '특별공급', '우선공급', String.raw`\d(?:[·ㆍ,~]\d)*순위`, '인터넷', '온라인', '모바일', '방문', '현장', '우편',
  '(?:예비)?(?:입주자)?모집(?=기간|일정|일시)', '입주(?=신청(?:기간|일정|일시))', '입주자(?=신청)',
  '(?:고령자|장애인)(?=(?:및|또는|[·ㆍ,/])?(?:고령자|장애인|방문|현장))', '신청서(?=접수)', '청약', '접수', '신청', '기간', '일정', '일시', '일자', '날짜', '일',
].join('|');
const LABEL = new RegExp(`^(?:(?:${TOKEN})(?:및|또는|[·ㆍ,/&:${CELL}])?)*(?:${TOKEN})$`);
const ACTION = /청약|접수|신청|모집/;
const RANK = /\d순위/;
const UNIT = /기간|일정|일시|일자|날짜|일(?!반)/;
const RECEIPT_WORD = /접수|청약|신청|순위|모집기간/;
// 접수 항목의 제목에 함께 나와도 되는 말('신청방법 및 일정')
const HEADING_EXTRA = /방법|안내|절차|장소/g;
// 접수가 아닌 일정(서류제출·계약·입주·발표 등)
const OTHER_SCHEDULE = new RegExp([
  '서류', '계약', '입주(?!자|대기자|신청)', '발표', '결과', '심사', '문의', '납부', '열람', '게시', '선정', '공고일(?!정)',
  '공개(?!모집)', '취소', '철회', '대출', '추첨', '산정', '예약', '관람', '견본', '설명회', '교육', '상담', '이의', '소명', '배정', '동호', '발급', '조회', '환불', '반환', '점검', '휴무',
  '연습', '통장', '저축', '가입', '출력', '현황', '경쟁률',
].join('|'));
// 이런 항목 아래의 '신청기간'·'접수'는 청약 접수가 아니다(주택공개 방문 신청, 추첨 신청, 발표 뒤 접수). 공고일 줄은 항목 제목이 아니다
const isOtherHeading = (name) => OTHER_SCHEDULE.test(name.replace(/공고일/g, ''));
// 자격·기준일 문장. '고령자 대상 방문접수'처럼 접수로 끝나면 다른 일정으로 보지 않는다
const CONDITION = /기준|자격|대상|확인|유효/;
const ENDS_WITH_ACTION = /(?:접수|청약|신청)(?:기간|일정|일시|일자|일)?$/;
// 접수 일정이 바뀌었다는 표시. 어느 날짜가 맞는지 줄만 보고 정하지 않는다
const REVISED = /→|⇒|➔|변경|수정|정정|당초|기존|연기|연장/;
const REVISED_RECEIPT = /(?:접수|청약|신청|모집)(?:기간|일정|일시|일자|일)?[은는이가의]?[([]?(?:변경|정정|당초|기존|연기|연장)|(?:변경|정정|당초|기존|연기|연장)(?:된|후|전)?[)\]:]?(?:접수|청약|신청|모집)(?:기간|일정|일)/;
const REVISED_NOTE = /(?:접수|청약|신청|모집).*(?:변경|연기|연장|정정)(?:되|하|함|합|했|됨)/;
const NOTE = /^[※*→☞]/;
const DASH = /^-/;
const BIG = /^[■□▣◆▶▷●]/;
const ANY_BULLET = /^[■□▣◆◇▶▷●◎○◦ㅇ•·※*→☞]|^-\s/;
export const BULLET = /^[■□▣◆◇▶▷●◎○◦ㅇ•·\-–※*→☞\s]+/;
const NUMBERING = /^(?:\(\d{1,2}\)|\d{1,2}[.)]|[가-하][.)]|[①-⑳])\s*(?=[^\d\s])/;
const EDGE = new RegExp(`^[:${CELL}]+|[:${CELL}]+$`, 'g');

// 두 자리 연도 앞의 작은따옴표('27. 1. 4.)는 이름이 아니다
const labelText = (value) => squash(value).replace(/['‘’`]$/, '').replace(EDGE, '');

/**
 * 줄 이름의 종류. 'action'(접수기간, 인터넷 청약), 'part'(1순위, 방문: 접수 항목 안에서만 접수), 'unit'(기간, 일시), 'blank',
 * 'other'(다른 일정), 'unclear'(접수일 수 있으나 읽을 수 없음), 'unknown'(접수와 상관없는 말)
 */
function labelKind(name) {
  if (!name) return 'blank';
  const plain = name.replace(/[()[\]【】〔〕]/g, '');
  if (LABEL.test(plain)) {
    if (ACTION.test(plain)) return 'action';
    if (RANK.test(plain) || !UNIT.test(plain)) return 'part';
    return /방문|현장|인터넷|온라인|모바일|우편|공급/.test(plain) ? 'unclear' : 'unit';
  }
  if (REVISED_RECEIPT.test(name)) return 'unclear';
  if (OTHER_SCHEDULE.test(name)) {
    // '접수 및 서류제출'은 접수 기간이기도 하다
    const both = plain.split(/및|겸|[·ㆍ,/&+]/).some((part) => LABEL.test(part) && ACTION.test(part));
    return both ? 'unclear' : 'other';
  }
  if (CONDITION.test(name)) return ENDS_WITH_ACTION.test(plain) ? 'unclear' : 'other';
  return RECEIPT_WORD.test(name) ? 'unclear' : 'unknown';
}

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

// --- 줄 전체 읽기 ---

const CLK = String.raw`(?:오전|오후|낮)?\d{1,2}(?::\d{2}|시(?:\d{1,2}분)?)`;
const SPAN = `${CLK}[~-]${CLK}`;
const WAY = '(?:인터넷|온라인|모바일|방문|현장|우편)(?:접수|청약|신청)?(?:은|는)?';
const REST_DAY = '(?:법정공휴일|공휴일|휴일|주말|토요일|일요일|토|일)';
// 날짜 뒤에 붙어도 기간이 달라지지 않는 덧붙임
const HARMLESS = [
  String.raw`\d{1,2}일간`, '양일간', '단',
  `(?:${SPAN})?(?:은|는)?(?:점심|휴게)(?:시간)?(?:${SPAN})?(?:은|는)?(?:제외)?`, `${SPAN}제외`,
  `${REST_DAY}(?:(?:[·ㆍ,]|및|과)?${REST_DAY})*(?:은|는)?제외`,
  `${REST_DAY}(?:(?:[·ㆍ,]|및|과)?${REST_DAY})*(?:도)?포함`, '예정', '시간엄수', '등기우편접수',
  '24시간(?:접수|신청)?(?:가능)?', `${WAY}(?:불가|만가능)`,
].map((source) => new RegExp(`^(?:단,?)?${source}$`));
// 시각이 방법이나 날마다 다르다는 덧붙임. 날짜는 그대로 쓰고 시각은 뺀다
const OTHER_CLOCK = new RegExp(`^(?:단,?)?(?:${WAY}|(?:접수)?마감일(?:은|는)?)(?:${SPAN}|${CLK})(?:까지|마감)?$`);
// 방문 접수를 할 수 있는 사람('(고령자, 장애인에 한함)', '(만 65세 이상에 한함)')만. '(첫날에 한함)', '(미달 시에 한함)'은 날짜가 달라지는 말이다
const VISITOR = '(?:만?\\d{1,2}세이상(?:의?(?:고령자|장애인|자|분))?|고령자|장애인)';
const VISITORS = new RegExp(`^(?:단,?)?${VISITOR}(?:(?:및|또는|[·ㆍ,/])${VISITOR})*등?에한함$`);
const PLANNED = /\s*예정(?=\s*(?:$|[/,;.│]))/y;
const REMARK = /\s*,?\s*[([]([^()[\]]{1,60})[)\]]/y;
const DAYS = /\s*,?\s*(?:\d{1,2}\s*일간|양일간)/y;

function remarkKind(value, name) {
  const text = squash(value);
  if (/방문|현장/.test(name) && VISITORS.test(text)) return 'harmless';
  const harmless = (part) => HARMLESS.some((regex) => regex.test(part));
  if (harmless(text) || text.split(',').every(harmless)) return 'harmless';
  return OTHER_CLOCK.test(text) ? 'clock' : null;
}

// 날짜 뒤의 덧붙임을 읽은 자리와, 시각을 믿을 수 있는지(clear)
function skipRemarks(text, at, name) {
  let after = at;
  let clear = true;
  for (;;) {
    const remark = match(REMARK, text, after);
    const kind = remark && remarkKind(remark[1], name);
    const daily = kind ? null : dailyAt(text, after);
    const days = kind || daily ? null : match(DAYS, text, after) ?? match(PLANNED, text, after);
    if (kind) after += remark[0].length;
    else if (daily) after = daily.after;
    else if (days) after += days[0].length;
    else return { after, clear };
    // 시각이 또 나오면('10:00~12:00, 13:00~17:00') 어느 쪽이 마감 시각인지 모른다
    if (daily || kind === 'clock') clear = false;
  }
}

/**
 * 접수 줄 전체를 읽는다: 이름 날짜 (덧붙임) [구분기호 이름 날짜 …]. 뒤에 다른 일정이 이어지면('/ 발표: 2027. 2. 1.') 거기서 멈춘다.
 * 맞지 않는 것이 하나라도 있으면 null.
 */
function readLine(text, items, firstName) {
  const out = [];
  let name = firstName;
  for (const [i, item] of items.entries()) {
    // '접수기간: 2027. 1. 11.'은 끝 날짜가 빠진 것일 수 있다
    if (!item.ok || (!item.range && !item.endTime && /기간/.test(name))) return null;
    const { after, clear } = skipRemarks(text, item.after, name);
    const { start, end } = item;
    const timed = clear && (start !== end || !item.startTime || !item.endTime || item.startTime < item.endTime);
    out.push({
      name, start, end, ...(timed && item.startTime ? { startTime: item.startTime } : {}), ...(timed && item.endTime ? { endTime: item.endTime } : {}),
    });
    const next = items[i + 1];
    const gap = text.slice(after, next?.index);
    if (!next) return /^[\s.,;│]*$/.test(gap) ? out : null;
    const separated = /^\s*[/,;·│]\s*(.*)$/.exec(gap);
    if (!separated || !firstName) return null;
    name = labelText(separated[1]);
    const kind = labelKind(name);
    if (kind === 'other') return RECEIPT_WORD.test(squash(text.slice(next.after))) ? null : out;
    if (kind !== 'action' && kind !== 'part') return null;
  }
  return out;
}

// 기간이 줄 바꿈으로 끊긴 것을 잇는다: '… 10:00 ~' 다음 줄, '~ 1. 6.'로 시작하는 줄
function joinBroken(lines) {
  const out = [];
  for (const line of lines) {
    const before = out.at(-1);
    const broken = before !== undefined && before.length <= MAX_LINE && /\d/.test(before) && !line.includes(CELL);
    if (broken && /(?:~|부터)\s*$/.test(before) && !ANY_BULLET.test(line)) out[out.length - 1] = `${before} ${line}`;
    else if (broken && /-\s*$/.test(before) && /^\d/.test(line)) out[out.length - 1] = `${before} ${line}`;
    else if (broken && /^~/.test(line)) out[out.length - 1] = `${before} ${line}`;
    else {
      // 날짜로 끝난 줄 다음의 '- 2027. 1. 6.'은 끝 날짜인지 새 항목인지 알 수 없다. 끝을 모르는 기간으로 둔다
      const last = broken && /^-\s*(?:20)?\d{2}\s*[.년]/.test(line) ? dateRanges(before).at(-1) : null;
      if (last && !last.range && !last.endTime && !before.slice(last.after).trim()) out[out.length - 1] = `${before} ~ ?`;
      out.push(line);
    }
  }
  return out;
}

const SENTENCE = /(?:다|요|음|함|임|것)\.?$/;

// 줄 머리: 글머리, 없으면 번호의 단계(1. > 가. > 1) > 가) > (1) > ①). 둘 다 없으면 level -1
const LEVELS = [/^\d{1,2}\./, /^[가-하]\./, /^\d{1,2}\)/, /^[가-하]\)/, /^\(/, /^[①-⑳]/];
function markOf(line) {
  const bullet = ANY_BULLET.exec(line)?.[0].trim() ?? '';
  return { bullet, level: bullet || !NUMBERING.test(line) ? -1 : LEVELS.findIndex((regex) => regex.test(line)) };
}
const depthOf = (bullet) => (BIG.test(bullet) ? 0 : /^[-•·]/.test(bullet) ? 2 : 1);

/**
 * 줄이 앞 항목의 아래 단계인지: 'under', 'same', 'above', 'unclear'. 글머리는 ■ > ○ > -·, 번호는 위 순서로 본다.
 * 한쪽에만 머리가 있으면 아래 단계로 본다. '○' 항목 뒤의 번호나 머리 없는 항목 뒤의 번호는 어느 쪽이 위인지 모른다.
 */
function relation(line, head) {
  if (line.bullet && head.bullet) {
    const gap = depthOf(line.bullet) - depthOf(head.bullet);
    return gap > 0 ? 'under' : gap < 0 ? 'above' : 'same';
  }
  if (line.level >= 0 && head.level >= 0) {
    if (line.level === head.level) return 'same';
    return line.level > head.level ? 'under' : line.level === 0 ? 'above' : 'unclear';
  }
  if (line.level >= 0) return BIG.test(head.bullet) ? 'under' : 'unclear';
  return line.bullet || head.bullet || head.level >= 0 ? 'under' : 'same';
}

/**
 * 접수가 아닌 일정 항목(head) 뒤의 접수 줄을 어떻게 볼지: 'read'(제 항목), 'skip'(그 항목의 것), 'unread'(누구 것인지 모르거나, 버리면 일정이 빠져 보임).
 * direct: 항목 제목 바로 다음 줄인지. head: { mark, dated(제목 줄에 날짜가 있음), within(접수 항목 안의 일정) }
 */
function ownerOf(mark, name, head, direct) {
  const place = relation(mark, head.mark);
  if (place === 'above') return 'read';
  if (place === 'under') return head.within || RANK.test(name) || /공급/.test(name) ? 'unread' : 'skip';
  if (place === 'unclear') return 'unread';
  // 날짜 없는 제목과 같은 단계면 그 제목의 내용일 수 있다. ■와 번호는 바로 다음 줄이 아니면 새 항목이다
  const separate = BIG.test(mark.bullet) || mark.level >= 0;
  return head.dated || (separate && !direct) ? 'read' : 'unread';
}

// 당첨자 발표와 서류심사 결과 발표. '서류심사대상자 발표'는 아니다(그 뒤에 접수가 있을 수 있다)
const WINNERS = /(?:당첨|심사(?!대상)).*발표/;
// 그 뒤의 '입주신청 기간', '입주자 신청기간'은 입주 절차다
const MOVE_IN = /입주자?신청/;

// 날짜 없는 줄이 항목 제목이면 새 항목, 아니면 지금 항목
function nextSection(section, line, mark, name) {
  const { bullet } = mark;
  const big = BIG.test(line);
  if (name.length > MAX_LABEL || line.includes(CELL)) return big ? null : section;
  const heading = big || /:$/.test(squash(line)) || (!DASH.test(line) && name.length <= 25 && !name.includes(':') && !SENTENCE.test(name));
  if (!heading) return section;
  const kind = labelKind(name);
  const bare = labelText(name.replace(HEADING_EXTRA, '').replace(/^(?:및|·)|(?:및|·)$/g, ''));
  if (kind === 'action' || labelKind(bare) === 'action') return {
    kind: 'receipt', name, bullet, mark, plain: 0,
  };
  if (kind === 'part' || kind === 'unit') {
    if (section?.kind === 'receipt') return { ...section, name: `${section.name}${name}`, plain: 0 };
    return section?.kind === 'other' ? section : { kind: 'unclear', bullet };
  }
  if (kind === 'other') {
    const within = !big && ((section?.within && relation(mark, section.mark) !== 'above') || (section?.kind === 'receipt' && ['under', 'unclear'].includes(relation(mark, section.mark))));
    return {
      kind: 'other', bullet, mark, schedule: isOtherHeading(name), dated: false, within: Boolean(within), winners: WINNERS.test(name),
    };
  }
  if (kind === 'unclear') return { kind: 'unclear', bullet };
  if (big) return null;
  // 접수 항목 안의 모르는 제목('사전 체험') 아래 날짜는 접수인지 알 수 없다
  return section?.kind === 'receipt' ? { kind: 'unclear', bullet } : section;
}

/**
 * 본문 줄 → { periods, openStart }. 서류제출·계약·입주·발표 등의 날짜는 줄 이름, 앞 항목 이름, 표 머리글로 거른다.
 * noticeDate: 공고일. 연도 없는 날짜의 연도를 정하는 데만 쓴다.
 * openStart: 끝을 '마감 시까지'처럼 적어 시작일만 아는 경우의 시작일(접수 줄이 그것뿐일 때).
 */
export function readPeriods(rawLines, { noticeDate = null } = {}) {
  let section = null;
  let unread = 0;
  let openStart = null;
  const found = [];
  const winnerDates = [];
  let heading = -1; // 지금 항목의 제목이 나온 줄
  let dated = null; // 바로 앞의 날짜 줄이 다른 일정이면 그 줄

  for (const [at, line] of joinBroken(rawLines.map(normalizeMarks)).entries()) {
    const mark = markOf(line);
    const { bullet } = mark;
    const prior = dated;
    dated = null;
    const text = line.replace(BULLET, '').replace(NUMBERING, '');
    const items = dateRanges(text, noticeDate);
    const name = labelText(items.length ? text.slice(0, items[0].index) : text.slice(0, MAX_LINE));
    const kind = name.length > MAX_LABEL ? 'prose' : labelKind(name);
    if (NOTE.test(line)) {
      // 덧붙인 글이 접수 기간을 따로 적거나 바뀌었다고 하면 위의 기간만 보여 줄 수 없다
      if (items.length && (kind === 'action' || (REVISED_NOTE.test(squash(text.slice(0, MAX_LINE))) && !/경우|시스템|장애/.test(text)))) unread += 1;
      continue;
    }
    if (items.length === 0) {
      const next = nextSection(section, line, mark, name);
      if (next !== section) heading = at;
      else dated = prior;
      section = next;
      continue;
    }

    const big = BIG.test(line);
    const before = section;
    if (big) {
      section = null;
      if (kind === 'action') {
        section = {
          kind: 'receipt', name, bullet, mark, plain: 1,
        };
      }
      else if (kind === 'other') {
        section = {
          kind: 'other', bullet, mark, schedule: isOtherHeading(name), dated: true, within: false,
        };
      }
      else if (kind === 'unclear') section = { kind: 'unclear', bullet };
    }
    if (kind === 'prose') continue;
    const inReceipt = !big && before?.kind === 'receipt';
    const inUnclear = !big && ['unclear', 'ended'].includes(before?.kind);
    const inOther = !big && before?.kind === 'other';
    const words = squash(text.slice(items[0].after, MAX_LINE));

    if (WINNERS.test(name) || (before?.winners && !big && ['blank', 'unit'].includes(kind))) winnerDates.push(...items.map((item) => item.start).filter(Boolean));
    if (kind === 'other' && isOtherHeading(name)) dated = { mark, dated: true, within: true };

    // 다른 일정의 날짜가 나오면 접수 항목은 끝난다
    const ended = {
      kind: 'ended', bullet, mark, schedule: true, dated: true, within: true,
    };
    let read = false;
    if (kind === 'other') {
      if (inReceipt) section = ended;
      // 한 줄에서 다른 일정 뒤에 접수 날짜가 이어지면 읽지 못한 줄이다
      const gaps = items.slice(1).map((item, i) => text.slice(items[i].after, item.index)).filter((gap) => !/\([^)]*$/.test(gap));
      if (gaps.map((gap) => labelText(gap.replace(/^\s*(?:\([^)]*\))?\s*[/,;·]?/, ''))).some((label) => ['action', 'part', 'unclear'].includes(labelKind(label)))) unread += 1;
    } else if (kind === 'unclear') unread += 1;
    else if (kind === 'unknown') {
      if (inReceipt || (REVISED.test(name) && RECEIPT_WORD.test(words))) unread += 1;
    } else if (kind === 'blank') {
      if (RECEIPT_WORD.test(words)) unread += 1;
      else if (OTHER_SCHEDULE.test(words)) {
        if (inReceipt) section = ended;
      } else if (inReceipt) {
        // 글 끝의 게시 날짜
        if (items.length === 1 && !items[0].range && noticeDate && items[0].start && items[0].start <= noticeDate) continue;
        // 이름 없는 날짜 둘은 시작과 끝일 수 있다
        if (before.plain > 0) unread += 1;
        else {
          before.plain += 1;
          read = true;
        }
      } else if (!big && before?.kind === 'unclear') unread += 1;
    } else if (kind === 'unit') {
      if (inUnclear) unread += 1;
      read = inReceipt;
    } else if (kind === 'part') {
      if (inReceipt || ((big || !before) && RANK.test(name))) read = true;
      else if (!inOther || before.bullet === bullet) unread += 1;
    } else if (!big && before?.kind === 'unclear') unread += 1;
    else {
      // 바로 앞의 날짜 줄이 다른 일정이고 그 아래 단계로 적혔으면 접수 기간인지 알 수 없다
      const nested = !big && !before?.schedule && prior && (prior.mark.bullet || prior.mark.level >= 0) && (bullet || mark.level >= 0)
        && relation(mark, prior.mark) === 'under';
      const owner = nested ? 'unread' : before?.schedule ? ownerOf(mark, name, before, heading === at - 1) : 'read';
      read = owner === 'read';
      if (owner === 'unread') unread += 1;
    }
    if (!read) continue;

    const periods = line.length > MAX_LINE ? null : readLine(text, items, name);
    if (!periods) {
      unread += 1;
      if (items.length === 1 && items[0].open) openStart = items[0].start;
      continue;
    }
    const parent = inReceipt ? before.name : '';
    for (const { name: own, ...period } of periods) {
      const full = `${parent}|${own}`;
      // 같은 이름에 다른 기간이면 어느 쪽이 맞는지 모른다
      if (found.some((other) => other.full === full && (other.start !== period.start || other.end !== period.end))) unread += 1;
      const label = RANK.test(parent) && !RANK.test(own) ? periodLabel(parent) : periodLabel(own);
      found.push({ full, label: label === '접수' ? periodLabel(parent) : label, ...period });
    }
  }
  const [announced] = winnerDates.sort();
  const periods = found.filter(({ full, start }) => !(announced && MOVE_IN.test(full) && start > announced));
  // '입주신청 기간'은 다른 접수 기간이 없을 때만 청약 접수로 본다(당첨 뒤의 입주 신청일 수 있다)
  if (periods.some(({ full, start, end }) => /입주신청/.test(full) && periods.some((other) => other.start !== start || other.end !== end))) unread += 1;
  // 이름이 그냥 '접수'인 기간이 둘이면 하나는 다른 일정(주택공개 방문 신청 등)일 수 있다
  if (new Set(periods.filter(({ label }) => label === '접수').map(({ start, end }) => `${start}~${end}`)).size > 1) unread += 1;
  if (unread > 0) return { periods: [], openStart: unread === 1 && found.length === 0 ? openStart : null };
  return { periods: mergePeriods(periods.map(({ full, ...period }) => period)), openStart: null };
}

export const parsePeriods = (lines, options) => readPeriods(lines, options).periods;

// 같은 기간은 이름을 합친다(인터넷·방문). 이름이 다른데 시각이 다르거나 한쪽에만 있으면 시각은 뺀다. 날짜순.
export function mergePeriods(periods) {
  const merged = [];
  for (const period of periods) {
    const same = merged.find((item) => item.start === period.start && item.end === period.end);
    if (!same) {
      merged.push({ ...period });
      continue;
    }
    const oneName = same.label === period.label || same.label === '접수' || period.label === '접수';
    for (const key of ['startTime', 'endTime']) {
      if (same[key] === period[key]) continue;
      if (oneName && !same[key]) same[key] = period[key];
      else if (!oneName || period[key]) delete same[key];
    }
    if (same.label === '접수') same.label = period.label;
    else if (period.label !== '접수' && !same.label.split('·').includes(period.label) && same.label !== period.label) {
      same.label = `${same.label}·${period.label}`;
    }
  }
  return merged.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
}
