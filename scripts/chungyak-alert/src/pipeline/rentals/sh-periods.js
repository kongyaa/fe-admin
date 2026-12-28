import { addDays, normalizeDate } from '../../util.js';
import { CELL, squash } from './sh-text.js';

// SH 글의 줄에서 접수 기간을 읽는다. 이 날짜를 보고 신청하므로, 확실하게 읽지 못하면 기간을 내지 않는다(화면은 '공고문 확인').
// 접수 줄 하나라도 읽지 못하면 나머지 기간도 버린다. 일부만 보여 주면 마감이 앞당겨 보이거나 순위가 빠지기 때문이다.

export const MAX_PERIOD_DAYS = 60;
const MAX_LABEL = 50;

// 물결표·줄표·전각 기호를 한 글자로 맞춘다(글자 수는 그대로)
const normalizeMarks = (line) => String(line ?? '').replace(/[∼～〜∽˜]/g, '~').replace(/[‐‑‒–—―−－ㅡ]/g, '-')
  .replace(/：/g, ':').replace(/．/g, '.').replace(/[|┃∣｜]/g, CELL);

const FULL = /['‘’`]?(20\d{2}|[23]\d)\s*[.년/-]\s*(\d{1,2})\s*[.월/-]\s*(\d{1,2})(?![\d:]|\s*시)\s*[.일]?/y;
const MONTH_DAY = /(\d{1,2})\s*([.월/])\s*(\d{1,2})(?![\d:]|\s*[시분]|\.\d{2}(?![\d.:시]))\s*([.일]?)/y;
const DAY = /(\d{1,2})(?:\s*일(?!\s*간|\s*이내)|\s*\.(?!\s*\d)|\s*\.(?=\s*\d{1,2}\s*[:시])|(?=\s*\(\s*[월화수목금토일]))/y;
const WEEKDAY = /\s*[([]\s*([월화수목금토일])(?:요일)?\s*[)\]]|\s*([월화수목금토일])요일|\s*\([^()~\d]{1,12}\)/y;
const CLOCK = /\s*,?\s*(오전|오후|낮)?\s*(\d{1,2})(?:\s*:\s*(\d{2})(?!\d)|\s*시(?!\s*간)(?:\s*(\d{1,2})\s*분)?)/y;
const DOTTED_CLOCK = /\s*,?\s*(오전|오후|낮)?\s*(\d{1,2})\.(\d{2})(?!\d|\.|\s*\(|\s*[월일])/y;
const TO = /\s*,?\s*(?:부터\s*,?\s*~?|~)\s*/y;
const DASH_TO = /\s*-\s*/y;
const OPEN_END = /^(?:$|선착순|모집|접수|마감|완료|소진|상시|별도|추후|계약|잔여|공가|입주)/;
// 끝 날짜 뒤에 쉼표 등으로 날짜가 이어지면(날짜를 나열한 줄) 한 기간으로 읽을 수 없다
const DATE_LIST = /^\s*(?:,|·|\/|&|및|와|과)\s*(?:20\d{2}\s*[.년/-]|\d{1,2}\s*(?:[.월일/]|\(\s*[월화수목금토일]|$|,))/;
const AFTER_SINGLE = /^\s*(?:이후|부터|까지|예정|이전|이내|전|중|경|내외)/;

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
  const written = found?.[1] ?? found?.[2];
  return { after: found ? at + found[0].length : at, wrong: Boolean(written && date && weekdayOf(date) !== written) };
}

// 매일 같은 시각 '10:00 ~ 17:00', '(10:00~17:00)'. 점심시간 표시는 아니다
function dailyAt(text, at) {
  const open = /\s*,?\s*(?:매일|각\s*일)?\s*\(?\s*/y;
  const from = timeAt(text, at + match(open, text, at)[0].length);
  const to = from && (match(TO, text, from.after) ?? match(DASH_TO, text, from.after));
  const end = to && timeAt(text, from.after + to[0].length);
  if (!end || /^\s*(?:점심|제외|휴게)/.test(text.slice(end.after))) return null;
  return { start: from, end, after: end.after + (/^\s*\)/.exec(text.slice(end.after))?.[0].length ?? 0) };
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

// 다음 날짜나 다음 칸 전까지의 글
const upToNext = (rest) => rest.slice(0, new RegExp(`${CELL}|${FULL.source}`).exec(rest)?.index ?? rest.length);

// 시각이 또 나오면('10:00~12:00, 13:00~17:00', '(방문은 16:00까지)') 어느 쪽이 마감 시각인지 모른다. 점심시간 표시는 괜찮다
function moreClocks(rest) {
  const near = upToNext(rest).replace(/\([^)]*(?:점심|휴게|제외)[^)]*\)?/g, '').replace(/\([^)]*시간[^)]*\)/g, '');
  return /\d\s*(?::\s*\d{2}|시(?!\s*간))/.test(near);
}

// 시작 날짜 뒤를 읽어 { ok, range, end, startTime, endTime, after, open }. ok가 false면 접수 기간으로 쓰지 않는다
function readFrom(text, at, start) {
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
    return { ok: false, range: true, after, open: Boolean(start) && !week.wrong && OPEN_END.test(text.slice(after)) };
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
    after += /^\s*까지/.exec(text.slice(after))?.[0].length ?? 0;
    const rest = text.slice(after);
    const ok = Boolean(start && end.date) && !week.wrong && !endWeek.wrong && end.date >= start && end.date <= addDays(start, MAX_PERIOD_DAYS)
      && !/^\s*~/.test(rest) && !DATE_LIST.test(rest);
    const clear = !moreClocks(rest);
    return {
      ok, range: true, end: end.date, startTime: clear ? from?.value : null, endTime: clear ? endTime?.value : null, after,
    };
  }
  // 하루짜리
  const daily = end ? null : startTime ? null : dailyAt(text, after);
  const endTime = end?.time ?? daily?.end;
  if (end) after = end.after;
  if (daily) after = daily.after;
  if (endTime) after += /^\s*까지/.exec(text.slice(after))?.[0].length ?? 0;
  const rest = text.slice(after);
  const near = upToNext(rest).replace(/\([^)]*\)?/g, '').replace(/\d{1,2}\s*[:시.]\s*\d{0,2}\s*[~-]\s*\d{1,2}\s*[:시.]\s*(?:\d{2})?/g, '');
  const ok = Boolean(start) && !week.wrong && !AFTER_SINGLE.test(rest) && !/~|부터|까지/.test(near) && !DATE_LIST.test(rest);
  const clear = !moreClocks(rest);
  return {
    ok, range: false, end: start, after,
    startTime: clear ? (startTime ?? daily?.start)?.value : null,
    endTime: clear ? endTime?.value : null,
  };
}

/**
 * 한 줄의 날짜들 [{ index, after, start, end, startTime, endTime, range, ok, open }]. 하루짜리는 range false.
 * start는 연도까지 적힌 날짜만(모르면 null). ok가 false면 기간으로 믿을 수 없다: 끝이 없음, 없는 날짜, 거꾸로, 60일 초과, 요일 불일치, 날짜 나열.
 */
export function dateRanges(line) {
  const text = normalizeMarks(line);
  const items = [];
  for (let at = 0; at < text.length; at += 1) {
    if (!/\d/.test(text[at]) || /[\d:]/.test(text[at - 1] ?? '') || /\d\.$/.test(text.slice(0, at))) continue;
    const full = match(FULL, text, at);
    const short = full ? null : match(MONTH_DAY, text, at);
    if (!full && !(short && iso(2028, short[1], short[3]))) continue;
    const start = full ? iso(full[1].length === 2 ? `20${full[1]}` : full[1], full[2], full[3]) : null;
    const read = readFrom(text, at + (full ?? short)[0].length, start);
    // 연도 없는 '1.2'는 기간이거나 요일·'월 일'이 있을 때만 날짜로 본다
    if (short && !read.range && !(short[2] === '월' && short[4] === '일') && !/^\s*\(\s*[월화수목금토일]/.test(text.slice(at + short[0].length))) continue;
    // '~' 뒤의 날짜가 여기까지 왔으면 시작일이 없는 기간의 끝이다
    const tail = /(?:~|부터)\s*$/.test(text.slice(0, at));
    items.push({
      index: at, ...read, start: tail ? null : start, ok: read.ok && !tail,
    });
    at = Math.max(at, read.after - 1);
  }
  return items;
}

const RECEIPT_SECTION = /접수|청약신청|청약일정|청약기간|신청기간|신청일|모집기간/;
const RECEIPT_LABEL = /접수|청약|신청|순위|모집기간/;
// 접수가 아닌 일정(서류제출·계약·입주·발표 등)과 자격·기준일 문장
const OTHER_SCHEDULE = new RegExp([
  '서류', '계약', '입주(?!자|대기자|신청)', '발표', '결과', '심사', '문의', '납부', '열람', '게시', '선정', '공고일', '기준', '자격', '대상', '수정', '변경', '확인', '유효',
  '공개(?!모집)', '취소', '철회', '대출', '추첨', '산정', '예약', '관람', '견본', '설명회', '교육', '상담', '이의', '소명', '배정', '동호', '발급', '조회', '환불', '반환', '점검', '휴무',
].join('|'));
// 접수 일정이 바뀌었다는 표시. 어느 날짜가 맞는지 줄만 보고 정하지 않는다
const REVISED = /→|⇒|➔|변경|정정|당초|기존|연기|연장/;
const REVISED_RECEIPT = /(?:접수|청약|신청|모집)(?:기간|일정|일시|일자|일)?[은는이가의]?[([]?(?:변경|정정|당초|기존|연기|연장)|(?:변경|정정|당초|기존|연기|연장)(?:된|후|전)?[)\]:]?(?:접수|청약|신청|모집)(?:기간|일정|일)/;
const REVISED_TAIL = /연기|연장|취소|정정|→|⇒|변경(?!될|\s*가능|\s*시|이|할)/;
// '접수 시작 2027. 1. 4.'처럼 기간의 한쪽만 적은 이름
const ONE_EDGE = /시작|개시|마감|종료/;
const NOTE = /^[※*→☞]/;
const DASH = /^-/;
const BIG = /^[■□▣◆▶▷●]/;
const ANY_BULLET = /^[■□▣◆◇▶▷●◎○◦ㅇ•·※*→☞]|^-\s/;
export const BULLET = /^[■□▣◆◇▶▷●◎○◦ㅇ•·\-–※*→☞\s]+/;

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

// 기간이 줄 바꿈으로 끊긴 것을 잇는다: '… 10:00 ~' 다음 줄, '~ 1. 6.'로 시작하는 줄
function joinBroken(lines) {
  const out = [];
  for (const line of lines) {
    const before = out.at(-1);
    const broken = before !== undefined && /\d/.test(before) && !line.includes(CELL);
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

const outsideParens = (text) => text.replace(/\([^)]*\)?/g, ' ');

/**
 * 본문 줄 → { periods, openStart }. 서류제출·계약·입주·발표 등의 날짜는 줄 이름, 앞 항목 이름, 표 머리글로 거른다.
 * 한 줄에서 접수 이름 하나에 기간 하나만 읽고, 새 접수 이름이 나오면 다시 하나 읽는다.
 * openStart: 끝을 '마감 시까지'처럼 적어 시작일만 아는 경우의 시작일(접수 줄이 그것뿐일 때).
 */
export function readPeriods(rawLines) {
  let section = null;
  let unread = 0;
  let openStart = null;
  const found = [];
  const accept = (item, label, text) => {
    if (item.ok && (item.range || !ONE_EDGE.test(text))) {
      const { start, end, startTime, endTime } = item;
      const timed = start !== end || !startTime || !endTime || startTime < endTime;
      found.push({
        label, start, end, ...(timed && startTime ? { startTime } : {}), ...(timed && endTime ? { endTime } : {}),
      });
    } else {
      unread += 1;
      if (item.open) openStart = item.start;
    }
  };

  for (const line of joinBroken(rawLines.map(normalizeMarks))) {
    if (NOTE.test(line)) continue;
    const items = dateRanges(line);
    const head = (items.length ? line.slice(0, items[0].index) : line).replace(BULLET, '');
    const name = squash(head).replaceAll(CELL, '');
    const other = OTHER_SCHEDULE.test(name);
    const receiptSection = !other && RECEIPT_SECTION.test(name);
    if (items.length === 0) {
      const heading = name.length <= MAX_LABEL && (DASH.test(line) ? other && /:$/.test(name) : receiptSection || other);
      if (heading) section = { receipt: receiptSection, label: head };
      // 새 큰 항목이 시작되면 앞 접수 항목은 끝난다
      else if (BIG.test(line)) section = null;
      continue;
    }
    const inSection = section?.receipt ? section : null;
    if (BIG.test(line)) section = { receipt: receiptSection, label: head };
    if (name.length > MAX_LABEL) continue;

    const trail = squash(outsideParens(line.slice(items.at(-1).after)));
    let current = null;
    let accepted = null;
    if (other || (name === '' && OTHER_SCHEDULE.test(trail))) {
      // 다른 일정의 날짜가 나오면 접수 항목은 끝난 것이다
      if (REVISED_RECEIPT.test(name)) unread += 1;
      section = null;
    } else if (REVISED_RECEIPT.test(name) || (REVISED.test(name) && (inSection || RECEIPT_LABEL.test(name)))) {
      unread += 1;
      continue;
    } else if (RECEIPT_LABEL.test(name)) current = periodLabel(name);
    else if (name === '' && RECEIPT_LABEL.test(trail)) current = periodLabel(trail);
    else if (inSection && (name === '' || periodLabel(name) !== '접수' || /^\[|기간|일시|일정/.test(name))) current = periodLabel(name || inSection.label);
    // 접수 항목 안의 모르는 이름의 기간(지역별 접수 등)은 접수인지 알 수 없다
    else if (inSection && items[0].range) unread += 1;

    items.forEach((item, i) => {
      if (i === 0) {
        if (current) {
          accept(item, current, name);
          accepted = item;
        }
        return;
      }
      const between = line.slice(items[i - 1].after, item.index);
      const plain = squash(outsideParens(between));
      const words = current && !plain.replace(/[/,·]/g, '') ? squash(between) : plain;
      if (OTHER_SCHEDULE.test(words) && !REVISED_RECEIPT.test(words)) {
        // 접수 날짜 바로 뒤에 '변경'이 오면 앞뒤 어느 쪽이 맞는지 모른다
        if (current && /^[([]?변경/.test(words)) unread += 1;
        current = null;
      } else if (REVISED.test(words)) {
        if (current || RECEIPT_LABEL.test(words)) unread += 1;
        current = null;
      } else if (RECEIPT_LABEL.test(words) || (current && periodLabel(words) !== '접수')) {
        current = periodLabel(words);
        accept(item, current, words);
        accepted = item;
      } else if (current && accepted && !accepted.range && !accepted.endTime) {
        // 이름 없이 날짜 둘이 이어지면 시작과 끝일 수 있다(표의 시작일·마감일 칸, 깨진 물결표)
        unread += 1;
      }
    });
    if (accepted && REVISED_TAIL.test(line.slice(items.at(-1).after))) unread += 1;
  }
  if (unread > 0) return { periods: [], openStart: unread === 1 && found.length === 0 ? openStart : null };
  return { periods: mergePeriods(found), openStart: null };
}

export const parsePeriods = (lines) => readPeriods(lines).periods;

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
