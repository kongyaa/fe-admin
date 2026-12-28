import { resolveAddress } from '../../sgg-codes.js';
import {
  AppError, fetchWithRetry, normalizeDate, normalizeRegion, parseNumber, safeHttpUrl,
} from '../../util.js';
import {
  EXCLUDED, FOLDED, MAIN, audienceOf, classifyRental, lhDisplayName,
} from './classify.js';
import {
  carriedPeriods, isOpen, isoDate, overall, textOrNull,
} from './sh-rss.js';

// 국토교통부 마이홈포털 공공임대 모집공고(data.go.kr 15108420). LH 등의 서울·하남 공고. SH·GH 공고는 이 자료에 없다.
// 한 행 = 공고 × 주택 × 지역이라 pblancId로 묶는다. 전용면적은 자료에 없다.

export const MYHOME_URL = 'https://apis.data.go.kr/1613000/HWSPR02/rsdtRcritNtcList';
export const NUM_OF_ROWS = 100;
export const MAX_PAGES = 10;
export const BUDGET_MS = 60 * 1000;
const TIMEOUT_MS = 15000;
export const NOT_APPROVED = 'myhome_not_approved';

const HANAM = '하남시';
// 하남 시군구 코드는 법정동코드 41450을 시도 41 + 시군구 450으로 나눈 값으로 본다. 비면 경기 전체를 받아 이름으로 거른다.
export const QUERIES = {
  seoul: { brtcCode: '11' },
  hanam: { brtcCode: '41', signguCode: '450' },
  gyeonggi: { brtcCode: '41' },
};

const str = (value) => String(value ?? '').trim();

// 활용신청 전(403·401, 게이트웨이 코드 20·30)은 한 종류로 남긴다
function gatewayKind(body) {
  const code = /<returnReasonCode>\s*(\w{1,10})\s*<\/returnReasonCode>/.exec(body)?.[1];
  if (!code) return 'myhome_parse';
  return ['20', '30'].includes(code) ? NOT_APPROVED : `myhome_gateway_${code}`;
}

export function parseMyhome(body) {
  let doc;
  try {
    doc = JSON.parse(body);
  } catch {
    throw new AppError(gatewayKind(String(body)));
  }
  const response = doc?.response ?? doc;
  const code = str(response?.header?.resultCode);
  if (!code) throw new AppError('myhome_parse');
  if (/^0*3$/.test(code)) return { rows: [], total: 0 };
  if (!/^0+$/.test(code)) throw new AppError(`myhome_result_${code.replace(/\W/g, '').slice(0, 10)}`);
  const raw = response.body?.item ?? response.body?.items?.item ?? [];
  const rows = (Array.isArray(raw) ? raw : [raw]).filter((row) => row && typeof row === 'object');
  const usable = rows.filter((row) => str(row.pblancId) && str(row.pblancNm));
  if (rows.length > 0 && usable.length === 0) throw new AppError('myhome_parse');
  return { rows: usable, received: rows.length, total: parseNumber(response.body?.totalCount) };
}

// 한 지역의 행. 도중에 실패하거나 쪽 수 상한에 걸려도 그때까지 읽은 쪽은 쓴다. 반환 { rows, error }
async function fetchRows({ deadline, now, ...request }) {
  const rows = [];
  try {
    let received = 0;
    for (let pageNo = 1; pageNo <= MAX_PAGES; pageNo += 1) {
      const left = deadline - now();
      if (left <= 0) throw new AppError('myhome_budget');
      const page = await fetchPage({ ...request, pageNo, timeoutMs: Math.floor(Math.max(1000, Math.min(TIMEOUT_MS, left))) });
      rows.push(...page.rows);
      received += page.received ?? 0;
      if (!page.received || (page.total === null ? page.received < NUM_OF_ROWS : received >= page.total)) return { rows, error: null };
    }
    throw new AppError('myhome_page_limit');
  } catch (error) {
    return { rows, error: error instanceof AppError ? error.kind : 'myhome_failed' };
  }
}

async function fetchPage({
  fetch, key, sleep, query, pageNo, timeoutMs,
}) {
  const params = new URLSearchParams({
    serviceKey: key, ...query, pageNo: String(pageNo), numOfRows: String(NUM_OF_ROWS),
  });
  let body;
  try {
    const response = await fetchWithRetry(fetch, `${MYHOME_URL}?${params}`, {}, {
      kind: 'myhome', retries: 1, timeoutMs, sleep,
    });
    body = await response.text();
  } catch (error) {
    if (['myhome_http_401', 'myhome_http_403'].includes(error?.kind)) throw new AppError(NOT_APPROVED);
    if (error instanceof AppError) throw error;
    throw new AppError(error?.name === 'TimeoutError' ? 'myhome_timeout' : 'myhome_network');
  }
  return parseMyhome(body);
}

// 조회 조건과 상관없이 응답의 지역 이름으로 다시 거른다. 시군구가 빈 경기 행(도 전체 공고)은 하남이 적힌 것만 남긴다.
export function regionOf(row) {
  const sido = normalizeRegion(row.brtcNm);
  if (sido === '서울') return '서울';
  if (sido !== '경기') return null;
  const place = str(row.signguNm) || `${str(row.fullAdres)} ${str(row.hsmpNm)} ${str(row.pblancNm)}`;
  return place.includes('하남') ? '하남' : null;
}

// 월세: 원 → 만원(소수 첫째 자리). 0이나 빈 값은 모르는 값이다.
export function toManwon(value) {
  const won = parseNumber(value);
  return won > 0 ? Math.round(won / 1000) / 10 : null;
}

// 보증금: 원 → 만원 단위로 반올림
export function toWholeManwon(value) {
  const won = parseNumber(value);
  return won > 0 ? Math.round(won / 10000) || null : null;
}

const positive = (value) => {
  const number = parseNumber(value);
  return number > 0 ? number : null;
};

function complexesOf(rows) {
  const complexes = new Map();
  for (const row of rows) {
    const district = str(row.signguNm) || null;
    const name = str(row.hsmpNm) || district || `${normalizeRegion(row.brtcNm)} 전체`;
    const key = `${name}|${district}`;
    if (!complexes.has(key)) {
      complexes.set(key, {
        name, district, dong: resolveAddress(row.fullAdres).umd, households: positive(row.totHshldCo), units: [], station: null,
      });
    }
    const unit = {
      area: null, deposit: toWholeManwon(row.rentGtn), rent: toManwon(row.mtRntchrg), jeonse: null, jeonseReason: null,
    };
    const { units } = complexes.get(key);
    const known = unit.deposit !== null || unit.rent !== null;
    if (known && !units.some((other) => other.deposit === unit.deposit && other.rent === unit.rent)) units.push(unit);
  }
  return [...complexes.values()];
}

const noticeId = (pblancId) => `myhome-${str(pblancId).replace(/[^\w-]/g, '')}`;

// 같은 공고의 행들 → 공고 하나. 뺄 유형뿐이면 null. 먼저 보여 줄 유형(국민임대 등)이 있으면 그 행만 쓴다.
export function myhomeNotice(rows) {
  const classed = rows.map((row) => ({ row, ...classifyRental({ title: str(row.pblancNm), typeName: str(row.suplyTyNm) || '기타' }) }))
    .filter((item) => item.tier !== EXCLUDED);
  if (classed.length === 0) return null;
  const mains = classed.filter((item) => item.tier === MAIN);
  const used = mains.length ? mains : classed;
  const types = [...new Set(used.map((item) => item.type))];
  const kept = used.map((item) => item.row);
  const first = kept[0];
  const title = str(first.pblancNm).replace(/\s+/g, ' ');
  const region = regionOf(first);
  const districts = [...new Set(kept.map((row) => str(row.signguNm)).filter(Boolean))];
  const periods = [...new Map(kept.flatMap((row) => {
    const start = normalizeDate(row.beginDe);
    const end = normalizeDate(row.endDe);
    return start && end && start <= end ? [[`${start}|${end}`, { label: '접수', start, end }]] : [];
  })).values()].sort((a, b) => a.start.localeCompare(b.start));
  const households = kept.reduce((sum, row) => sum + (positive(row.sumSuplyCo) ?? 0), 0);
  const noticeDate = normalizeDate(first.rcritPblancDe);
  const page = safeHttpUrl(first.pcUrl);
  const url = safeHttpUrl(first.url) ?? page;
  return {
    id: noticeId(first.pblancId),
    agency: str(first.suplyInsttNm) || 'LH',
    name: lhDisplayName({
      complexNames: kept.map((row) => str(row.hsmpNm)), districts, region, type: types.join('·'),
    }),
    title,
    type: types.join('·'),
    tier: used[0].tier,
    sizeOk: null,
    region,
    district: districts.length === 1 ? districts[0] : region === '하남' ? HANAM : null,
    audience: [...new Set(types.flatMap((type) => audienceOf({ title, type })))],
    audienceText: null,
    households: households || null,
    householdsText: households ? `${households.toLocaleString('ko-KR')}세대` : null,
    noticeDate,
    periods,
    ...overall(periods),
    winnerDate: normalizeDate(first.przwnerPresnatnDe),
    summary: null,
    facts: [],
    conditions: null,
    complexes: complexesOf(kept),
    url,
    sources: page && page !== url ? [{ title: '마이홈 공고', url: page, date: noticeDate }] : [],
  };
}

/**
 * 행들 → 공고 목록. 정정공고가 가리키는 앞 공고(beforePblancId)를 빼고, 서울·하남만 남겨 pblancId로 묶는다.
 * 반환 { notices, excluded, seen(이번 응답에 나온 공고와 정정으로 대신한 공고의 id) }
 */
export function groupMyhome(rows) {
  const replaced = new Set(rows.filter((row) => str(row.beforePblancId) !== str(row.pblancId)).map((row) => str(row.beforePblancId)).filter(Boolean));
  const groups = new Map();
  for (const row of rows) {
    const id = str(row.pblancId);
    if (replaced.has(id) || !regionOf(row) || str(row.sttusNm).includes('취소')) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  const parsed = [...groups.values()].map(myhomeNotice);
  return {
    notices: parsed.filter(Boolean),
    excluded: parsed.filter((notice) => notice === null).length,
    seen: [...new Set([...replaced, ...rows.map((row) => str(row.pblancId))])].map(noticeId),
  };
}

const amount = (value) => (Number.isFinite(value) && value > 0 ? value : null);

// 이전 배포의 마이홈 공고 하나를 다시 쓴다. 꼴이 다르면 null
function carriedMyhome(old) {
  const title = textOrNull(old?.title);
  const type = textOrNull(old?.type);
  if (!/^myhome-[\w-]{1,40}$/.test(old?.id) || !title || !type || !['서울', '하남'].includes(old.region)) return null;
  const periods = carriedPeriods(old.periods);
  const page = (Array.isArray(old.sources) ? old.sources : []).find((source) => textOrNull(source?.title) && safeHttpUrl(source.url));
  return {
    id: old.id,
    agency: textOrNull(old.agency) ?? 'LH',
    name: textOrNull(old.name) ?? title,
    title,
    type,
    tier: old.tier === FOLDED ? FOLDED : MAIN,
    sizeOk: null,
    region: old.region,
    district: textOrNull(old.district),
    audience: audienceList(old.audience),
    audienceText: null,
    households: amount(old.households),
    householdsText: textOrNull(old.householdsText),
    noticeDate: isoDate(old.noticeDate),
    periods,
    ...overall(periods),
    winnerDate: isoDate(old.winnerDate),
    summary: null,
    facts: [],
    conditions: null,
    complexes: (Array.isArray(old.complexes) ? old.complexes : []).filter((complex) => textOrNull(complex?.name)).map((complex) => ({
      name: complex.name,
      district: textOrNull(complex.district),
      dong: textOrNull(complex.dong),
      households: amount(complex.households),
      units: (Array.isArray(complex.units) ? complex.units : []).map((unit) => ({
        area: null, deposit: amount(unit?.deposit), rent: amount(unit?.rent), jeonse: null, jeonseReason: null,
      })),
      station: null,
    })),
    url: safeHttpUrl(old.url),
    sources: page ? [{ title: textOrNull(page.title), url: safeHttpUrl(page.url), date: isoDate(page.date) }] : [],
  };
}

const audienceList = (value) => (Array.isArray(value) ? value : []).filter((item) => ['신혼부부', '청년', '일반'].includes(item));

/**
 * 이번에 다 확인하지 못한 지역(failed)의 이전 공고 중 접수가 안 끝난 것을 이어 싣는다(carried, lastSeen).
 * 확인한 지역의 공고와, 받은 쪽에 이미 나온 공고(seen: 취소·정정 포함)는 되살리지 않는다.
 */
export function carryMyhome({
  previous, today, failed, seen = [],
}) {
  const used = new Set(seen);
  return (Array.isArray(previous?.notices) ? previous.notices : []).flatMap((raw) => {
    const old = carriedMyhome(raw);
    if (!old || used.has(old.id) || !failed.includes(old.region) || !isOpen(old, today)) return [];
    used.add(old.id);
    const lastSeen = isoDate(raw.lastSeen) ?? isoDate(previous.asOf);
    return [{ ...old, carried: true, ...(lastSeen ? { lastSeen } : {}) }];
  });
}

/**
 * 서울 전체와 하남을 따로 조회한다. 절대 throw하지 않는다. 한쪽이 실패해도 다른 쪽은 조회하고, 받은 것은 쓴다.
 * 전체 60초. 서울이 느려도 하남의 몫(절반)은 남긴다.
 * 반환 { notices, checked(받은 행 수), excluded, skipped(첫 실패 종류), failed(다 확인하지 못한 지역), seen(응답에 나온 공고 id) }
 */
export async function collectMyhome({
  fetch, key, today, sleep, now = Date.now, budgetMs = BUDGET_MS,
}) {
  if (!key) {
    return {
      notices: [], checked: 0, excluded: 0, skipped: 'no_key', failed: ['서울', '하남'], seen: [],
    };
  }
  const startedAt = now();
  const read = (query, deadline) => fetchRows({
    fetch, key, sleep, query, now, deadline,
  });
  const seoul = await read(QUERIES.seoul, startedAt + budgetMs / 2);
  let hanam = await read(QUERIES.hanam, startedAt + budgetMs);
  if (!hanam.error && !hanam.rows.some((row) => regionOf(row) === '하남')) hanam = await read(QUERIES.gyeonggi, startedAt + budgetMs);
  const rows = [...seoul.rows, ...hanam.rows];
  const { notices, excluded, seen } = groupMyhome(rows);
  return {
    notices: notices.filter((notice) => isOpen(notice, today)),
    checked: rows.length,
    excluded,
    skipped: seoul.error ?? hanam.error,
    failed: [seoul.error && '서울', hanam.error && '하남'].filter(Boolean),
    seen,
  };
}
