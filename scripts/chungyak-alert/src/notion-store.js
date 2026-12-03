import { GRADE, GRADE_COLORS, gradeFromStatus, gradeFromStored, statusFromStored, weakAlertFromStored } from './grade.js';
import { statusFor } from './reception.js';
import { AppError, defaultSleep, fetchWithRetry, firstStageDate, safeHttpUrl } from './util.js';

const API = 'https://api.notion.com/v1';
const VERSION = '2022-06-28';
const MIN_INTERVAL_MS = 350;
export const STATE_PREFIX = '청약 배치 상태';

const P = {
  name: '주택명',
  key: '고유 키',
  type: '유형',
  region: '공급지역',
  address: '주소',
  start: '접수 시작일',
  end: '접수 종료일',
  special: '특별공급 접수일',
  rank1: '1순위 접수일',
  rank2: '2순위 접수일',
  winner: '당첨자발표일',
  topPrice: '최고 분양가',
  averagePrice: '평균 분양가',
  minPrice: '최저 분양가',
  modelPrices: '주택형별 분양가',
  judgedArea: '판단 주택형(㎡)',
  receptionStatus: '접수 상태',
  estimate: '추정 시세',
  margin: '안전 마진',
  marginRate: '마진율',
  confidence: '시세 신뢰도',
  walkMinutes: '역 도보(분)',
  recommendTrack: '추천 전형',
  recommendDate: '추천 접수일',
  grade: '청약 등급',
  gradeReason: '등급 사유',
  reason: '판별 근거',
  link: '공고 링크',
  source: '소스',
  collected: '마지막 수집일',
  urgent: '긴급 알림 발송일',
  interest: '관심',
};

// 이전 실행까지 쓰던 속성 이름. 값이 유지되도록 삭제하지 않고 이름만 바꾼다.
const LEGACY = { margin: '예상 차익', marginRate: '차익률', grade: '로또 여부' };
const DEFAULT_COLUMNS = { margin: P.margin, marginRate: P.marginRate, confidence: P.confidence, averagePrice: P.averagePrice, recommendTrack: P.recommendTrack, recommendDate: P.recommendDate, minPrice: P.minPrice, modelPrices: P.modelPrices, judgedArea: P.judgedArea, receptionStatus: P.receptionStatus, grade: P.grade, gradeReason: P.gradeReason };
// 스키마를 읽지 못해 이번 실행의 이름을 모를 때 쓴다. 이 속성들만 빼서 다른 값의 저장을 막지 않는다.
const NO_COLUMNS = { margin: null, marginRate: null, confidence: null, averagePrice: null, recommendTrack: null, recommendDate: null, minPrice: null, modelPrices: null, judgedArea: null, receptionStatus: null, grade: null, gradeReason: null };

const DB_SCHEMA = {
  [P.name]: { title: {} },
  [P.key]: { rich_text: {} },
  [P.type]: { select: {} },
  [P.region]: { select: {} },
  [P.address]: { rich_text: {} },
  [P.start]: { date: {} },
  [P.end]: { date: {} },
  [P.special]: { date: {} },
  [P.rank1]: { date: {} },
  [P.rank2]: { date: {} },
  [P.winner]: { date: {} },
  [P.topPrice]: { number: { format: 'number' } },
  [P.averagePrice]: { number: { format: 'number' } },
  [P.minPrice]: { number: { format: 'number' } },
  [P.modelPrices]: { rich_text: {} },
  [P.judgedArea]: { number: { format: 'number' } },
  [P.receptionStatus]: { select: { options: [{ name: '접수 전' }, { name: '접수 중' }, { name: '마감' }] } },
  [P.estimate]: { number: { format: 'number' } },
  [P.margin]: { number: { format: 'number' } },
  [P.marginRate]: { number: { format: 'percent' } },
  [P.confidence]: { select: { options: [{ name: '상' }, { name: '중' }, { name: '하' }] } },
  [P.walkMinutes]: { number: { format: 'number' } },
  [P.recommendTrack]: { select: {} },
  [P.recommendDate]: { date: {} },
  // 선택지 색은 새로 만들 때와 없는 선택지를 더할 때만 정한다(ensureGradeColumn).
  [P.grade]: { select: { options: Object.values(GRADE).map((name) => ({ name, color: GRADE_COLORS[name] })) } },
  // 등급 사유는 한 줄(100자 안)이다. 없는 DB에는 ensureGradeReasonColumn이 더한다.
  [P.gradeReason]: { rich_text: {} },
  [P.reason]: { rich_text: {} },
  [P.link]: { url: {} },
  [P.source]: { select: {} },
  [P.collected]: { date: {} },
  [P.urgent]: { date: {} },
  [P.interest]: { checkbox: {} },
};

const text = (value) => [{ type: 'text', text: { content: String(value).slice(0, 2000) } }];
const dateProp = (value) => (value ? { date: { start: value } } : undefined);
const numberProp = (value) => (Number.isFinite(value) ? { number: value } : undefined);
const selectProp = (value) => (value ? { select: { name: String(value).replace(/,/g, ' ').slice(0, 100) } } : undefined);
const textProp = (value) => (value ? { rich_text: text(value) } : undefined);

// 이번 판정에 마진이 없고(추정 실패, 조회 실패 등) 추정 값을 지우지도 않는데 저장된 행에 판단 주택형이나 마진이 있으면,
// 최고 분양가는 그 주택형의 값이라 모든 주택형의 최고 분양가로 덮지 않는다. 마진과 판단 주택형을 함께 지우는 것보다 덜 건드리는 쪽이다.
const keepsJudgment = (evaluation, existing) => Boolean(evaluation) && !evaluation.clearMarket && !Number.isFinite(evaluation.margin)
  && (Number.isFinite(existing?.judgedArea) || Number.isFinite(existing?.margin));

// 값이 없는 속성은 보내지 않아 기존 값을 지우지 않는다. 긴급 알림 발송일과 사용자가 입력하는 관심, 역 도보(분)은 여기서 쓰지 않는다.
// 제한 유형은 clearMarket으로 저장된 추정 값을 명시적으로 지운다.
// existing은 저장된 행이다. 공고에 날짜가 없으면 저장된 날짜로 접수 상태를 계산한다(날짜 열도 값이 없으면 저장된 값을 둔다).
// 조회 실패로 이전 판정을 유지한 판정(src/lotto.js의 keepPreviousLotto가 붙인 keptPrevious)은 이번 실행의 시세 값을 쓰지 않는다.
// 최고 분양가, 추정 시세, 안전 마진, 마진율, 시세 신뢰도, 판단 주택형을 보내지 않는다. Notion PATCH는 보내지 않은 속성을 바꾸지 않으므로
// 저장된 값이 남는다. 다 보지 못한 실행의 값이 저장된 마진을 덮으면 다음 실행의 근거 약함 알림 재확인(storedWeakAlert)이 그 값으로 알림을 끊는다.
// 판별 근거와 등급은 쓴다(유지했다는 말과 근거 약함 알림 표시가 판별 근거에 있다).
export function buildProperties(notice, evaluation, today, columns = DEFAULT_COLUMNS, existing = null) {
  const url = safeHttpUrl(notice.url);
  const kept = evaluation?.keptPrevious === true;
  const properties = {
    [P.name]: { title: text(notice.name || notice.key) },
    [P.key]: textProp(notice.key),
    [P.type]: selectProp(notice.typeLabel),
    [P.region]: selectProp(notice.region),
    [P.address]: textProp(notice.address),
    [P.start]: dateProp(notice.overallStart),
    [P.end]: dateProp(notice.overallEnd),
    [P.special]: dateProp(firstStageDate(notice.stages, '특별공급')),
    [P.rank1]: dateProp(firstStageDate(notice.stages, '1순위')),
    [P.rank2]: dateProp(firstStageDate(notice.stages, '2순위')),
    [P.winner]: dateProp(notice.winnerDate),
    [P.topPrice]: kept || keepsJudgment(evaluation, existing) ? undefined : numberProp(evaluation?.topPrice),
    [P.estimate]: kept ? undefined : evaluation?.clearMarket ? { number: null } : numberProp(evaluation?.estimate),
    [P.reason]: textProp(evaluation?.reason),
    [P.link]: url && url.length <= 2000 ? { url } : undefined,
    [P.source]: selectProp(notice.source),
    [P.collected]: dateProp(today),
  };
  // 등급은 main이 정해 evaluation.grade에 둔다. 없으면 로또와 판정 보류만 내부 판정에서 옮기고, 아님은 어느 등급인지 몰라 보내지 않는다.
  // 다시 판정하지 않은 행(evaluation 없음)은 보내지 않아 저장된 옛 값을 그대로 둔다.
  if (columns.grade) properties[columns.grade] = selectProp(evaluation?.grade ?? gradeFromStatus(evaluation?.status));
  // 등급 사유는 이번 실행에서 등급을 정했을 때만 쓴다. 없으면 보내지 않아 저장된 값을 둔다.
  if (columns.gradeReason) properties[columns.gradeReason] = textProp(evaluation?.gradeReason);
  if (columns.margin && !kept) properties[columns.margin] = evaluation?.clearMarket ? { number: null } : numberProp(evaluation?.margin);
  if (columns.marginRate && !kept) properties[columns.marginRate] = evaluation?.clearMarket ? { number: null } : numberProp(evaluation?.marginRate);
  if (columns.confidence && !kept) properties[columns.confidence] = evaluation?.clearMarket ? { select: null } : selectProp(evaluation?.confidence);
  // 공고의 사실이라 제한 유형에서도 지우지 않는다. 값이 없으면 보내지 않아 저장된 값을 둔다.
  if (columns.averagePrice) properties[columns.averagePrice] = numberProp(evaluation?.averagePrice);
  // 최저 분양가와 주택형별 분양가도 공고의 사실이라 제한 유형에서 지우지 않는다. 값이 없으면 보내지 않는다.
  if (columns.minPrice) properties[columns.minPrice] = numberProp(evaluation?.minPrice);
  if (columns.modelPrices) properties[columns.modelPrices] = textProp(evaluation?.modelPrices);
  // 판단 주택형은 안전 마진과 함께 정해지므로 제한 유형처럼 추정 값을 지울 때 같이 지운다.
  if (columns.judgedArea && !kept) properties[columns.judgedArea] = evaluation?.clearMarket ? { number: null } : numberProp(evaluation?.judgedArea);
  // 접수 상태는 공고 날짜로 계산한다. 계산할 수 없으면 보내지 않아 저장된 값을 둔다.
  if (columns.receptionStatus) properties[columns.receptionStatus] = selectProp(statusFor(notice, existing, today));
  // 추천은 프로필이 있을 때만 판정에 들어 있다. 없으면(undefined) 건드리지 않고, 추천이 없으면(null) 지운다.
  if (evaluation && evaluation.recommendation !== undefined) {
    const recommendation = evaluation.recommendation;
    if (columns.recommendTrack) properties[columns.recommendTrack] = recommendation ? selectProp(recommendation.track) : { select: null };
    if (columns.recommendDate) {
      properties[columns.recommendDate] = recommendation
        ? { date: { start: recommendation.date, ...(recommendation.end && recommendation.end > recommendation.date ? { end: recommendation.end } : {}) } }
        : { date: null };
    }
  }
  return Object.fromEntries(Object.entries(properties).filter(([, value]) => value !== undefined));
}

const finiteNumber = (value) => (Number.isFinite(value) ? value : null);

export function parseExistingPage(page) {
  const props = page.properties ?? {};
  // 같은 이름의 다른 타입 속성은 빈 값으로 본다.
  const walk = props[P.walkMinutes]?.number;
  const storedGrade = props[P.grade]?.select?.name ?? props[LEGACY.grade]?.select?.name ?? null;
  return {
    id: page.id,
    key: (props[P.key]?.rich_text ?? []).map((part) => part.plain_text).join(''),
    // 내부 판정. 옛 `로또 여부` 값도 읽는다. 이름 변경이 실패한 DB는 옛 이름의 열에 있다.
    lotto: statusFromStored(storedGrade),
    // 저장된 등급. 옛 값은 알 수 있는 만큼만 옮긴다(src/grade.js).
    grade: gradeFromStored(storedGrade),
    // 저장된 등급 사유. 표시용이라 판정에는 쓰지 않는다.
    gradeReason: (props[P.gradeReason]?.rich_text ?? []).map((part) => part.plain_text).join('') || null,
    // 근거 약함·큰 마진 알림 대상이었는지. 열을 늘리지 않고 판별 근거의 표시로 읽는다(src/grade.js의 weakAlertFromStored).
    weakEvidenceAlert: weakAlertFromStored(storedGrade, (props[P.reason]?.rich_text ?? []).map((part) => part.plain_text).join('')),
    urgentDate: props[P.urgent]?.date?.start?.slice(0, 10) ?? null,
    end: props[P.end]?.date?.start?.slice(0, 10) ?? null,
    start: props[P.start]?.date?.start?.slice(0, 10) ?? null,
    // 같은 이름의 다른 타입 속성은 체크로 보지 않는다.
    interest: props[P.interest]?.checkbox === true,
    name: (props[P.name]?.title ?? []).map((part) => part.plain_text).join(''),
    // 임대 정리에 쓴다(src/rental.js).
    typeLabel: props[P.type]?.select?.name ?? null,
    // LH 범위 정리에 쓴다(src/lh-scope.js).
    region: props[P.region]?.select?.name ?? null,
    source: props[P.source]?.select?.name ?? null,
    link: props[P.link]?.url ?? null,
    walkMinutes: Number.isFinite(walk) && walk >= 0 ? walk : null,
    // 같은 이름의 다른 타입 속성은 빈 값으로 본다.
    receptionStatus: props[P.receptionStatus]?.select?.name ?? null,
    // 이미 채운 분양가 사실이 있으면 청약홈 주택형을 다시 조회하지 않는다.
    modelPrices: (props[P.modelPrices]?.rich_text ?? []).map((part) => part.plain_text).join('') || null,
    judgedArea: finiteNumber(props[P.judgedArea]?.number),
    margin: finiteNumber(props[P.margin]?.number ?? props[LEGACY.margin]?.number),
    // 분양가 대비 비율(0.25 = 25%). 저장된 근거 약함·큰 마진 알림 표시를 지금 기준으로 다시 볼 때 쓴다(src/lotto.js의 storedWeakAlert).
    marginRate: finiteNumber(props[P.marginRate]?.number ?? props[LEGACY.marginRate]?.number),
    // LH 행의 접수 시작일을 믿을 수 있는지 가르는 데 쓴다(src/reception.js).
    special: props[P.special]?.date?.start?.slice(0, 10) ?? null,
    rank1: props[P.rank1]?.date?.start?.slice(0, 10) ?? null,
    rank2: props[P.rank2]?.date?.start?.slice(0, 10) ?? null,
    recommendTrack: props[P.recommendTrack]?.select?.name ?? null,
    recommendDate: props[P.recommendDate]?.date?.start?.slice(0, 10) ?? null,
    recommendEnd: props[P.recommendDate]?.date?.end?.slice(0, 10) ?? null,
  };
}

export function createNotionStore({ key, parentPageId, config, sources, fetch, sleep = defaultSleep, minIntervalMs = MIN_INTERVAL_MS }) {
  let databaseId = null;
  let children = [];
  let lastCall = 0;
  // 스토어는 실행마다 하나다. 응답 없는 Notion이 잡 제한 시간을 다 쓰지 않도록 첫 장애 뒤에는 호출하지 않는다.
  let outage = null;
  // 휴지통으로 옮긴 직후의 조회에 남아 있어도 이번 실행에서는 세지 않는다.
  const archivedIds = new Set();
  // 이번 실행에서 쓸 속성 이름. 이름 변경이 실패하면 옛 이름으로 저장해 모든 행이 400으로 실패하지 않게 한다.
  let columns = DEFAULT_COLUMNS;
  const schemaIssues = [];
  // 오류 메일 없이 로그에 건수만 남기는 경고(예: 청약 등급 열과 옛 로또 여부 열이 둘 다 있음).
  const schemaWarnings = [];

  async function request(method, path, body, { idempotent = true, retries = 5 } = {}) {
    if (outage) throw outage;
    const wait = lastCall + minIntervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    try {
      const response = await fetchWithRetry(
        fetch,
        `${API}${path}`,
        {
          method,
          headers: {
            Authorization: `Bearer ${key}`,
            'Notion-Version': VERSION,
            'Content-Type': 'application/json',
          },
          body: body ? JSON.stringify(body) : undefined,
        },
        { kind: 'notion', retries, idempotent, sleep },
      );
      return await response.json();
    } catch (error) {
      if (error.kind === 'notion_timeout' || error.kind === 'notion_network') outage = error;
      // 본문을 읽다 멈춘 경우는 fetchWithRetry를 지난 뒤라 여기서 따로 잡는다.
      else if (error?.name === 'TimeoutError') outage = new AppError('notion_timeout');
      throw outage ?? error;
    }
  }

  async function listChildren() {
    const blocks = [];
    let cursor;
    do {
      const query = new URLSearchParams({ page_size: '100' });
      if (cursor) query.set('start_cursor', cursor);
      const page = await request('GET', `/blocks/${parentPageId}/children?${query}`);
      blocks.push(...page.results);
      cursor = page.has_more ? page.next_cursor : undefined;
    } while (cursor);
    return blocks;
  }

  const createChildPage = (title, childBlocks = []) => request(
    'POST',
    '/pages',
    {
      parent: { page_id: parentPageId },
      properties: { title: { title: text(title) } },
      children: childBlocks,
    },
    { idempotent: false },
  );

  // 기존 DB에 관심 속성이 없을 때만 추가한다. 실패해도 수집과 알림을 막지 않고 다음 실행에서 다시 시도한다.
  // 같은 이름의 다른 타입 속성은 사용자의 것일 수 있어 바꾸지 않는다.
  async function ensureInterestProperty(properties) {
    try {
      if (properties[P.interest]) return;
      await request('PATCH', `/databases/${databaseId}`, { properties: { [P.interest]: DB_SCHEMA[P.interest] } });
    } catch {
      // 위 주석 참고
    }
  }

  async function patchSchema(change, issue) {
    try {
      await request('PATCH', `/databases/${databaseId}`, { properties: change });
      return true;
    } catch {
      schemaIssues.push(issue);
      return false;
    }
  }

  // 옛 이름이 있고 새 이름이 없을 때만 이름을 바꾼다. 있는 속성 위로 바꾸지 않아 두 번 실행해도 같다.
  // 돌려주는 값은 이번 실행에서 쓸 이름이고, 숫자 속성이 하나도 없으면 null이다.
  async function ensureNumberColumn(properties, newName, oldName) {
    const isNumber = (name) => properties[name]?.type === 'number';
    if (isNumber(newName)) return newName;
    if (properties[newName]) return isNumber(oldName) ? oldName : null;
    if (isNumber(oldName)) {
      const renamed = await patchSchema({ [oldName]: { name: newName } }, 'notion_rename_failed');
      return renamed ? newName : oldName;
    }
    const added = await patchSchema({ [newName]: DB_SCHEMA[newName] }, 'notion_property_add_failed');
    return added ? newName : null;
  }

  async function ensureConfidenceColumn(properties) {
    const property = properties[P.confidence];
    if (property) return property.type === 'select' ? P.confidence : null;
    const added = await patchSchema({ [P.confidence]: DB_SCHEMA[P.confidence] }, 'notion_property_add_failed');
    return added ? P.confidence : null;
  }

  // 사용자가 입력하는 열이다. 없을 때만 추가하고, 같은 이름의 다른 타입 속성은 건드리지 않는다.
  // 배치가 쓰는 열이다. 없을 때만 추가하고, 같은 이름의 다른 타입 속성은 건드리지 않고 쓰지도 않는다.
  async function ensureTypedColumn(properties, name, type) {
    const property = properties[name];
    if (property) return property.type === type ? name : null;
    const added = await patchSchema({ [name]: DB_SCHEMA[name] }, 'notion_property_add_failed');
    return added ? name : null;
  }

  // 배치가 쓰는 숫자 열이다. 없을 때만 추가하고, 같은 이름의 다른 타입 속성은 건드리지 않고 쓰지도 않는다.
  async function ensureAveragePriceColumn(properties) {
    const property = properties[P.averagePrice];
    if (property) return property.type === 'number' ? P.averagePrice : null;
    const added = await patchSchema({ [P.averagePrice]: DB_SCHEMA[P.averagePrice] }, 'notion_property_add_failed');
    return added ? P.averagePrice : null;
  }

  // 없는 등급 선택지를 색과 함께 더한다. 기존 선택지는 id, name, color 그대로 모두 보낸다(빠뜨리면 Notion이 지운다).
  // 등급 선택지가 모두 있으면 보내지 않아 사용자가 바꾼 색을 되돌리지 않는다. 실패해도 쓰기는 막지 않는다(색이 없을 뿐 Notion이 선택지를 만든다).
  async function addGradeOptions(property) {
    const existing = property.select?.options ?? [];
    const known = new Set(existing.map((option) => option.name));
    const missing = Object.values(GRADE).filter((name) => !known.has(name));
    if (missing.length === 0) return;
    const kept = existing.map(({ id, name, color }) => ({ ...(id ? { id } : {}), name, ...(color ? { color } : {}) }));
    const added = missing.map((name) => ({ name, color: GRADE_COLORS[name] }));
    await patchSchema({ [P.grade]: { select: { options: [...kept, ...added] } } }, 'notion_grade_options_failed');
  }

  // 이름 변경 요청이 실패했을 때 스키마를 다시 읽는다. 요청이 실제로는 적용됐는데 응답이나 재시도(이름 겹침 400)가 실패했을 수 있어,
  // 실패한 응답만 보고 옛 이름으로 쓰면 없는 열에 쓰게 된다. 다시 읽지 못하면 null이다.
  async function rereadProperties() {
    try {
      const database = await request('GET', `/databases/${databaseId}`);
      return database.properties ?? {};
    } catch {
      return null;
    }
  }

  // 청약 등급 열. 옛 `로또 여부`(선택 속성)만 있으면 그 속성의 이름을 바꿔 값과 id를 유지하고, 둘 다 없으면 새로 만든다.
  // 새 이름이 이미 있으면 옛 열은 건드리지 않는다. 이름 변경이 실패하면 스키마를 다시 읽어 실제로 있는 이름으로 쓴다(다시 읽지 못하면 이번 실행은 쓰지 않는다).
  // 같은 이름의 다른 타입 속성은 건드리지 않고 쓰지도 않는다. 없는 열이나 다른 타입 열에 쓰면 모든 행이 400이 되므로
  // 그때는 이 열만 빼고 저장하고 notion_grade_column_missing을 오류로 남긴다.
  async function ensureGradeColumn(properties) {
    const current = properties[P.grade];
    if (current) {
      if (current.type !== 'select') {
        schemaIssues.push('notion_grade_column_missing');
        return null;
      }
      // 옛 열이 함께 남아 있으면 건드리지 않고 건수만 남긴다(운영자가 지울 수 있다).
      if (properties[LEGACY.grade]) schemaWarnings.push('notion_lotto_column_both');
      await addGradeOptions(current);
      return P.grade;
    }
    const legacy = properties[LEGACY.grade];
    if (legacy?.type === 'select') {
      const renamed = await patchSchema({ [LEGACY.grade]: { name: P.grade } }, 'notion_rename_failed');
      if (!renamed) {
        const fresh = await rereadProperties();
        if (!fresh) return null;
        if (fresh[P.grade]?.type === 'select') return P.grade;
        return fresh[LEGACY.grade]?.type === 'select' ? LEGACY.grade : null;
      }
      await addGradeOptions(legacy);
      return P.grade;
    }
    const added = await patchSchema({ [P.grade]: DB_SCHEMA[P.grade] }, 'notion_property_add_failed');
    return added ? P.grade : null;
  }

  // 등급 사유 열(rich_text). 표시용 열이라 문제가 있어도 오류 메일 없이 soft 경고만 남기고 이번 실행은 이 열만 빼고 쓴다.
  // 같은 이름의 다른 타입 속성은 건드리지 않고 쓰지도 않는다(notion_grade_reason_mistyped). 없으면 더하고, 더하지 못하면 쓰지 않는다
  // (notion_grade_reason_add_failed). 없는 열이나 다른 타입 열에 쓰면 모든 행이 400이 되기 때문이다.
  async function ensureGradeReasonColumn(properties) {
    const property = properties[P.gradeReason];
    if (property) {
      if (property.type === 'rich_text') return P.gradeReason;
      schemaWarnings.push('notion_grade_reason_mistyped');
      return null;
    }
    try {
      await request('PATCH', `/databases/${databaseId}`, { properties: { [P.gradeReason]: DB_SCHEMA[P.gradeReason] } });
      return P.gradeReason;
    } catch {
      schemaWarnings.push('notion_grade_reason_add_failed');
      return null;
    }
  }

  async function ensureWalkProperty(properties) {
    if (properties[P.walkMinutes]) return;
    await patchSchema({ [P.walkMinutes]: DB_SCHEMA[P.walkMinutes] }, 'notion_property_add_failed');
  }

  // 스키마는 한 번만 읽는다. 읽기나 변경이 실패해도 수집과 알림을 막지 않는다.
  async function ensureProperties() {
    let properties;
    try {
      const database = await request('GET', `/databases/${databaseId}`);
      properties = database.properties ?? {};
    } catch {
      columns = NO_COLUMNS;
      schemaIssues.push('notion_schema_read_failed');
      // 등급 사유 열도 이번 실행에서는 쓰지 않는다(soft 경고).
      schemaWarnings.push('notion_grade_reason_unavailable');
      return;
    }
    columns = {
      margin: await ensureNumberColumn(properties, P.margin, LEGACY.margin),
      marginRate: await ensureNumberColumn(properties, P.marginRate, LEGACY.marginRate),
      confidence: await ensureConfidenceColumn(properties),
      averagePrice: await ensureAveragePriceColumn(properties),
      recommendTrack: await ensureTypedColumn(properties, P.recommendTrack, 'select'),
      recommendDate: await ensureTypedColumn(properties, P.recommendDate, 'date'),
      // 분양가 사실과 접수 상태 열. 없을 때만 추가하고, 같은 이름의 다른 타입 속성은 건드리지 않고 쓰지도 않는다.
      minPrice: await ensureTypedColumn(properties, P.minPrice, 'number'),
      modelPrices: await ensureTypedColumn(properties, P.modelPrices, 'rich_text'),
      judgedArea: await ensureTypedColumn(properties, P.judgedArea, 'number'),
      receptionStatus: await ensureTypedColumn(properties, P.receptionStatus, 'select'),
      grade: await ensureGradeColumn(properties),
      gradeReason: await ensureGradeReasonColumn(properties),
    };
    await ensureWalkProperty(properties);
    await ensureInterestProperty(properties);
  }

  return {
    async init({ createMissing = true } = {}) {
      children = await listChildren();
      const { databaseTitle, sourcesPageTitle } = config.notion;
      const database = children.find((block) => block.type === 'child_database' && block.child_database?.title === databaseTitle);
      if (!createMissing) {
        if (!database) throw new AppError('notion_database_missing');
        databaseId = database.id;
        return;
      }
      if (database) {
        databaseId = database.id;
        await ensureProperties();
      } else {
        const created = await request(
          'POST',
          '/databases',
          { parent: { page_id: parentPageId }, title: text(databaseTitle), properties: DB_SCHEMA },
          { idempotent: false },
        );
        databaseId = created.id;
      }
      const hasSourcesPage = children.some((block) => block.type === 'child_page' && block.child_page?.title === sourcesPageTitle);
      if (!hasSourcesPage) {
        await createChildPage(
          sourcesPageTitle,
          sources.map((line) => ({
            object: 'block',
            type: 'bulleted_list_item',
            bulleted_list_item: { rich_text: text(line) },
          })),
        );
      }
    },

    async loadExisting() {
      const existing = new Map();
      let cursor;
      do {
        const page = await request('POST', `/databases/${databaseId}/query`, {
          page_size: 100,
          ...(cursor ? { start_cursor: cursor } : {}),
        });
        for (const row of page.results) {
          if (row.archived || row.in_trash || archivedIds.has(row.id)) continue;
          const parsed = parseExistingPage(row);
          if (parsed.key) existing.set(parsed.key, parsed);
        }
        cursor = page.has_more ? page.next_cursor : undefined;
      } while (cursor);
      return existing;
    },

    async upsert(notice, evaluation, existing, today) {
      const properties = buildProperties(notice, evaluation, today, columns, existing);
      if (existing) {
        await request('PATCH', `/pages/${existing.id}`, { properties });
        return existing.id;
      }
      const created = await request(
        'POST',
        '/pages',
        { parent: { database_id: databaseId }, properties },
        { idempotent: false },
      );
      return created.id;
    },

    // 다시 판정하지 않는 저장된 행의 접수 상태만 고친다. 다른 열은 보내지 않는다.
    // 이번 실행에서 쓸 수 있는 열이 없으면(없고 추가도 못 함, 다른 타입) 호출하지 않고 false를 돌려준다.
    async setReceptionStatus(pageId, status) {
      if (!columns.receptionStatus) return false;
      // 표시용 갱신이라 재시도를 한 번만 한다. 5xx나 429가 이어져도 잡 제한 시간을 쓰지 않게 한다.
      await request('PATCH', `/pages/${pageId}`, { properties: { [columns.receptionStatus]: { select: { name: status } } } }, { retries: 1 });
      return true;
    },

    // Notion 휴지통으로 옮긴다. 영구 삭제가 아니다.
    async archivePage(pageId) {
      await request('PATCH', `/pages/${pageId}`, { archived: true });
      archivedIds.add(pageId);
    },

    async stampUrgent(pageId, date) {
      await request('PATCH', `/pages/${pageId}`, { properties: { [P.urgent]: { date: { start: date } } } });
    },

    // 오류 메일에 건수만 남길 고정 식별자 목록이다.
    schemaIssues: () => [...schemaIssues],
    schemaWarnings: () => [...schemaWarnings],

    async getWeeklyState() {
      // 캐시만 읽지만, 장애 중에는 발송 기록을 남길 수 없으므로 주간 메일을 막는다.
      if (outage) throw outage;
      const block = children.find((item) => item.type === 'child_page' && item.child_page?.title?.startsWith(STATE_PREFIX));
      return block ? /\d{4}-\d{2}-\d{2}/.exec(block.child_page.title)?.[0] ?? null : null;
    },

    async setWeeklyState(monday) {
      const title = `${STATE_PREFIX} ${monday}`;
      const block = children.find((item) => item.type === 'child_page' && item.child_page?.title?.startsWith(STATE_PREFIX));
      if (block) {
        await request('PATCH', `/pages/${block.id}`, { properties: { title: { title: text(title) } } });
        block.child_page.title = title;
      } else {
        const created = await createChildPage(title);
        children.push({ id: created.id, type: 'child_page', child_page: { title } });
      }
    },
  };
}
