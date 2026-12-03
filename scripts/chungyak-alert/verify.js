// 일회성 검증(버리는 브랜치 backtest/valuation-verify용). 시세 정확도 개선 전(main의 src 사본 audit-base/)과 후(이 브랜치의 src)를
// 같은 공고, 같은 asOf, 같은 국토부 응답(URL 단위 캐시)으로 돌려 판정·등급·보류 사유를 비교한다. 읽기 전용이다.
// 프로필, Notion, 카카오, Gmail 클라이언트는 만들지 않는다. 공개 자료(공고, 국토부 실거래)의 건수와 공고명 수준만 출력한다.
//
// 환경 변수: DATA_GO_KR_KEY(필수), VERIFY_AS_OF(YYYY-MM-DD), VERIFY_LOOKBACK(일, 기본 90), VERIFY_NAME(선택), VERIFY_MAX(선택)
import { readFileSync } from 'node:fs';
import { ENDPOINTS, collectApplyhome, createModelLookup, fetchOdcloudAll, normalizeDetail } from './src/sources/applyhome.js';
import { createMolitClient, createPresaleClient } from './src/sources/molit.js';
import { evaluateLotto, jibunState } from './src/lotto.js';
import { gradeNotice } from './src/grade.js';
import { createWindowReader } from './src/window-reader.js';
import { resolveAddress } from './src/sgg-codes.js';
import { isRental } from './src/rental.js';
import { addDays, decodeServiceKey, defaultSleep, kstToday, maskServiceKey, safeError } from './src/util.js';
import { evaluateLotto as evaluateOld } from './audit-base/src/lotto.js';
import { gradeNotice as gradeOld } from './audit-base/src/grade.js';

const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8'));
const oldConfig = JSON.parse(readFileSync(new URL('./audit-base/config.json', import.meta.url), 'utf8'));
const env = process.env;
const log = (line = '') => console.log(line);
const asOf = env.VERIFY_AS_OF ?? '';
const nameContains = (env.VERIFY_NAME ?? '').trim();
const lookbackDays = Number(env.VERIFY_LOOKBACK) > 0 ? Number(env.VERIFY_LOOKBACK) : 90;
const maxTargets = Number(env.VERIFY_MAX) > 0 ? Number(env.VERIFY_MAX) : Infinity;
if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
  log('usage: VERIFY_AS_OF=YYYY-MM-DD node verify.js');
  process.exit(2);
}
const key = decodeServiceKey(env.DATA_GO_KR_KEY);
if (!key) {
  log('DATA_GO_KR_KEY missing');
  process.exit(2);
}
maskServiceKey(env.DATA_GO_KR_KEY, env);
maskServiceKey(key, env);
const sleep = defaultSleep;
const norm = (text) => String(text ?? '').replace(/[\s\-_()]/g, '').toLowerCase();
const counters = new Map();
const bump = (name, by = 1) => counters.set(name, (counters.get(name) ?? 0) + by);

// ---- 국토부 응답은 URL 단위로 캐시한다(전후가 같은 자료를 보게). 청약홈은 빈 응답 재시도를 봐야 해서 캐시하지 않는다. ----
const bodyCache = new Map();
const fetchFn = async (url, init) => {
  const text = String(url);
  const cacheable = text.includes('apis.data.go.kr/1613000/RTMSDataSvc');
  if (cacheable && bodyCache.has(text)) {
    bump('molit_cache_hit');
    const hit = bodyCache.get(text);
    return new Response(hit.body, { status: hit.status, headers: { 'content-type': hit.type } });
  }
  const response = await globalThis.fetch(url, init);
  if (!cacheable) return response;
  bump('molit_fetch');
  if (!response.ok) return response;
  const body = await response.text();
  if (/<resultCode>0+<\/resultCode>/.test(body)) bodyCache.set(text, { body, status: response.status, type: response.headers.get('content-type') ?? 'text/xml' });
  return new Response(body, { status: response.status, headers: { 'content-type': response.headers.get('content-type') ?? 'text/xml' } });
};

// ---- 조회기. 첫 장애 뒤 막히는 래치가 검증을 망치지 않게 장애 때 새로 만든다(횟수는 센다). ----
const mkMolit = () => createMolitClient({ fetch: fetchFn, key, sleep });
const mkPresale = () => createPresaleClient({ fetch: fetchFn, key, sleep, budgetMs: 8_000_000, onSoft: (kind) => bump(`presale_soft:${kind}`) });
let molit = mkMolit();
let presale = mkPresale();
const tradeCache = new Map();
let quota = false;
const getTrades = async (code, months) => {
  const cacheKey = `${code}|${months.join(',')}`;
  if (tradeCache.has(cacheKey)) return tradeCache.get(cacheKey);
  let rows;
  try {
    rows = await molit.getTrades(code, months);
  } catch (error) {
    if (error?.kind === 'molit_timeout' || error?.kind === 'molit_network') {
      bump('molit_client_reset');
      molit = mkMolit();
      rows = await molit.getTrades(code, months);
    } else {
      if (/result_(22|20|30|31)/.test(String(error?.kind))) quota = true;
      throw error;
    }
  }
  tradeCache.set(cacheKey, rows);
  return rows;
};
let presaleResets = 0;
const getPresale = async (code, months) => {
  let result = await presale.getTrades(code, months);
  if (!result.ok && presaleResets < 40) {
    presaleResets += 1;
    bump('presale_client_reset');
    presale = mkPresale();
    result = await presale.getTrades(code, months);
  }
  if (!result.ok) bump('presale_not_ok');
  return result;
};
// 개선 전 파서는 입주권 행을 버렸다. 같은 응답에서 입주권만 빼서 준다.
const getPresaleOld = async (code, months) => {
  const result = await getPresale(code, months);
  return { ...result, rows: result.rows.filter((row) => !row.ipju) };
};

// 주택형은 공고마다 한 번 읽어 전후가 같이 쓴다. 개선 후 조회기(빈 응답 재시도)를 쓰고, 끝내 비면 개선 전에는 빈 목록, 개선 후에는 같은 오류를 준다.
const lookupModels = createModelLookup({ fetch: fetchFn, key, sleep, emptyRetryMs: config.applyhome?.modelsEmptyRetryMs ?? null });
const modelMemo = new Map();
const modelsOf = (notice) => {
  if (!modelMemo.has(notice.key)) modelMemo.set(notice.key, lookupModels(notice).then((models) => ({ models }), (error) => ({ error })));
  return modelMemo.get(notice.key);
};
const getModelsNew = async (notice) => {
  const result = await modelsOf(notice);
  if (result.error) throw result.error;
  return result.models;
};
const getModelsOld = async (notice) => {
  const result = await modelsOf(notice);
  if (result.error?.kind === 'applyhome_models_empty') return [];
  if (result.error) throw result.error;
  return result.models;
};

const stageOf = (notice) => {
  if (notice.overallEnd && notice.overallEnd < asOf) return '마감';
  if (notice.overallStart && notice.overallStart > asOf) return '접수 전';
  return '접수 중';
};
const pct = (x) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : '-');
const holdOldOf = (detail) => (detail ?? '').split(/[;(,]/)[0].trim() || '-';

// ---- 수집. 첫 실행에서 청약홈 APT·잔여세대가 오류 없이 0건이었다(임의공급은 정상). 먼저 조건 형식별로 1쪽만 건수를 재 본다(건수만 출력).
// 그다음 개선 후 collectApplyhome(빈 종류 짧은 재시도)으로 모으고, 비는 종류는 날짜 형식을 바꾸거나 조건 없이(클라이언트에서 기간 필터) 다시 읽는다. ----
log(`verify asOf=${asOf} realToday(KST)=${kstToday()} lookbackDays=${lookbackDays}`);
const from = addDays(asOf, -lookbackDays);
const variants = { dash: { 'cond[RCRIT_PBLANC_DE::GTE]': from }, compact: { 'cond[RCRIT_PBLANC_DE::GTE]': from.replace(/-/g, '') }, none: {} };
for (const endpoint of ENDPOINTS.filter((e) => ['apt', 'remainder', 'arbitrary'].includes(e.kind))) {
  const parts = [];
  for (const [label, params] of Object.entries(variants)) {
    try {
      const query = new URLSearchParams({ page: '1', perPage: '5', returnType: 'JSON', ...params });
      const response = await fetchFn(`https://api.odcloud.kr/api/ApplyhomeInfoDetailSvc/v1/${endpoint.op}?${query}`, { headers: { Authorization: `Infuser ${key}`, Accept: 'application/json' } });
      const body = await response.json().catch(() => null);
      parts.push(`${label}:http${response.status} total=${body?.totalCount ?? '-'} match=${body?.matchCount ?? '-'} page=${Array.isArray(body?.data) ? body.data.length : '-'} latest=${Array.isArray(body?.data) ? body.data.map((row) => row.RCRIT_PBLANC_DE).filter(Boolean).sort().pop() ?? '-' : '-'}`);
    } catch (error) {
      parts.push(`${label}:${safeError(error)}`);
    }
  }
  log(`probe ${endpoint.kind} ${parts.join(' ')}`);
}
const emptyRetry = { kinds: config.applyhome?.emptyRetryKinds, delaysMs: config.applyhome?.emptyRetryMs };
const collected = await collectApplyhome({ fetch: fetchFn, key, today: asOf, lookbackDays, sleep, endpoints: ENDPOINTS, emptyRetry });
log(`collect: raw=${collected.notices.length} ${['apt', 'remainder', 'arbitrary'].map((kind) => `${kind}=${collected.notices.filter((n) => n.kind === kind).length}`).join(' ')} emptyKinds=${collected.emptyKinds.join(',') || 'none'} errors=${collected.errors.join(',') || 'none'}`);
for (const kind of collected.emptyKinds) {
  const endpoint = ENDPOINTS.find((e) => e.kind === kind);
  for (const [label, params] of [['swapped', endpoint.dateFormat === 'compact' ? variants.dash : variants.compact], ['none', variants.none]]) {
    try {
      const rows = await fetchOdcloudAll({ fetch: fetchFn, key, op: endpoint.op, params, sleep });
      const notices = rows.map((row) => normalizeDetail(endpoint, row)).filter((n) => n && (!n.announceDate || n.announceDate >= from));
      log(`collect fallback ${kind} ${label}: rows=${rows.length} inPeriod=${notices.length}`);
      if (notices.length > 0) {
        collected.notices.push(...notices);
        break;
      }
    } catch (error) {
      log(`collect fallback ${kind} ${label}: ${safeError(error)}`);
    }
  }
}
{
  const apt = collected.notices.filter((n) => n.kind === 'apt').length;
  const remainder = collected.notices.filter((n) => n.kind === 'remainder').length;
  log(`collect final apt=${apt} remainder=${remainder}`);
  if (!nameContains && (apt < 20 || remainder < 20)) {
    log('collect still empty/partial; aborting without evaluating (청약홈 빈 응답)');
    process.exit(3);
  }
}
const announced = collected.notices.filter((notice) => !notice.announceDate || notice.announceDate <= asOf);
const inScope = announced.filter((n) => ['apt', 'remainder', 'arbitrary'].includes(n.kind) && config.alertRegions.includes(n.region) && !isRental(n, config));
const targets = inScope.filter((n) => !nameContains || norm(n.name).includes(norm(nameContains))).slice(0, maxTargets);
log(`inScope=${inScope.length} targets=${targets.length}`);

const common = { today: asOf, getFactModels: undefined, interest: false, getTrades, aptInfo: null, walkMinutes: null, profile: null, onSoftOnce: () => {} };
const variant = (name, settings) => {
  const valuation = new Map();
  const reader = createWindowReader({ getTrades, getPresale, maxCalls: 1_000_000, budgetMs: 1e12, onSoft: (kind) => bump(`${name}_window_soft:${kind}`) });
  return {
    name,
    reader,
    valuation,
    run: async (notice) => {
      const evaluation = await evaluateLotto(notice, {
        ...common, config: settings, getModels: getModelsNew, getPresale, windowReader: reader,
        onValuation: (count) => valuation.set(count, (valuation.get(count) ?? 0) + 1),
        onError: (kind) => bump(`${name}_error:${kind}`), onSoft: (kind) => bump(`${name}_soft:${kind}`),
      });
      const graded = gradeNotice({ evaluation, notice, walkMinutes: null, config: settings });
      return { evaluation, graded };
    },
  };
};
const fresh = variant('new', config);
const scopeFirst = variant('sf', { ...config, market: { ...config.market, comparables: { ...config.market.comparables, scopeFirst: true } } });
const noGate = variant('ng', { ...config, market: { ...config.market, evidenceGate: { ...config.market.evidenceGate, enabled: false } } });

const summaryOf = ({ evaluation, graded }) => ({
  status: evaluation.status,
  grade: graded.grade,
  hold: graded.holdCode ?? null,
  sub: graded.holdSub ?? null,
  conf: evaluation.confidence ?? null,
  eff: evaluation.effectiveConfidence ?? null,
  rate: Number.isFinite(evaluation.marginRate) ? Number(evaluation.marginRate.toFixed(3)) : null,
  path: evaluation.evidence?.path ?? null,
  scope: evaluation.evidence?.scope ?? null,
  gate: evaluation.evidence?.gate?.join('+') || null,
  local: evaluation.evidence ? `${evaluation.evidence.local ?? '-'}/${evaluation.evidence.total ?? '-'}` : null,
  win: evaluation.evidence?.windowStep ? evaluation.evidence.windowMonths : null,
  ipju: evaluation.evidence?.ipjuSamples || null,
  upside: evaluation.upside ? Number(evaluation.upside.ratio.toFixed(2)) : null,
});

const recs = [];
let index = 0;
for (const notice of targets) {
  index += 1;
  const rec = { i: index, name: notice.name, kind: notice.kind, region: notice.region, stage: stageOf(notice) };
  recs.push(rec);
  try {
    const addr = resolveAddress(notice.address, notice.region);
    rec.jibun = jibunState(notice.address, addr.umd, addr.village);
    if (rec.jibun !== 'ok') rec.shape = String(notice.address ?? '').replace(/\d/g, '9').split(/\s+/).slice(2).join(' ').slice(0, 60);
    const now = await fresh.run(notice);
    rec.new = summaryOf(now);
    rec.source = now.evaluation.reason?.split('\n').find((line) => line.startsWith('시세 출처')) ?? null;
    rec.newDetail = now.graded.detail?.slice(0, 120) ?? null;
    const old = await evaluateOld(notice, {
      ...common, config: oldConfig, getModels: getModelsOld, getPresale: getPresaleOld,
      onError: (kind) => bump(`old_error:${kind}`), onSoft: (kind) => bump(`old_soft:${kind}`),
    });
    const oldGraded = gradeOld({ evaluation: old, notice, walkMinutes: null, config: oldConfig });
    rec.old = { status: old.status, grade: oldGraded.grade, hold: oldGraded.grade === '판정 보류' ? holdOldOf(oldGraded.detail) : null, conf: old.confidence ?? null, rate: Number.isFinite(old.marginRate) ? Number(old.marginRate.toFixed(3)) : null };
    const sf = await scopeFirst.run(notice);
    rec.sf = summaryOf(sf);
    const ng = await noGate.run(notice);
    rec.ng = summaryOf(ng);
  } catch (error) {
    rec.error = safeError(error);
    bump('verify_error');
  }
  if (index % 20 === 0) log(`... ${index}/${targets.length} molit_fetch=${counters.get('molit_fetch') ?? 0} window_calls=${fresh.reader.stats().calls}`);
}

log('');
log('===== PER NOTICE =====');
for (const rec of recs) log(`VERIFY ${JSON.stringify(rec)}`);

const tally = (list, keyFn) => {
  const m = new Map();
  for (const item of list) { const k = keyFn(item); m.set(k, (m.get(k) ?? 0) + 1); }
  return [...m].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}=${n}`).join(' | ');
};
const ok = recs.filter((r) => r.new && r.old);
log('');
log('===== SUMMARY =====');
log(`targets=${recs.length} compared=${ok.length} errors=${recs.filter((r) => r.error).length} quota=${quota}`);
log(`counters: ${[...counters].map(([k, c]) => `${k}:${c}`).join(', ') || 'none'}`);
log(`등급 전: ${tally(ok, (r) => r.old.grade)}`);
log(`등급 후: ${tally(ok, (r) => r.new.grade)}`);
log(`등급 후(scopeFirst): ${tally(ok, (r) => r.sf?.grade ?? '-')}`);
log(`등급 후(게이트 끔): ${tally(ok, (r) => r.ng?.grade ?? '-')}`);
log(`판정 전: ${tally(ok, (r) => r.old.status)}`);
log(`판정 후: ${tally(ok, (r) => r.new.status)}`);
log(`보류 사유 전: ${tally(ok.filter((r) => r.old.grade === '판정 보류'), (r) => r.old.hold)}`);
log(`보류 사유 후: ${tally(ok.filter((r) => r.new.grade === '판정 보류'), (r) => r.new.hold + (r.new.sub ? `/${r.new.sub}` : ''))}`);
log(`등급 전→후: ${tally(ok.filter((r) => r.old.grade !== r.new.grade), (r) => `${r.old.grade}→${r.new.grade}`)}`);
log(`판정 전→후: ${tally(ok.filter((r) => r.old.status !== r.new.status), (r) => `${r.old.status}→${r.new.status}`)}`);
log(`경로 후: ${tally(ok, (r) => `${r.new.path ?? 'none'}${r.new.win ? `@${r.new.win}` : ''}${r.new.ipju ? '+입주권' : ''}`)}`);
log(`게이트 후(비교 단지): ${tally(ok.filter((r) => r.new.path === 'comparables'), (r) => r.new.gate ?? '(통과)')}`);
log(`신뢰도 전: ${tally(ok, (r) => r.old.conf ?? '-')} / 후: ${tally(ok, (r) => r.new.conf ?? '-')}`);
log(`시세 상향 표시: ${ok.filter((r) => r.new.upside).length}`);
log(`scopeFirst가 바꾼 공고(등급 또는 마진율 1%p 이상): ${ok.filter((r) => r.sf && (r.sf.grade !== r.new.grade || Math.abs((r.sf.rate ?? 0) - (r.new.rate ?? 0)) >= 0.01)).length}`);
log(`지번 상태: ${tally(recs, (r) => r.jibun ?? '-')}`);
log(`valuation(new): ${[...fresh.valuation].map(([k, v]) => `${k}=${v}`).join(' ') || 'none'} window_calls=${fresh.reader.stats().calls} stopped=${fresh.reader.stats().stopped ?? 'none'}`);

log('');
log('===== 대표 공고 =====');
const REPS = ['래미안아이파크', '철산자이', '아르뮤제자이', '북오산자이', '방배더유엘', '안산신길2', '브라운스톤월곡', '과천디에트르퍼스티지'];
for (const rep of REPS) {
  for (const r of recs.filter((x) => norm(x.name).includes(norm(rep)))) {
    log(`REP ${r.name} | ${r.stage} | 전 ${r.old?.status}/${r.old?.grade}${r.old?.hold ? `(${r.old.hold})` : ''} ${r.old?.conf ?? '-'} ${pct(r.old?.rate)} | 후 ${r.new?.status}/${r.new?.grade}${r.new?.hold ? `(${r.new.hold}${r.new.sub ? `/${r.new.sub}` : ''})` : ''} ${r.new?.conf ?? '-'} ${pct(r.new?.rate)} 경로 ${r.new?.path ?? '-'}${r.new?.win ? `@${r.new.win}` : ''} 게이트 ${r.new?.gate ?? '-'} 상향 ${r.new?.upside ?? '-'} | sf ${r.sf?.grade ?? '-'} ${pct(r.sf?.rate)} | ${r.source ?? '-'}`);
  }
}
log('');
log('===== 지번 실패 모양(숫자는 9) =====');
for (const r of recs.filter((x) => x.jibun && x.jibun !== 'ok')) log(`JIBUN ${r.jibun} | ${r.name} | ${r.shape}`);
log(`errors=${[...counters].filter(([k]) => k.includes('error')).map(([k, c]) => `${k}:${c}`).join(',') || 'none'}`);
