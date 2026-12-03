// 신도시·공공택지 그룹 APT 공고의 같은 지구 신호(청약 등급의 오를 신호 (d)와 약한 수요 신호). 실행마다 하나 만든다.
// - 같은 지구 앞 블록: 최근 grade.historyMonths(12)개월 청약홈 APT 공고 중 지구 이름(src/notice-class.js의 districtKeyOf)이 같고
//   시도와 시군구(주소)가 같은 다른 공고. 같은 공고가 LH와 청약홈에 함께 올라온 쌍(이름이나 블록이 같고 공고일이 duplicateToleranceDays일 안)은 뺀다.
// - 오를 신호(경쟁률): 앞 블록의 일반공급 1순위 평균 경쟁률(접수건수 합 / 공급세대수 합, 청약홈 경쟁률 API)이 grade.competition.minRate(10) 이상
// - 약한 수요: 앞 블록에 1순위 미달(어느 주택형이든 접수건수 < 공급세대수)이 있었거나, 같은 지구에 무순위(04)·임의공급 공고가 있었음
// - 오를 신호 (c) 앞 블록 분양권 웃돈은 아직 없다(TODO). 앞 블록 공고와 국토부 분양권 단지명을 맞출 근거가 없어서다. 볼 공고 수만 센다.
// 공고 이력과 경쟁률은 읽기 전용 조회다. 실패하면 신호 없음이고 soft 건수만 남긴다(오류 메일 없음). 첫 장애 뒤에는 부르지 않는다.
// 경쟁률 API는 실행당 grade.competition.maxCalls건과 budgetMs까지만 부른다. 같은 블록은 실행 안에서 한 번만 부른다.
// 공고 이력은 grade.historyBudgetMs(30초) 안에서 모두 합쳐 grade.historyMaxPages쪽까지만 읽고, 그 시간도 경쟁률 budgetMs에 든다(이력을 읽기 시작할 때부터 잰다).
// 넘으면 이력 없음이라 신호가 없고 soft 건수(district_history_capped)만 남긴다(오류 메일 없음). 이력은 표 지역(tableRegions) 공고만 쓴다.
import { COMPETITION_OP, fetchCompetitionRows, summarizeCompetition } from './pipeline/applyhome-competition.js';
import { ENDPOINTS, fetchOdcloudAll, normalizeDetail } from './sources/applyhome.js';
import { GROUP, districtKeyOf, groupOf, isTwinNotice, sameDistrictArea } from './notice-class.js';
import { addDays, safeError } from './util.js';

// 로그 건수 이름. main이 0으로 시작해 센다.
export const DISTRICT_COUNT_NAMES = ['competition_calls', 'competition_capped', 'competition_failed', 'district_unmatched', 'district_area_unknown', 'district_history_failed', 'district_history_capped', 'signal_presale_block_todo'];

const DEFAULTS = { historyMonths: 12, historyBudgetMs: 30000, historyMaxPages: 9, minRate: 10, maxCalls: 20, budgetMs: 60000, timeoutMs: 10000 };

export function districtSettings(config) {
  const grade = config.grade ?? {};
  const competition = grade.competition ?? {};
  const pick = (value, fallback) => (Number.isFinite(value) && value >= 0 ? value : fallback);
  return {
    historyMonths: pick(grade.historyMonths, DEFAULTS.historyMonths),
    historyBudgetMs: pick(grade.historyBudgetMs, DEFAULTS.historyBudgetMs),
    historyMaxPages: pick(grade.historyMaxPages, DEFAULTS.historyMaxPages),
    minRate: pick(competition.minRate, DEFAULTS.minRate),
    maxCalls: pick(competition.maxCalls, DEFAULTS.maxCalls),
    budgetMs: pick(competition.budgetMs, DEFAULTS.budgetMs),
    timeoutMs: pick(competition.timeoutMs, DEFAULTS.timeoutMs),
  };
}

// 경쟁률 요약(summarizeCompetition)에서 쓰는 값. rate는 단지 1순위 평균 경쟁률(일부 주택형을 읽지 못했으면 null),
// shortfall은 어느 주택형이든 1순위 미달인지다. 요약이 없으면 null이다.
export function competitionFacts(summary) {
  if (!summary) return null;
  return {
    rate: Number.isFinite(summary.rate) ? summary.rate : null,
    shortfall: (summary.byType ?? []).some((item) => item.shortfall === true),
  };
}

// 이번 실행을 멈출 장애. 시간 초과, 네트워크, 인증(활용신청 전) 오류다.
const isOutage = (kind) => /_(timeout|network)$/.test(kind) || /_http_(401|403)$/.test(kind);

// 실행마다 하나. signalsFor(notice)는 { district, competition, weakDemand, earlierBlocks } 또는 null(신도시 그룹이 아님, 지구 모름, 이력 없음)을
// 돌려주고 던지지 않는다. counts는 main의 건수 객체(DISTRICT_COUNT_NAMES)다.
export function createDistrictSignals({ fetch, key, sleep, today, config, now = () => Date.now(), counts = {}, onSoft = () => {}, endpoints = ENDPOINTS }) {
  const settings = districtSettings(config);
  const twinDays = Number.isInteger(config.duplicateToleranceDays) && config.duplicateToleranceDays >= 0 ? config.duplicateToleranceDays : 3;
  const count = (name) => { counts[name] = (counts[name] ?? 0) + 1; };
  const from = addDays(today, -Math.round(settings.historyMonths * 30.4375));
  const fetchOptions = { retries: 1, timeoutMs: settings.timeoutMs };
  let history;
  let stopped = false;
  let firstCallAt = null;
  const cache = new Map();

  // 최근 historyMonths개월 공고(APT, 무순위·잔여세대, 임의공급). 한 번만 읽는다. 하나라도 실패하면 이력 없음(null)이다.
  // 시간(historyBudgetMs)이나 쪽 수(historyMaxPages)를 넘으면 멈추고 이력 없음이다. 표 지역(tableRegions) 밖 공고는 버린다.
  const regions = Array.isArray(config.tableRegions) && config.tableRegions.length > 0 ? new Set(config.tableRegions) : null;
  const CAPPED = 'district_history_capped';
  function loadHistory() {
    if (history !== undefined) return history;
    history = (async () => {
      if (!key) return null;
      const startedAt = now();
      // 이력 읽는 시간도 경쟁률 시간 예산에 넣는다.
      if (firstCallAt === null) firstCallAt = startedAt;
      let pages = 0;
      const beforePage = () => {
        const left = settings.historyBudgetMs - (now() - startedAt);
        if (pages >= settings.historyMaxPages || left <= 0) throw Object.assign(new Error(), { kind: CAPPED });
        pages += 1;
        return { timeoutMs: Math.min(settings.timeoutMs, left) };
      };
      try {
        const kinds = ['apt', 'remainder', 'arbitrary'];
        const notices = [];
        for (const endpoint of endpoints.filter((item) => kinds.includes(item.kind))) {
          const value = endpoint.dateFormat === 'compact' ? from.replace(/-/g, '') : from;
          const rows = await fetchOdcloudAll({ fetch, key, op: endpoint.op, params: { 'cond[RCRIT_PBLANC_DE::GTE]': value }, sleep, fetchOptions, beforePage });
          for (const row of rows) {
            const notice = normalizeDetail(endpoint, row);
            if (notice && (!regions || regions.has(notice.region))) notices.push(notice);
          }
        }
        // 마지막 쪽이 시간을 넘겨 끝났어도 이력은 쓴다. 넘긴 시간은 경쟁률 예산에서 빠진다.
        return notices;
      } catch (error) {
        const kind = error?.kind === CAPPED ? CAPPED : 'district_history_failed';
        count(kind);
        onSoft(kind);
        return null;
      }
    })();
    return history;
  }

  // 블록 하나의 경쟁률. 상한·시간 예산·장애로 부르지 않으면 null이다.
  async function competitionOf(block) {
    const id = `${block.houseManageNo}-${block.pblancNo}`;
    if (cache.has(id)) return cache.get(id);
    if (stopped) {
      count('competition_capped');
      return null;
    }
    const elapsed = firstCallAt === null ? 0 : now() - firstCallAt;
    if ((counts.competition_calls ?? 0) >= settings.maxCalls || elapsed > settings.budgetMs) {
      count('competition_capped');
      return null;
    }
    if (firstCallAt === null) firstCallAt = now();
    count('competition_calls');
    try {
      const rows = await fetchCompetitionRows({ fetch, key, houseManageNo: block.houseManageNo, pblancNo: block.pblancNo, sleep, op: COMPETITION_OP, fetchOptions });
      const facts = competitionFacts(summarizeCompetition(rows));
      cache.set(id, facts);
      return facts;
    } catch (error) {
      const kind = safeError(error);
      count('competition_failed');
      onSoft('competition_failed');
      if (isOutage(kind)) stopped = true;
      cache.set(id, null);
      return null;
    }
  }

  return {
    async signalsFor(notice) {
      if (groupOf(notice, config) !== GROUP.NEWTOWN) return null;
      const district = districtKeyOf(notice.name, config);
      if (!district) {
        count('district_unmatched');
        return null;
      }
      // 시군구를 모르면 같은 지구를 가릴 수 없어 신호 없음이다(이력을 읽지 않는다).
      if (!sameDistrictArea(notice, notice)) {
        count('district_area_unknown');
        return null;
      }
      // 오를 신호 (c)(같은 지구 앞 블록 분양권 웃돈)는 구현하지 않았다. 볼 공고 수만 센다.
      count('signal_presale_block_todo');
      const notices = await loadHistory();
      if (!notices) return null;
      const until = notice.announceDate && notice.announceDate < today ? notice.announceDate : today;
      const other = (item) => item.key !== notice.key && item.houseManageNo !== notice.houseManageNo
        && Boolean(item.announceDate) && item.announceDate >= from && item.announceDate <= until
        && districtKeyOf(item.name, config) === district && sameDistrictArea(item, notice) && !isTwinNotice(item, notice, twinDays);
      const earlier = notices.filter((item) => item.kind === 'apt' && other(item))
        .sort((a, b) => (a.announceDate < b.announceDate ? 1 : a.announceDate > b.announceDate ? -1 : 0));
      const leftovers = notices.filter((item) => ((item.kind === 'remainder' && item.houseSecd === '04') || item.kind === 'arbitrary') && other(item));
      let weakDemand = leftovers.length > 0 ? { kind: 'leftover', count: leftovers.length } : null;
      let best = null;
      for (const block of earlier) {
        const facts = await competitionOf(block);
        if (!facts) continue;
        if (facts.shortfall) weakDemand = { kind: 'shortfall' };
        if (Number.isFinite(facts.rate) && (!best || facts.rate > best.rate)) best = { rate: facts.rate };
      }
      return { district, competition: best, weakDemand, earlierBlocks: earlier.length };
    },
    minRate: settings.minRate,
  };
}
