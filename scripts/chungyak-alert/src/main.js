import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { collectApplyhome, createModelLookup } from './sources/applyhome.js';
import { collectLh } from './sources/lh.js';
import { createLhDetailClient } from './sources/lh-detail.js';
import { createShapeLog, enrichLhNotices, formatShapeLine } from './lh-detail-map.js';
import { createAptInfoClient } from './sources/apt-info.js';
import { createMolitClient, createPresaleClient } from './sources/molit.js';
import { GRADE, GRADE_COUNT_NAMES, HOLD, HOLD_COUNT_NAMES, SIGNAL_COUNT_NAMES, appendGradeLine, gradeFromStatus, gradeNotice } from './grade.js';
import { DISTRICT_COUNT_NAMES, createDistrictSignals } from './district-signals.js';
import { GROUP, groupOf } from './notice-class.js';
import { STATUS, alertPriceCheck, evaluateLotto, keepPreviousLotto, storedWeakAlert } from './lotto.js';
import { excludedType } from './market-estimate.js';
import { createFactLookup } from './price-facts.js';
import { selectStatusUpdates } from './reception.js';
import { createWindowReader } from './window-reader.js';
import { createNotionStore } from './notion-store.js';
import { buildErrorMail, buildUrgentMail, buildWeeklyMail, createGmailSender } from './notify-gmail.js';
import { buildKakaoText, buildWeakAlertText, linkFor, sendKakaoMemo } from './notify-kakao.js';
import { parseProfile } from './recommend.js';
import { isRental } from './rental.js';
import { cleanupExceeded, cleanupLimits, excludedCleanupMaxRows, emptyScopeCounts, splitDuplicates, splitTableScope, tableRegionsInvalid } from './table-scope.js';
import { formatLhTypes, isLhItem, isUnknownLhRegion, isUnknownLhType, lhRegionLogLabel, lhScopeRule, lhTypeLogLabel, lhTypeRule, storedLhScopeRule } from './lh-scope.js';
import {
  decodeServiceKey,
  defaultSleep,
  kstToday,
  maskServiceKey,
  maskLines,
  maskValue,
  networkCauseSummary,
  safeError,
  safeHttpUrl,
  weekRange,
  weekdayOf,
} from './util.js';

const MODES = {
  normal: [],
  'dry-run': ['--dry-run'],
  'force-weekly': ['--force-weekly'],
  'test-send': ['--test-send'],
  'cleanup-ended': ['--cleanup-ended'],
};

export const SOURCES = [
  '청약홈 분양정보 조회 서비스 (data.go.kr 15098547): 사용',
  '국토부 아파트 매매 실거래가 (data.go.kr 15126469): 시세 추정에 사용',
  '국토부 아파트 분양권전매 실거래가 (data.go.kr 15126471): 같은 단지 시세와 비교 단지에 사용',
  '국토부 공동주택 단지 목록 (data.go.kr 15057332)과 기본 정보 (15058453): 비교 단지의 지하철역 거리에 사용',
  'LH 임대공고 조회: 분양 공고 중 서울과 지정 지구만 저장, 날짜가 없으면 알림 제외',
  'LH 분양임대공고별 상세정보·공급정보 조회: LH 분양 공고의 접수 일정, 주택형, 단지 주소와 로또 판별에 사용',
  'SH·GH 공고: v2 예정',
];

export function parseFlags(argv, env) {
  const mode = env.CHUNGYAK_MODE || 'normal';
  if (!Object.hasOwn(MODES, mode)) return null;
  const args = new Set([...argv, ...MODES[mode]]);
  const print = args.has('--print') && !env.GITHUB_ACTIONS;
  return {
    // --print는 조회 전용이다.
    dryRun: args.has('--dry-run') || print,
    print,
    forceWeekly: args.has('--force-weekly'),
    testSend: args.has('--test-send'),
    cleanupEnded: args.has('--cleanup-ended'),
  };
}

export function isActive(notice, today) {
  return !notice.overallEnd || notice.overallEnd >= today;
}

// Notion에 없는 공고 중 접수가 끝난 것은 저장하지 않는다. 날짜가 있으면 날짜를 우선한다.
export function isClosedNotice(notice, today) {
  if (notice.overallEnd) return notice.overallEnd < today;
  return notice.kind === 'lh' && /마감|종료/.test(notice.noticeStatus ?? '');
}

export function dedupeNotices(notices) {
  const seen = new Map();
  for (const notice of notices) if (!seen.has(notice.key)) seen.set(notice.key, notice);
  return [...seen.values()];
}

// LH 범위 밖 공고(분양이 아니거나 대상 지역 밖, src/lh-scope.js)를 가른다. 청약홈 공고는 그대로 둔다.
// 관심을 체크한 행이 있는 공고는 빼지 않고 보통 공고처럼 다룬다. 관심 여부는 실행 시작 때 읽은 값이다.
// 옮길 행은 이번 실행에 범위 밖으로 빠진 공고의 행과, 이번 실행에 수집되지 않았고 저장된 값으로 범위 밖인 행이다.
// 이번 실행에 수집되어 남은 공고의 행은 저장된 값으로 다시 판정하지 않는다(옮겼다가 다시 만들지 않게). 관심 행은 남기고 센다.
// saleRegions는 유형 규칙을 통과한 LH 공고의 공급지역별 건수다(지역 규칙 전, lh_sale_regions 로그).
export function splitLhScope(notices, rows, config) {
  const counts = { lh_out_of_scope_skipped: 0, lh_out_of_scope_type: 0, lh_out_of_scope_area: 0, lh_out_of_scope_archived: 0, lh_out_of_scope_kept_interest: 0, lh_type_unknown: 0, lh_region_unknown: 0 };
  const outKeys = new Set();
  const keptKeys = new Set();
  const kept = [];
  const saleRegions = new Map();
  for (const notice of notices) {
    if (isLhItem(notice) && !lhTypeRule(notice, config.lh ?? {})) {
      const label = lhRegionLogLabel(notice.region);
      saleRegions.set(label, (saleRegions.get(label) ?? 0) + 1);
    }
    // 모르는 유형과 빈 공급지역은 빼지 않는다. 건수만 남긴다.
    if (isUnknownLhType(notice, config)) counts.lh_type_unknown += 1;
    if (isUnknownLhRegion(notice, config)) counts.lh_region_unknown += 1;
    const reason = lhScopeRule(notice, config);
    if (reason) outKeys.add(notice.key);
    else keptKeys.add(notice.key);
    if (!reason || rows.get(notice.key)?.interest) {
      kept.push(notice);
      continue;
    }
    counts.lh_out_of_scope_skipped += 1;
    counts[`lh_out_of_scope_${reason}`] += 1;
  }
  const archiveRows = [];
  // 이 정리가 다룬 키(범위 밖 공고와 행). 뒤 단계(표 범위, src/table-scope.js)가 같은 행을 다시 세거나 옮기지 않게 알려 준다.
  const claimedKeys = new Set(outKeys);
  for (const row of rows.values()) {
    if (keptKeys.has(row.key)) continue;
    if (!outKeys.has(row.key) && !storedLhScopeRule(row, config)) continue;
    claimedKeys.add(row.key);
    if (row.interest) counts.lh_out_of_scope_kept_interest += 1;
    else archiveRows.push(row);
  }
  return { notices: kept, archiveRows, counts, saleRegions, claimedKeys };
}

// 오늘 접수가 시작되는 로또 공고. 상태와 지역과 접수 시작일만 본다.
// 신청 자격(프로필의 추천 전형)으로는 막지 않는다(2026-12 결정). 추천이 없다고 확인된 공고(recommendation null)도 로또면 보낸다.
// 확인 필요여도 근거 약함·큰 마진 알림 대상(weakEvidenceAlert)이면 같은 규칙으로 고른다. 알림 문구만 다르다(isWeakAlert).
// 오늘 이미 보냈으면(urgentDate) 다시 보내지 않는다. 다만 이번 실행의 판정이 로또이고 저장된 행에 근거 약함 알림 표시가 있었으면
// (weakUpgrade, 오전에 [로또 후보·근거 약함]을 보냈을 수 있다) [로또 청약]을 한 번 더 보낸다. 이 예외는 실행당 공고마다 한 번이다.
// 같은 날 세 번째 알림이 없는 것은 판정 루프의 upsert가 행을 로또로 써 표시를 지우기 때문이다(다음 실행의 weakUpgrade가 false).
// 그 upsert가 실패하면 표시가 남아 같은 날 다음 실행이 [로또 청약]을 한 번 더 보낼 수 있다. 놓치는 것보다 낫다고 보고 받아들인다.
// 근거 약함에서 근거 약함으로, 로또에서 무엇으로든은 예전처럼 막는다.
export function selectUrgent(records, today, alertRegions) {
  const selected = [];
  const upgraded = new Set();
  for (const record of records) {
    if (record.status !== STATUS.LOTTO && !isWeakAlert(record)) continue;
    if (!alertRegions.includes(record.notice.region)) continue;
    const sentToday = record.urgentDate === today;
    const upgrade = sentToday && record.weakUpgrade === true && record.status === STATUS.LOTTO && !upgraded.has(record.notice.key);
    if (sentToday && !upgrade) continue;
    const stage = record.notice.stages.find((item) => item.start === today);
    if (!stage) continue;
    if (upgrade) upgraded.add(record.notice.key);
    selected.push({ ...record, stage });
  }
  return selected;
}

// 아직 오지 않은(오늘 포함) 접수 단계 중 가장 이른 시작일. 없으면 null이다.
const nextStageStart = (notice, today) => (notice.stages ?? []).map((stage) => stage.start).filter((start) => start && start >= today).sort()[0] ?? null;

// 공고를 판정할 순서. 실행당 한도가 있는 두 조회가 서로를 굶기지 않게 나눈다.
// 1) 긴급 알림이 갈 수 있는 공고(isAlertCandidate, src/lotto.js의 alertPriceCheck) 중 다가오는 접수 단계가 있는 공고를 그 시작일이
//    이른 순으로 먼저 돈다. 같은 단지 창 추가 조회(src/window-reader.js의 windowMaxCalls·windowBudgetMs)를 한도에 걸려도
//    곧 알림이 갈 공고가 먼저 쓰게 한다.
// 2) 나머지는 예전처럼 주택형별 분양가가 아직 없는 공고(hasFacts false)를 먼저 돈다(factsFirst). 분양가 사실 조회
//    (market.priceLookupBudget·priceLookupBudgetMs)는 대상 외 경로만 쓰고 시간 예산을 첫 조회부터 재므로, 이 조회들을 한데 모아
//    한도가 적은 뒤쪽 종류(임의공급, 오피스텔·도시형)가 굶지 않게 한다. 1)의 공고는 시세 판정 경로라 이 조회를 쓰지 않는다.
// 같은 자리에서는 분양가가 없는 공고를 먼저, 그다음 고유 키 순이다(실행마다 같은 순서).
export function evaluationOrder(notices, today, isAlertCandidate, hasFacts) {
  const rank = (notice) => (isAlertCandidate(notice) ? nextStageStart(notice, today) : null);
  const byKey = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return notices
    .map((notice) => ({ notice, next: rank(notice), facts: hasFacts(notice) ? 1 : 0 }))
    .sort((a, b) => {
      if (a.next !== b.next) {
        if (a.next === null) return 1;
        if (b.next === null) return -1;
        return byKey(a.next, b.next);
      }
      return a.facts - b.facts || byKey(a.notice.key, b.notice.key);
    })
    .map((item) => item.notice);
}

// 신청할 수 없어도 긴급 알림을 위해 남기는 판정. 로또이거나 근거 약함·큰 마진 알림 대상이고, 공고 접수가 다 끝나지 않았다.
// 자격(프로필)은 로또·근거 약함 알림을 막지 않는다.
export const keptForAlert = (evaluation, notice, today) => Boolean(evaluation)
  && (evaluation.status === STATUS.LOTTO || (evaluation.status === STATUS.CHECK && evaluation.weakEvidenceAlert === true))
  && !isClosedNotice(notice, today);

// 신청할 수 없는 공고(evaluation.unapplicable)로 저장하지 않고 뺄 공고인지. 관심을 체크한 행과 알림을 위해 남기는 판정(keptForAlert)은 남긴다.
export const droppedAsUnapplicable = (evaluation, stored, notice, today) => Boolean(evaluation?.unapplicable) && !stored?.interest && !keptForAlert(evaluation, notice, today);

// 로또가 아니라 근거 약함·큰 마진 알림으로 보내는 기록. 상태는 확인 필요이고 등급은 판정 보류다.
export const isWeakAlert = (record) => record.status === STATUS.CHECK && record.weakEvidenceAlert === true;

// buildProperties처럼 값이 없으면 저장된 값을 둔다. 체크와 발송일은 Notion 행의 값이다.
function overlayNotice(row, notice) {
  return {
    ...row,
    start: notice.overallStart || row.start,
    end: notice.overallEnd || row.end,
    name: notice.name || row.name,
    link: safeHttpUrl(notice.url) ?? row.link,
  };
}

// 실행 시작 때 읽은 Notion 행에 이번 실행의 원본 값을 덮어 고른다. 지역과 로또 여부는 보지 않는다.
// handledKeys는 이번 실행에서 로또 알림 대상이 된 공고로, 하루 한 건만 보내기 위해 뺀다.
// 추천 접수일이 있으면 그날, 없으면 접수 시작일에 보낸다.
export function selectInterest(rows, today, handledKeys = new Set()) {
  return rows
    .filter((row) => row.interest && (row.recommendDate ?? row.start) === today && row.urgentDate !== today && !handledKeys.has(row.key))
    .map((row) => {
      const recommended = Boolean(row.recommendDate);
      const start = recommended ? row.recommendDate : row.start;
      const end = recommended ? row.recommendEnd : row.end;
      return {
        notice: { key: row.key, name: row.name || row.key, url: linkFor(row.link) },
        // 저장된 종료일이 시작일보다 이르면 지난 값이므로 표시하지 않는다.
        stage: { name: recommended && row.recommendTrack ? row.recommendTrack : '접수', start, end: end && end >= start ? end : null },
        recommended,
        pageId: row.id,
      };
    });
}

// 이번 실행에서 계산한 추천으로 관심 행을 덮는다. 프로필이 없으면 저장된 값을 그대로 둔다.
function overlayRecommendation(row, evaluation) {
  if (!evaluation || evaluation.recommendation === undefined) return row;
  const recommendation = evaluation.recommendation;
  return {
    ...row,
    recommendTrack: recommendation?.track ?? null,
    recommendDate: recommendation?.date ?? null,
    recommendEnd: recommendation?.end ?? null,
  };
}

export function shouldSendWeekly(today, lastMonday, force = false) {
  if (force) return true;
  const weekday = weekdayOf(today);
  return weekday >= 1 && weekday <= 3 && lastMonday !== weekRange(today).monday;
}

// 청약홈 빈 응답 때 저장된 값으로 더한 기록(carried, carriedRecords)은 긴급 알림 전용이라 싣지 않는다. 날짜가 저장된 대표 날짜뿐이고
// 이번 실행에서 판정하지 않은 값이다. 빈 응답이 의심되면 주간 메일은 어차피 미루지만(weekly_deferred), 수요일이나 force-weekly로 보낼 때도 같다.
export function selectWeekly(records, monday, sunday, alertRegions) {
  const items = [];
  for (const record of records) {
    if (record.carried) continue;
    if (!alertRegions.includes(record.notice.region)) continue;
    const weekStages = record.notice.stages
      .filter((stage) => stage.start <= sunday && (stage.end ?? stage.start) >= monday)
      .sort((a, b) => a.start.localeCompare(b.start));
    if (weekStages.length > 0) {
      items.push({
        notice: record.notice,
        status: record.status,
        // 청약 등급과 근거 요약(주간 메일의 구역과 근거 열). 이번 실행에서 판정하지 않은 공고는 저장된 등급이고 근거 요약은 없다.
        // 패스는 여기서 빼지 않는다. 메일(buildWeeklyMail)이 싣지 않고 건수만 적는다.
        grade: record.grade ?? gradeFromStatus(record.status),
        gradeDetail: record.gradeDetail ?? null,
        // 등급 사유(주간 메일의 근거 열). 이번 실행에서 판정하지 않은 공고는 없다.
        gradeReason: record.gradeReason ?? null,
        // 근거 약함·큰 마진 알림 대상이면 메일의 판정 보류 줄에 표시를 붙인다. 아니면 싣지 않는다.
        ...(isWeakAlert(record) ? { weakEvidenceAlert: true } : {}),
        weekStages,
      });
    }
  }
  return items.sort((a, b) => a.weekStages[0].start.localeCompare(b.weekStages[0].start));
}

// 이번 실행에서 판정하지 않은 공고의 등급. 제외 유형(토지임대·지분적립)은 보류다. 옛 `아님`처럼 등급을 알 수 없는 저장 값은 null이다.
function carriedGrade(notice, previous, config) {
  if (excludedType(notice, config.market)) return GRADE.HOLD;
  return previous?.grade ?? null;
}

// 이번 실행에서 판정하지 않은 공고의 상태. 제한 유형은 이전 로또 기록을 되살리지 않는다.
// 근거 약함·큰 마진 알림 대상은 등급 열에 판정 보류로만 남아 판별 불가로 읽히므로, 판별 근거의 표시로 읽은 값(weakEvidenceAlert)이면 확인 필요로 되살린다.
// 표시는 지금 설정으로 다시 본다(storedWeakAlert). 알림을 껐거나 기준을 저장된 마진보다 올렸으면 표시가 없는 행처럼 저장된 상태를 쓴다.
function carriedStatus(notice, previous, config) {
  if (excludedType(notice, config.market)) return STATUS.OUT_OF_SCOPE;
  if (storedWeakAlert(previous, config.lotto)) return STATUS.CHECK;
  return previous?.lotto ?? null;
}

// 조회 실패(실거래·주택형 조회가 네트워크 장애 등으로 실패)로 이번에 시세를 내지 못한 공고인데 저장된 등급이 있으면 저장 값을 둔다.
// 이번 판정은 "모름"이라 보류로 덮으면 다음 정상 실행까지 표와 알림 후보가 틀어진다. 저장된 로또·근거 약함 알림 유지(keepPreviousLotto)는 그쪽이 맡는다.
// 시세를 냈으면(일부 조회만 실패) 이번 판정을 쓴다. 제한 유형은 저장 값과 관계없이 대상 외라 둘 것이 없다.
export function keepStoredOnLookupFailure(evaluation, stored) {
  if (!evaluation || evaluation.lookupFailed !== true || evaluation.keptPrevious === true) return false;
  if (Number.isFinite(evaluation.margin)) return false;
  if (evaluation.status === STATUS.OUT_OF_SCOPE) return false;
  return Boolean(stored?.grade);
}

// 이번 실행에서 판정하지 않은 공고가 근거 약함·큰 마진 알림 대상인지. 로또처럼 저장된 값으로 고르되 지금 설정의 기준을 따른다.
const carriedWeakAlert = (notice, previous, config) => !excludedType(notice, config.market) && storedWeakAlert(previous, config.lotto);

// 저장된 행의 청약홈 수집 종류. 유형 라벨로 가른다(src/sources/applyhome.js의 HOUSE_LABELS). 모르면 null이다.
const STORED_KINDS = { APT: 'apt', 민간사전청약: 'apt', 신혼희망타운: 'apt', 무순위: 'remainder', '불법행위 재공급': 'remainder', 임의공급: 'arbitrary' };

// 오류 없이 빈 종류 중 접수가 끝나지 않은(종료일이 오늘 이후) 청약홈 저장 행이 있는 종류.
export function suspectEmptyKinds(emptyKinds, rows, today) {
  return emptyKinds.filter((kind) => rows.some((row) => row.source === '청약홈' && STORED_KINDS[row.typeLabel] === kind && row.end && row.end >= today));
}

// 저장된 유형 라벨별 접수 단계 이름. 청약홈 수집(src/sources/applyhome.js의 buildStages)과 같은 이름이고, 모르면 `접수`다.
const CARRIED_MAIN_STAGE = { 무순위: '무순위 접수', '불법행위 재공급': '재공급 접수', 임의공급: '임의 접수' };

// 저장된 날짜로 만든 접수 단계. 특별공급·1순위·2순위 접수일(buildProperties가 단계 이름으로 고른 날짜)과 접수 시작일~종료일,
// 추천 접수일(selectInterest와 같은 값)을 쓴다. 같은 날 시작하는 단계는 하나만 둔다. APT는 이름 있는 단계를, 그 밖의 종류는 본 접수를 앞에 둔다.
// 단계별 종료일은 저장하지 않아 모른다(null). 본 접수와 추천 접수는 저장된 종료일이 시작일보다 이르지 않을 때만 적는다.
export function carriedStages(row) {
  const endOf = (start, end) => (end && end >= start ? end : null);
  const main = row.start ? [{ name: CARRIED_MAIN_STAGE[row.typeLabel] ?? '접수', start: row.start, end: endOf(row.start, row.end) }] : [];
  const details = [['특별공급', row.special], ['1순위', row.rank1], ['2순위', row.rank2]]
    .filter(([, start]) => start)
    .map(([name, start]) => ({ name, start, end: null }));
  const recommended = row.recommendDate ? [{ name: row.recommendTrack || '접수', start: row.recommendDate, end: endOf(row.recommendDate, row.recommendEnd) }] : [];
  const ordered = STORED_KINDS[row.typeLabel] === 'apt' ? [...details, ...main, ...recommended] : [...main, ...details, ...recommended];
  const seen = new Set();
  return ordered.filter((stage) => !seen.has(stage.start) && seen.add(stage.start));
}

// 오류 없이 빈 청약홈 종류(suspectEmptyKinds)의 저장 행으로 만든 기록. 이번에 수집된 공고(collectedKeys)와 접수가 끝난 행은 뺀다.
// 상태와 등급, 근거 약함 알림 표시는 저장된 값이고(carriedStatus, carriedGrade, carriedWeakAlert) 단계는 저장된 날짜로 만든다(carriedStages).
// 긴급 알림 선택(selectUrgent)은 보통 기록과 같다. 발송일(urgentDate)이 오늘이면 보내지 않고, 보내면 그 행에 발송일만 적는다.
// 추천은 이번에 계산하지 않았으므로 undefined다. null(신청할 수 없음)로 두면 프로필이 있는 실행(requireTrack)에서 알림이 막힌다.
// 판별 근거는 없고(reason null), 알림 문구의 짧은 근거는 저장된 판별로 보낸다는 말이다.
export function carriedRecords(rows, kinds, today, collectedKeys, config) {
  if (!kinds || kinds.length === 0) return [];
  return rows
    .filter((row) => row.source === '청약홈' && kinds.includes(STORED_KINDS[row.typeLabel]) && !collectedKeys.has(row.key) && !(row.end && row.end < today))
    .map((row) => {
      const notice = {
        key: row.key,
        name: row.name || row.key,
        region: row.region,
        typeLabel: row.typeLabel,
        source: row.source,
        url: linkFor(row.link),
        overallStart: row.start,
        overallEnd: row.end,
        stages: carriedStages(row),
      };
      return {
        notice,
        status: carriedStatus(notice, row, config),
        grade: carriedGrade(notice, row, config),
        gradeDetail: null,
        weakEvidenceAlert: carriedWeakAlert(notice, row, config),
        reason: null,
        shortReason: '청약홈 수집이 비어 저장된 판별로 알림',
        urgentDate: row.urgentDate ?? null,
        pageId: row.id ?? null,
        recommendation: undefined,
        carried: true,
      };
    });
}

// 접수 상태 갱신의 기본 상한(config market.statusUpdateMax)과 멈추는 연속 실패 횟수.
const STATUS_UPDATE_MAX = 150;
const STATUS_FAIL_STREAK = 3;

const tagCounts = (stats) => Object.entries(stats).filter(([, value]) => typeof value === 'number').map(([name, value]) => `${name}=${value}`).join(' ');

// 국토부 법정동 이름의 형식별 행 수. 읍·면이 앞에 붙은 형식(umd_town)인지, 리만 있는 형식(umd_village)인지 실실행에서 확인한다.
const umdFormatCounts = (...all) => ['town', 'village', 'dong', 'other']
  .map((format) => `umd_${format}=${all.reduce((sum, stats) => sum + stats.umdFormats[format], 0)}`)
  .join(' ');

function readAccessToken(env) {
  const file = env.KAKAO_ACCESS_FILE;
  if (!file || !existsSync(file)) return null;
  return readFileSync(file, 'utf8').trim() || null;
}

function loadConfig() {
  return JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
}

async function runTestSend({ sendMail, sendKakao, today, log }) {
  const { monday, sunday } = weekRange(today);
  const sample = {
    name: '테스트 공고 (실제 공고 아님)',
    typeLabel: 'APT',
    region: '서울',
    url: 'https://www.applyhome.co.kr',
  };
  const stage = { name: '1순위 해당', start: today, end: today };
  let failed = false;
  try {
    await sendMail(buildWeeklyMail({
      items: [{ notice: sample, status: STATUS.LOTTO, grade: GRADE.LOTTO, weekStages: [stage] }],
      monday,
      sunday,
      testMark: true,
    }));
    log('test-send mail ok');
  } catch (error) {
    failed = true;
    log(`test-send mail failed: ${safeError(error)}`);
  }
  try {
    await sendKakao({
      text: buildKakaoText({ notice: sample, stage, reason: '[테스트] 발송 확인용' }),
      url: sample.url,
    });
    log('test-send kakao ok');
  } catch (error) {
    failed = true;
    log(`test-send kakao failed: ${safeError(error)}`);
  }
  return failed ? 1 : 0;
}

// 저장된 접수 종료일이 오늘(KST) 이전인 페이지만 대상이다. 종료일이 없거나 오늘 이후면 남긴다.
function splitEndedPages(pages, today) {
  const ended = pages.filter((page) => page.end && page.end < today);
  return { ended, kept: pages.length - ended.length };
}

async function archivePages(store, pages, onFailure = () => {}) {
  let archived = 0;
  let failed = 0;
  const done = [];
  for (const page of pages) {
    try {
      await store.archivePage(page.id);
      archived += 1;
      done.push(page.id);
    } catch (error) {
      failed += 1;
      onFailure(error);
    }
  }
  return { archived, failed, done };
}

// 수동 전용 정리 모드.
async function runCleanupEnded({ store, today, dryRun, log }) {
  let pages;
  try {
    if (!store) throw new Error('store unavailable');
    await store.init({ createMissing: false });
    pages = [...(await store.loadExisting()).values()];
  } catch {
    log('cleanup archived=0 kept=0 failed=1');
    return 1;
  }
  const { ended, kept } = splitEndedPages(pages, today);
  if (dryRun) {
    log(`cleanup dry-run candidates=${ended.length} kept=${kept}`);
    return 0;
  }
  const { archived, failed } = await archivePages(store, ended);
  log(`cleanup archived=${archived} kept=${kept} failed=${failed}`);
  return failed > 0 ? 1 : 0;
}

export async function run({ argv = [], env = process.env, deps = {} } = {}) {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const log = deps.log ?? ((line) => console.log(line));
  const write = deps.write;
  const config = deps.config ?? loadConfig();
  const now = deps.now ?? (() => new Date());
  const startedAt = now();
  const today = kstToday(startedAt);

  const flags = parseFlags(argv, env);
  if (!flags) {
    log('invalid mode');
    return 1;
  }

  if (flags.cleanupEnded) {
    if (env.GITHUB_EVENT_NAME === 'schedule') {
      log('cleanup refused on schedule');
      return 1;
    }
    const canCreate = env.NOTION_KEY && env.CHUNGYAK_NOTION_PAGE_ID;
    const store = deps.store ?? (canCreate
      ? createNotionStore({
        key: env.NOTION_KEY,
        parentPageId: env.CHUNGYAK_NOTION_PAGE_ID,
        config,
        sources: SOURCES,
        fetch: fetchFn,
        sleep,
      })
      : null);
    return runCleanupEnded({ store, today, dryRun: flags.dryRun, log });
  }

  const dataKey = decodeServiceKey(env.DATA_GO_KR_KEY);
  maskServiceKey(env.DATA_GO_KR_KEY, env, write);
  maskServiceKey(dataKey, env, write);
  const accessToken = deps.accessToken !== undefined ? deps.accessToken : readAccessToken(env);
  maskValue(accessToken, env, write);
  // 프로필은 공개 로그와 Notion 어디에도 적지 않는다.
  maskLines(env.CHUNGYAK_PROFILE, env, write);
  const { profile, status: profileStatus } = parseProfile(env.CHUNGYAK_PROFILE);

  const sendMail = deps.sendMail ?? createGmailSender({
    user: env.GMAIL_USER,
    password: env.GMAIL_APP_PASSWORD,
    to: env.MAIL_TO,
  });
  const sendKakao = deps.sendKakao ?? (({ text, url }) => sendKakaoMemo({ token: accessToken, text, url, fetch: fetchFn, sleep }));

  if (flags.testSend) return runTestSend({ sendMail, sendKakao, today, log });

  const errors = new Map();
  const addError = (kind) => errors.set(kind, (errors.get(kind) ?? 0) + 1);
  // 오류 메일 없이 로그에만 건수를 남기는 항목이다. 분양권·공동주택 API 미승인, 태그나 단지명 불일치 등이다.
  const softErrors = new Map();
  const addSoftError = (kind) => softErrors.set(kind, (softErrors.get(kind) ?? 0) + 1);
  // 같은 장애가 공고마다 반복되어도 한 번만 센다.
  const addSoftErrorOnce = (kind) => {
    if (!softErrors.has(kind)) addSoftError(kind);
  };
  let notionFailed = false;
  let applyhomeResult = { notices: [], errors: [], failedAll: true };
  let lhNotices = [];
  // LH 유형 값별 원본 행 수. 유형 값이 실응답으로 확인되지 않아 매 실행 로그로 본다.
  const lhTypeCounts = new Map();
  let urgentLost = false;

  if (dataKey) {
    applyhomeResult = await collectApplyhome({
      fetch: fetchFn,
      key: dataKey,
      today,
      lookbackDays: config.lookbackDays,
      sleep,
      // 오류 없이 빈 종류는 짧게 다시 읽는다(config.applyhome). 그래도 비면 emptyKinds로 돌아온다.
      emptyRetry: { kinds: config.applyhome?.emptyRetryKinds, delaysMs: config.applyhome?.emptyRetryMs },
    });
    applyhomeResult.errors.forEach(addError);
    try {
      lhNotices = await collectLh({
        fetch: fetchFn,
        key: dataKey,
        today,
        lookbackDays: config.lookbackDays,
        lookaheadDays: config.lh.lookaheadDays,
        excludeKeywords: config.lh.excludeTypeKeywords,
        // LH 범위 기능이 꺼져 있으면 예전처럼 토지임대부도 토지 제외에 걸린다.
        keepKeywords: config.lh.filterSaleArea ? (config.lh.forceSaleKeywords ?? []) : [],
        sleep,
        onRow: (row) => {
          const label = lhTypeLogLabel(row);
          lhTypeCounts.set(label, (lhTypeCounts.get(label) ?? 0) + 1);
        },
      });
    } catch (error) {
      addError(safeError(error));
    }
  } else {
    addError('data_key_missing');
  }
  const collected = dedupeNotices([...applyhomeResult.notices, ...lhNotices]);
  // 임대 공고는 판별과 저장 전에 뺀다(config.excludeRental). 건수만 남긴다.
  const notices = collected.filter((notice) => !isRental(notice, config));
  const rentalSkipped = collected.length - notices.length;

  if (!flags.dryRun && !accessToken) addError('kakao_access_token_missing');
  if (env.KAKAO_SECRET_WRITE_OUTCOME === 'failure') addError('kakao_secret_write_failed');

  let store = null;
  let existing = new Map();
  // dry-run은 관심 후보를 세려고 읽기만 한다. 저장과 판별이 일반 실행처럼 되지 않도록 existing과 store에 넣지 않는다.
  let dryRunRows = null;
  if (flags.dryRun) {
    if (deps.store || (env.NOTION_KEY && env.CHUNGYAK_NOTION_PAGE_ID)) {
      try {
        const reader = deps.store ?? createNotionStore({
          key: env.NOTION_KEY,
          parentPageId: env.CHUNGYAK_NOTION_PAGE_ID,
          config,
          sources: SOURCES,
          fetch: fetchFn,
          sleep,
        });
        await reader.init({ createMissing: false });
        dryRunRows = await reader.loadExisting();
      } catch (error) {
        addError(safeError(error));
      }
    }
  } else {
    try {
      if (!env.NOTION_KEY || !env.CHUNGYAK_NOTION_PAGE_ID) throw Object.assign(new Error(), { code: 'NOTION_ENV_MISSING' });
      store = deps.store ?? createNotionStore({
        key: env.NOTION_KEY,
        parentPageId: env.CHUNGYAK_NOTION_PAGE_ID,
        config,
        sources: SOURCES,
        fetch: fetchFn,
        sleep,
      });
      await store.init();
      store.schemaIssues?.().forEach(addError);
      // 오류 메일을 보내지 않는 경고다. 로그의 soft= 건수로만 남긴다.
      store.schemaWarnings?.().forEach(addSoftError);
      existing = await store.loadExisting();
    } catch (error) {
      notionFailed = true;
      store = null;
      addError(safeError(error));
    }
  }
  // 이미 저장된 임대 행은 이번 실행에서 다루지 않고 알림 뒤에 휴지통으로 옮긴다. 관심 체크도 예외가 아니다.
  // 이번 실행에 임대로 빠진 공고의 행은 저장된 유형과 관계없이 옮긴다.
  // 이번 실행에 수집되어 남은(임대가 아닌) 공고의 행은 저장된 값으로 다시 보지 않는다. 낡은 유형 때문에 옮겼다가 다시 만들지 않게 한다.
  // 저장된 행 수. 한 번에 옮길 행 수의 상한(비율)을 잴 때 쓴다.
  const storedTotal = (dryRunRows ?? existing).size;
  const rentalKeys = new Set(collected.filter((notice) => isRental(notice, config)).map((notice) => notice.key));
  const rentalKeptKeys = new Set(notices.map((notice) => notice.key));
  const rentalRows = [...(dryRunRows ?? existing).values()].filter((row) => rentalKeys.has(row.key) || (!rentalKeptKeys.has(row.key) && isRental(row, config)));
  for (const row of rentalRows) {
    existing.delete(row.key);
    dryRunRows?.delete(row.key);
  }
  // LH는 분양이면서 대상 지역인 공고만 남긴다(config.lh.filterSaleArea). 빠진 공고는 판별, 저장, 알림을 하지 않는다.
  // 범위 밖 행은 알림 뒤에 휴지통으로 옮긴다. 임대 정리와 달리 관심 체크 행은 남긴다.
  const lhScope = splitLhScope(notices, dryRunRows ?? existing, config);
  for (const row of lhScope.archiveRows) {
    existing.delete(row.key);
    dryRunRows?.delete(row.key);
  }
  // 오피스텔·도시형(config.excludeUrbty)과 수도권 밖 공고(config.tableRegions)를 판별 전에 뺀다(src/table-scope.js). 관심 체크 행은 남긴다.
  // 앞 단계가 다룬 행은 다시 세지 않고, 옮긴 행은 existing에서 빼 같은 행을 두 번 옮기지 않는다.
  // tableRegions에 시도 이름이 아닌 값이 있으면(오타로 서울까지 빠지는 일을 막으려고) 이 실행에서는 지역 범위를 끄고 오류 종류만 남긴다.
  const regionsInvalid = tableRegionsInvalid(config);
  if (regionsInvalid) addError('table_scope_config_invalid');
  const scopeConfig = regionsInvalid ? { ...config, tableRegions: undefined } : config;
  // 청약홈과 LH에 함께 올라온 같은 공고는 정보가 많은 쪽 하나만 남긴다. 진 공고는 판별, 저장, 알림을 하지 않는다.
  // LH 상세 조회 전에 하므로 상세 조회 상한 때문에 승자가 바뀌지 않는다. 범위 규칙이 관심으로 남긴 공고(표 범위, LH 범위)와
  // 관심 행이나 역 도보(분)이 있는 행의 쌍은 합치지 않는다.
  const scopeRows = dryRunRows ?? existing;
  const planScope = (scopeOptions) => {
    const table = splitTableScope(lhScope.notices, scopeRows, scopeOptions, lhScope.claimedKeys);
    const duplicates = splitDuplicates(table.notices, scopeRows, scopeOptions, { exemptKeys: new Set([...table.keptOutKeys, ...lhScope.claimedKeys]), today });
    return { table, duplicates };
  };
  let plan = planScope(scopeConfig);
  // 한 번에 옮길 행이 상한(cleanupMaxRows, 저장된 행 대비 cleanupMaxShare)을 넘으면 설정 오류일 수 있어 아무것도 옮기지 않는다.
  // 공고와 저장된 행이 어긋나지 않게 이 실행에서는 그 정리들(오피스텔·도시형, 지역, 중복) 모두 공고도 빼지 않는다. 관심 행은 옮길 행에 들어 있지 않다.
  // 제외 유형(토지임대부·지분적립형) 정리는 이 상한에 세지 않고 따로 excludedCleanupMaxRows로 나눠 옮긴다(아래).
  // dry-run은 막지 않고 후보 건수와 막힐지 여부만 남긴다.
  const cleanupCandidates = plan.table.archiveRows.urbty.length + plan.table.archiveRows.region.length + plan.duplicates.archiveRows.length;
  const cleanupWouldBlock = cleanupExceeded(cleanupCandidates, storedTotal, config);
  if (cleanupWouldBlock && !flags.dryRun) {
    addError('table_cleanup_blocked');
    plan = planScope({ ...scopeConfig, tableRegions: undefined, excludeUrbty: false, dedupeAcrossSources: false });
  }
  const { table: tableScope, duplicates: duplicateScope } = plan;
  const urbtyRows = tableScope.archiveRows.urbty;
  // 토지임대부·지분적립형(config.excludeTypeKeywords). 다른 범위 밖 행처럼 알림 뒤에 휴지통으로 옮기고 관심 행은 남긴다.
  // 첫 실행에 행이 많을 수 있어 실행당 excludedCleanupMaxRows(60)행까지만 옮기고 나머지는 다음 실행에 옮긴다(오류 메일 없이 soft 건수).
  // 미룬 행도 이번 실행에서는 다루지 않는다(공고는 판정에서 빠진다).
  const excludedCap = excludedCleanupMaxRows(config);
  const excludedRows = tableScope.archiveRows.excluded.slice(0, excludedCap);
  const excludedDeferred = tableScope.archiveRows.excluded.length - excludedRows.length;
  if (excludedDeferred > 0) addSoftError('excluded_type_cleanup_deferred');
  const regionRows = tableScope.archiveRows.region;
  for (const row of [...urbtyRows, ...tableScope.archiveRows.excluded, ...regionRows]) {
    existing.delete(row.key);
    dryRunRows?.delete(row.key);
  }
  const duplicateRows = duplicateScope.archiveRows;
  for (const row of duplicateRows) {
    existing.delete(row.key);
    dryRunRows?.delete(row.key);
  }
  // LH 상세·공급 API로 범위 안 LH 공고의 일정, 주택형, 단지 주소를 덮는다(src/lh-detail-map.js). 접수가 끝난 공고는 부르지 않는다.
  // API마다 실행당 lh.detailMaxCalls까지 부르고, 모든 모드에서 읽기만 한다. 실패와 읽지 못한 값은 soft로만 세고 그 공고는 예전 동작이다.
  const lhDetail = createLhDetailClient({
    fetch: fetchFn,
    key: dataKey,
    sleep,
    limits: { maxCalls: config.lh.detailMaxCalls ?? 0, timeoutMs: config.lh.detailTimeoutMs ?? 10000 },
    onSoft: addSoftError,
  });
  const lhShapes = createShapeLog(config.lh.labelLogWords);
  let scopedNotices = duplicateScope.notices;
  let lhDetailCounts = { lh_detail_ok: 0, lh_schedule_parsed: 0, lh_models_parsed: 0, lh_models_unattached: 0, lh_model_rows_merged: 0, lh_detail_capped: 0, lh_supply_capped: 0 };
  if (dataKey) {
    const enriched = await enrichLhNotices(duplicateScope.notices, {
      client: lhDetail,
      isTarget: (notice) => isLhItem(notice) && !lhScopeRule(notice, config) && !isClosedNotice(notice, today),
      lh: config.lh,
      onSoft: addSoftError,
      shapes: lhShapes,
    });
    scopedNotices = enriched.notices;
    lhDetailCounts = enriched.counts;
  }

  // 청약홈이 오류 없이 비워 돌려준 종류별 건수(collect_empty_apt 등). 빈 수집은 저장된 행을 정리하거나 지우는 근거가 아니다.
  // 이번에 수집되지 않은 저장된 행은 다시 판정하지 않고 저장된 값을 둔다(접수 상태만 저장된 날짜로 고친다). 주간 메일은 부분 실패처럼 미룬다.
  const collectEmptyCounts = Object.fromEntries((config.applyhome?.emptyRetryKinds ?? []).map((kind) => [`collect_empty_${kind}`, 0]));
  for (const kind of applyhomeResult.emptyKinds ?? []) collectEmptyCounts[`collect_empty_${kind}`] = (collectEmptyCounts[`collect_empty_${kind}`] ?? 0) + 1;
  // 빈 종류 중 접수가 끝나지 않은 저장 행이 있는 것. 그런 공고가 사라졌을 리 없어 수집이 빈 것으로 본다(주간 메일을 미룬다).
  // 새 DB처럼 저장 행이 없는 종류가 비는 것은 있을 수 있는 일이라 미루지 않는다.
  applyhomeResult.suspectEmptyKinds = suspectEmptyKinds(applyhomeResult.emptyKinds ?? [], [...(dryRunRows ?? existing).values()], today);
  collectEmptyCounts.collect_empty_suspect = applyhomeResult.suspectEmptyKinds.length;
  // 그 종류의 저장 행 중 저장된 값으로 기록에 더한 행 수(carriedRecords). 긴급 알림만 보고 다시 판정하거나 저장하지 않는다.
  collectEmptyCounts.collect_empty_carried = 0;
  const counts = { evaluated: 0, created: 0, updated: 0, skipped: 0, urgent: 0, weak_evidence_alert: 0, interest: 0, urgentMailFallback: 0, weekly: 0, archived: 0, lotto_demoted: 0, check_needed: 0, ...Object.fromEntries(Object.values(GRADE_COUNT_NAMES).map((name) => [name, 0])), ...Object.fromEntries(HOLD_COUNT_NAMES.map((name) => [name, 0])), ...Object.fromEntries([...SIGNAL_COUNT_NAMES, ...DISTRICT_COUNT_NAMES].map((name) => [name, 0])), ...collectEmptyCounts, rental_skipped: rentalSkipped, rental_archived: 0, rental_archived_interest: 0, unapplicable_skipped: 0, unapplicable_region: 0, unapplicable_ended: 0, unapplicable_archived: 0, unapplicable_kept_interest: 0, unapplicable_kept_alert: 0, ...lhScope.counts, ...lhDetailCounts, lh_evaluated: 0, lh_recommended: 0, shared_gain_applied: 0, status_updated: 0, status_deferred: 0, ...emptyScopeCounts(), ...tableScope.counts, excluded_type_deferred: excludedDeferred, ...duplicateScope.counts, kept_on_lookup_failure: 0 };
  const records = [];
  // 신청할 수 없는 공고의 저장된 행. 알림 뒤에 휴지통으로 옮긴다. dry-run은 건수만 센다.
  const unapplicableRows = [];
  // --print에 표시를 붙여 보여 줄, 저장하지 않고 뺀 공고
  const unapplicableNotices = [];

  const molit = createMolitClient({ fetch: fetchFn, key: dataKey, sleep });
  const presale = createPresaleClient({ fetch: fetchFn, key: dataKey, sleep, now, budgetMs: config.market.presale.budgetMs, onSoft: addSoftError });
  const aptInfo = createAptInfoClient({ fetch: fetchFn, key: dataKey, sleep, now, limits: config.market.aptInfo, onSoft: addSoftError });
  const recommendCounts = { recommended: 0, none: 0 };
  const marketCounts = { complexOutliers: 0, stationUsed: 0, stationNoInput: 0, stationNoData: 0, 상: 0, 중: 0, 하: 0 };
  const stationCountNames = { used: 'stationUsed', noInput: 'stationNoInput', noData: 'stationNoData' };
  // 판정용 주택형 조회는 분양가 있는 주택형이 없으면 짧게 다시 읽는다(config.applyhome.modelsEmptyRetryMs). 그래도 비면 soft models_empty로 세고,
  // 저장된 분양가가 있던 공고만 조회 실패처럼 다룬다(src/lotto.js의 evaluateLotto). config.applyhome.modelsEmptyBreaker번 연이어 비면
  // 이번 실행의 나머지는 다시 읽지 않고 조회 실패로 센다(soft models_empty_breaker).
  const getModels = createModelLookup({ fetch: fetchFn, key: dataKey, sleep, emptyRetryMs: config.applyhome?.modelsEmptyRetryMs ?? null, emptyBreaker: config.applyhome?.modelsEmptyBreaker ?? 3 });
  // 같은 단지 창 확대와 시세 상향 검사의 추가 조회(src/window-reader.js). 기본 창 조회기와 따로 만들어 장애 상태와 분양권 시간 예산을 나눈다.
  // 실행당 market.sameComplex.windowMaxCalls건(달 단위), windowBudgetMs까지. 첫 장애 뒤에는 넓히지 않는다(soft same_window_*).
  const sameComplex = config.market.sameComplex ?? {};
  const windowBudgetMs = Number.isFinite(sameComplex.windowBudgetMs) ? sameComplex.windowBudgetMs : 0;
  const windowReader = dataKey && Number.isInteger(sameComplex.windowMaxCalls) && sameComplex.windowMaxCalls > 0
    ? (() => {
      const molitWide = createMolitClient({ fetch: fetchFn, key: dataKey, sleep });
      const presaleWide = createPresaleClient({ fetch: fetchFn, key: dataKey, sleep, now, budgetMs: windowBudgetMs, onSoft: () => {} });
      return createWindowReader({
        getTrades: (code, months) => molitWide.getTrades(code, months),
        getPresale: (code, months) => presaleWide.getTrades(code, months),
        maxCalls: sameComplex.windowMaxCalls,
        budgetMs: windowBudgetMs,
        now: () => now().getTime(),
        onSoft: addSoftError,
      });
    })()
    : null;
  // 시세 추정 경로 건수. 공고 이름은 남기지 않는다.
  // same_window_overridden은 넓힌 창의 같은 단지 추정보다 신뢰도가 높아 비교 단지 추정을 쓴 공고 수다(comparables_path에도 센다).
  const valuationCounts = { same_path: 0, same_ipju: 0, same_window_12: 0, same_window_24: 0, same_window_read_12: 0, same_window_read_24: 0, same_window_overridden: 0, comparables_path: 0, evidence_gate: 0, upside_flagged: 0, umd_repaired: 0, umd_unverified: 0, locality_adopted: 0 };
  const countValuation = (name) => { valuationCounts[name] = (valuationCounts[name] ?? 0) + 1; };
  // 판정하지 않는 공고(대상 외 경로)의 분양가 조회. 판정용 getModels와 조회기를 따로 둔다. 추천 계산에 쓰이는 주택형이 달라지지 않게 하고,
  // 이 조회의 시간 초과나 네트워크 장애가 판정용 조회의 장애 상태(첫 장애 뒤 호출 중단)를 건드리지 않게 하려는 것이다.
  // 짧은 시간 제한(market.priceLookupTimeoutMs)에 재시도 없이 부르고, 실행당 market.priceLookupBudget건과 market.priceLookupBudgetMs까지만 부른다.
  // 넘으면 실행당 한 번만 건수로 남긴다. 저장된 행에 주택형별 분양가가 이미 있으면 부르지 않는다.
  const storedRow = (key) => existing.get(key) ?? dryRunRows?.get(key);
  const getFactModels = createFactLookup({
    getModels: createModelLookup({ fetch: fetchFn, key: dataKey, sleep, fetchOptions: { retries: 0, timeoutMs: config.market.priceLookupTimeoutMs ?? 5000 } }),
    budget: config.market.priceLookupBudget,
    budgetMs: config.market.priceLookupBudgetMs,
    now: () => now(),
    skip: (notice) => Boolean(storedRow(notice.key)?.modelPrices),
    onExceeded: () => addSoftErrorOnce('price_lookup_budget_exceeded'),
    onTimeExceeded: () => addSoftErrorOnce('price_lookup_time_exceeded'),
  });
  // 신도시·공공택지 그룹 APT 공고의 같은 지구 신호(앞 블록 경쟁률, 약한 수요, src/district-signals.js). 읽기 전용 조회라 dry-run도 부른다.
  // 실행당 호출 상한과 시간 예산이 있고 실패는 신호 없음과 soft 건수다. 건수는 counts에 바로 센다(competition_*, district_*).
  const districtSignals = createDistrictSignals({ fetch: fetchFn, key: dataKey, sleep, today, config, now: () => now().getTime(), counts, onSoft: addSoftErrorOnce });
  // 이번 실행에서 upsert한(dry-run이면 할) 공고의 키. 접수 상태는 buildProperties가 같이 쓰므로 따로 고치지 않는다.
  const upsertedKeys = new Set();
  const interestRows = new Map(dryRunRows ?? existing);
  // 판정 순서(evaluationOrder): 같은 단지 창 추가 조회의 실행당 한도를 알림이 가까운 알림 지역 공고가 먼저 쓰고, 나머지는 주택형별 분양가가
  // 아직 없는 공고부터 돈다. 기록(알림 순서)은 수집한 순서로 되돌린다.
  const collectedOrder = new Map(scopedNotices.map((notice, index) => [notice.key, index]));
  const ordered = evaluationOrder(scopedNotices, today, (notice) => alertPriceCheck(notice, config), (notice) => Boolean(storedRow(notice.key)?.modelPrices));
  for (const notice of ordered) {
    // 저장 대상 행은 원본의 최신 값으로 판단한다. 저장이 실패해도 같다. 로또 알림과 같은 기준이고, 옮겨진 날짜로 잘못 보내거나 놓치지 않는다.
    // 접수가 끝나 갱신하지 않는 행은 읽은 그대로 둔다. 이번 실행에 새로 만든 행은 아직 체크될 수 없어 넣지 않는다.
    const row = interestRows.get(notice.key);
    if (row && !(row.end && row.end < today)) interestRows.set(notice.key, overlayNotice(row, notice));
    const previous = existing.get(notice.key);
    if (!previous && isClosedNotice(notice, today)) {
      counts.skipped += 1;
      continue;
    }
    if (previous?.end && previous.end < today) {
      counts.skipped += 1;
      records.push({ notice, status: carriedStatus(notice, previous, config), grade: carriedGrade(notice, previous, config), weakEvidenceAlert: carriedWeakAlert(notice, previous, config), urgentDate: previous.urgentDate, pageId: previous.id });
      continue;
    }
    let evaluation = null;
    if (isActive(notice, today)) {
      try {
        evaluation = await evaluateLotto(notice, {
          config,
          today,
          getModels,
          getFactModels,
          // 관심을 체크한 행은 신청할 수 없는 공고여도 저장하므로 분양가 사실도 조회한다.
          interest: Boolean((previous ?? dryRunRows?.get(notice.key))?.interest),
          // 저장된 행에 주택형별 분양가가 있었는지. 주택형 빈 응답을 장애(조회 실패)로 볼지 자료 없음으로 볼지 가른다.
          storedModelPrices: Boolean(storedRow(notice.key)?.modelPrices),
          getTrades: (code, months) => molit.getTrades(code, months),
          getPresale: (code, months) => presale.getTrades(code, months),
          aptInfo,
          windowReader,
          onValuation: countValuation,
          // dry-run은 저장 대상에 넣지 않은 읽기 전용 행에서 입력을 읽는다.
          walkMinutes: (previous ?? dryRunRows?.get(notice.key))?.walkMinutes ?? null,
          onError: addError,
          onSoft: addSoftError,
          onSoftOnce: addSoftErrorOnce,
          profile,
        });
      } catch (error) {
        addError(safeError(error));
        evaluation = { status: STATUS.UNDETERMINED, reason: '판별 실패', lookupFailed: true };
      }
      // 시세로 로또·아님을 정한 LH 공고 수. 대상 외와 판별 불가(조회 실패, 추정 없음)는 세지 않는다. 이전 판별 유지 전 값으로 센다.
      if (isLhItem(notice) && [STATUS.LOTTO, STATUS.CHECK, STATUS.NOT].includes(evaluation.status)) counts.lh_evaluated += 1;
      // 추천한 LH 공고 수와 차익 공유(나눔형 내 몫, 신혼희망타운)를 반영해 판정한 공고 수. 건수만 남긴다.
      if (isLhItem(notice) && evaluation.recommendation) counts.lh_recommended += 1;
      if (evaluation.sharedGain) counts.shared_gain_applied += 1;
      // dry-run도 읽어 둔 행의 이전 상태로 같은 보호를 적용해 일반 실행과 건수가 같게 한다.
      // 근거 약함·큰 마진 알림 대상이었던 공고도 조회 실패 하나로 알림이 사라지지 않게 같은 규칙으로 둔다. 저장된 표시는 지금 설정으로 다시 본다.
      const before = previous ?? dryRunRows?.get(notice.key);
      // 유지하면 이번 실행의 시세 값은 쓰지 않고(keptPrevious) 알림 문구에는 저장된 안전 마진·마진율을 적는다(stored).
      evaluation = keepPreviousLotto(evaluation, before?.lotto, { previousWeakAlert: storedWeakAlert(before, config.lotto), stored: before });
      // 신도시·공공택지 그룹의 같은 지구 신호. 로또, 대상 외, 이전 판정 유지에는 등급이 바뀌지 않아 부르지 않는다.
      // 신청할 수 없어 아래에서 뺄 공고(droppedAsUnapplicable)도 저장하지 않으므로 이력·경쟁률 호출을 쓰지 않는다.
      if (groupOf(notice, config) === GROUP.NEWTOWN && evaluation.status !== STATUS.LOTTO && evaluation.status !== STATUS.OUT_OF_SCOPE && evaluation.keptPrevious !== true
        && !droppedAsUnapplicable(evaluation, previous ?? dryRunRows?.get(notice.key), notice, today)) {
        const signals = await districtSignals.signalsFor(notice);
        if (signals) evaluation = { ...evaluation, signals };
      }
      // 청약 등급은 내부 판정에서 파생한 값이다. 알림과 이전 로또 유지는 위의 판정(status)만 본다.
      const graded = gradeNotice({ evaluation, notice, config });
      evaluation = { ...evaluation, grade: graded.grade, gradeDetail: graded.detail, gradeReason: graded.gradeReason, gradeSignals: graded.signals, holdCode: graded.holdCode ?? null, holdSub: graded.holdSub ?? null, reason: appendGradeLine(evaluation.reason, graded.line) };
      // 조회 실패(네트워크 장애 등)로 이번에 시세를 못 낸 공고는 저장된 등급·시세를 덮지 않는다. 아래에서 저장을 건너뛰고 저장된 값으로 기록한다.
      if (keepStoredOnLookupFailure(evaluation, before)) {
        evaluation = { ...evaluation, keptStored: true };
        counts.kept_on_lookup_failure += 1;
      }
      counts.evaluated += 1;
      const { evidence } = evaluation;
      if (evidence?.path === 'same') {
        countValuation('same_path');
        if (evidence.ipjuSamples > 0) countValuation('same_ipju');
        if (evidence.windowStep > 0) countValuation(`same_window_${evidence.windowMonths}`);
      } else if (evidence?.path === 'comparables') {
        countValuation('comparables_path');
        if (evidence.gate?.length > 0) countValuation('evidence_gate');
        if (evidence.contest?.winner === 'comparables') countValuation('same_window_overridden');
      }
      if (evaluation.upside) countValuation('upside_flagged');
      // 확인 필요로 정한 공고 수. 근거 약함·큰 마진 알림 대상 말고는 긴급 알림이 가지 않으니 건수로만 남긴다.
      if (evaluation.status === STATUS.CHECK) counts.check_needed += 1;
      if (evaluation.confidence) marketCounts[evaluation.confidence] += 1;
      if (evaluation.stationState) marketCounts[stationCountNames[evaluation.stationState]] += 1;
      if (evaluation.recommendation) recommendCounts.recommended += 1;
      else if (evaluation.recommendation === null) recommendCounts.none += 1;
      const interestRow = interestRows.get(notice.key);
      if (interestRow && !(interestRow.end && interestRow.end < today)) interestRows.set(notice.key, overlayRecommendation(interestRow, evaluation));
      marketCounts.complexOutliers += evaluation.complexOutliers ?? 0;
      // 계산 방식이 바뀌어 로또에서 빠진 공고가 몇 건인지 건수만 남긴다. dry-run은 읽어 둔 행으로 센다.
      const stored = previous ?? dryRunRows?.get(notice.key);
      if (stored?.lotto === STATUS.LOTTO && [STATUS.NOT, STATUS.CHECK, STATUS.UNDETERMINED, STATUS.OUT_OF_SCOPE].includes(evaluation.status)) counts.lotto_demoted += 1;
    }
    // 신청할 수 없는 공고(src/recommend.js의 unapplicableReason)는 저장하지 않고 로또·주간 알림에서도 뺀다. 건수와 사유 종류만 남긴다.
    // 관심을 체크한 행은 보통 공고처럼 갱신하고 로또·주간 알림도 그대로 둔다. 접수가 끝나면 주간 정리가 옮긴다.
    // 로또이거나 근거 약함·큰 마진 알림 대상이면(keptForAlert) 접수가 다 끝나기 전까지 행을 남기고(갱신, 휴지통으로 옮기지 않음) 긴급 알림에 넣는다.
    // 주간 메일에는 넣지 않는다(alertOnly). 건수는 unapplicable_kept_alert다.
    const unapplicable = evaluation?.unapplicable ?? null;
    let alertOnly = false;
    if (unapplicable) {
      const stored = previous ?? dryRunRows?.get(notice.key);
      if (droppedAsUnapplicable(evaluation, stored, notice, today)) {
        counts.unapplicable_skipped += 1;
        counts[`unapplicable_${unapplicable}`] += 1;
        if (stored) unapplicableRows.push(stored);
        unapplicableNotices.push({ notice, status: evaluation.status, unapplicable });
        continue;
      }
      if (stored?.interest) counts.unapplicable_kept_interest += 1;
      else {
        counts.unapplicable_kept_alert += 1;
        alertOnly = true;
      }
    }
    if (evaluation?.keptStored) {
      // 저장된 값 그대로 기록만 한다(접수 기간이 끝난 행과 같은 방식). 긴급 알림은 저장된 로또·근거 약함 표시로 고른다.
      const stored = previous ?? dryRunRows?.get(notice.key);
      upsertedKeys.add(notice.key);
      records.push({ notice, status: carriedStatus(notice, stored, config), grade: carriedGrade(notice, stored, config), weakEvidenceAlert: carriedWeakAlert(notice, stored, config), urgentDate: stored?.urgentDate ?? null, pageId: stored?.id ?? null });
      continue;
    }
    const record = {
      notice,
      status: evaluation?.status ?? carriedStatus(notice, previous, config),
      grade: evaluation?.grade ?? carriedGrade(notice, previous, config),
      gradeDetail: evaluation?.gradeDetail ?? null,
      gradeReason: evaluation?.gradeReason ?? null,
      // 근거 약함·큰 마진 알림 대상(상태는 확인 필요). selectUrgent와 주간 메일 표시가 본다.
      weakEvidenceAlert: evaluation ? evaluation.weakEvidenceAlert === true : carriedWeakAlert(notice, previous, config),
      reason: evaluation?.reason ?? null,
      // 카카오톡은 200자라 비교 단지 목록이 없는 짧은 근거를 쓴다. 메일 대체 발송도 같은 문구다.
      shortReason: evaluation?.shortReason ?? evaluation?.reason ?? null,
      urgentDate: previous?.urgentDate ?? null,
      // 이번 실행에서 판정해 로또가 됐고(유지한 이전 판정이 아님) 저장된 행에 근거 약함·큰 마진 알림 표시(판별 근거)가 있었는지.
      // 같은 날 근거 약함 알림 뒤 로또가 되면 한 번 더 보내는 데 쓴다(selectUrgent). 다시 판정하지 않은 기록은 늘 false다.
      weakUpgrade: evaluation?.status === STATUS.LOTTO && evaluation.keptPrevious !== true && previous?.weakEvidenceAlert === true,
      pageId: previous?.id ?? null,
      // 추천 전형. 프로필이 없으면 undefined다. selectUrgent가 신청할 수 있는 전형이 있는지 본다.
      // 추천이 없는 까닭이 확인된 것이 아니라 단계 자료가 없어서면(trackUnknown) 모르는 값(undefined)으로 두어 알림을 막지 않는다.
      recommendation: evaluation?.trackUnknown ? undefined : evaluation?.recommendation,
      // 관심 체크나 알림으로 남긴 신청할 수 없는 공고. --print 표시에만 쓴다.
      unapplicable,
      // 신청할 수 없지만 긴급 알림을 위해서만 남긴 기록. 주간 메일에서 뺀다.
      alertOnly,
    };
    upsertedKeys.add(notice.key);
    // 등급별 건수. 저장하거나 알림 후보로 남긴 이번 실행의 판정만 센다. 공고 이름은 남기지 않는다.
    if (evaluation?.grade) counts[GRADE_COUNT_NAMES[evaluation.grade]] += 1;
    // 신호별 건수(signal_<코드>). 약한 수요가 막은 오를 신호도 센다. presale_block은 구현 전이라 늘 0이다.
    for (const code of evaluation?.gradeSignals ?? []) counts[`signal_${code}`] += 1;
    // 판정 보류 사유별 건수(grade_hold_<사유>)와 신뢰도 하의 주된 세부(grade_hold_low_<세부>).
    if (evaluation?.holdCode) {
      counts[`grade_hold_${evaluation.holdCode}`] += 1;
      if (evaluation.holdCode === HOLD.LOW_CONFIDENCE && evaluation.holdSub) counts[`grade_hold_low_${evaluation.holdSub}`] += 1;
    }
    if (store) {
      try {
        record.pageId = await store.upsert(notice, evaluation, previous, today);
        counts[previous ? 'updated' : 'created'] += 1;
      } catch (error) {
        notionFailed = true;
        record.pageId = previous?.id ?? null;
        addError(safeError(error));
      }
    }
    records.push(record);
  }
  records.sort((a, b) => collectedOrder.get(a.notice.key) - collectedOrder.get(b.notice.key));
  // 청약홈이 오류 없이 비운 종류(suspectEmptyKinds)의 저장 행은 이번에 수집되지 않아 기록이 없다. 저장된 로또·근거 약함 알림 행이
  // 접수 시작일 긴급 알림을 놓치지 않게, 접수가 끝나지 않은 행을 저장된 값으로 기록 뒤에 더한다. 다시 판정하거나 저장하지 않는다.
  const carried = carriedRecords([...(dryRunRows ?? existing).values()], applyhomeResult.suspectEmptyKinds, today, new Set(collectedOrder.keys()), config);
  counts.collect_empty_carried = carried.length;
  records.push(...carried);
  // 방어용이다. 접수 종료일이 지난 행은 판별 전에 건너뛰어 지금은 주간 정리 대상과 겹치지 않지만, 겹치더라도 두 번 옮기지 않게 뺀다.
  for (const row of unapplicableRows) {
    existing.delete(row.key);
    dryRunRows?.delete(row.key);
  }

  // 주간 메일은 발송 기록이 필요해 Notion이 정상일 때만 보낸다.
  let weeklyDone = false;
  if (store) {
    weeklyDone = await sendWeekly({ records, store, sendMail, config, today, flags, applyhomeResult, addError, counts, markNotionFailed: () => { notionFailed = true; } });
  }

  if (!flags.dryRun) {
    const alertContext = {
      store,
      sendKakao,
      sendMail,
      today,
      addError,
      counts,
      markLost: () => { urgentLost = true; },
      markNotionFailed: () => { notionFailed = true; },
    };
    // 긴급 알림은 놓치는 쪽이 더 나쁘므로 기록할 곳이 없어도 보낸다. 다음 실행과 중복될 수 있다.
    const urgent = selectUrgent(records, today, config.alertRegions);
    for (const record of urgent) {
      const reason = record.shortReason ?? record.reason;
      // 근거 약함·큰 마진 알림은 머리말과 안내 줄이 다르다. 대체 메일과 발송일 기록은 로또 알림과 같다.
      const weak = isWeakAlert(record);
      const text = weak ? buildWeakAlertText({ notice: record.notice, stage: record.stage, reason }) : buildKakaoText({ notice: record.notice, stage: record.stage, reason });
      const sent = await deliverAlert(record, text, 'urgent', alertContext);
      if (sent && weak) counts.weak_evidence_alert += 1;
    }
    // 발송 실패가 실제로는 전달됐을 수 있어, 로또 쪽이 실패한 공고도 이번 실행에서 다시 보내지 않는다.
    const handledKeys = new Set(urgent.map((record) => record.notice.key));
    for (const record of selectInterest([...interestRows.values()], today, handledKeys)) {
      const text = buildKakaoText({ notice: record.notice, stage: record.stage, prefix: '[관심 청약]', verb: record.recommended ? '오늘 접수' : '오늘 시작' });
      await deliverAlert(record, text, 'interest', alertContext);
    }
  }

  // 이번 실행에서 휴지통으로 옮긴 행의 id. 접수 상태를 고치지 않는다.
  const archivedIds = new Set();
  // 주간 메일과 발송 기록이 끝난 실행에서만 정리한다. 긴급 알림 뒤에 두어 발송과 기록을 막지 않는다.
  if (weeklyDone) {
    const { ended } = splitEndedPages([...existing.values()], today);
    const { archived, failed, done } = await archivePages(store, ended, (error) => {
      addError('cleanup_failed');
      addError(safeError(error));
    });
    counts.archived = archived;
    done.forEach((id) => archivedIds.add(id));
    if (failed > 0) notionFailed = true;
  }

  // 저장된 임대 행을 휴지통으로 옮긴다. 일반 실행마다 하고, 알림 뒤라 실패해도 발송을 막지 않는다.
  if (store && rentalRows.length > 0) {
    for (const row of rentalRows) {
      try {
        await store.archivePage(row.id);
        counts.rental_archived += 1;
        if (row.interest) counts.rental_archived_interest += 1;
      } catch (error) {
        notionFailed = true;
        addError('rental_archive_failed');
        addError(safeError(error));
      }
    }
  }

  // LH 범위 밖(분양이 아니거나 대상 지역 밖) 행을 휴지통으로 옮긴다. 임대 행처럼 알림 뒤라 실패해도 발송을 막지 않는다.
  if (store) {
    for (const row of lhScope.archiveRows) {
      try {
        await store.archivePage(row.id);
        counts.lh_out_of_scope_archived += 1;
      } catch (error) {
        notionFailed = true;
        addError('lh_out_of_scope_archive_failed');
        addError(safeError(error));
      }
    }
  }

  // 오피스텔·도시형, 토지임대부·지분적립형, 수도권 밖, 중복에서 진 공고의 저장된 행을 휴지통으로 옮긴다. 관심 체크 행은 위에서 남겼고, 한 행은 한 목록에만 있다.
  // 임대 행처럼 알림 뒤라 실패해도 발송을 막지 않는다. 오류에는 종류만 남긴다.
  if (store) {
    const scopeArchives = [
      [urbtyRows, 'urbty_archived', 'urbty_archive_failed'],
      [excludedRows, 'excluded_type_archived', 'excluded_type_archive_failed'],
      [regionRows, 'region_scope_archived', 'region_scope_archive_failed'],
      [duplicateRows, 'duplicate_archived', 'duplicate_archive_failed'],
    ];
    for (const [rows, countName, failKind] of scopeArchives) {
      const { archived, failed, done } = await archivePages(store, rows, (error) => {
        addError(failKind);
        addError(safeError(error));
      });
      counts[countName] += archived;
      done.forEach((id) => archivedIds.add(id));
      if (failed > 0) notionFailed = true;
    }
  }

  // 신청할 수 없는 공고의 저장된 행을 휴지통으로 옮긴다. 이번 실행에 수집된 공고의 행만이고, 관심 체크 행은 위에서 남겼다.
  // 임대 행처럼 알림 뒤라 실패해도 발송을 막지 않는다.
  if (store) {
    for (const row of unapplicableRows) {
      try {
        await store.archivePage(row.id);
        counts.unapplicable_archived += 1;
      } catch (error) {
        notionFailed = true;
        addError('unapplicable_archive_failed');
        addError(safeError(error));
      }
    }
  }

  // 이번 실행에서 다시 판정하지 않은 저장된 행(접수가 끝나 건너뛴 행, 이번에 수집되지 않은 행)은 접수 상태만 고친다.
  // 저장된 날짜로 계산해 값이 다를 때만 그 속성 하나를 보낸다. 다른 열(로또 여부, 분양가, 마진)은 건드리지 않는다.
  // 알림 뒤에 하고, 실패해도 오류 메일 없이 건수만 남긴다. dry-run은 쓰지 않고 후보 수만 센다.
  // 이번 실행에 수집한 공고의 날짜가 저장된 날짜보다 최신이므로 그 공고는 수집한 날짜로 계산한다(정정으로 일정이 바뀐 공고를 마감으로 적지 않게).
  // 연속 3번 실패하면 멈추고, 실행당 market.statusUpdateMax(기본 150)건까지만 고친다. 나머지는 다음 실행에서 이어 간다.
  const collectedByKey = new Map(scopedNotices.map((notice) => [notice.key, notice]));
  const statusUpdates = selectStatusUpdates(
    [...(dryRunRows ?? existing).values()].filter((row) => !upsertedKeys.has(row.key) && !archivedIds.has(row.id)),
    today,
    (key) => collectedByKey.get(key) ?? null,
  );
  if (store) {
    const maxUpdates = Number.isInteger(config.market.statusUpdateMax) && config.market.statusUpdateMax >= 0 ? config.market.statusUpdateMax : STATUS_UPDATE_MAX;
    let attempts = 0;
    let streak = 0;
    for (const [index, { row, status }] of statusUpdates.entries()) {
      if (attempts >= maxUpdates || streak >= STATUS_FAIL_STREAK) {
        counts.status_deferred = statusUpdates.length - index;
        if (streak >= STATUS_FAIL_STREAK) addSoftErrorOnce('reception_status_breaker');
        break;
      }
      try {
        const written = await store.setReceptionStatus(row.id, status);
        if (written) {
          counts.status_updated += 1;
          attempts += 1;
        }
        streak = 0;
      } catch {
        addSoftError('reception_status_failed');
        attempts += 1;
        streak += 1;
      }
    }
  }

  if (flags.dryRun) {
    // lotto·check_needed는 이번 실행의 판정만 센다(등급 건수처럼). 청약홈 빈 응답 때 저장된 값으로 더한 기록(carried)은 긴급 알림 전용이라
    // 여기서 빼고, urgent_candidates에만 든다(일반 실행에서 알림이 가므로).
    const judged = records.filter((record) => !record.carried);
    const lotto = judged.filter((record) => record.status === STATUS.LOTTO).length;
    const checkNeeded = judged.filter((record) => record.status === STATUS.CHECK).length;
    const urgent = selectUrgent(records, today, config.alertRegions);
    // Notion을 읽지 못한 dry-run은 후보를 알 수 없어 건수를 남기지 않는다.
    const interest = dryRunRows
      ? ` interest_candidates=${selectInterest([...interestRows.values()], today, new Set(urgent.map((record) => record.notice.key))).length}`
      : '';
    const gradeCounts = Object.values(GRADE_COUNT_NAMES).map((name) => `${name}=${counts[name]}`).join(' ');
    // urgent_candidates는 근거 약함·큰 마진 알림 후보(weak_alert_candidates)를 포함한다.
    const weakCandidates = urgent.filter(isWeakAlert).length;
    log(`dry-run lotto=${lotto} check_needed=${checkNeeded} ${gradeCounts} urgent_candidates=${urgent.length} weak_alert_candidates=${weakCandidates}${interest}`);
    // 휴지통으로 옮길 저장된 임대 행 수. Notion을 읽지 못했으면 남기지 않는다.
    if (dryRunRows) log(`dry-run rental_archive_candidates=${rentalRows.length}`);
    // 휴지통으로 옮길 신청할 수 없는 공고의 행 수. 마찬가지로 Notion을 읽지 못했으면 남기지 않는다.
    if (dryRunRows) log(`dry-run unapplicable_archive_candidates=${unapplicableRows.length}`);
    // 휴지통으로 옮길 LH 범위 밖 행 수. 마찬가지로 Notion을 읽지 못했으면 남기지 않는다.
    if (dryRunRows) log(`dry-run lh_out_of_scope_archive_candidates=${lhScope.archiveRows.length}`);
    // 휴지통으로 옮길 오피스텔·도시형, 수도권 밖, 중복 행 수. 마찬가지로 Notion을 읽지 못했으면 남기지 않는다.
    if (dryRunRows) {
      log(`dry-run urbty_archive_candidates=${urbtyRows.length} excluded_type_archive_candidates=${excludedRows.length} region_scope_archive_candidates=${regionRows.length} duplicate_archive_candidates=${duplicateRows.length} duplicate_pairs_examined=${duplicateScope.counts.duplicate_pairs_examined}`);
      // 일반 실행이면 막힐지 여부(table_cleanup_blocked). 건수만 남긴다.
      const limits = cleanupLimits(config);
      log(`dry-run cleanup_candidates=${cleanupCandidates} stored_rows=${storedTotal} max_rows=${limits.maxRows} max_share=${limits.maxShare} would_block=${cleanupWouldBlock}`);
    }
    // 접수 상태를 고칠 저장된 행 수. 마찬가지로 Notion을 읽지 못했으면 남기지 않는다.
    if (dryRunRows) log(`dry-run status_update_candidates=${statusUpdates.length}`);
  }
  if (flags.print) {
    // 로컬 조회 전용이다(Actions에서는 꺼진다). 신청할 수 없는 공고도 표시를 붙여 보여 준다.
    for (const { notice, status, unapplicable } of [...records, ...unapplicableNotices]) {
      const mark = unapplicable ? ` (unapplicable:${unapplicable})` : '';
      log(`${status ?? '-'} | ${notice.region ?? '-'} | ${notice.typeLabel} | ${notice.name} | ${notice.overallStart ?? '-'} ~ ${notice.overallEnd ?? '-'}${mark}`);
    }
  }

  log(`collected=${collected.length} ${Object.entries(counts).map(([name, value]) => `${name}=${value}`).join(' ')}`);
  log(`errors=${[...errors].map(([kind, count]) => `${kind}:${count}`).join(',') || 'none'}`);
  log(`market apt_calls=${aptInfo.stats().calls} station_used=${marketCounts.stationUsed} station_no_input=${marketCounts.stationNoInput} station_no_data=${marketCounts.stationNoData} complex_outliers=${marketCounts.complexOutliers} confidence_high=${marketCounts.상} confidence_mid=${marketCounts.중} confidence_low=${marketCounts.하} ${umdFormatCounts(molit.stats(), presale.stats())} soft=${[...softErrors].map(([kind, count]) => `${kind}:${count}`).join(',') || 'none'}`);
  // 추천 기능 상태와 건수만 남긴다. 프로필 내용과 신청자 이름표는 남기지 않는다. v2는 신청자 수만 덧붙인다.
  const applicantCount = profile?.version === 2 ? ` version=2 applicants=${profile.applicants.length}` : '';
  log(`recommend profile=${profileStatus} recommended=${recommendCounts.recommended} none=${recommendCounts.none}${applicantCount}`);
  // LH 유형 값(`상위/세부`)별 건수. 분류 이름만 남기고 공고 이름은 남기지 않는다(src/lh-scope.js의 lhTypeLogLabel).
  log(`lh_types ${formatLhTypes(lhTypeCounts) || 'none'}`);
  // 유형 규칙을 통과한 LH 공고의 공급지역별 건수. 지역 값 형식을 확인하는 용도이고 지역 이름만 남긴다.
  log(`lh_sale_regions ${formatLhTypes(lhScope.saleRegions) || 'none'}`);
  // LH 상세·공급 값의 모양(숫자 9, 한글 가, 영문 a)과 접수 대상 이름별 건수. 값 자체는 남기지 않는다(src/lh-detail-map.js).
  log(formatShapeLine(lhShapes));
  // 응답의 블록과 필드 이름. 구조 확인이 끝나 기본으로 끈다(lh.schemaProbeLog).
  if (config.lh.schemaProbeLog) for (const line of lhDetail.schemaLines()) log(line);
  // 시세 추정 경로와 같은 단지 창 확대, 근거 약함 게이트, 시세 상향 가능성 건수. window_calls는 추가 조회(달 단위) 수다.
  log(`valuation ${Object.entries(valuationCounts).map(([name, value]) => `${name}=${value}`).join(' ')} window_calls=${windowReader?.stats().calls ?? 0} window_stopped=${windowReader?.stats().stopped ?? 'none'}`);
  log(`trade_tags ${tagCounts(molit.stats())}`);
  // 연결 실패의 원인 코드(호출 종류:코드:건수). 네트워크 장애의 성격(주소 해석, 연결 시간 초과, IPv6 경로 없음)을 가리는 데 쓴다.
  log(`network_causes ${networkCauseSummary()}`);
  log(`presale_tags ${tagCounts(presale.stats())}`);
  log(`sale_tag_names=${molit.tagNames()}`);
  log(`presale_tag_names=${presale.tagNames()}`);
  log(`apt_tags ${tagCounts(aptInfo.tags())} bands=${aptInfo.bandCounts()}`);

  let summaryFailed = false;
  if (errors.size > 0 && !flags.dryRun) {
    try {
      await sendMail(buildErrorMail(errors, today));
    } catch (error) {
      summaryFailed = true;
      log(`error summary mail failed: ${safeError(error)}`);
    }
  }

  const fail = notionFailed
    || applyhomeResult.failedAll
    || urgentLost
    || env.KAKAO_SECRET_WRITE_OUTCOME === 'failure'
    || summaryFailed;
  return fail ? 1 : 0;
}

// 카카오로 보내고, 실패하면 메일로 대신 보낸 뒤 발송일을 기록한다. 로또와 관심 알림이 함께 쓴다.
// 카카오나 대체 메일로 보냈으면 true를 돌려준다.
async function deliverAlert({ notice, pageId, reason }, text, countName, { store, sendKakao, sendMail, today, addError, counts, markLost, markNotionFailed }) {
  let sent = false;
  try {
    await sendKakao({ text, url: notice.url });
    sent = true;
    counts[countName] += 1;
  } catch (error) {
    addError(safeError(error));
    try {
      // 메일은 길이 제한이 없어 비교 단지 목록이 있는 전체 근거를 함께 보낸다.
      await sendMail(buildUrgentMail({ notice, text, url: notice.url, reason }));
      sent = true;
      counts[countName] += 1;
      counts.urgentMailFallback += 1;
    } catch (mailError) {
      addError(safeError(mailError));
    }
  }
  if (!sent) {
    markLost();
    addError('urgent_lost');
  } else if (store && pageId) {
    try {
      await store.stampUrgent(pageId, today);
    } catch (error) {
      markNotionFailed();
      addError(safeError(error));
      addError('urgent_sent_without_stamp');
    }
  } else {
    addError('urgent_sent_without_stamp');
  }
  return sent;
}

async function sendWeekly({ records, store, sendMail, config, today, flags, applyhomeResult, addError, counts, markNotionFailed }) {
  let lastMonday;
  try {
    lastMonday = await store.getWeeklyState();
  } catch (error) {
    markNotionFailed();
    addError(safeError(error));
    return false;
  }
  if (!shouldSendWeekly(today, lastMonday, flags.forceWeekly)) return false;
  // 청약홈이 일부라도 실패하거나, 접수 중인 저장 행이 있는 종류가 오류 없이 비었으면(suspectEmptyKinds) 수요일 또는 강제 실행 전까지 다음 실행으로 미룬다.
  const partial = applyhomeResult.errors.length > 0 || (applyhomeResult.suspectEmptyKinds ?? []).length > 0;
  if (applyhomeResult.failedAll || (partial && weekdayOf(today) !== 3 && !flags.forceWeekly)) {
    addError('weekly_deferred');
    return false;
  }
  const { monday, sunday } = weekRange(today);
  // 신청할 수 없지만 긴급 알림을 위해서만 남긴 기록(alertOnly)은 주간 메일에 싣지 않는다.
  const items = selectWeekly(records.filter((record) => !record.alertOnly), monday, sunday, config.alertRegions);
  const warning = partial
    ? (applyhomeResult.errors.length > 0 ? '일부 청약홈 조회가 실패해 누락이 있을 수 있습니다.' : '일부 청약홈 조회가 비어 있어 누락이 있을 수 있습니다.')
    : null;
  try {
    await sendMail(buildWeeklyMail({ items, monday, sunday, warning }));
    counts.weekly += 1;
  } catch (error) {
    addError(safeError(error));
    return false;
  }
  try {
    await store.setWeeklyState(monday);
  } catch (error) {
    markNotionFailed();
    addError(safeError(error));
    return false;
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run({ argv: process.argv.slice(2) }).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.log(`fatal: ${safeError(error)}`);
      process.exitCode = 1;
    },
  );
}
