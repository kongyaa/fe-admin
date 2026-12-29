// 분양 예정 지도: 사업·블록·소식·검색·테마의 순수 함수(화면 코드 없음). node --test 로 검사한다.

export const PAGE_SIZE = 50;
export const FEED_PAGE = 30;

export const DEFAULT_STAGES = {
  seoul: ['구역지정', '추진위', '조합설립', '건축심의', '사업시행인가', '관리처분인가', '이주', '착공', '일반분양'],
  town: ['후보지', '지구지정', '지구계획승인', '부지조성 착공', '블록별 분양', '준공'],
};

/** 한국 시간 기준 오늘 날짜 'YYYY-MM-DD' */
export function kstYmd(date = new Date()) {
  return new Date(date.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** 'YYYY-MM', 'YYYY-MM-DD' 등에서 'YYYY-MM' 만 뽑는다. 형식이 아니면 null */
export function toYm(value) {
  const m = /^(\d{4})-(\d{1,2})(?!\d)/.exec(String(value ?? '').trim());
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return `${m[1]}-${String(month).padStart(2, '0')}`;
}

/** a 에서 b 까지 몇 달인지(b - a). 둘 중 하나라도 날짜가 아니면 null */
export function monthsBetween(a, b) {
  const x = toYm(a);
  const y = toYm(b);
  if (!x || !y) return null;
  return (Number(y.slice(0, 4)) - Number(x.slice(0, 4))) * 12 + (Number(y.slice(5, 7)) - Number(x.slice(5, 7)));
}

/** '종로구' → '종로', '하남시' → '하남'. '중구'처럼 두 글자면 그대로 */
export function shortDistrict(district) {
  const s = String(district ?? '');
  return s.length > 2 && /[구시군]$/.test(s) ? s.slice(0, -1) : s;
}

/** 단계 목록 묶음: 공공주택지구는 town, 나머지(재개발·재건축)는 seoul */
export function stageGroup(project) {
  return project?.kind === '공공주택지구' ? 'town' : 'seoul';
}

/** 검색용 정규화: 소문자, 공백 제거 */
export function normalizeText(value) {
  return String(value ?? '').toLowerCase().replace(/\s+/g, '');
}

/**
 * 검색 대상 글자(정규화한 값): 이름·주소·도로명주소에 구 이름('강남구'와 '강남')과 세부 유형까지.
 * 주소가 '일원동615-1'처럼 구 없이 오므로 구 이름을 따로 넣는다.
 */
export function searchText(project) {
  const p = project ?? {};
  return normalizeText([p.name, p.address, p.roadAddress, p.district, shortDistrict(p.district), p.subKind].filter(Boolean).join(' '));
}

/**
 * 필터에 맞는지. filters = { area, kind, stage('seoul:이주' 형식 또는 ''), when('all' | 'plan'), district, q }
 * planned 는 공고 중이거나 분양 계획이 보도된 사업인지. 검색 글자(searchText)를 미리 계산해 두었으면 hay 로 넘긴다.
 */
export function matchesFilters(project, filters, { planned = false, hay = null } = {}) {
  const f = filters ?? {};
  if (f.area && f.area !== 'all' && !inArea(project, f.area)) return false;
  if (f.kind && f.kind !== 'all' && project.kind !== f.kind) return false;
  if (f.district && project.district !== f.district) return false;
  if (f.stage) {
    const cut = f.stage.indexOf(':');
    if (stageGroup(project) !== f.stage.slice(0, cut) || project.stage !== f.stage.slice(cut + 1)) return false;
  }
  if (f.when === 'plan' && !planned) return false;
  if (f.q) {
    const q = normalizeText(f.q);
    if (!(hay ?? searchText(project)).includes(q)) return false;
  }
  return true;
}

export const DEFAULT_FILTERS = Object.freeze({ area: 'all', kind: 'all', stage: '', when: 'all', district: null, q: '' });
// 경기·인천은 공공주택지구뿐이라 지역이 경기·인천이면 유형(재개발·재건축) 필터는 쓸 수 없다
export const TOWN_AREA = '경기·인천';
// 지역 '경기·인천'에 드는 사업 지역(region) 값
export const TOWN_REGIONS = Object.freeze(['경기', '인천']);
export const TOWN_AREA_LABEL = '경기·인천 공공주택지구';

/** 사업이 지역 필터 값에 드는지. '경기·인천'은 두 지역을 함께 본다 */
export function inArea(project, area) {
  return area === TOWN_AREA ? TOWN_REGIONS.includes(project?.region) : project?.region === area;
}

/** 유형 필터를 쓸 수 없는지(지역이 경기·인천) */
export function kindLocked(filters) {
  return filters?.area === TOWN_AREA;
}

/**
 * 필터 하나를 바꾼 새 필터. 지역을 경기·인천으로 바꾸면 서울 구 선택과 유형을 풀고,
 * 경기·인천만 보는 중에 서울 구를 고르면 지역을 전체로 되돌린다. 유형이 잠겨 있으면 유형은 바꾸지 않는다.
 */
export function nextFilters(filters, key, value) {
  const next = { ...DEFAULT_FILTERS, ...filters };
  if (key === 'kind' && kindLocked(next)) return next;
  next[key] = value;
  if (key === 'area' && value === TOWN_AREA) {
    next.district = null;
    next.kind = 'all';
  }
  if (key === 'district' && value && next.area === TOWN_AREA) next.area = 'all';
  return next;
}

export const stageName = (stage) => String(stage ?? '').slice(String(stage ?? '').indexOf(':') + 1);

/** 지금 걸린 조건을 사람이 읽는 말로: ['서울', '1년 안', '단계 이주', '강남구', '검색 ‘개포’'] */
export function filterConditions(filters) {
  const f = { ...DEFAULT_FILTERS, ...filters };
  const out = [];
  if (f.area !== 'all') out.push(f.area === TOWN_AREA ? TOWN_AREA_LABEL : f.area);
  if (f.kind !== 'all') out.push(f.kind);
  if (f.when === 'plan') out.push('공고나 계획이 있는 곳');
  if (f.stage) out.push(`단계 ${stageName(f.stage)}`);
  if (f.district) out.push(f.district);
  if (f.q) out.push(`검색 ‘${f.q}’`);
  return out;
}

/**
 * 결과가 없을 때 한 곳에만 보여 줄 안내: { title, conditions, clearQuery(검색어 지우기 버튼), reset(필터 초기화 버튼) }.
 * 검색어만 걸려 있으면 초기화 버튼 없이 검색어 지우기만 둔다.
 */
export function emptyState(filters) {
  const f = { ...DEFAULT_FILTERS, ...filters };
  const conditions = filterConditions(f);
  const others = conditions.length - (f.q ? 1 : 0);
  let title = '표시할 사업이 없습니다.';
  if (f.q) title = `‘${f.q}’에 맞는 사업이 없습니다.`;
  else if (conditions.length) title = '지금 조건에 맞는 사업이 없습니다.';
  return { title, conditions, clearQuery: Boolean(f.q), reset: others > 0 };
}

/** http(s) 주소만 통과시킨다. 그 밖(javascript:, data: 등)은 null */
export function safeHttpUrl(value) {
  try {
    const url = new URL(String(value ?? '').trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** 읽을 자료 파일: 주소에 ?sample=1 이 있으면 예시 자료, 아니면 projects.json */
export function dataFile(search) {
  return new URLSearchParams(String(search ?? '')).get('sample') === '1' ? 'sample-projects.json' : 'projects.json';
}

// --- 블록별 분양 지구 ---------------------------------------------------------

// 사전청약은 본청약 전 예약이라 최근 분양에 세지 않는다(파이프라인 PRE_SUBSCRIPTION 과 같은 값)
export const PRE_SUBSCRIPTION = '사전청약';

export const entriesOf = (list) => (Array.isArray(list) ? list : []).filter((e) => e && typeof e === 'object' && !Array.isArray(e));

/** 'A-1', 'A1BL', 'A1블록' → 'A1' (비교용). 글자와 숫자 사이 '-'만 빼서 'A2-1'과 'A21'은 다르게 둔다. 파이프라인 blockKey 와 같게 둔다 */
export function blockKey(value) {
  return String(value ?? '').toUpperCase().replace(/\s+/g, '').replace(/(BL|블록)$/, '').replace(/(?<=[A-Z])-(?=\d)/g, '');
}

/** 출처를 낸 곳: outlet, 없으면 제목 끝 괄호, 없으면 주소의 호스트(파이프라인 sourceOutlet 과 같은 규칙) */
export function sourceOutlet(source) {
  if (source?.outlet) return String(source.outlet);
  const paren = /\(([^()]+)\)\s*$/.exec(String(source?.title ?? ''));
  if (paren) return paren[1].trim();
  const url = safeHttpUrl(source?.url);
  return url ? new URL(url).hostname.replace(/^(www|m)\./, '') : '출처';
}

// --- 관련 소식(네이버 뉴스 검색) ---
// 파이프라인은 빌드 날 기준 14일 안의 기사만 싣는다(src/pipeline/news.js NEWS_PUBLISH_DAYS).
// 빌드가 멈춰 예전 배포가 오래 남더라도 약관의 보관 한도(21일)가 지난 기사는 화면에 보이지 않게 한 번 더 거른다.
export const NEWS_SHOW_DAYS = 21;
export const NEWS_NOTE = '네이버 뉴스 검색 결과에서 제목에 사업명이 들어간 최근 2주 기사만 보여 줍니다. 출처: 각 언론사';
export const NEWS_CREDIT = '검색: NAVER';

/** 'YYYY-MM-DD' 에서 days 일 전 날짜. 형식이 아니면 null */
export function ymdDaysBefore(ymd, days) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd ?? '').trim());
  if (!m) return null;
  const time = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - days * 24 * 60 * 60 * 1000;
  return Number.isNaN(time) ? null : new Date(time).toISOString().slice(0, 10);
}

/** 관련 소식 한 줄의 덧말: '언론사 · 날짜'(없는 값은 뺀다) */
export function newsMetaText(item) {
  return [item?.outlet, item?.date].filter(Boolean).join(' · ');
}

// 비교용 이름: 공백·가운뎃점과 글자-숫자 사이 '-'를 뺀다(blockKey 와 같은 '-' 규칙)
export const compactName = (value) => String(value ?? '').toUpperCase().replace(/[\s·]/g, '').replace(/(?<=[A-Z])-(?=\d)/g, '');

/** 공고명에 블록 이름이 있는지. 'A2'는 '…(A-2BL)'에 맞고 'A20'·'BA2'·'A2-1'에는 맞지 않는다 */
export function nameHasBlock(name, block) {
  const key = blockKey(block);
  if (key.length < 2) return false;
  const hay = compactName(name);
  for (let i = hay.indexOf(key); i >= 0; i = hay.indexOf(key, i + 1)) {
    const after = hay.slice(i + key.length);
    if (!/[0-9A-Z]/.test(hay[i - 1] ?? '') && !/^-?\d/.test(after)) return true;
  }
  return false;
}

// 연결된 청약홈 공고 중 임대(typeLabel)와 아파트 분양이 아닌 유형. 분양 이력에는 보이지만 최근 분양에는 세지 않는다.
export const RENTAL_NOTICE_TYPES = ['민간임대', '공공지원민간임대'];

/**
 * 임대 공고인지(사이트 어디서나 이 규칙 하나): 청약홈 임대 유형이거나, 유형·공고명에 '임대'·'행복주택'이 있는 공고.
 * 파이프라인 expected-window.js isRentalNotice 와 같은 규칙
 */
export function isRentalNotice(notice) {
  return RENTAL_NOTICE_TYPES.includes(notice?.typeLabel) || /임대|행복주택/.test(`${notice?.typeLabel ?? ''} ${notice?.name ?? ''}`);
}
export const NON_APT_NOTICE_TYPES = ['도시형생활주택', '오피스텔', '생활숙박시설'];
const NOTICE_PRE_SUBSCRIPTION = '민간사전청약';

/** 같은 공고일인지: 둘 다 일까지 있으면 같은 날, 하나라도 달까지만 있으면 같은 달 */
function sameNoticeDate(a, b) {
  const x = String(a ?? '').trim();
  const y = String(b ?? '').trim();
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (day.test(x) && day.test(y)) return x === y;
  const month = toYm(x);
  return Boolean(month) && month === toYm(y);
}

/**
 * 연결된 청약홈 공고가 yaml 분양 이력의 그 공고인지(중복 판단). 공고일이 같고, 공고명에 블록 이름이나 단지 이름(4글자 이상)이
 * 있을 때만 같다고 본다. 임대 이력은 청약홈 분양 공고와 맞추지 않는다. 애매하면 다른 공고로 두어 둘 다 보인다.
 */
export function isSameSale(entry, notice) {
  if (!entry || !notice || entry.rental === true) return false;
  if (!sameNoticeDate(entry.noticeDate, notice.announceDate)) return false;
  const title = compactName(entry.title);
  return nameHasBlock(notice.name, entry.block) || (title.length >= 4 && compactName(notice.name).includes(title));
}

export const countOrNull = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);

/**
 * 상세의 분양 이력: yaml 분양 이력(history)과 연결된 청약홈 공고(notices)를 합쳐 최근 공고 먼저(같은 날이면 이력 먼저).
 * 이력과 같은 공고는 따로 줄을 만들지 않고 그 이력 줄에 청약홈 링크와 마감일을 붙인다.
 * 줄: { date, block, stage, type, title, households, rental, sources: [{ title, url, date, outlet? }], end, from: 'history' | 'notice' }
 */
export function saleHistory(project) {
  const notices = entriesOf(project?.notices);
  const used = new Set();
  const rows = entriesOf(project?.history).map((e) => {
    const sources = entriesOf(e.sources).flatMap((src) => {
      const url = safeHttpUrl(src.url);
      return url ? [{ ...src, url }] : [];
    });
    // 접수 마감: 이력의 end(yaml), 같은 공고로 이어진 청약홈 공고가 있으면 그 마감
    let end = typeof e.end === 'string' && e.end.trim() ? e.end.trim() : null;
    notices.forEach((n, i) => {
      if (used.has(i) || !isSameSale(e, n)) return;
      used.add(i);
      end = n.end ?? end;
      const url = safeHttpUrl(n.url);
      if (url && !sources.some((src) => src.url === url)) sources.push({ title: n.name || '청약홈 공고', url, date: n.announceDate ?? null, outlet: '청약홈' });
    });
    return {
      date: e.noticeDate ?? null, block: e.block ?? null, stage: e.stage ?? null, type: e.type ?? null, title: e.title ?? null,
      households: countOrNull(e.households), rental: e.rental === true, sources, end, from: 'history',
    };
  });
  notices.forEach((n, i) => {
    if (used.has(i)) return;
    const url = safeHttpUrl(n.url);
    const type = n.typeLabel ?? null;
    rows.push({
      date: n.announceDate ?? null,
      block: null,
      stage: type === NOTICE_PRE_SUBSCRIPTION ? PRE_SUBSCRIPTION : null,
      type,
      title: n.name ?? null,
      households: null,
      rental: isRentalNotice(n),
      sources: url ? [{ title: n.name || '청약홈 공고', url, date: n.announceDate ?? null, outlet: '청약홈' }] : [],
      end: n.end ?? null,
      from: 'notice',
    });
  });
  return rows.sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
}

/**
 * 최근 분양 'YYYY-MM': 분양 이력과 연결된 공고 중 가장 늦은 공고일. 없으면 null.
 * 임대(이력의 rental, 청약홈 민간임대·공공지원민간임대), 사전청약, 아파트가 아닌 공고(도시형생활주택·오피스텔·생활숙박시설)는 세지 않는다.
 */
export function latestSale(project) {
  const months = saleHistory(project)
    .filter((r) => !r.rental && r.stage !== PRE_SUBSCRIPTION && !(r.from === 'notice' && NON_APT_NOTICE_TYPES.includes(r.type)))
    .map((r) => toYm(r.date)).filter(Boolean);
  return months.length ? months.sort().at(-1) : null;
}

// --- 블록별 현황 ---------------------------------------------------------------

// 블록 상태(정렬 순서). 파이프라인(src/pipeline/blocks.js)의 BLOCK_STATUS_ORDER와 같게 둔다.
export const BLOCK_STATUS_ORDER = [
  '접수 중', '본청약 공고', '임대 공고', '다음 예정(보도)', '예정 지남(보도)', '착공', '사업승인', '계획 보도', '미정',
];
// 칩 색: 사업 목록의 칩(BUCKET_INFO)과 뜻이 같은 상태만 같은 클래스를 쓰고(공고 중·지난 공고·지남·미정),
// 나머지는 블록 전용 클래스(b-*)를 써서 한 색이 두 가지 뜻이 되지 않게 한다.
export const BLOCK_STATUS_CLASS = {
  '접수 중': 'c-live',
  '본청약 공고': 'c-ann',
  '임대 공고': 'c-rent',
  '다음 예정(보도)': 'b-plan',
  '예정 지남(보도)': 'c-over',
  착공: 'b-build',
  사업승인: 'b-appr',
  '계획 보도': 'b-report',
  미정: 'c-far',
};
export const UNKNOWN_BLOCK_TYPE = '유형 미확인';
export const BLOCK_LIVE = '접수 중';
export const BLOCK_PLANNED = '다음 예정(보도)';
export const BLOCK_PLAN_PASSED = '예정 지남(보도)';
// 경과에 유형 이름 그대로 나오는 공고(파이프라인 REMAINDER_NOTICE_TYPES 와 같다). 이름에 '잔여'가 있는 유형도 받는다.
export const REMAINDER_NOTICE_TYPES = ['무순위', '임의공급', '불법행위 재공급'];
const BLOCK_STAGES = [PRE_SUBSCRIPTION, '본청약', BLOCK_LIVE];
export const isBlockStage = (stage) => typeof stage === 'string'
  && (BLOCK_STAGES.includes(stage) || REMAINDER_NOTICE_TYPES.includes(stage) || stage.includes('잔여'));

/** 블록별 현황을 보여 줄 사업: 블록별 분양 단계의 공공주택지구 */
export function isBlockTownProject(project) {
  return project?.kind === '공공주택지구' && project?.stage === '블록별 분양';
}

export const textOrNull = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
export const ymdOrNull = (value) => (toYm(value) ? String(value).trim() : null);

export function cleanLinks(list) {
  return entriesOf(list).flatMap((src) => {
    const url = safeHttpUrl(src.url);
    return url ? [{ ...src, url }] : [];
  });
}

/**
 * 오늘 기준 상태. 빌드 뒤에 접수 마감(statusDate)이 지났으면 '접수 중'을 분양 줄은 '본청약 공고', 임대 줄은 '임대 공고'로 바꾸고,
 * 날짜는 경과에서 가장 늦은 공고일로 둔다. 빌드 뒤에 계획 기간(plan.to)이 지났으면 '다음 예정(보도)'를 '예정 지남(보도)'로 바꾼다.
 * 모르는 상태는 '미정'.
 */
export function blockStatusNow(row, today) {
  const status = BLOCK_STATUS_ORDER.includes(row?.status) ? row.status : '미정';
  const date = ymdOrNull(row?.statusDate);
  if (status === BLOCK_PLANNED) {
    const to = toYm(row?.plan?.to);
    const passed = to && toYm(today) && monthsBetween(toYm(today), to) < 0;
    return { status: passed ? BLOCK_PLAN_PASSED : status, date };
  }
  if (status !== BLOCK_LIVE || !date || !today || date >= today) return { status, date };
  const issued = (Array.isArray(row?.timeline) ? row.timeline : [])
    .filter((t) => t && t.stage !== BLOCK_LIVE && t.stage !== PRE_SUBSCRIPTION).map((t) => ymdOrNull(t.date)).filter(Boolean).sort();
  return { status: row.rental === true ? '임대 공고' : '본청약 공고', date: issued.at(-1) ?? null };
}

export const naturalBlock = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'ko', { numeric: true });

/**
 * 상세의 블록별 현황 줄: projects.json 의 blocks 를 오늘 기준 상태로 다시 보고, 상태 순서 → 블록 이름(숫자 크기순) → 분양 먼저로 정렬.
 * 줄: { block, type, households, rental, status, date, timeline: [{ stage, date }], plan: { expected, from, to, source } | null, note, sources }
 */
export function blockRows(project, today) {
  return entriesOf(project?.blocks).map((b) => {
    const { status, date } = blockStatusNow(b, today);
    const plan = b.plan && typeof b.plan === 'object' && textOrNull(b.plan.expected)
      ? {
        expected: b.plan.expected.trim(),
        from: toYm(b.plan.from),
        to: toYm(b.plan.to),
        source: cleanLinks([b.plan.source])[0] ?? null,
      }
      : null;
    return {
      block: textOrNull(b.block) ?? '-',
      type: textOrNull(b.type),
      households: countOrNull(b.households),
      rental: b.rental === true,
      status,
      date,
      timeline: entriesOf(b.timeline).filter((t) => isBlockStage(t.stage) && ymdOrNull(t.date))
        .map((t) => ({ stage: t.stage, date: ymdOrNull(t.date) })),
      plan,
      note: textOrNull(b.note),
      sources: cleanLinks(b.sources),
      // 분양 성과(공고 난 분양 줄만, 없으면 null). 임대 줄에는 보이지 않는다.
      performance: b.rental === true ? null : cleanPerformance(b.performance),
    };
  }).sort((a, b) => BLOCK_STATUS_ORDER.indexOf(a.status) - BLOCK_STATUS_ORDER.indexOf(b.status)
    || naturalBlock(a.block, b.block) || Number(a.rental) - Number(b.rental));
}

/**
 * 지구 전체 블록 수 문구: 출처가 한 말임을 앞에 밝힌다 '시티뉴스(2025-11): 39개 블록 중 16개 사업승인'.
 * 표의 '사업승인' 칩 수(출처로 확인해 넣은 줄, 공고가 난 블록은 다른 상태)와 같은 집합이 아니다. 전체 블록 수가 없으면 null
 */
export function blockTotalText(blockTotal) {
  const total = countOrNull(blockTotal?.total);
  if (!total) return null;
  const approved = countOrNull(blockTotal.approved);
  const src = cleanLinks(blockTotal.sources)[0] ?? null;
  const outlet = textOrNull(blockTotal.outlet) ?? (src ? sourceOutlet(src) : null) ?? '출처';
  const month = toYm(blockTotal.date);
  const said = approved !== null ? `${total}개 블록 중 ${approved}개 사업승인` : `전체 ${total}개 블록`;
  return `${outlet}${month ? `(${month})` : ''}: ${said}`;
}

/** 유형 칸: 유형, 없으면 '유형 미확인' */
export function blockTypeLabel(row) {
  return textOrNull(row?.type) ?? UNKNOWN_BLOCK_TYPE;
}

/** 상태 옆 날짜 문구: 접수 중은 '마감 날짜', 그 밖은 날짜. 없으면 '' */
export function blockDateLabel(row) {
  if (!row?.date) return '';
  return row.status === BLOCK_LIVE ? `마감 ${row.date}` : row.date;
}

// --- 분양 성과(공고 난 블록의 분양가·경쟁률·주변 시세 비교) ------------------------

/** 시세 숫자를 하나라도 보일 때 붙이는 안내 */
export const MARKET_CAVEAT = '주변 단지 실거래로 추정한 값이며 이 단지의 시세가 아닙니다 (전매제한·미입주)';
/** 공고 당시 값은 오늘 받은 실거래(늦은 신고·취소 반영)로 다시 계산한 것이라는 표시 */
export const AT_NOTICE_NOTE = '(현재 집계 기준)';
/** 청약홈 경쟁률 API 값의 안내(실시간 집계) */
export const LIVE_COMPETITION_NOTE = '청약홈 실시간 집계, 최종 발표와 다를 수 있음';

export const finite = (n) => typeof n === 'number' && Number.isFinite(n);
export const positive = (n) => finite(n) && n > 0;

/** 만원 → '6억 4,000만 원', '9,800만 원', '6억 원' */
export function fmtManwon(value) {
  if (!positive(value)) return '-';
  const n = Math.round(value);
  const eok = Math.floor(n / 10000);
  const rest = n % 10000;
  if (!eok) return `${rest.toLocaleString('ko-KR')}만 원`;
  return rest ? `${eok}억 ${rest.toLocaleString('ko-KR')}만 원` : `${eok}억 원`;
}

/** 할인율 → '29% 낮음', '-0.12' → '12% 높음', 반올림해 0이면 '비슷함'. 값이 없으면 null */
export function discountLabel(rate) {
  if (!finite(rate)) return null;
  const pct = Math.round(Math.abs(rate) * 100);
  if (pct === 0) return '비슷함';
  return `${pct}% ${rate > 0 ? '낮음' : '높음'}`;
}

/** 새 실거래를 받지 못해 저장해 둔 것으로 잰 시세의 표시: '2026-12-28' → '12월 28일에 받은 실거래'. 올해(한국 시간)가 아니면 '2025년'을 앞에 붙인다. 날짜가 없으면 null */
export const fetchedText = (ymd, today = kstYmd()) => (isYmd(ymd) ? `${ymd.slice(0, 4) === today.slice(0, 4) ? '' : `${ymd.slice(0, 4)}년 `}${Number(ymd.slice(5, 7))}월 ${Number(ymd.slice(8))}일에 받은 실거래` : null);

export const areaLabel = (area) => `${Number(area.toFixed(2))}㎡`;

function cleanPoint(point) {
  if (!point || typeof point !== 'object') return null;
  const head = { asOf: ymdOrNull(point.asOf), period: textOrNull(point.period) };
  if (!positive(point.estimate)) return { ...head, shown: false, reason: textOrNull(point.reason) ?? '추정하지 않았습니다' };
  return {
    ...head,
    shown: true,
    estimate: point.estimate,
    unit: positive(point.unit) ? point.unit : null,
    discountRate: finite(point.discountRate) ? point.discountRate : null,
    confidence: textOrNull(point.confidence),
    scopeLabel: textOrNull(point.scopeLabel) ?? textOrNull(point.scope),
    same: point.scope === '같은 단지',
    comparables: (Array.isArray(point.comparables) ? point.comparables : []).map(textOrNull).filter(Boolean).slice(0, 5),
    comparableCount: countOrNull(point.comparableCount),
    samples: countOrNull(point.samples),
    fetchedOn: ymdOrNull(point.staleTrades?.fetchedOn),
  };
}

function cleanCompetition(c) {
  if (!c || typeof c !== 'object' || !positive(c.rate)) return null;
  const ref = c.ref ? cleanLinks([c.ref])[0] ?? null : null;
  return {
    api: c.source === '청약홈',
    scope: textOrNull(c.scope),
    rate: c.rate,
    applicants: countOrNull(c.applicants),
    households: countOrNull(c.households),
    shortfall: c.shortfall === true,
    ref,
  };
}

/**
 * projects.json 의 블록 줄 performance 를 화면용으로 정리한다. 모양이 틀리면 null.
 * { name, noticeDate, noticeUrl, representative, typeCount, pricesReason, atNotice, now, marketReason, competition, competitionReason }
 */
export function cleanPerformance(perf) {
  if (!perf || typeof perf !== 'object' || Array.isArray(perf)) return null;
  const rep = perf.representative;
  const representative = rep && positive(rep.area) && positive(rep.topPrice)
    ? {
      houseType: textOrNull(rep.houseType), area: rep.area, topPrice: rep.topPrice, unitPrice: positive(rep.unitPrice) ? rep.unitPrice : null,
    }
    : null;
  const market = perf.market && typeof perf.market === 'object' ? perf.market : null;
  return {
    name: textOrNull(perf.name),
    noticeDate: ymdOrNull(perf.noticeDate),
    noticeUrl: safeHttpUrl(perf.noticeUrl),
    representative,
    typeCount: Array.isArray(perf.prices) ? perf.prices.length : 0,
    pricesReason: textOrNull(perf.pricesReason),
    atNotice: cleanPoint(market?.atNotice),
    now: cleanPoint(market?.now),
    marketReason: textOrNull(perf.marketReason),
    competition: cleanCompetition(perf.competition),
    competitionReason: textOrNull(perf.competitionReason),
  };
}

/** 대표 주택형 분양가: '84.98㎡(084.9800A) 최고 6억 4,000만 원 · 전용㎡당 753만 원' */
export function performancePriceText(rep) {
  if (!rep) return null;
  const type = rep.houseType && rep.houseType !== '-' ? `(${rep.houseType})` : '';
  const unit = rep.unitPrice ? ` · 전용㎡당 ${Math.round(rep.unitPrice).toLocaleString('ko-KR')}만 원` : '';
  return `대표 ${areaLabel(rep.area)}${type} 최고 ${fmtManwon(rep.topPrice)}${unit}`;
}

/** 경쟁률: '1순위 263.3:1 (접수 52,920건 / 201가구)', 보도는 출처 범위 그대로 '일반공급 263.3:1 (52,920명 / 201가구)' */
export function competitionText(c) {
  if (!c) return null;
  const scope = c.scope ?? (c.api ? '1순위' : '');
  const rate = `${Number(c.rate.toFixed(1)).toLocaleString('ko-KR')}:1`;
  const count = c.applicants !== null && c.households !== null
    ? ` (${c.api ? '접수 ' : ''}${c.applicants.toLocaleString('ko-KR')}${c.api ? '건' : '명'} / ${c.households.toLocaleString('ko-KR')}가구)`
    : '';
  return `${scope ? `${scope} ` : ''}${rate}${count}${c.shortfall ? ' · 미달' : ''}`;
}

/**
 * 시세 비교 한 줄. label 은 '공고 당시' 또는 '현재 기준'.
 * '공고 당시 주변 신축 환산 시세 대비 29% 낮음 (신뢰도 중, 하남시 비교 3개 단지: A·B·C, 실거래 41건, 2024-09~2025-02)'
 * 숨긴 값은 '공고 당시: 사유'
 */
export function marketPointText(point, label, today = kstYmd()) {
  if (!point) return null;
  if (!point.shown) return `${label}: ${point.reason}${point.period ? ` (${point.period})` : ''}`;
  const diff = discountLabel(point.discountRate);
  const head = `${label} 주변 신축 환산 시세${point.estimate ? ` ${fmtManwon(point.estimate)}` : ''}${diff ? ` 대비 분양가 ${diff}` : ''}`;
  const total = Math.max(point.comparableCount ?? 0, point.comparables.length);
  const more = total > point.comparables.length && point.comparables.length ? ` 외 ${total - point.comparables.length}곳` : '';
  const where = point.same
    ? '같은 단지 거래'
    : `${point.scopeLabel ? `${point.scopeLabel} ` : ''}비교 ${total}개 단지${point.comparables.length ? `: ${point.comparables.join('·')}${more}` : ''}`;
  const parts = [
    point.confidence ? `신뢰도 ${point.confidence}` : null,
    where,
    point.samples !== null ? `실거래 ${point.samples.toLocaleString('ko-KR')}건` : null,
    point.period,
    fetchedText(point.fetchedOn, today),
  ].filter(Boolean);
  return `${head} (${parts.join(', ')})`;
}

/**
 * 주변 시세 비교 칸: 공고 당시·현재 기준 줄과 안내. 공고 당시 숫자 줄에는 AT_NOTICE_NOTE 를 붙인다.
 * 안내(MARKET_CAVEAT)는 숫자를 보인 줄이 하나라도 있을 때만(사유만 있으면 null).
 * { points: [{ shown, text }], caveat }
 */
export function marketLines(perf) {
  const points = [];
  if (perf?.atNotice) {
    const text = marketPointText(perf.atNotice, '공고 당시');
    points.push({ shown: perf.atNotice.shown, text: perf.atNotice.shown ? `${text} ${AT_NOTICE_NOTE}` : text });
  }
  if (perf?.now) points.push({ shown: perf.now.shown, text: marketPointText(perf.now, '현재 기준') });
  return { points, caveat: points.some((p) => p.shown) ? MARKET_CAVEAT : null };
}

/** 해시 없이 이름만 있는 화면 주소. '#region/list' 처럼 지역 아래에 목록과 전체 사업이 있다 */
export const PAGES = Object.freeze(['schedule', 'region', 'region/towns', 'region/list', 'region/all', 'news']);

/** 예전 첫 화면의 구역 주소 → 새 화면(즐겨찾기·공유 링크가 맞는 자리로 가게) */
export const OLD_ANCHORS = Object.freeze({
  dashboard: '', feed: '#news', 'feed-title': '#news', 'seoul-title': '#region/list', 'region-box': '#region', 'towns-title': '#region/towns', 'cal-box': '#schedule', 'list-title': '#region/all',
});

/**
 * 주소 해시에서 화면 상태를 꺼낸다: '#p=<id>'(사업 화면), '#gu=<구>'(구 선택), '#t=<지구 id>&b=<블록>'(지구 화면과 블록 거르기).
 * 값은 decodeURIComponent 로 풀고, 깨졌거나 빈 값은 null. 모르는 해시('#sources' 등)면 모두 null.
 * 같은 키가 두 번 나오면 뒤의 값을 쓴다('#p=a&p=b' → 'b'). 블록(b)은 지구(t)가 있을 때만 뜻이 있다.
 * 임대 화면('#rent', '#rent=<공고 id>')이면 rent 가 붙는다: 공고 id, 고른 공고가 없으면(깨진 값 포함) ''.
 * 이름 있는 화면(PAGES)이면 page 가, 전체 사업의 단계('stage=seoul:이주')가 있으면 stage 가 붙는다.
 */
export function parseHash(hash) {
  const out = { id: null, district: null, town: null, block: null };
  const keys = { p: 'id', gu: 'district', t: 'town', b: 'block', stage: 'stage' };
  for (const part of String(hash ?? '').replace(/^#/, '').split('&')) {
    const eq = part.indexOf('=');
    if (part === 'rent' || part.startsWith('rent=')) out.rent = '';
    if (PAGES.includes(part)) out.page = part;
    if (eq < 1) continue;
    let value;
    try {
      value = decodeURIComponent(part.slice(eq + 1));
    } catch {
      continue;
    }
    if (part.slice(0, eq) === 'rent') out.rent = value;
    const key = keys[part.slice(0, eq)];
    if (value && key) out[key] = value;
  }
  if (!out.town) out.block = null;
  return out;
}

/** parseHash 의 반대: { page, id, district, town, block, rent, stage } → '#region/list&gu=…'·'#p=…'·'#t=…&b=…'. rent 는 '' 면 '#rent', 있으면 '#rent=…'. 아무것도 없으면 '' */
export function hashFor({ page = null, id = null, district = null, town = null, block = null, rent = null, stage = null } = {}) {
  const parts = [];
  if (page) parts.push(page);
  if (district) parts.push(`gu=${encodeURIComponent(district)}`);
  if (stage) parts.push(`stage=${encodeURIComponent(stage)}`);
  if (id) parts.push(`p=${encodeURIComponent(id)}`);
  if (town) parts.push(`t=${encodeURIComponent(town)}`);
  if (town && block) parts.push(`b=${encodeURIComponent(block)}`);
  if (rent !== null) parts.push(rent ? `rent=${encodeURIComponent(rent)}` : 'rent');
  return parts.length ? `#${parts.join('&')}` : '';
}

/**
 * 예전 주소를 새 주소로 바꾼 값. 바꿀 것이 없으면 null.
 * 첫 화면의 구역('#feed-title' 등)은 그 내용이 옮겨 간 화면으로, '#gu=<구>' 는 지역 화면의 그 구로 보내고,
 * 사업·지구·임대 주소에 함께 있던 구 선택('#gu=…&p=…')은 이제 쓰지 않으므로 뺀다.
 */
export function canonicalHash(hash) {
  const raw = String(hash ?? '');
  const name = raw.replace(/^#/, '');
  if (Object.hasOwn(OLD_ANCHORS, name)) return OLD_ANCHORS[name];
  const { page, district, ...rest } = parseHash(raw);
  if (!district || page) return null;
  if (rest.id || rest.town || rest.rent !== undefined) return hashFor(rest);
  return hashFor({ page: 'region', district });
}

/** 화면 상태를 담은 해시인지. 빈 해시도 상태(홈)로 본다. '#sources' 같은 문서 안 이동은 false */
export function isStateHash(hash) {
  const h = String(hash ?? '');
  if (h === '' || h === '#') return true;
  const { id, district, town, rent, page } = parseHash(h);
  return Boolean(id || district || town || page) || rent !== undefined || Object.hasOwn(OLD_ANCHORS, h.replace(/^#/, ''));
}

// --- 화면 테마: 시스템(기기 설정, 기본) · 라이트 · 다크 -----------------------
// 키는 site/theme-init.js 와 같게 둔다(그쪽은 처음 그리기 전에 같은 값을 읽는다).
export const THEME_KEY = 'bunyang-map-theme';

/** 저장값·버튼값을 'light' | 'dark' | 'system' 으로. 정확히 'light'·'dark' 만 고정하고 나머지는 시스템(theme-init.js 와 같은 규칙) */
export function normalizeTheme(value) {
  return value === 'light' || value === 'dark' ? value : 'system';
}

/** <meta name="color-scheme"> 값: 시스템이면 'light dark', 고정이면 그 하나 */
export function colorSchemeFor(theme) {
  const t = normalizeTheme(theme);
  return t === 'system' ? 'light dark' : t;
}

/** 저장된 테마. 저장소가 없거나 막혀 있으면(예외) 시스템 */
export function readTheme(storage) {
  try {
    return normalizeTheme(storage?.getItem(THEME_KEY));
  } catch {
    return 'system';
  }
}

/** 테마 저장. 시스템이면 저장값을 지운다. 저장소가 없거나 막혀 있으면 false */
export function writeTheme(storage, theme) {
  const t = normalizeTheme(theme);
  try {
    if (!storage) return false;
    if (t === 'system') storage.removeItem(THEME_KEY);
    else storage.setItem(THEME_KEY, t);
    return true;
  } catch {
    return false;
  }
}

/** storage 이벤트가 테마와 관련 있는지: 테마 키가 바뀌었거나 저장소 전체가 지워졌을 때(key 가 null) */
export function isThemeStorageKey(key) {
  return key === THEME_KEY || key === null;
}

/**
 * data-theme·color-scheme 메타·버튼 눌림 상태를 테마에 맞춘다. 시스템이면 data-theme 를 뗀다.
 * DOM 은 인자로 받는다({ root, meta, buttons }) — node 에서 가짜 객체로 검사하려고. 적용한 테마를 돌려준다.
 */
export function applyTheme(theme, { root, meta, buttons = [] }) {
  const t = normalizeTheme(theme);
  if (t === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', t);
  meta?.setAttribute('content', colorSchemeFor(t));
  for (const btn of buttons) {
    btn.setAttribute('aria-pressed', String(btn.getAttribute('data-theme-choice') === t));
  }
  return t;
}

// --- 날짜·수집 시각 -----------------------------------------------------------

const YMD = /^\d{4}-\d{2}-\d{2}$/;
/** 'YYYY-MM-DD' 꼴인지 */
export const isYmd = (value) => typeof value === 'string' && YMD.test(value);

/** 'YYYY-MM-DD' 에 n 일을 더한다 */
export function addDays(ymd, n) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** 요일: 0(일)~6(토) */
export function weekdayOf(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export const DOW_LABEL = ['일', '월', '화', '수', '목', '금', '토'];

/**
 * generatedAt 같은 시각 값: 'YYYY-MM-DD'(예전 자료) 또는 ISO 시각('2026-11-10T07:30:00+09:00').
 * 한국 시간으로 { date, time('HH:MM' | null) }. 오프셋이 없는 시각은 한국 시간으로 본다. 형식이 아니면 null
 */
export function parseStamp(value) {
  const s = String(value ?? '').trim();
  if (YMD.test(s)) return { date: s, time: null };
  const m = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  if (!m) return null;
  const ms = Date.parse(m[1] ? s : `${s}+09:00`);
  if (Number.isNaN(ms)) return null;
  const kst = new Date(ms + 9 * 60 * 60 * 1000).toISOString();
  return { date: kst.slice(0, 10), time: kst.slice(11, 16) };
}

/** 머리말의 수집 시각: '11-10 07:30'(시각이 있으면), '2026-11-10'(날짜만). 모르면 null */
export function stampLabel(value) {
  const st = parseStamp(value);
  if (!st) return null;
  return st.time ? `${st.date.slice(5)} ${st.time}` : st.date;
}

/** 목록 날짜: 오늘과 같은 해면 '11.08', 아니면 '25.12.24' */
export function shortDate(ymd, today) {
  if (!isYmd(ymd)) return String(ymd ?? '');
  return ymd.slice(0, 4) === String(today ?? '').slice(0, 4) ? ymd.slice(5).replace('-', '.') : ymd.slice(2).replace(/-/g, '.');
}

/** '2026-06' → '2026년 6월', 'YYYY-MM-DD' 는 그대로. 아니면 null */
export function monthLabel(value) {
  const s = String(value ?? '').trim();
  if (/^\d{4}-\d{2}$/.test(s)) return `${s.slice(0, 4)}년 ${Number(s.slice(5))}월`;
  return s || null;
}

// --- 읽음 기록(새 소식 표시) ---------------------------------------------------
// localStorage 'bunyang-map-seen': { ids: 지난번에 보여 준 소식 id, lastVisit: ISO 시각 }.
// 한 번의 방문(탭) 동안은 sessionStorage 에 그 방문의 기준을 두어, 새로 고쳐도 NEW 표시가 그대로 남게 한다.

export const SEEN_KEY = 'bunyang-map-seen';
export const VISIT_KEY = 'bunyang-map-visit';
export const FIRST_VISIT_DAYS = 7;

export const stringIds = (list) => (Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x) : []);

/** 저장된 읽음 기록 { ids, lastVisit }. 없거나 깨졌거나 저장소가 막혀 있으면 null */
export function readSeen(storage, key = SEEN_KEY) {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || !Array.isArray(v.ids)) return null;
    return { ids: stringIds(v.ids), lastVisit: typeof v.lastVisit === 'string' ? v.lastVisit : null };
  } catch {
    return null;
  }
}

/** 읽음 기록 저장 { ids, lastVisit }. 저장소가 없거나 막혀 있으면 false */
export function writeSeen(storage, record, key = SEEN_KEY) {
  try {
    if (!storage) return false;
    storage.setItem(key, JSON.stringify({ ids: stringIds([...(record?.ids ?? [])]), lastVisit: record?.lastVisit ?? null }));
    return true;
  } catch {
    return false;
  }
}

/**
 * 이번 방문의 기준 { ids: Set | null, since, lastVisit }. 지난 기록이 있으면 그 id 밖의 소식이 NEW,
 * 처음 방문이면(기록 없음) 최근 7일(오늘 포함) 소식만 NEW.
 */
export function visitBaseline(stored, today) {
  if (stored && Array.isArray(stored.ids)) return { ids: new Set(stored.ids), since: null, lastVisit: stored.lastVisit ?? null };
  return { ids: null, since: addDays(today, -(FIRST_VISIT_DAYS - 1)), lastVisit: null };
}

/** 이번 방문 기준 읽기(sessionStorage). 없거나 깨졌으면 null */
export function readVisit(storage, key = VISIT_KEY) {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object') return null;
    if (Array.isArray(v.ids)) return { ids: new Set(stringIds(v.ids)), since: null, lastVisit: typeof v.lastVisit === 'string' ? v.lastVisit : null };
    if (v.ids === null && isYmd(v.since)) return { ids: null, since: v.since, lastVisit: null };
    return null;
  } catch {
    return null;
  }
}

/** 이번 방문 기준 저장. 막혀 있으면 false */
export function writeVisit(storage, baseline, key = VISIT_KEY) {
  try {
    if (!storage) return false;
    storage.setItem(key, JSON.stringify({
      ids: baseline?.ids ? [...baseline.ids] : null, since: baseline?.since ?? null, lastVisit: baseline?.lastVisit ?? null,
    }));
    return true;
  } catch {
    return false;
  }
}

/** 새 소식(NEW)인지: 기준 id 에 없으면 NEW. 처음 방문(ids 없음)이면 since 이후 날짜만 */
export function isNewItem(item, baseline) {
  if (!item || !baseline) return false;
  if (baseline.ids) return !baseline.ids.has(item.id);
  return isYmd(item.date) && Boolean(baseline.since) && item.date >= baseline.since;
}

// --- 새 소식(feed) ------------------------------------------------------------

export const FEED_KINDS = ['공고', '접수', '뉴스', '일정', '단계'];
export const FEED_KIND_CLASS = { 공고: 'k-notice', 접수: 'k-apply', 뉴스: 'k-news', 일정: 'k-plan', 단계: 'k-stage' };
// 블록 없이 지구 전체에 걸린 소식을 고르는 값('#t=…&b=지구전체')
export const WHOLE_TOWN = '지구전체';

/**
 * projects.json 의 feed 를 화면용으로: id·날짜·종류·제목이 맞는 항목만(같은 id 는 처음 것만), 출처 주소는 http(s)만.
 * 최근 날짜 먼저, 같은 날은 원래 순서.
 */
export function cleanFeed(list) {
  const seen = new Set();
  return entriesOf(list).flatMap((f, i) => {
    const id = typeof f.id === 'string' || typeof f.id === 'number' ? String(f.id) : '';
    const title = textOrNull(f.title);
    if (!id || seen.has(id) || !isYmd(f.date) || !FEED_KINDS.includes(f.kind) || !title) return [];
    seen.add(id);
    const src = f.source && typeof f.source === 'object' ? f.source : {};
    return [{
      id, storyId: textOrNull(f.storyId), date: f.date, kind: f.kind, title, i,
      projectId: f.projectId === null || f.projectId === undefined ? null : String(f.projectId),
      block: textOrNull(f.block),
      rental: f.rental === true,
      source: {
        title: textOrNull(src.title),
        url: safeHttpUrl(src.url),
        date: textOrNull(src.date),
        outlet: textOrNull(src.outlet),
        local: src.local === true,
        provider: src.provider === NAVER_PROVIDER ? NAVER_PROVIDER : null,
      },
    }];
  }).sort((a, b) => b.date.localeCompare(a.date) || a.i - b.i).map(({ i, ...f }) => f);
}

// 네이버 뉴스 검색으로 찾은 관련 소식의 source.provider(파이프라인 feed.js NAVER_PROVIDER)
export const NAVER_PROVIDER = 'naver';

/** 네이버 관련 소식인지(제목은 언론사 제목 그대로, 출처에 '검색: NAVER' 표시) */
export const isNaverItem = (item) => item?.source?.provider === NAVER_PROVIDER;

/**
 * 화면에 보일 소식: 네이버 관련 소식은 today 기준 NEWS_SHOW_DAYS(21)일 안(그날 포함, 미래 제외)만 남긴다.
 * 파이프라인은 14일 안의 기사만 싣지만, 빌드가 멈춰 예전 배포가 오래 남아도 약관의 보관 한도가 지난 기사는 숨긴다(newsItems 와 같은 기준).
 * 그 밖의 소식(공고·일정·손으로 고른 기사 등)은 그대로.
 */
export function visibleFeed(feed, today) {
  const cutoff = ymdDaysBefore(today, NEWS_SHOW_DAYS);
  return (Array.isArray(feed) ? feed : []).filter((f) => !isNaverItem(f) || (cutoff !== null && f.date >= cutoff && f.date <= today));
}

/**
 * 블록 카드 아래 '최근 …' 줄. items 는 그 블록 소식(최신순). 네이버 기사 제목은 출처 표시 없이 보이지 않도록
 * 네이버가 아닌 가장 최근 소식의 제목을 쓰고, 네이버 기사뿐이면 제목 없이 '최근 11.10 뉴시스 기사 (검색: NAVER)'.
 */
export function blockLatestText(items, today) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return '아직 모은 소식 없음';
  const own = list.find((f) => !isNaverItem(f));
  if (own) return `최근 ${shortDate(own.date, today)} ${own.title}`;
  const first = list[0];
  const outlet = textOrNull(first.source?.title);
  return `최근 ${shortDate(first.date, today)} ${outlet ? `${outlet} ` : ''}기사 (${NEWS_CREDIT})`;
}

/** 소식의 블록(비교용 key): 'A9·A11' → ['A9', 'A11'], 블록이 없으면 [] */
export function feedBlocks(item) {
  return String(item?.block ?? '').split(/[·,/]/).map((b) => blockKey(b)).filter(Boolean);
}

// 같은 블록 이름에 분양 줄과 임대 줄이 함께 있을 때 임대 쪽 선택 값의 꼬리('A-1 임대')
export const RENTAL_SUFFIX = ' 임대';

function selParts(value) {
  const s = String(value ?? '');
  const rental = s.endsWith(RENTAL_SUFFIX);
  return { key: blockKey(rental ? s.slice(0, -RENTAL_SUFFIX.length) : s), rental };
}

/** 분양 줄과 임대 줄이 함께 있는 블록 key 들(예: 구리갈매역세권 A-1 신혼희망타운·행복주택) */
export function splitBlocks(rows) {
  const kinds = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const key = blockKey(r.block);
    kinds.set(key, (kinds.get(key) ?? 0) | (r.rental ? 2 : 1));
  }
  return new Set([...kinds].filter(([, v]) => v === 3).map(([k]) => k));
}

/** 블록 줄의 거르기 값: 보통은 블록 이름, 분양·임대가 함께 있는 블록의 임대 줄이면 'A-1 임대' */
export function blockSel(row, split = new Set()) {
  return row?.rental && split.has(blockKey(row.block)) ? `${row.block}${RENTAL_SUFFIX}` : String(row?.block ?? '');
}

/** 같은 블록 선택인지('지구전체'는 글자 그대로, 블록은 blockKey 와 임대 꼬리로) */
export function sameBlock(a, b) {
  if (!a || !b) return !a && !b;
  if (a === WHOLE_TOWN || b === WHOLE_TOWN) return a === b;
  const x = selParts(a);
  const y = selParts(b);
  return x.key === y.key && x.rental === y.rental;
}

/**
 * 블록 거르기에 맞는지: block 이 없으면 모두, '지구전체'면 블록 없는 소식만, 그 밖은 그 블록이 들어 있는 소식.
 * 분양·임대가 함께 있는 블록(split)이면 소식의 rental 로 한쪽만 고른다('A-1' 은 분양, 'A-1 임대' 는 임대).
 */
export function inBlock(item, block, split = null) {
  if (!block) return true;
  const blocks = feedBlocks(item);
  if (block === WHOLE_TOWN) return blocks.length === 0;
  const { key, rental } = selParts(block);
  if (!blocks.includes(key)) return false;
  return !split?.has(key) || (item?.rental === true) === rental;
}

/** 출처 글자 '메트로신문 2026-11-03'. 낸 곳: outlet → 제목 끝 괄호 → 짧은 제목(20자까지) → 주소 호스트 */
export function feedSourceLabel(source) {
  const title = textOrNull(source?.title);
  const url = safeHttpUrl(source?.url);
  const outlet = textOrNull(source?.outlet)
    ?? (/\(([^()]+)\)\s*$/.exec(title ?? '')?.[1]?.trim() || null)
    ?? (title && title.length <= 20 ? title : null)
    ?? (url ? new URL(url).hostname.replace(/^(www|m)\./, '') : '출처');
  const date = textOrNull(source?.date);
  return date && !outlet.includes(date) ? `${outlet} ${date}` : outlet;
}

// --- 공고 단계·접수 중 ---------------------------------------------------------

/**
 * 공고명에서 블록 이름: '구리갈매역세권 B-1블록 …' → 'B-1', '(A-2BL)' → 'A-2', '하남교산 A2 푸르지오' → 'A2'. 없으면 null.
 * 영문 1~2자 + 숫자(가운데 '-' 허용) 뒤가 BL·블록·영숫자 아닌 글자·끝일 때만(파이프라인 feed.js parseBlock 과 같은 규칙)
 */
export function noticeBlock(name) {
  const value = String(name ?? '').toUpperCase().replace(/\s+/g, ' ');
  const m = /(?<![0-9A-Z-])([A-Z]{1,2}-?\d{1,3}(?:-\d+)?)(?=BL|블록|[^0-9A-Z-]|$)/.exec(value);
  return m ? m[1] : null;
}

export const isAfterStage = (name) => /당첨|발표|계약/.test(String(name ?? ''));

/** '1순위 해당' → '1순위', '1순위 경기' → '1순위', '2순위 기타지역' → '2순위' (짧은 단계 이름) */
export function stageShort(name) {
  return String(name ?? '').replace(/\s*(해당|기타|경기|서울|인천)(지역)?\s*$/, '').trim();
}

/** 공고의 접수 단계(당첨자 발표·계약 빼고) [{ name, start, end }]. 시작일이 날짜인 것만, 시작 순 */
export function receptionStages(notice) {
  return entriesOf(notice?.stages)
    .filter((s) => textOrNull(s.name) && !isAfterStage(s.name) && isYmd(s.start))
    .map((s) => ({ name: s.name.trim(), start: s.start, end: isYmd(s.end) && s.end >= s.start ? s.end : s.start }))
    .sort((a, b) => a.start.localeCompare(b.start));
}

/**
 * 오늘 접수 중인 공고: 접수 단계 하나가 오늘에 걸치면.
 * [{ project, notice, block, stage(지금 단계), start, end(마지막 접수일), rental, winnerDate }] 마지막 접수일 빠른 순
 */
export function receivingNow(projects, today) {
  const out = [];
  for (const p of Array.isArray(projects) ? projects : []) {
    for (const n of entriesOf(p?.notices)) {
      const stages = receptionStages(n);
      const now = stages.find((s) => s.start <= today && today <= s.end);
      if (!now) continue;
      out.push({
        project: p, notice: n, block: noticeBlock(n.name), stage: stageShort(now.name), start: now.start,
        end: stages.map((s) => s.end).sort().at(-1), rental: isRentalNotice(n), winnerDate: isYmd(n.winnerDate) ? n.winnerDate : null,
      });
    }
  }
  return out.sort((a, b) => a.end.localeCompare(b.end));
}

// --- 요약판 --------------------------------------------------------------------

export const PLANNED_STATUSES = ['다음 예정(보도)', '계획 보도'];

// --- 청약 일정(달력) ------------------------------------------------------------

export const WINNER_LABEL = '당첨자 발표';

/** projects.json 의 calendar 를 화면용으로: 날짜·이름이 맞는 것만, 날짜 순 */
export function cleanCalendar(list) {
  return entriesOf(list).filter((e) => isYmd(e.date) && textOrNull(e.label)).map((e, i) => ({
    date: e.date, label: e.label.trim(), i,
    projectId: e.projectId === null || e.projectId === undefined ? null : String(e.projectId),
    block: textOrNull(e.block), title: textOrNull(e.title), rental: e.rental === true, url: safeHttpUrl(e.url),
  })).sort((a, b) => a.date.localeCompare(b.date) || a.i - b.i).map(({ i, ...e }) => e);
}

// --- 지구(블록별 분양) -----------------------------------------------------------

// 지구 카드·지구 화면의 블록 묶음(막대와 개수). 순서는 막대 순서
export const TOWN_GROUPS = [
  { key: 'sold', label: '분양 끝남' },
  { key: 'live', label: '접수 중' },
  { key: 'plan', label: '다음 예정' },
  { key: 'late', label: '예정 지남' },
  { key: 'approved', label: '사업승인·착공' },
  { key: 'other', label: '임대·기타' },
];

/** 블록 줄(blockRows)의 묶음 key. 접수 중은 임대여도 접수 중, 그 밖의 임대 줄은 임대·기타 */
export function townGroupOf(row) {
  const s = row?.status;
  if (s === BLOCK_LIVE) return 'live';
  if (row?.rental === true) return 'other';
  if (s === '본청약 공고') return 'sold';
  if (PLANNED_STATUSES.includes(s)) return 'plan';
  if (s === BLOCK_PLAN_PASSED) return 'late';
  if (s === '사업승인' || s === '착공') return 'approved';
  return 'other';
}

/** 묶음별 줄 수 [{ key, label, n }] (0 은 뺌) */
export function townGroupCounts(rows) {
  return TOWN_GROUPS.map((g) => ({ ...g, n: (Array.isArray(rows) ? rows : []).filter((r) => townGroupOf(r) === g.key).length }))
    .filter((g) => g.n > 0);
}

/**
 * 블록 카드의 작은 진행 단계 [{ label, date, state: 'done' | 'now' | 'next' | 'late' }]:
 * 경과(사전청약·본청약·접수 중) → 사업승인·착공·보도 → 아직 공고가 없으면 다음 단계(예정 시기 또는 '미정').
 */
export function blockSteps(row) {
  const r = row ?? {};
  const steps = (Array.isArray(r.timeline) ? r.timeline : []).map((t) => (t.stage === BLOCK_LIVE
    ? { label: '접수 중', date: `~${String(t.date).slice(5)}`, state: 'now' }
    : { label: r.rental && t.stage === '본청약' ? '공고' : t.stage, date: t.date, state: 'done' }));
  const s = r.status;
  if ((s === '사업승인' || s === '착공') && r.date) steps.push({ label: s, date: r.date, state: 'done' });
  if (r.plan) steps.push({ label: '보도', date: r.plan.source?.date ?? r.date ?? '', state: 'done' });
  else if (s === '계획 보도' && r.date) steps.push({ label: '보도', date: r.date, state: 'done' });
  if (![BLOCK_LIVE, '본청약 공고', '임대 공고'].includes(s)) {
    const pre = steps.some((x) => x.label === PRE_SUBSCRIPTION);
    steps.push({
      label: pre ? '본청약' : '공고',
      date: r.plan?.expected ? `${r.plan.expected} 예정` : '미정',
      state: s === BLOCK_PLAN_PASSED ? 'late' : 'next',
    });
  }
  return steps;
}

/** 블록별 분양 지구로 보여 줄 사업인지(지구 화면) */
/** 지구 화면(#t=)으로 볼 사업: 블록별 분양 지구, 또는 출처가 있는 블록이 있는 공공주택지구(광명시흥처럼 분양 전이어도 블록이 정해진 곳) */
export const isTownView = (project) => isBlockTownProject(project)
  || (project?.kind === '공공주택지구' && entriesOf(project?.blocks).length > 0);

/** 관심 지구 목록(watchlist): 이름이 있는 것만 { name, kind, region, tracked, projectId } */
export function cleanWatchlist(list) {
  return entriesOf(list).filter((w) => textOrNull(w.name)).map((w) => ({
    name: w.name.trim(), kind: textOrNull(w.kind) ?? '', region: textOrNull(w.region) ?? '',
    tracked: w.tracked === true, projectId: w.tracked === true && w.projectId !== null && w.projectId !== undefined ? String(w.projectId) : null,
  }));
}

/**
 * 지역 브리핑(projects.json의 briefs[구 이름 | 지구 사업 id]) 한 건을 화면 형태로 고른다. 형식이 틀리면 null.
 * { eyebrow: '지역 브리핑 · 2026-11-11', headline, paras: [[{ text, bold, note }]], foot: [{ n, label, url }], basis }
 * - 조각은 { t, b?, note? }. note 조각의 t 는 각주 번호이고 foot 안의 번호일 때만 남긴다.
 * - 각주 주소는 safeHttpUrl 을 거친다(아니면 글자만).
 */
export function briefView(brief, generatedAt) {
  if (!brief || typeof brief !== 'object' || !textOrNull(brief.headline)) return null;
  const foot = entriesOf(brief.foot).filter((f) => textOrNull(f.label))
    .map((f, i) => ({ n: i + 1, label: f.label.trim(), url: safeHttpUrl(f.url) }));
  const paras = (Array.isArray(brief.paras) ? brief.paras : []).map((para) => entriesOf(para).flatMap((seg) => {
    if (typeof seg.t !== 'string' || !seg.t) return [];
    if (seg.note === true) {
      const n = Number(seg.t);
      return Number.isInteger(n) && n >= 1 && n <= foot.length ? [{ text: String(n), bold: false, note: true }] : [];
    }
    return [{ text: seg.t, bold: seg.b === true, note: false }];
  })).filter((para) => para.some((seg) => !seg.note && seg.text.trim()));
  const date = parseStamp(generatedAt)?.date ?? null;
  return {
    eyebrow: date ? `지역 브리핑 · ${date}` : '지역 브리핑',
    headline: brief.headline.trim(),
    paras,
    foot,
    basis: textOrNull(brief.basis),
  };
}

/** 사업 화면·지구 화면 주소: 지구 화면으로 보는 사업(isTownView)은 '#t=…'(블록이 있으면 '&b=…'), 그 밖은 '#p=…' */
export function linkFor(project, { block = null } = {}) {
  if (!project) return '';
  return isTownView(project) ? hashFor({ town: project.id, block }) : hashFor({ id: project.id });
}

/**
 * 해시 → 화면 { kind: 'main' | 'schedule' | 'news' } | { kind: 'region', district, section } | { kind: 'list', district } | { kind: 'all', district, stage }
 * | { kind: 'town', id, block } | { kind: 'project', id } | { kind: 'rent', id(고른 공고, 없으면 null) }.
 * isTown(id) 가 참인 사업은 '#p=' 로 와도 지구 화면, 지구 화면으로 보지 않는 사업(isTownView 가 거짓)의 '#t=' 는 사업 화면.
 */
export function routeOf(parsed, isTown = () => false) {
  const p = parsed ?? {};
  if (p.town) return isTown(p.town) ? { kind: 'town', id: p.town, block: p.block ?? null } : { kind: 'project', id: p.town };
  if (p.id) return isTown(p.id) ? { kind: 'town', id: p.id, block: null } : { kind: 'project', id: p.id };
  if (p.rent !== undefined) return { kind: 'rent', id: p.rent || null };
  const district = p.district ?? null;
  if (p.page === 'schedule' || p.page === 'news') return { kind: p.page };
  if (p.page === 'region/list') return { kind: 'list', district };
  if (p.page === 'region/all') return { kind: 'all', district, stage: p.stage ?? null };
  if (p.page || district) return { kind: 'region', district, section: p.page === 'region/towns' ? 'towns' : null };
  return { kind: 'main' };
}

// --- 머리말: 수집 시각·새 소식 수·검색 --------------------------------------------

// 지도는 하루 두 번(07:00·19:00 KST) 다시 만든다(.github/workflows/chungyak-map.yml)
export const COLLECT_HOURS = Object.freeze([7, 19]);

/** now 뒤의 가장 가까운 수집 시각(KST) { date: 'YYYY-MM-DD', time: 'HH:mm' }. 정각이면 그다음 */
export function nextCollection(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const date = kst.toISOString().slice(0, 10);
  const minutes = kst.getUTCHours() * 60 + kst.getUTCMinutes();
  const hour = COLLECT_HOURS.find((hh) => minutes < hh * 60);
  if (hour !== undefined) return { date, time: `${String(hour).padStart(2, '0')}:00` };
  return { date: addDays(date, 1), time: `${String(COLLECT_HOURS[0]).padStart(2, '0')}:00` };
}

/** 머리말 수집 줄: '11-11 07:00 수집, 다음 19:00'. 수집 시각을 모르면 '수집 시각 정보 없음' */
export function stampLine(generatedAt, now = new Date()) {
  const when = stampLabel(generatedAt);
  return when ? `${when} 수집, 다음 ${nextCollection(now).time}` : '수집 시각 정보 없음';
}

/** 한글 등 입력기 조합 중의 키(조합을 끝내는 Enter 포함)인지. 이때는 검색 단축키를 쓰지 않는다 */
export function isComposingKey(e) {
  return e?.isComposing === true || e?.keyCode === 229;
}

// 검색 결과 수 알림: 이만큼 입력이 멈췄을 때, 수가 바뀐 경우만
export const SEARCH_ANNOUNCE_MS = 300;

// 검색 결과 묶음과 묶음마다 먼저 보일 수. 이 수만큼 채운 뒤 남은 자리는 같은 순서로 더 채운다(모두 SEARCH_MAX 안)
export const SEARCH_GROUPS = Object.freeze([['신도시', 3], ['블록', 4], ['사업', 5], ['소식', 3]]);
export const SEARCH_MAX = 8;
// 검색에 넣는 소식: 네이버가 아닌 손으로 고른 기사·공고·일정
const SEARCH_FEED_KINDS = ['뉴스', '공고', '일정'];

/** 검색 비교값: 공백을 빼고 소문자로, 영문과 숫자 사이 '-'는 뺀다('A-2' = 'a2'). 숫자 사이 '-'('세운3-8')는 둔다 */
export function searchKey(value) {
  return normalizeText(value).replace(/(?<=[a-z])-(?=\d)/g, '');
}

/**
 * 이력 제목에 블록 이름이 이미 있는지('남양주왕숙2 A03'은 A-3, '카이브 유보라(AC4BL)'는 AC4). 블록 번호 앞자리 0은 무시한다.
 * 파이프라인 briefs.js titleHasBlock 과 같은 규칙
 */
export function titleHasBlock(title, block) {
  if (!textOrNull(title) || !textOrNull(block)) return false;
  const plain = (value) => blockKey(value).replace(/^([A-Z]+)0+(?=\d)/, '$1');
  const want = plain(block);
  return String(title).split(/[\s()[\],·/]+/).some((word) => /^[A-Za-z]{1,2}-?\d/.test(word) && plain(word) === want);
}

// 블록 줄의 단지 이름: 같은 블록(분양/임대 같은 쪽) 이력 중 제목이 있는 가장 늦은 것.
// 제목에 블록 이름이나 지구 이름이 들어 있으면('남양주왕숙 A-01') 검색 줄에 이름이 겹치므로 쓰지 않는다(유형으로)
function blockTitle(project, row) {
  const key = blockKey(row.block);
  const town = normalizeText(project.name);
  return entriesOf(project.history).filter((e) => blockKey(e.block) === key && (e.rental === true) === row.rental && textOrNull(e.title))
    .map((e) => e.title.trim())
    .filter((t) => !titleHasBlock(t, row.block) && !(town && normalizeText(t).includes(town)))
    .at(-1) ?? null;
}

/**
 * 검색 대상 목록(자료가 바뀔 때 한 번 만든다). townText(지구)는 신도시 줄 오른쪽 글(다음 분양 계획). 항목은 { group, label, meta, key(검색 비교값), exact(딱 맞는 이름들), href }.
 * - 신도시: 공공주택지구 이름 → 지구(사업) 화면
 * - 블록: 지구 화면으로 보는 지구의 블록 줄(블록·단지 이름·유형) → 지구 화면의 그 블록('&b=')
 * - 사업: 서울 정비사업(이름·구·동·주소) → 사업 화면
 * - 소식: 네이버가 아닌 소식(손으로 고른 기사·공고·일정) → 그 사업(지구는 첫 블록)
 */
export function buildSearchIndex(projects, feed, { today, townText = () => '' } = {}) {
  const list = (Array.isArray(projects) ? projects : []).filter((p) => p && p.id !== undefined && p.id !== null);
  const byId = new Map(list.map((p) => [String(p.id), p]));
  const out = [];
  for (const p of list.filter((x) => x.kind === '공공주택지구')) {
    out.push({
      group: '신도시',
      label: p.name ?? '',
      meta: townText(p),
      key: searchKey([p.name, p.region, p.district, shortDistrict(p.district)].filter(Boolean).join(' ')),
      exact: [searchKey(p.name)],
      href: linkFor(p),
    });
    if (!isTownView(p)) continue;
    const rows = blockRows(p, today);
    const split = splitBlocks(rows);
    for (const r of rows) {
      const what = blockTitle(p, r) ?? r.type;
      out.push({
        group: '블록',
        label: [p.name, `${r.block}${r.rental ? ' 임대' : ''}`, what].filter(Boolean).join(' '),
        meta: [r.status, r.date].filter(Boolean).join(' '),
        key: searchKey([p.name, r.block, what, r.type].filter(Boolean).join(' ')),
        exact: [searchKey(r.block), searchKey(blockKey(r.block))],
        href: linkFor(p, { block: blockSel(r, split) }),
      });
    }
  }
  for (const p of list.filter((x) => x.kind !== '공공주택지구')) {
    out.push({
      group: '사업',
      label: p.region === '서울' && p.district ? `${shortDistrict(p.district)} ${p.name ?? ''}` : (p.name ?? ''),
      meta: [p.kind, p.stage].filter(Boolean).join(', '),
      key: searchKey(searchText(p)),
      // 구 이름('강남', '강남구')도 딱 맞는 이름으로 본다: '강남'이면 강남구 사업이 이름에 '강남'이 든 다른 구 사업보다 먼저
      exact: [searchKey(p.name), searchKey(p.district), searchKey(shortDistrict(p.district))].filter(Boolean),
      href: linkFor(p),
    });
  }
  for (const f of entriesOf(feed)) {
    if (isNaverItem(f) || !SEARCH_FEED_KINDS.includes(f.kind) || !textOrNull(f.title)) continue;
    const p = byId.get(String(f.projectId));
    if (!p) continue;
    const first = textOrNull(f.block) ? f.block.split(/[·,/]/)[0].trim() : null;
    let block = null;
    if (first && isTownView(p)) block = f.rental && splitBlocks(blockRows(p, today)).has(blockKey(first)) ? `${first}${RENTAL_SUFFIX}` : first;
    out.push({
      group: '소식',
      label: f.title.trim(),
      meta: [p.name, isYmd(f.date) ? f.date.slice(5) : null].filter(Boolean).join(' '),
      key: searchKey([f.title, p.name, f.block].filter(Boolean).join(' ')),
      exact: [],
      href: linkFor(p, { block }),
    });
  }
  return out;
}

/**
 * 검색: 검색 비교값에 질의가 들어 있는 항목을 묶음 순서(신도시·블록·사업·소식)로 최대 max개.
 * 묶음 안에서는 이름이 딱 맞는 것, 이름이 질의로 시작하는 것, 나머지 순(같으면 목록 순서).
 * 자리는 차례로 채운다: 1) 결과가 있는 묶음마다 한 자리, 2) 묶음별 기본 수(SEARCH_GROUPS)까지, 3) 남은 자리를 묶음 순서로.
 * 늘 합계를 세며 채우므로 뒤 묶음도 자리를 잃지 않는다.
 */
export function searchAll(index, query, max = SEARCH_MAX) {
  const q = searchKey(query);
  if (!q || max <= 0) return [];
  const groups = SEARCH_GROUPS.map(([group, quota]) => {
    const hits = entriesOf(index).map((e, i) => ({ e, i })).filter(({ e }) => e.group === group && String(e.key).includes(q))
      .map(({ e, i }) => {
        const exact = Array.isArray(e.exact) ? e.exact : [];
        let rank = 2;
        if (exact.includes(q)) rank = 0;
        else if (exact.some((x) => String(x).startsWith(q))) rank = 1;
        return { e, i, rank };
      })
      .sort((a, b) => a.rank - b.rank || a.i - b.i)
      .map((x) => x.e);
    return { quota, hits, take: 0 };
  });
  let total = 0;
  const fill = (limit) => {
    for (const g of groups) {
      while (total < max && g.take < Math.min(limit(g), g.hits.length)) {
        g.take += 1;
        total += 1;
      }
    }
  };
  fill(() => 1);
  fill((g) => g.quota);
  fill((g) => g.hits.length);
  return groups.flatMap((g) => g.hits.slice(0, g.take));
}
