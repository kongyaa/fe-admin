// 일회성 청약 등급 백테스트(버리는 브랜치용, backtest/grade-2026). 운영 코드는 고치지 않고 그대로 부른다.
// bt-targets.txt의 공고마다 today=공고일로 두고 운영과 같은 경로(collectApplyhome → evaluateLotto → 같은 지구 신호 → gradeNotice)를 돈다.
// Notion, 카카오, Gmail 클라이언트는 만들지 않는다. 아무것도 보내거나 쓰지 않는다. 공개 자료(공고 키, 등급, 숫자)만 출력한다.
//
// 모드
//   node backtest.js --plan [--shards 6] [--out bt-plan.json]  : 공고를 수집해 대상마다 shard를 정한다(시군구 코드별로 묶어 조회를 나눠 쓴다).
//   node backtest.js --shard i [--shards 6] [--plan bt-plan.json] : 그 shard의 대상을 평가하고 대상마다 `BT {json}` 한 줄을 찍는다.
// bt-rerun.txt에 키가 있으면(한 줄에 하나, #은 주석) 그 키만 평가한다(실패분 다시 돌리기).
//
// 미래 자료를 쓰지 않는 방법
// - 실거래·분양권: 운영의 completeMonths(today, n)가 today가 든 달을 빼고 앞의 완결된 달만 읽는다. 창 확대(12·24개월)와 시세 상향 검사도 같다.
//   그래서 읽는 거래는 모두 today 앞의 거래일이다. 다만 today 뒤에 신고되었거나 해제된 거래는 지금 응답에 섞여 있다(신고 시점 필드가 없다).
// - 같은 지구 앞 블록: 운영 코드가 공고일 <= today인 블록만 본다. 경쟁률은 그 블록의 1순위 접수가 today 전에 끝났을 때만 응답을 주고,
//   아니면 빈 응답(자료 없음)을 돌려준다(fetch 심).
// - 공고 이력: 이력 조회의 시작일 조건을 전체 대상에 공통인 하한으로 바꿔 한 번만 읽고, 운영 코드의 기간 필터(today-12개월 ~ today)가 거른다.
//
// 실행 기록: r0 c89ac4c, r1 2차 보정(1b90a70, 665825e), r2 3차 보정(이미 지은 단지의 옛 건물 기준, 반복 공급은 같은 단지 거래로만 로또),
// r3 4차 보정(스트레스 검사 좁힘, 차수 이름 일치, 동네 거래 없는 동, 시군구 찾기, 임대 이름, 임의공급 기준 복원, 공급 차수 a405542).
// r4 5차 보정(인천 개편 짝 코드 묶음, 임차인모집 우선, 시군 줄기 뒤 동 이름, 공급 차수 말, 괄호·ASCII 차수 6b21cbc).
// r5 6차 보정(인천 새 코드를 모든 달 읽음 3e263bf), 인천 공고만(bt-rerun.txt).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { ENDPOINTS, collectApplyhome, createModelLookup } from './src/sources/applyhome.js';
import { createMolitClient, createPresaleClient } from './src/sources/molit.js';
import { createAptInfoClient } from './src/sources/apt-info.js';
import { createWindowReader } from './src/window-reader.js';
import { createDistrictSignals } from './src/district-signals.js';
import { STATUS, evaluateLotto, isRepeatSale, keepPreviousLotto, subjectJibun } from './src/lotto.js';
import { gradeNotice } from './src/grade.js';
import { GROUP, gradeTypeOf, groupOf } from './src/notice-class.js';
import { adoptLocality, buildSubject, cleanTrades, readPresaleByCodes, readTradesFor, repairDong, sameComplexRows } from './src/market-estimate.js';
import { resolveAddress } from './src/sgg-codes.js';
import { isRental } from './src/rental.js';
import { isActive } from './src/main.js';
import { addDays, completeMonths, decodeServiceKey, defaultSleep, maskServiceKey, safeError } from './src/util.js';

const env = process.env;
const log = (line = '') => console.log(line);
const args = process.argv.slice(2);
const argOf = (name, fallback = null) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const planMode = args.includes('--plan');
const shards = Number(argOf('--shards', '6'));
const shard = Number(argOf('--shard', '0'));
const planFile = argOf('--plan-file', 'bt-plan.json');

const key = decodeServiceKey(env.DATA_GO_KR_KEY);
if (!key) {
  log('DATA_GO_KR_KEY missing');
  process.exit(2);
}
maskServiceKey(env.DATA_GO_KR_KEY, env);
maskServiceKey(key, env);

// ---- 설정. 실행당 호출 상한과 시간 예산만 백테스트용으로 올린다(판정 기준 값은 그대로). ----
const baseConfig = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8'));
const BIG_MS = 10 ** 12;
const config = structuredClone(baseConfig);
config.market.sameComplex.windowMaxCalls = 1_000_000; // 300 → 사실상 무제한(대상마다 새 조회기, 아래 달 단위 캐시를 같이 씀)
config.market.sameComplex.windowBudgetMs = BIG_MS; // 150000 → 무제한
config.market.presale.budgetMs = BIG_MS; // 120000 → 무제한
config.market.aptInfo.maxCallsPerRun = 1_000_000; // 300 → 무제한
config.market.aptInfo.budgetMs = BIG_MS; // 120000 → 무제한
config.grade.competition.maxCalls = 1000; // 20 → 1000(대상마다 새 인스턴스)
config.grade.competition.budgetMs = BIG_MS; // 60000 → 무제한
const RAISED = 'windowMaxCalls 300→1e6, windowBudgetMs 150s→∞, presale.budgetMs 120s→∞, aptInfo.maxCallsPerRun 300→1e6, aptInfo.budgetMs 120s→∞, competition.maxCalls 20→1000/notice, competition.budgetMs 60s→∞';

// ---- 대상 ----
const targets = readFileSync(new URL('./bt-targets.txt', import.meta.url), 'utf8')
  .split(/\r?\n/).map((line) => line.replace(/^﻿/, '').trim()).filter((line) => line && !line.startsWith('#'))
  .map((line, index) => {
    const [kind, noticeKey, announced] = line.split('|').map((part) => part.trim());
    return { index, kind, key: noticeKey, announced: (announced ?? '').replace(/^announced\s*/, '') };
  });
const bad = targets.filter((t) => !/^\d{4}-\d{2}-\d{2}$/.test(t.announced) || !t.key);
if (bad.length) {
  log(`bad target lines: ${bad.length}`);
  process.exit(2);
}
const rerunPath = new URL('./bt-rerun.txt', import.meta.url);
const rerunKeys = existsSync(rerunPath)
  ? new Set(readFileSync(rerunPath, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#')))
  : new Set();

const minAnnounced = targets.map((t) => t.announced).sort()[0];
// 공고 이력(12개월)까지 덮는 공통 하한. 수집과 이력 조회가 같은 URL을 쓰게 해 한 번만 읽는다.
const FLOOR = addDays(minAnnounced, -400);
const COLLECT_LOOKBACK = 400;

// ---- 건수 ----
const counters = new Map();
const bump = (name, n = 1) => counters.set(name, (counters.get(name) ?? 0) + n);
const sleep = defaultSleep;

// ---- fetch 심: 청약홈 목록 조회 캐시(시작일 하한 통일), 경쟁률 시점 차단 ----
let currentToday = null;
const blockIndex = new Map(); // `${houseManageNo}-${pblancNo}` -> notice
const odcloudCache = new Map();
const jsonResponse = (text, status = 200) => new Response(text, { status, headers: { 'content-type': 'application/json' } });
const rank1End = (notice) => {
  const ends = (notice.stages ?? []).filter((s) => s.name.startsWith('1순위')).map((s) => s.end ?? s.start).filter(Boolean).sort();
  return ends.at(-1) ?? notice.overallEnd ?? null;
};
const shimFetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.hostname === 'api.odcloud.kr' && url.pathname.includes('/ApplyhomeInfoDetailSvc/') && url.searchParams.has('cond[RCRIT_PBLANC_DE::GTE]')) {
    const value = url.searchParams.get('cond[RCRIT_PBLANC_DE::GTE]');
    // 이 하네스의 모든 시작일(수집 하한, 공고일-12개월)은 FLOOR 이후라 FLOOR로 넓혀도 운영 코드의 기간 필터가 같은 결과를 남긴다.
    url.searchParams.set('cond[RCRIT_PBLANC_DE::GTE]', value.includes('-') ? FLOOR : FLOOR.replace(/-/g, ''));
    const cacheKey = url.pathname + url.search;
    if (odcloudCache.has(cacheKey)) return jsonResponse(odcloudCache.get(cacheKey));
    const response = await globalThis.fetch(url, init);
    const text = await response.text();
    if (response.ok) {
      try {
        const body = JSON.parse(text);
        if (Array.isArray(body?.data) && body.data.length > 0) odcloudCache.set(cacheKey, text);
      } catch { /* 운영 코드가 parse 오류로 다룬다 */ }
    }
    return new Response(text, { status: response.status, headers: response.headers });
  }
  if (url.hostname === 'api.odcloud.kr' && url.pathname.includes('/ApplyhomeInfoCmpetRtSvc/')) {
    const id = `${url.searchParams.get('cond[HOUSE_MANAGE_NO::EQ]')}-${url.searchParams.get('cond[PBLANC_NO::EQ]')}`;
    const block = blockIndex.get(id);
    const end = block ? rank1End(block) : null;
    if (!currentToday || !end || !(end < currentToday)) {
      bump('competition_future_blocked');
      return jsonResponse(JSON.stringify({ data: [], matchCount: 0, totalCount: 0, currentCount: 0 }));
    }
    const cacheKey = url.pathname + url.search;
    if (odcloudCache.has(cacheKey)) return jsonResponse(odcloudCache.get(cacheKey));
    const response = await globalThis.fetch(url, init);
    const text = await response.text();
    if (response.ok) {
      try {
        if (Array.isArray(JSON.parse(text)?.data)) odcloudCache.set(cacheKey, text);
      } catch { /* parse 오류는 운영 코드가 다룬다 */ }
    }
    bump('competition_api_calls');
    return new Response(text, { status: response.status, headers: response.headers });
  }
  return globalThis.fetch(input, init);
};

// ---- 공고 수집(운영 collectApplyhome). 빈 종류가 있으면 잠시 뒤 다시 읽는다. ----
async function collectAll() {
  let collected;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    collected = await collectApplyhome({
      fetch: shimFetch, key, today: minAnnounced, lookbackDays: COLLECT_LOOKBACK, sleep,
      emptyRetry: { kinds: config.applyhome?.emptyRetryKinds, delaysMs: config.applyhome?.emptyRetryMs },
    });
    const by = (k) => collected.notices.filter((n) => n.kind === k).length;
    log(`collect attempt ${attempt}: raw=${collected.notices.length} apt=${by('apt')} remainder=${by('remainder')} arbitrary=${by('arbitrary')} errors=${collected.errors.join(',') || 'none'}`);
    const missing = ['apt', 'remainder', 'arbitrary'].filter((k) => by(k) === 0 || collected.errors.some((e) => e.startsWith('applyhome')));
    if (missing.length === 0 && collected.errors.length === 0) break;
    bump('collect_retry');
    odcloudCache.clear();
    await sleep(60000 * attempt);
  }
  for (const notice of collected.notices) blockIndex.set(notice.key, notice);
  return collected;
}

// 대상의 주 시군구 코드(묶음 기준).
const primaryCode = (notice) => {
  if (!notice) return 'none';
  const addr = resolveAddress(notice.address, notice.region);
  return addr.codes[0] ?? addr.fallbackCode ?? 'none';
};

const collected = await collectAll();
const byKey = new Map(collected.notices.map((n) => [`${n.kind}|${n.key}`, n]));

if (planMode) {
  // 시군구 코드별 대상 수로 묶고, 큰 묶음부터 가장 가벼운 shard에 넣는다(결정적).
  const groups = new Map();
  for (const t of targets) {
    const code = primaryCode(byKey.get(`${t.kind}|${t.key}`));
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(t);
  }
  const load = Array.from({ length: shards }, () => 0);
  const plan = {};
  for (const [code, list] of [...groups].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1))) {
    const target = code === 'none' ? null : load.indexOf(Math.min(...load));
    for (const t of list) {
      const s = target ?? (t.index % shards);
      plan[`${t.kind}|${t.key}`] = s;
      load[s] += 1;
    }
  }
  const out = argOf('--out', 'bt-plan.json');
  writeFileSync(out, JSON.stringify({ shards, plan }));
  log(`plan: groups=${groups.size} load=${load.join(',')} notFound=${targets.filter((t) => !byKey.has(`${t.kind}|${t.key}`)).length}`);
  process.exit(0);
}

// ---- shard 대상 ----
let plan = null;
try {
  const parsed = JSON.parse(readFileSync(planFile, 'utf8'));
  if (parsed.shards === shards) plan = parsed.plan;
} catch { /* 계획이 없으면 줄 번호로 나눈다 */ }
const shardOf = (t) => (plan && Number.isInteger(plan[`${t.kind}|${t.key}`]) ? plan[`${t.kind}|${t.key}`] : t.index % shards);
const mine = targets
  .filter((t) => shardOf(t) === shard)
  .filter((t) => rerunKeys.size === 0 || rerunKeys.has(t.key) || rerunKeys.has(`${t.kind}|${t.key}`))
  .sort((a, b) => (a.announced < b.announced ? -1 : a.announced > b.announced ? 1 : a.index - b.index))
  .slice(0, Number(env.BT_MAX) > 0 ? Number(env.BT_MAX) : Infinity);
log(`backtest shard=${shard}/${shards} plan=${plan ? 'file' : 'index'} targets=${mine.length}${rerunKeys.size ? ` (rerun list ${rerunKeys.size})` : ''} floor=${FLOOR}`);
log(`raised budgets: ${RAISED}`);

// ---- 조회기. shard 전체에서 달 단위로 캐시하고, 장애가 나면 새로 만들어 다시 부른다. ----
let attemptSoft = []; // 지금 평가 중인 공고의 장애 종류
const noteSoft = (kind) => attemptSoft.push(kind);
const mkMolit = () => createMolitClient({ fetch: shimFetch, key, sleep });
const mkPresale = () => createPresaleClient({ fetch: shimFetch, key, sleep, budgetMs: BIG_MS, onSoft: (kind) => bump(`presale_soft:${kind}`) });
const mkAptInfo = () => createAptInfoClient({ fetch: shimFetch, key, sleep, limits: config.market.aptInfo, onSoft: (kind) => { bump(`aptinfo_soft:${kind}`); noteSoft(`aptinfo:${kind}`); aptInfoBroken = true; } });
let molit = mkMolit();
let presale = mkPresale();
let aptInfoBroken = false;
let aptInfo = mkAptInfo();
let quotaHit = false;

const tradeMonths = new Map(); // `${code}|${ym}` -> Promise<rows>
const tradeMonth = (code, ym) => {
  const cacheKey = `${code}|${ym}`;
  if (!tradeMonths.has(cacheKey)) {
    const run = (async () => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          bump('molit_month_reads');
          return await molit.getTrades(code, [ym]);
        } catch (error) {
          const kind = safeError(error);
          if (/result_(22|20|30|31)/.test(kind)) quotaHit = true;
          if (attempt >= 3) throw error;
          bump(`molit_retry:${kind}`);
          molit = mkMolit();
          await sleep(5000 * (attempt + 1));
        }
      }
    })();
    tradeMonths.set(cacheKey, run);
    run.catch(() => tradeMonths.delete(cacheKey));
  }
  return tradeMonths.get(cacheKey);
};
const getTrades = async (code, months) => {
  const rows = [];
  for (const ym of months) rows.push(...(await tradeMonth(code, ym)));
  return rows;
};

const presaleMonths = new Map(); // `${code}|${ym}` -> rows
const presaleMonth = async (code, ym) => {
  const cacheKey = `${code}|${ym}`;
  if (presaleMonths.has(cacheKey)) return { rows: presaleMonths.get(cacheKey), ok: true };
  for (let attempt = 0; attempt <= 3; attempt += 1) {
    bump('presale_month_reads');
    const result = await presale.getTrades(code, [ym]);
    if (result.ok) {
      presaleMonths.set(cacheKey, result.rows);
      return result;
    }
    bump('presale_client_reset');
    presale = mkPresale();
    await sleep(5000 * (attempt + 1));
  }
  noteSoft('presale_failed');
  return { rows: [], ok: false };
};
const getPresale = async (code, months) => {
  const rows = [];
  let ok = true;
  for (const ym of months) {
    const result = await presaleMonth(code, ym);
    if (!result.ok) {
      ok = false;
      break;
    }
    rows.push(...result.rows);
  }
  return ok ? { rows, ok } : { rows: [], ok: false };
};

// 판정용 주택형 조회(운영과 같은 빈 응답 재시도와 차단기). 공고마다 캐시하고, 시간 초과·네트워크 장애 뒤에는 조회기를 새로 만든다.
const mkModels = () => createModelLookup({ fetch: shimFetch, key, sleep, emptyRetryMs: config.applyhome?.modelsEmptyRetryMs ?? null, emptyBreaker: config.applyhome?.modelsEmptyBreaker ?? 3 });
let modelLookup = mkModels();
const modelCache = new Map();
const getModels = async (notice) => {
  if (modelCache.has(notice.key)) return modelCache.get(notice.key);
  for (let attempt = 0; ; attempt += 1) {
    try {
      const models = await modelLookup(notice);
      modelCache.set(notice.key, models);
      return models;
    } catch (error) {
      const kind = safeError(error);
      // 빈 응답은 운영과 같게 evaluateLotto가 다룬다(자료 없음). 차단기는 백테스트에서 공고마다 새로 시작한다.
      if (kind === 'applyhome_models_empty') {
        modelLookup = mkModels();
        throw Object.assign(error, { breaker: false });
      }
      if (attempt >= 3) {
        noteSoft(`models:${kind}`);
        throw error;
      }
      bump(`models_retry:${kind}`);
      modelLookup = mkModels();
      await sleep(5000 * (attempt + 1));
    }
  }
};

// ---- 공고 하나 평가(src/main.js의 평가 루프와 같은 순서) ----
const API_SOFT = /timeout|network|http_|gateway|parse|failed|budget|capped|result_|page_limit|unexpected|cap$/;
const round = (value, digits) => (Number.isFinite(value) ? Number(value.toFixed(digits)) : null);

async function evaluateOnce(notice, today) {
  currentToday = today;
  const errors = [];
  const softs = [];
  attemptSoft = [];
  if (aptInfoBroken) {
    aptInfo = mkAptInfo();
    aptInfoBroken = false;
    bump('aptinfo_client_reset');
  }
  const windowReader = createWindowReader({
    getTrades: (code, months) => getTrades(code, months),
    getPresale: (code, months) => getPresale(code, months),
    maxCalls: config.market.sameComplex.windowMaxCalls,
    budgetMs: config.market.sameComplex.windowBudgetMs,
    onSoft: (kind) => softs.push(kind),
  });
  const districtCounts = {};
  const districtSignals = createDistrictSignals({ fetch: shimFetch, key, sleep, today, config, counts: districtCounts, onSoft: (kind) => softs.push(kind) });
  let evaluation;
  try {
    evaluation = await evaluateLotto(notice, {
      config,
      today,
      getModels,
      getFactModels: getModels,
      interest: false,
      storedModelPrices: false,
      getTrades,
      getPresale,
      aptInfo,
      windowReader,
      onValuation: () => {},
      walkMinutes: null,
      onError: (kind) => errors.push(kind),
      onSoft: (kind) => softs.push(kind),
      onSoftOnce: (kind) => softs.push(kind),
      profile: null,
    });
  } catch (error) {
    errors.push(safeError(error));
    evaluation = { status: STATUS.UNDETERMINED, reason: '판별 실패', lookupFailed: true };
  }
  evaluation = keepPreviousLotto(evaluation, undefined, { previousWeakAlert: false, stored: undefined });
  if (groupOf(notice, config) === GROUP.NEWTOWN && evaluation.status !== STATUS.LOTTO && evaluation.status !== STATUS.OUT_OF_SCOPE && evaluation.keptPrevious !== true) {
    const signals = await districtSignals.signalsFor(notice);
    if (signals) evaluation = { ...evaluation, signals };
  }
  const graded = gradeNotice({ evaluation, notice, config });
  const apiProblems = [
    ...errors,
    ...softs.filter((kind) => API_SOFT.test(kind)),
    ...attemptSoft,
    ...(evaluation.lookupFailed === true ? ['lookup_failed'] : []),
    ...(evaluation.windowIncomplete === true ? ['window_incomplete'] : []),
  ];
  return { evaluation, graded, apiProblems: [...new Set(apiProblems)], softs: [...new Set(softs)], districtCounts };
}

// 같은 단지 표본 수. 같은 단지 경로면 추정에 쓴 표본, 비교 단지 경로면 운영 코드가 남긴 같은 단지 행 수(evidence.sameRows, 가장 넓게 읽은 창),
// 그 값이 없으면 기본 창(lotto.tradeMonths)의 판단 주택형 같은 단지 행 수(운영과 같은 위치 복구·입주 전 매매 제외). 캐시만 읽는다.
async function sameCount(notice, evaluation, today) {
  const evidence = evaluation.evidence;
  if (evidence?.path === 'same') return evidence.samples ?? null;
  if (Number.isFinite(evidence?.sameRows)) return evidence.sameRows;
  if (!Number.isFinite(evaluation.judgedArea)) return null;
  try {
    const { codes, fallbackCode, umd, village } = resolveAddress(notice.address, notice.region);
    if (codes.length === 0) return null;
    const months = completeMonths(today, config.lotto.tradeMonths);
    const read = await readTradesFor(getTrades, { codes, fallbackCode }, months, { umd, village });
    const pre = await readPresaleByCodes(getPresale, read.codes, months);
    const raw = [...read.rows, ...pre.rows];
    const rows = cleanTrades(raw, { market: config.market, lotto: config.lotto, today });
    const context = { market: config.market, lotto: config.lotto, today };
    const repaired = repairDong(umd, raw);
    const given = buildSubject({ name: notice.name, builder: notice.builder, umd: repaired ?? umd, umdUnverified: Boolean(umd) && repaired === null, repeatSale: isRepeatSale(notice), village, jibun: subjectJibun(notice.address, umd, village), walkMinutes: null, moveIn: notice.moveIn ?? null, today, market: config.market });
    const subject = adoptLocality(given, rows, [{ area: evaluation.judgedArea }], context);
    return sameComplexRows(rows, subject, evaluation.judgedArea, context).length;
  } catch {
    return null;
  }
}

const skipCounts = new Map();
const gradeCounts = new Map();
let done = 0;
for (const t of mine) {
  const notice = byKey.get(`${t.kind}|${t.key}`);
  // 공고 이름은 공개 자료다(청약홈 HOUSE_NM).
  const out = { key: t.key, kind: t.kind, announced: t.announced, name: notice?.name ?? null };
  const emit = () => {
    if (out.skip) skipCounts.set(out.skip.split(':')[0], (skipCounts.get(out.skip.split(':')[0]) ?? 0) + 1);
    gradeCounts.set(`${t.kind}:${out.grade ?? '-'}`, (gradeCounts.get(`${t.kind}:${out.grade ?? '-'}`) ?? 0) + 1);
    log(`BT ${JSON.stringify(out)}`);
  };
  if (!notice) {
    out.skip = 'not_collected';
    emit();
    continue;
  }
  if (notice.announceDate && notice.announceDate !== t.announced) out.announceDiff = notice.announceDate;
  out.type = gradeTypeOf(notice, config);
  out.group = groupOf(notice, config);
  if (isRental(notice, config)) {
    out.skip = 'rental';
    emit();
    continue;
  }
  if (!isActive(notice, t.announced)) {
    out.skip = 'closed_on_announce';
    emit();
    continue;
  }
  let result;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    result = await evaluateOnce(notice, t.announced);
    if (result.apiProblems.length === 0) break;
    bump('notice_retry');
    // 장애 뒤에는 조회기를 모두 새로 만들고 잠시 쉰 뒤 다시 평가한다(성공한 달은 캐시에 남아 다시 부르지 않는다).
    molit = mkMolit();
    presale = mkPresale();
    aptInfo = mkAptInfo();
    aptInfoBroken = false;
    modelLookup = mkModels();
    await sleep(20000 * (attempt + 1));
  }
  const { evaluation, graded } = result;
  Object.assign(out, {
    type: out.type,
    group: graded.group ?? out.group,
    grade: graded.grade,
    status: evaluation.status,
    margin: Number.isFinite(evaluation.margin) ? Math.round(evaluation.margin) : null,
    rate: round(evaluation.marginRate, 4),
    conf: evaluation.confidence ?? null,
    effConf: evaluation.effectiveConfidence ?? null,
    path: evaluation.evidence?.path ?? null,
    suff: typeof evaluation.evidenceSufficient === 'boolean' ? evaluation.evidenceSufficient : null,
    holdCode: graded.holdCode ?? null,
    gate: evaluation.evidence?.gate ?? null,
    meanAge: evaluation.evidence?.meanAge ?? null,
    jibun: evaluation.evidence?.jibun ?? null,
    moveIn: notice.moveIn ?? null,
    sameN: await sameCount(notice, evaluation, t.announced),
    windowMonths: evaluation.evidence?.windowMonths ?? null,
    weakAlert: evaluation.weakEvidenceAlert === true,
    signals: graded.signals ?? [],
    weakDemand: graded.weakDemand === true,
    competition: evaluation.signals?.competition?.rate ?? null,
    earlierBlocks: evaluation.signals?.earlierBlocks ?? null,
    reason: graded.gradeReason ?? null,
  });
  if (result.apiProblems.length > 0) out.skip = `api:${result.apiProblems.join(',')}`;
  emit();
  done += 1;
  if (done % 10 === 0) log(`... ${done}/${mine.length} molitMonths=${tradeMonths.size} presaleMonths=${presaleMonths.size} counters=${[...counters].map(([k, c]) => `${k}:${c}`).join(',')}`);
}

log('');
log('===== SUMMARY =====');
log(`shard=${shard} targets=${mine.length} quota=${quotaHit}`);
log(`grades: ${[...gradeCounts].sort().map(([k, n]) => `${k}=${n}`).join(' ')}`);
log(`skips: ${[...skipCounts].map(([k, n]) => `${k}=${n}`).join(' ') || 'none'}`);
log(`counters: ${[...counters].map(([k, c]) => `${k}:${c}`).join(', ') || 'none'}`);
