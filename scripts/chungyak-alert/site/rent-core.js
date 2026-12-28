// 분양 예정 지도: 임대 공고의 순수 함수(화면 코드 없음).

import {
  safeHttpUrl, entriesOf, sourceOutlet, countOrNull, BLOCK_LIVE, BLOCK_PLANNED, BLOCK_PLAN_PASSED, textOrNull, cleanLinks,
  blockStatusNow, naturalBlock, blockTypeLabel, blockDateLabel, finite, positive, fmtManwon, discountLabel, areaLabel, isYmd,
  addDays, weekdayOf, DOW_LABEL, stringIds, WINNER_LABEL,
} from './core.js';

// --- 임대(#rent) ----------------------------------------------------------------
// projects.json 의 rentals(파이프라인 src/pipeline/rentals/)를 화면용으로 정리하고, 접수 상태·D-day·달력은 여는 날(KST) 기준으로 계산한다.
// 내 소득·자격에 맞는지는 판단하지 않는다(공개 사이트).

export const RENT_TITLE = '오래 살 수 있는 서울·하남 임대';
export const RENT_EMPTY = '임대 자료가 아직 없습니다';
export const RENT_AREAS = Object.freeze([['전체', '전체'], ['서울', '서울'], ['하남', '하남']]);
export const RENT_WHOS = Object.freeze([['전체', '모든 대상'], ['신혼부부', '신혼부부'], ['일반', '일반 무주택']]);
/** 장기 거주로 보는 전용면적(㎡) 하한(파이프라인 분류 기준과 같다) */
export const RENT_MIN_AREA = 49;
/** 단지 표에 먼저 보일 줄 수 */
export const RENT_ROWS = 12;

/** 달력에 있는 날짜인지('2027-02-30' 은 아니다) */
export const isRealYmd = (value) => isYmd(value) && value.slice(5, 7) >= '01' && value.slice(5, 7) <= '12' && addDays(value, 0) === value;
const realYmd = (value) => (isRealYmd(value) ? value : null);

/** a 에서 b 까지 며칠인지(b - a) */
export function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

const clockOrNull = (v) => (typeof v === 'string' && /^([01]\d|2[0-4]):[0-5]\d$/.test(v) ? v : null);

/** 접수 기간: 시작일과 마감일이 모두 있는 것만(마감을 모르면 하루짜리로 짐작하지 않는다). 시각은 알 때만 붙는다. 시작 순 */
function rentPeriods(n) {
  const clean = (p) => {
    const start = realYmd(p.start);
    const end = realYmd(p.end);
    if (!start || !end || start > end) return [];
    const startTime = clockOrNull(p.startTime);
    const endTime = clockOrNull(p.endTime);
    return [{ label: textOrNull(p.label), start, end, ...(startTime ? { startTime } : {}), ...(endTime ? { endTime } : {}) }];
  };
  const list = entriesOf(n.periods).flatMap(clean);
  // 기간 목록 없이 start·end 만 있는 공고
  if (!list.length) list.push(...clean({ start: n.start, end: n.end }));
  return list.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
}

/** 주변 전세 비교. 비율은 자료의 diffRate 가 아니라 화면에 보이는 두 금액으로 계산한다(부호를 헷갈리지 않게) */
function rentJeonse(j, deposit, rent) {
  if (!j || typeof j !== 'object' || !positive(j.median) || !positive(deposit) || positive(rent)) return null;
  return {
    median: j.median,
    rate: (j.median - deposit) / j.median,
    scope: textOrNull(j.scopeLabel) ?? textOrNull(j.scope),
    samples: countOrNull(j.samples),
    period: textOrNull(j.period),
    complexes: (Array.isArray(j.complexes) ? j.complexes : []).map(textOrNull).filter(Boolean).slice(0, 5),
    maxAge: positive(j.maxAge) ? j.maxAge : null,
    // 이번에 조회하지 못해 지난번 계산을 보여 주는 비교의 계산일
    keptFrom: j.carried === true ? realYmd(j.asOf) : null,
  };
}

/** 기관이 발표한 보증금 상한(주변 전세의 몇 % 이하). 출처 주소가 없으면 쓰지 않는다 */
function rentCap(cap) {
  const [source] = cleanLinks([cap?.source]);
  return source && positive(cap.share) && cap.share <= 1 && textOrNull(cap.by) ? { share: cap.share, by: textOrNull(cap.by), source } : null;
}

const moneyOrNull = (v) => (finite(v) && v >= 0 ? v : null);

// 주변 전세와의 비율은 기관이 보증금 상한을 발표한 공고(capped)만 싣는다. 확인된 것은 상한뿐이라 근거 없는 비율이 되지 않게
function rentComplex(c, capped) {
  const units = entriesOf(c.units).map((u) => {
    const deposit = moneyOrNull(u.deposit);
    const rent = moneyOrNull(u.rent);
    const jeonse = capped ? rentJeonse(u.jeonse, deposit, rent) : null;
    const reason = jeonse ? null : textOrNull(u.jeonse?.reason) ?? textOrNull(u.jeonseReason);
    return { area: positive(u.area) ? u.area : null, deposit, rent, jeonse, reason, contradicts: !jeonse && u.jeonseHeld?.check === 'contradict' };
  })
    // 마이홈(LH) 자료에는 면적이 없다. 면적도 금액도 없는 줄만 뺀다
    .filter((u) => u.area !== null || u.deposit !== null || u.rent !== null)
    .sort((a, b) => (a.area ?? Infinity) - (b.area ?? Infinity) || (a.deposit ?? 0) - (b.deposit ?? 0));
  return { name: textOrNull(c.name), district: textOrNull(c.district), dong: textOrNull(c.dong), households: countOrNull(c.households), units };
}

/** 공고 지역: 하남이 들어 있으면 '하남', 나머지는 '서울' */
export function rentArea(n) {
  return /하남/.test(`${n?.region ?? ''} ${n?.district ?? ''}`) ? '하남' : '서울';
}

/**
 * projects.json 의 rentals 를 화면용으로. 자료가 없거나 모양이 다르면 null, 틀린 공고·기간·단지는 그 항목만 뺀다.
 * { asOf, carried(지난 수집분이 있는 기관: 'SH'·'LH'), sources: { sh, myhome }, lhFailed, notices, hanam }. sources 값은 'ok' | 'skipped' | 'unknown',
 * lhFailed 는 LH 공고를 다 확인하지 못한 지역(지역별 기록이 없는 예전 자료면 실패했을 때 둘 다)
 */
export function cleanRentals(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const seen = new Set();
  const notices = entriesOf(raw.notices).flatMap((n) => {
    const id = textOrNull(n.id);
    const name = textOrNull(n.name) ?? textOrNull(n.title);
    if (!id || !name || seen.has(id)) return [];
    seen.add(id);
    const url = safeHttpUrl(n.url);
    return [{
      id, name, url,
      agency: textOrNull(n.agency),
      title: textOrNull(n.title),
      type: textOrNull(n.type),
      folded: n.tier === 'folded',
      sizeOk: typeof n.sizeOk === 'boolean' ? n.sizeOk : null,
      area: rentArea(n),
      audience: stringIds(n.audience),
      audienceText: textOrNull(n.audienceText),
      households: positive(n.households) ? n.households : null,
      householdsText: textOrNull(n.householdsText),
      noticeDate: realYmd(n.noticeDate),
      winnerDate: realYmd(n.winnerDate),
      periods: rentPeriods(n),
      // 이번 수집에서는 못 보고 지난 자료에서 이어 온 공고, 정정·변경 글이 올라온 공고
      carried: n.carried === true,
      lastSeen: n.carried === true ? realYmd(n.lastSeen) : null,
      // 접수일은 그대로인 추가 안내(발표일·서류·일부 단지 변경 등)
      updates: cleanLinks(n.updates).filter((s) => textOrNull(s.title) && s.url !== url),
      correction: textOrNull(n.correction?.title) ? { title: textOrNull(n.correction.title), date: realYmd(n.correction.date) } : null,
      summary: textOrNull(n.summary),
      facts: entriesOf(n.facts).filter((f) => textOrNull(f.label) && textOrNull(f.value)).map((f) => ({ label: f.label.trim(), value: f.value.trim() })),
      conditions: textOrNull(n.conditions),
      depositCap: rentCap(n.depositCap),
      complexes: entriesOf(n.complexes).map((c) => rentComplex(c, Boolean(rentCap(n.depositCap)))).filter((c) => c.name),
      sources: cleanLinks(n.sources).filter((s) => s.url !== url),
    }];
  });
  const source = (s) => (!s || typeof s !== 'object' ? 'unknown' : s.skipped ? 'skipped' : 'ok');
  const lh = raw.sources?.myhome;
  return {
    asOf: realYmd(raw.asOf),
    carried: [['SH', raw.sources?.sh], ['LH', lh]].filter(([, s]) => positive(s?.carried)).map(([name]) => name),
    sources: { sh: source(raw.sources?.sh), myhome: source(lh) },
    lhFailed: source(lh) === 'ok' ? [] : Array.isArray(lh?.failed) && lh.failed.length ? stringIds(lh.failed) : ['서울', '하남'],
    notices,
    hanam: entriesOf(raw.hanamBlocks).filter((b) => textOrNull(b.block)),
  };
}

/** 자료 기준일 줄: 'SH·LH 공고 12-29 기준'. 받지 못한 곳은 뒤에 밝힌다 */
export function rentStampText(rentals) {
  const names = [['SH', rentals?.sources?.sh], ['LH', rentals?.sources?.myhome]];
  const ok = names.filter(([, s]) => s === 'ok').map(([n]) => n);
  const bad = names.filter(([, s]) => s !== 'ok').map(([n]) => n);
  const head = ok.length && rentals?.asOf ? `${ok.join('·')} 공고 ${rentals.asOf.slice(5)} 기준` : null;
  const kept = bad.some((n) => (rentals?.carried ?? []).includes(n)) ? '(지난 수집분을 보여 줍니다)' : '';
  // LH 는 서울과 하남을 따로 확인한다. 한쪽만 실패했으면 그 지역만 밝힌다
  const part = rentals?.lhFailed?.length === 1 ? ` ${rentals.lhFailed[0]}` : '';
  const labels = bad.map((n) => (n === 'LH' ? `LH${part}` : n));
  return [head, bad.length ? `${labels.join('·')} 공고는 이번에 확인하지 못했습니다${kept}` : null].filter(Boolean).join(', ');
}

/** 오늘 접수 상태 { state: 'open' | 'soon' | 'unknown' | 'closed', period }. 기간 사이에 낀 날은 다음 기간을 기다리는 'soon' */
export function rentPhase(n, today) {
  const periods = n?.periods ?? [];
  if (!periods.length) return { state: 'unknown', period: null };
  const now = periods.filter((p) => p.start <= today && today <= p.end).sort((a, b) => b.end.localeCompare(a.end))[0];
  if (now) return { state: 'open', period: now };
  const next = periods.find((p) => p.start > today);
  return next ? { state: 'soon', period: next } : { state: 'closed', period: periods.at(-1) };
}

/** '17:00' → '17시', '17:30' → '17시 30분' */
export function rentClock(time) {
  const [hour, minute] = time.split(':').map(Number);
  return minute ? `${hour}시 ${minute}분` : `${hour}시`;
}

/**
 * 목록의 D-day: 접수 전 'D-6', 접수 중 '마감 D-2', 마지막 날 '오늘 17시 마감'(시각을 모르거나 방법마다 다르면 '오늘 마감, 시각은 공고문 확인'),
 * 일정을 모르면 '공고문 확인'. short 는 좁은 칸(요약판)용으로 시각 안내를 뺀다
 */
export function rentDday(n, today, { short = false } = {}) {
  const { state: s, period } = rentPhase(n, today);
  if (s === 'soon') return `D-${daysBetween(today, period.start)}`;
  if (s === 'open' && period.end === today) {
    const times = [...new Set(n.periods.filter((p) => p.end === today && p.start <= today).map((p) => p.endTime ?? null))];
    if (times.length === 1 && times[0]) return `오늘 ${rentClock(times[0])} 마감`;
    return short ? '오늘 마감' : '오늘 마감, 시각은 공고문 확인';
  }
  if (s === 'open') return `마감 D-${daysBetween(today, period.end)}`;
  return s === 'closed' ? '접수 끝남' : '공고문 확인';
}

/** 지역·대상 필터. 일반 무주택 공고에는 신혼부부도 신청하므로 신혼부부 필터에 함께 보이고, 대상을 모르는 공고는 빼지 않는다 */
export function rentMatches(n, { area = '전체', who = '전체' } = {}) {
  if (area !== '전체' && n.area !== area) return false;
  if (who === '전체' || !n.audience.length) return true;
  return n.audience.includes(who) || (who === '신혼부부' && n.audience.includes('일반'));
}

/** 접수가 끝나지 않은 공고를 묶는다 { open, soon, unknown, folded }. 접수 중은 마감 빠른 순, 곧 접수는 시작 빠른 순, 나머지는 최근 공고 순 */
export function rentGroups(notices, today, filter = {}) {
  const out = { open: [], soon: [], unknown: [], folded: [] };
  const rows = (Array.isArray(notices) ? notices : []).filter((n) => rentMatches(n, filter))
    .map((n) => ({ n, ...rentPhase(n, today) })).filter((r) => r.state !== 'closed');
  const rank = { open: 0, soon: 1, unknown: 2 };
  const date = (r) => (r.state === 'open' ? r.period.end : r.period?.start ?? '');
  rows.sort((a, b) => rank[a.state] - rank[b.state]
    || (a.state === 'unknown' ? String(b.n.noticeDate ?? '').localeCompare(String(a.n.noticeDate ?? '')) : date(a).localeCompare(date(b)))
    || a.n.name.localeCompare(b.n.name, 'ko'));
  for (const r of rows) out[r.n.folded ? 'folded' : r.state].push(r.n);
  return out;
}

/** 접어 둔 공고의 종류: '매입임대, 청년 전용' */
export function rentFoldKinds(list) {
  const kinds = (Array.isArray(list) ? list : []).map((n) => {
    if (/청년/.test(`${n.type ?? ''} ${n.name}`) || (n.audience.length === 1 && n.audience[0] === '청년')) return '청년 전용';
    if (/사회주택/.test(`${n.type ?? ''} ${n.name}`)) return '사회주택';
    if (n.sizeOk === false) return `${RENT_MIN_AREA}㎡ 미만`;
    return '매입임대';
  });
  return [...new Set(kinds)].join(', ');
}

/** 고른 공고: 주소의 id 가 지금 보이는 공고면 그것, id 가 없거나 필터에 가려졌으면 첫 공고, 자료에 없는 id 면 missing */
export function rentPick(groups, notices, id, today) {
  const main = [...groups.open, ...groups.soon, ...groups.unknown];
  if (!id) return { notice: main[0] ?? null, missing: false };
  const shown = [...main, ...groups.folded].find((n) => n.id === id);
  if (shown) return { notice: shown, missing: false };
  const known = (Array.isArray(notices) ? notices : []).some((n) => n.id === id && rentPhase(n, today).state !== 'closed');
  return known ? { notice: main[0] ?? null, missing: false } : { notice: null, missing: true };
}

export const md = (ymd) => `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`;
export const mdw = (ymd) => `${md(ymd)}(${DOW_LABEL[weekdayOf(ymd)]})`;

/** 기간 '1/4~1/6', 하루면 '1/18'. dow 면 요일까지 '1/4(월)~1/6(수)' */
export function rentRange(period, dow = false) {
  const f = dow ? mdw : md;
  return period.start === period.end ? f(period.start) : `${f(period.start)}~${f(period.end)}`;
}

/** 상세의 접수 기간: 시각을 알면 함께 '1/4(월) 10시~1/6(수) 17시', 하루면 '1/18(월) 10시~17시' */
export function rentPeriodText(p) {
  const from = p.startTime ? ` ${rentClock(p.startTime)}` : '';
  const to = p.endTime ? ` ${rentClock(p.endTime)}` : '';
  if (p.start !== p.end) return `${mdw(p.start)}${from}~${mdw(p.end)}${to}`;
  if (from && to) return `${mdw(p.start)}${from}~${to.trim()}`;
  return `${mdw(p.start)}${from ? `${from}부터` : to ? `${to}까지` : ''}`;
}

/** 지난 자료에서 이어 온 공고의 표시. SH 는 최신 글 목록에서 밀려난 것이고, LH 는 이번에 조회하지 못한 것이다 */
export function rentCarriedText(n) {
  return n.agency && n.agency !== 'SH' ? `${n.agency} 목록을 이번에 확인하지 못함` : '최근 SH 목록에서는 확인되지 않음';
}

/** 공고를 그대로 믿기 전에 볼 안내 [문장]: 정정·변경 글이 올라온 공고, 이번 SH 목록에 없는 공고 */
export function rentWarnings(n) {
  const out = [];
  if (n.correction) {
    const at = n.correction.date ? `(${md(n.correction.date)})` : '';
    out.push(n.periods.length ? `정정·변경 공고${at}의 접수일입니다. 원문을 확인하세요.` : `정정·변경 공고${at}가 올라왔습니다. 바뀐 접수일은 원문을 확인하세요.`);
  }
  if (n.carried) out.push(`${rentCarriedText(n)}${n.lastSeen ? `(마지막 확인 ${md(n.lastSeen)})` : ''}, 원문 확인`);
  return out;
}

const isRank = (p) => /순위/.test(p?.label ?? '');

/** 목록 줄의 접수일: 지금(또는 다음) 기간. 순위별이면 순위까지 '1순위 1/14~1/15'. 일정을 모르면 공고일 '공고 12/18' */
export function rentWhen(n, today) {
  const { period } = rentPhase(n, today);
  if (!period) return n.noticeDate ? `공고 ${md(n.noticeDate)}` : '접수일 모름';
  return `${isRank(period) ? `${period.label} ` : ''}${rentRange(period)}`;
}

/** 달력 막대 옆 글: 전체 기간 '1/4~1/6', 순위별로 나뉘면 '1/14~1/19 순위별' */
export function rentCalText(n) {
  const start = n.periods[0].start;
  const end = n.periods.map((p) => p.end).sort().at(-1);
  return `${rentRange({ start, end })}${n.periods.filter(isRank).length > 1 ? ' 순위별' : ''}`;
}

/** 물량 '823세대'. 원문이 호로 세면 '486호' */
export function rentHouseholds(n) {
  if (!n.households) return null;
  const num = n.households.toLocaleString('ko-KR');
  return `${num}${new RegExp(`(${n.households}|${num})\\s*호`).test(n.householdsText ?? '') ? '호' : '세대'}`;
}

/** 달력에 보일 달 'YYYY-MM' 목록: 끝나지 않은 접수 기간이 걸친 달(지난달은 뺀다). 첫 달이 먼저 보인다 */
export function rentMonths(notices, today) {
  const months = new Set();
  for (const p of (Array.isArray(notices) ? notices : []).flatMap((n) => n.periods)) {
    if (p.end < today) continue;
    // 터무니없이 긴 기간이 와도 1년까지만
    let ym = (p.start < today ? today : p.start).slice(0, 7);
    for (let i = 0; ym <= p.end.slice(0, 7) && i < 12; i += 1) {
      months.add(ym);
      ym = addDays(`${ym}-28`, 5).slice(0, 7);
    }
  }
  return [...months].sort();
}

/** 그 달의 날 [{ n, weekend, isToday }] */
export function rentDays(ym, today) {
  const n = Number(addDays(`${addDays(`${ym}-28`, 5).slice(0, 7)}-01`, -1).slice(8));
  return Array.from({ length: n }, (_, i) => {
    const date = `${ym}-${String(i + 1).padStart(2, '0')}`;
    return { n: i + 1, weekend: [0, 6].includes(weekdayOf(date)), isToday: date === today };
  });
}

/**
 * 한 공고의 그 달 막대 { from, to, segs: [{ from, to }], cutStart, cutEnd, label }. 그 달에 접수가 없으면 null.
 * 달을 넘는 기간은 그 달 안으로 자르고(cutStart·cutEnd), 겹치는 기간(인터넷·방문)은 한 막대로 합친다. 순위별 기간은 따로 둔다.
 * label 은 이름을 놓을 자리: 막대 뒤 'after', 뒤가 좁으면 앞 'before', 둘 다 좁으면 아랫줄 'below'
 */
export function rentBar(n, ym, room = 10) {
  const days = rentDays(ym, '').length;
  const first = `${ym}-01`;
  const last = `${ym}-${days}`;
  const segs = [];
  let cutStart = false;
  let cutEnd = false;
  for (const p of n.periods) {
    if (p.end < first || p.start > last) continue;
    if (p.start < first) cutStart = true;
    if (p.end > last) cutEnd = true;
    const from = p.start < first ? 1 : Number(p.start.slice(8));
    const to = p.end > last ? days : Number(p.end.slice(8));
    const prev = segs.at(-1);
    if (prev && from <= prev.to) prev.to = Math.max(prev.to, to);
    else segs.push({ from, to });
  }
  if (!segs.length) return null;
  const from = segs[0].from;
  const to = segs.at(-1).to;
  return { from, to, segs, cutStart, cutEnd, label: days - to >= room ? 'after' : from - 1 >= room ? 'before' : 'below' };
}

/** 상세의 일정·금액 칸 [{ label, value }]: 접수 기간, 공고에서 옮긴 항목, 당첨자 발표 */
export function rentFacts(n) {
  const many = n.periods.length > 1;
  const out = n.periods.length
    ? n.periods.map((p) => ({ label: many && p.label ? `${p.label} 접수` : '접수', value: rentPeriodText(p) }))
    : [{ label: '접수', value: '공고문 확인' }];
  out.push(...n.facts);
  if (n.winnerDate && !n.facts.some((f) => f.label.includes(WINNER_LABEL))) out.push({ label: WINNER_LABEL, value: n.winnerDate });
  return out;
}

/** 만원 → '4억 8,360만', 월세처럼 1만 원 아래가 있으면 '25.3만'. 0은 '없음' */
export function rentMoney(value) {
  if (value === 0) return '없음';
  if (value < 1000) return `${Number(value.toFixed(1)).toLocaleString('ko-KR')}만`;
  return fmtManwon(value).replace(/ 원$/, '');
}

/**
 * 단지 한 줄의 면적·보증금 글 [{ text, muted, diff }]: '59㎡ 4억 8,360만', 월세가 있으면 '36㎡ 보증금 5,000만, 월세 25만'.
 * 금액을 모르는 면적은 한 줄로 묶어 '44·73㎡ 공고문 확인'(표 전체에 금액이 없으면 면적만). diff 는 주변 전세 대비
 */
export function rentUnitLines(units, anyPrice = true) {
  const known = units.filter((u) => u.deposit !== null || u.rent !== null);
  const rows = known.map((u) => ({
    text: [u.area !== null ? areaLabel(u.area) : null, positive(u.rent)
      ? [u.deposit !== null ? `보증금 ${rentMoney(u.deposit)}` : null, `월세 ${rentMoney(u.rent)}`].filter(Boolean).join(', ')
      : u.deposit !== null ? `${u.area === null ? '보증금 ' : ''}${rentMoney(u.deposit)}` : '공고문 확인'].filter(Boolean).join(' '),
    muted: false,
    diff: u.jeonse ? `주변 전세보다 ${discountLabel(u.jeonse.rate)}`.replace('보다 비슷함', '와 비슷함') : null,
  }));
  // 면적 없는 줄은 금액이 같으면 한 번만
  const lines = rows.filter((l, i) => rows.findIndex((x) => x.text === l.text) === i);
  const areas = [...new Set(units.filter((u) => !known.includes(u)).map((u) => Number(u.area.toFixed(2))))];
  if (areas.length) lines.push({ text: `${areas.join('·')}㎡${anyPrice ? ' 공고문 확인' : ''}`, muted: anyPrice, diff: null });
  if (!lines.length) lines.push({ text: '공고문 확인', muted: true, diff: null });
  return lines;
}

/** 단지 이름 아래 글: '강서구 마곡동'. 확인한 면적이 모두 49㎡ 아래면 '· 49㎡보다 작음' */
export function rentPlace(c) {
  const small = c.units.length > 0 && c.units.every((u) => u.area !== null && u.area < RENT_MIN_AREA);
  return [[c.district, c.dong].filter(Boolean).join(' '), small ? `${RENT_MIN_AREA}㎡보다 작음` : null].filter(Boolean).join(' · ');
}

/**
 * 주변 전세와 비교 { lines: [{ head, text, basis }], official: { text, source } | null, unchecked: [{ names, text }], reason }.
 * official 은 기관의 발표('서울시 발표: 주변 전세의 80% 이하'). 비교를 싣지 못한 주택형이 있을 때만 보이고,
 * 그 주택형은 unchecked 에 왜 확인하지 못했는지와 함께 모은다(홈의 가격 줄과 같은 말).
 * '공고 보증금이 주변 전세 중간값 6억 1,000만보다 21% 낮음', 근거는 '강서구 마곡동, 거래 12건, 2026-06~2026-11, 비교 단지 A·B'(없는 값은 뺀다).
 * 비교하지 못한 주택형이 있으면 reason 에 사유(일부만 못 했으면 어느 주택형인지도), 없으면 null
 */
export function rentCompare(n) {
  const units = n.complexes.flatMap((c) => c.units.map((u) => ({ c, u })));
  const lines = units.filter(({ u }) => u.jeonse).map(({ c, u }) => {
    const j = u.jeonse;
    const diff = discountLabel(j.rate);
    return {
      head: `${c.name} ${areaLabel(u.area)} ${rentMoney(u.deposit)}`,
      text: diff === '비슷함' ? `공고 보증금이 주변 전세 중간값 ${rentMoney(j.median)}과 비슷함` : `공고 보증금이 주변 전세 중간값 ${rentMoney(j.median)}보다 ${diff}`,
      basis: [
        [j.scope, j.maxAge ? `준공 ${j.maxAge}년 이내` : null].filter(Boolean).join(' ') || null, j.samples !== null ? `거래 ${j.samples.toLocaleString('ko-KR')}건` : null, j.period,
        j.complexes.length ? `비교 단지 ${j.complexes.join('·')}` : null,
        j.keptFrom ? `${j.keptFrom}에 계산한 값(이번에는 실거래를 조회하지 못함)` : null,
      ].filter(Boolean).join(', '),
    };
  });
  const cap = n.depositCap;
  const official = cap && units.some(({ u }) => !u.jeonse) ? { text: capText(cap), source: cap.source } : null;
  const missed = units.filter(({ u }) => !official && !u.jeonse && u.reason);
  const reasons = [...new Set(missed.map(({ u }) => u.reason))];
  if (!reasons.length && !lines.length && /전세/.test(n.type ?? '') && units.length && units.every(({ u }) => u.deposit === null)) {
    reasons.push('단지별 보증금을 확인하지 못해 비교하지 않았습니다');
  }
  // 일부만 비교했으면 어느 주택형을 왜 못 했는지 함께 밝힌다
  const names = missed.map(({ c, u }) => `${c.name}${u.area !== null ? ` ${areaLabel(u.area)}` : ''}`);
  const which = lines.length && names.length ? `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` 외 ${names.length - 3}개` : ''}: ` : '';
  return { lines, official, unchecked: official ? uncheckedUnits(n.complexes) : [], reason: reasons.length ? `${which}${reasons.join(', ')}` : null };
}

/** 기관의 발표를 발표로 적는다: '서울시 발표: 주변 전세의 80% 이하' */
const capText = (cap) => `${cap.by} 발표: 주변 전세의 ${Math.round(cap.share * 100)}% 이하`;

/** 발표만 있고 이 사이트의 비교는 싣지 못한 주택형에 붙는 말. 계산이 발표와 어긋남, 실거래 조회 실패, 거래 부족을 가른다 */
export function uncheckedText(unit) {
  if (unit?.contradicts) return '이 사이트 계산으로는 확인하지 못했습니다';
  if (/조회/.test(unit?.reason ?? '')) return '실거래를 조회하지 못해 확인하지 못했습니다';
  return /찾지 못해/.test(unit?.reason ?? '') ? '비교할 지역을 찾지 못해 확인하지 못했습니다' : '비교할 거래가 부족해 확인하지 못했습니다';
}

// 확인하지 못한 주택형을 까닭별로 [{ names: '마곡엠밸리 16단지 51·59㎡, 오티에르 포레 59㎡', text }]. 보증금을 모르거나 월세가 있으면 견줄 수 없어 뺀다
function uncheckedUnits(complexes) {
  const groups = new Map();
  for (const c of complexes) {
    const byText = new Map();
    for (const u of c.units) {
      if (u.jeonse || !positive(u.deposit) || positive(u.rent)) continue;
      const text = uncheckedText(u);
      byText.set(text, [...(byText.get(text) ?? []), u.area]);
    }
    for (const [text, areas] of byText) {
      const sizes = [...new Set(areas.filter((a) => a !== null).map((a) => Number(a.toFixed(2))))];
      groups.set(text, [...(groups.get(text) ?? []), `${c.name}${sizes.length ? ` ${sizes.join('·')}㎡` : ''}`]);
    }
  }
  return [...groups].map(([text, names]) => ({ names: `${names.slice(0, 6).join(', ')}${names.length > 6 ? ` 외 ${names.length - 6}곳` : ''}`, text }));
}

/** 임대 비율 옆의 한 문장: 확인된 것은 기관이 발표한 상한까지이고 비율은 계산한 값이라는 것 */
export function capNote(cap) {
  return cap ? `${cap.by}가 확인한 것은 주변 전세보다 ${Math.round((1 - cap.share) * 100)}% 이상 낮다는 것까지이고, 정확한 비율은 이 사이트가 계산한 값입니다.` : null;
}

/** 비교 아래 붙는 단서. 준공연도 제한은 자료에 있을 때만 적는다(예전 자료) */
export function rentCaveat(n) {
  const age = n.complexes.flatMap((c) => c.units).find((u) => u.jeonse?.maxAge)?.jeonse.maxAge;
  const [pool, unmatched] = age ? [` 중 준공 ${age}년 이내 단지만 골라`, '층과 정확한 준공연도는'] : ['으로', '층·준공연도는'];
  return `전월세 신고 자료의 전세 계약${pool} 계산했습니다. ${unmatched} 맞추지 않았고 공공임대 전세 계약이 섞일 수 있습니다.`;
}

/** 하남 블록 줄 [{ block, type, households, progress, plan(예정이면 강조) }]: 예정 먼저, 나머지는 날짜가 늦은 순, 세대 많은 순 */
export function rentHanamRows(blocks, today) {
  const towns = new Set(blocks.map((b) => textOrNull(b.town)).filter(Boolean));
  return blocks.map((b) => {
    const { status, date } = blockStatusNow({ ...b, rental: true }, today);
    const expected = (textOrNull(b.plan?.expected) ?? '').replace(/^(\d{4})-(?:(\d{1,2})$)?/, (_, y, m) => (m ? `${y}년 ${Number(m)}월` : `${y}년 `));
    const plan = status === BLOCK_PLANNED || status === BLOCK_PLAN_PASSED;
    // 날짜가 출처 날짜와 같으면 승인일이 아니라 보도일이다
    const reported = Boolean(date) && entriesOf(b.sources).some((s) => s.date === date);
    let progress = date && status !== '미정' ? (reported ? `${status}(${date.slice(0, 7)} 보도)` : `${status} ${date.slice(0, 7)}`) : status;
    if (status === BLOCK_LIVE) progress = blockDateLabel({ status, date }) ? `접수 중, ${blockDateLabel({ status, date })}` : status;
    if (plan) progress = [expected, status].filter(Boolean).join(' ').replace(/ 다음 예정/, ' 예정');
    return {
      block: towns.size > 1 && textOrNull(b.town) ? `${b.town.trim()} ${b.block.trim()}` : b.block.trim(),
      type: blockTypeLabel(b), households: countOrNull(b.households), progress, plan, date: date ?? '',
      rank: status === BLOCK_LIVE ? 0 : status === BLOCK_PLANNED ? 1 : status === BLOCK_PLAN_PASSED ? 2 : 3,
    };
  }).sort((a, b) => a.rank - b.rank || (a.plan ? 0 : b.date.localeCompare(a.date)) || (a.plan ? 0 : (b.households ?? 0) - (a.households ?? 0)) || naturalBlock(a.block, b.block));
}

/** 하남 구역의 첫 문장. LH 공고를 확인하지 못했으면 '없다'고 하지 않는다. shown 은 지금 필터로 보이는 하남 공고 수, total 은 전체 */
export function rentHanamText({ total, shown, checked, towns = [] }) {
  let head;
  if (total > 0) {
    head = shown > 0 ? `하남 공고 ${shown}건은 위 목록에 있습니다.` : `고른 대상에 맞는 하남 공고가 없습니다(전체 ${total}건).`;
    if (!checked) head += ' LH 공고를 이번에 확인하지 못해 빠진 공고가 있을 수 있습니다.';
  } else head = checked ? 'LH 공고 기준으로 지금 접수하는 하남 공고는 찾지 못했습니다.' : 'LH 공고를 이번에 확인하지 못해 지금 접수하는 하남 공고가 있는지 알 수 없습니다.';
  return towns.length ? `${head} ${towns.join('·')}에 임대로 계획된 블록입니다.` : head;
}

/** 공고 출처 이름: '이투데이 12-21'. 임대 자료의 출처 제목은 매체 이름이다. 긴 기사 제목이 오면 낸 곳만 */
export function rentSourceLabel(s) {
  const title = textOrNull(s.outlet) ?? textOrNull(s.title);
  return [title && title.length <= 20 ? title : sourceOutlet(s), isYmd(s.date) ? s.date.slice(5) : null].filter(Boolean).join(' ');
}

/** 추가 안내 글의 이름: 공고 이름을 뺀 제목과 날짜. '당첨자 발표일 변경 안내 12-28' */
export function rentUpdateLabel(s) {
  const title = s.title.replace(/^.*모집\s*공고(?:문)?\s*(?:\([^)]*\))?\s*(?:(?:중|관련)\s+)?(?=\S)/, '');
  return [title, isYmd(s.date) ? s.date.slice(5) : null].filter(Boolean).join(' ');
}

