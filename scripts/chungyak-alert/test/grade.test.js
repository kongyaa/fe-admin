import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  GRADE,
  GRADE_COLORS,
  GRADE_COUNT_NAMES,
  GRADE_DEFAULTS,
  GRADE_REASON_MAX,
  HOLD,
  SIGNAL,
  SIGNAL_COUNT_NAMES,
  WEEKLY_GRADES,
  appendGradeLine,
  capGradeReason,
  gradeFromStatus,
  gradeFromStored,
  gradeNotice,
  gradeSettings,
  statusFromStored,
  weakAlertFromStored,
} from '../src/grade.js';
import { STATUS, WEAK_ALERT_MARK } from '../src/lotto.js';
import { GRADE_TYPE, GROUP, gradeTypeOf, groupOf } from '../src/notice-class.js';
import { ENDPOINTS, normalizeDetail } from '../src/sources/applyhome.js';

const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));

// 합성 입력. 기본값은 비교 단지 신뢰도 중(근거 충분), 안전 마진 -0.05억, 마진율 -1%다.
const evaluation = (extra = {}) => ({
  status: STATUS.NOT,
  margin: -500,
  marginRate: -0.01,
  confidence: '중',
  effectiveConfidence: '중',
  evidenceSufficient: true,
  tradeSamples: 12,
  estimate: 49500,
  evidence: { path: 'comparables', samples: 12 },
  ...extra,
});
const weak = (extra = {}) => evaluation({ confidence: '하', effectiveConfidence: '하', evidenceSufficient: false, ...extra });
const apt = (extra = {}) => ({ name: '합성단지', region: '서울', kind: 'apt', typeLabel: 'APT', flags: {}, ...extra });
const redevelopment = (extra = {}) => apt({ flags: { redevelopment: true, speculative: true }, ...extra });
const newtown = (extra = {}) => apt({ name: '합성지구 A-3BL', flags: { publicDistrict: true }, ...extra });
const remainder = (extra = {}) => ({ name: '합성단지', region: '서울', kind: 'remainder', houseSecd: '04', typeLabel: '무순위', flags: {}, ...extra });
const resupply = (extra = {}) => remainder({ houseSecd: '06', typeLabel: '재공급', ...extra });
const arbitrary = (extra = {}) => ({ name: '합성단지', region: '서울', kind: 'arbitrary', typeLabel: '임의공급', flags: {}, ...extra });
const graded = (evaluationValue, noticeValue = apt()) => gradeNotice({ evaluation: evaluationValue, notice: noticeValue, config });
const gradeOf = (evaluationValue, noticeValue) => graded(evaluationValue, noticeValue).grade;

test('config.json carries the starting values of every grade key', () => {
  assert.deepEqual(gradeSettings(config.grade), GRADE_DEFAULTS);
  assert.deepEqual(GRADE_DEFAULTS, { upsideMinRate: -0.1, realHomeMinRate: -0.05, referenceMinMarginManwon: 10000, competitionMinRate: 10 });
  // 없거나 숫자가 아닌 값은 시작값을 쓴다.
  assert.deepEqual(gradeSettings(undefined), GRADE_DEFAULTS);
  assert.deepEqual(gradeSettings({ upsideMinRate: '많이', competition: { minRate: 5 } }), { ...GRADE_DEFAULTS, competitionMinRate: 5 });
  // 할 일 열은 없다. 등급은 다섯 개, 주간 메일 구역은 패스를 뺀 넷이다.
  assert.deepEqual(Object.values(GRADE), ['로또', '시세차익형', '실거주형', '패스', '보류']);
  assert.deepEqual(WEEKLY_GRADES, ['로또', '시세차익형', '실거주형', '보류']);
  assert.deepEqual(GRADE_COLORS, { 로또: 'green', 시세차익형: 'blue', 실거주형: 'yellow', 패스: 'gray', 보류: 'default' });
  assert.deepEqual(Object.values(GRADE_COUNT_NAMES), ['grade_lotto', 'grade_upside', 'grade_real_home', 'grade_pass', 'grade_hold']);
  assert.deepEqual(SIGNAL_COUNT_NAMES, ['signal_ref_margin', 'signal_upside', 'signal_competition', 'signal_presale_block', 'signal_weak_demand']);
});

test('notice types: APT family has five grades, the rest three; 토지임대·지분적립 are an excluded type', () => {
  assert.equal(gradeTypeOf(apt(), config), GRADE_TYPE.APT);
  assert.equal(gradeTypeOf(apt({ kind: 'lh', name: 'LH 합성지구 공공분양' }), config), GRADE_TYPE.APT);
  assert.equal(gradeTypeOf(apt({ kind: 'lh', name: '합성지구 뉴홈 일반형' }), config), GRADE_TYPE.APT);
  assert.equal(gradeTypeOf(resupply(), config), GRADE_TYPE.RESUPPLY);
  assert.equal(gradeTypeOf(remainder(), config), GRADE_TYPE.REMAINDER);
  assert.equal(gradeTypeOf(arbitrary(), config), GRADE_TYPE.ARBITRARY);
  assert.equal(gradeTypeOf(apt({ kind: 'lh', name: '합성지구 뉴홈 나눔형' }), config), GRADE_TYPE.SHARED);
  assert.equal(gradeTypeOf(apt({ houseSecd: '10' }), config), GRADE_TYPE.NEWLYWED);
  assert.equal(gradeTypeOf(apt({ kind: 'lh', name: '합성지구 신혼희망타운' }), config), GRADE_TYPE.NEWLYWED);
  assert.equal(gradeTypeOf(apt({ name: '합성 토지임대부 주택' }), config), GRADE_TYPE.EXCLUDED);
  assert.equal(gradeTypeOf(apt({ kind: 'lh', typeLabel: '지분적립형' }), config), GRADE_TYPE.EXCLUDED);
});

test('APT groups come from the 청약홈 flags; LH 분양 is 신도시·공공택지; non-APT has no group', () => {
  assert.equal(groupOf(redevelopment(), config), GROUP.REDEVELOPMENT);
  // 정비사업이어도 투기과열지구가 아니면 검증된 도심 재개발이 아니다.
  assert.equal(groupOf(apt({ flags: { redevelopment: true } }), config), GROUP.OTHER);
  assert.equal(groupOf(apt({ flags: { publicDistrict: true } }), config), GROUP.NEWTOWN);
  assert.equal(groupOf(apt({ flags: { largeSite: true } }), config), GROUP.NEWTOWN);
  assert.equal(groupOf(apt({ kind: 'lh', name: 'LH 합성지구 공공분양' }), config), GROUP.NEWTOWN);
  assert.equal(groupOf(apt(), config), GROUP.OTHER);
  assert.equal(groupOf(remainder(), config), null);
  // 등급 사유에 그룹을 적는다.
  assert.ok(graded(evaluation(), redevelopment()).gradeReason.includes('그룹 검증된 도심 재개발'));
});

test('로또 is exactly STATUS.LOTTO, with or without an estimate, for every type', () => {
  for (const noticeValue of [apt(), remainder(), resupply(), arbitrary()]) {
    assert.equal(gradeOf(evaluation({ status: STATUS.LOTTO, margin: 20000, marginRate: 0.02 }), noticeValue), GRADE.LOTTO, noticeValue.kind);
  }
  // 이전 로또 유지는 이번에 추정이 없어도 로또다.
  const kept = graded(evaluation({ status: STATUS.LOTTO, margin: null, marginRate: null, keptPrevious: true }));
  assert.equal(kept.grade, GRADE.LOTTO);
  assert.ok(kept.gradeReason.startsWith('이전 로또 유지'), kept.gradeReason);
  // 로또가 아닌 상태는 마진이 아무리 커도 로또가 아니다.
  for (const status of [STATUS.NOT, STATUS.CHECK, STATUS.UNDETERMINED, STATUS.OUT_OF_SCOPE]) {
    assert.notEqual(gradeOf(evaluation({ status, margin: 50000, marginRate: 0.5 })), GRADE.LOTTO, status);
  }
});

test('APT order: 시세차익형 needs a signal and -10% or better, 실거주형 -5% or better, 패스 below, all with sufficient evidence', () => {
  const upside = { upside: { ratio: 1.2 } };
  // 신호가 있으면 -10%(포함)까지 시세차익형, 그 아래는 보류(비싼데 신호만 있음).
  assert.equal(gradeOf(evaluation({ ...upside, margin: -5000, marginRate: -0.1 })), GRADE.UPSIDE);
  assert.equal(gradeOf(evaluation({ ...upside, margin: 2000, marginRate: 0.04 })), GRADE.UPSIDE);
  const expensive = graded(evaluation({ ...upside, margin: -5100, marginRate: -0.1001 }));
  assert.equal(expensive.grade, GRADE.HOLD);
  assert.equal(expensive.holdCode, HOLD.EXPENSIVE_SIGNAL);
  // 신호가 없으면 -5%(포함)까지 실거주형, 그 아래는 패스.
  assert.equal(gradeOf(evaluation({ margin: 3000, marginRate: 0.06 })), GRADE.REAL_HOME);
  assert.equal(gradeOf(evaluation({ margin: -2500, marginRate: -0.05 })), GRADE.REAL_HOME);
  assert.equal(gradeOf(evaluation({ margin: -2550, marginRate: -0.051 })), GRADE.PASS);
  assert.equal(gradeOf(evaluation({ margin: -20000, marginRate: -0.4 })), GRADE.PASS);
  // 근거가 약하면 실거주형도 패스도 아니고 보류다. 사유에 근거 약함을 적는다.
  for (const rate of [0.06, -0.03, -0.4]) {
    const result = graded(weak({ margin: rate * 50000, marginRate: rate }));
    assert.equal(result.grade, GRADE.HOLD, String(rate));
    assert.equal(result.holdCode, HOLD.LOW_CONFIDENCE);
    assert.ok(result.gradeReason.startsWith('시세 근거 약함'), result.gradeReason);
  }
  // 추정이 없으면 보류다.
  const none = graded(evaluation({ status: STATUS.UNDETERMINED, margin: null, marginRate: null, reason: '시세 추정 없음(실거래 없음)' }));
  assert.equal(none.grade, GRADE.HOLD);
  assert.ok(none.gradeReason.startsWith('시세 추정 없음(실거래 없음)'), none.gradeReason);
});

test('시세차익형 with weak evidence names the weak evidence and the signal', () => {
  const result = graded(weak({ upside: { ratio: 1.25 }, margin: 1000, marginRate: 0.02 }));
  assert.equal(result.grade, GRADE.UPSIDE);
  assert.ok(result.gradeReason.startsWith('시세 근거 약함'), result.gradeReason);
  assert.ok(result.gradeReason.includes('같은 구 분양권·입주권 시세가 추정의 1.25배'), result.gradeReason);
  assert.deepEqual(result.signals, [SIGNAL.UPSIDE]);
});

test('signal (a) 첫 재개발 참고 마진: 1억 or more counts, it never makes 로또, and a weak negative margin is never 패스', () => {
  const reference = { reference: { margin: 12000, marginRate: 0.12 } };
  const result = graded(weak({ ...reference, margin: -2000, marginRate: -0.04 }), redevelopment());
  assert.equal(result.grade, GRADE.UPSIDE);
  assert.ok(result.gradeReason.includes('첫 재개발: 주변 신축 없음, 같은 구 신축 기준 참고 마진 +1.2억'), result.gradeReason);
  assert.deepEqual(result.signals, [SIGNAL.REF_MARGIN]);
  // 1억 미만 참고 마진은 신호가 아니다.
  assert.equal(gradeOf(evaluation({ reference: { margin: 9999 }, margin: -2000, marginRate: -0.04 }), redevelopment()), GRADE.REAL_HOME);
  // 근거가 약하고 마진이 크게 음수여도 패스가 아니다(보류).
  for (const extra of [reference, {}]) {
    assert.equal(gradeOf(weak({ ...extra, margin: -15000, marginRate: -0.3 }), redevelopment()), GRADE.HOLD, JSON.stringify(extra));
  }
  // 참고 마진이 아무리 커도 상태가 로또가 아니면 로또가 아니다.
  assert.notEqual(gradeOf(weak({ reference: { margin: 90000 }, margin: 500, marginRate: 0.01 }), redevelopment()), GRADE.LOTTO);
});

test('signal (d) same-지구 competition: 10:1 or more counts; weak demand overrides every upside signal', () => {
  const at = (rate, extra = {}) => graded(evaluation({ margin: -1000, marginRate: -0.08, signals: { competition: { rate }, weakDemand: null }, ...extra }), newtown());
  assert.equal(at(10).grade, GRADE.UPSIDE);
  assert.ok(at(12.34).gradeReason.includes('같은 지구 앞 블록 1순위 12.3:1'), at(12.34).gradeReason);
  // 9.9:1은 신호가 아니다. 마진율 -8%는 실거주형 기준(-5%) 아래라 패스다.
  assert.equal(at(9.9).grade, GRADE.PASS);
  // 약한 수요(앞 블록 1순위 미달, 무순위·임의공급)는 오를 신호를 덮는다.
  for (const kind of ['shortfall', 'leftover']) {
    const result = graded(evaluation({ margin: -1000, marginRate: -0.08, upside: { ratio: 1.3 }, signals: { competition: { rate: 30 }, weakDemand: { kind } } }), newtown());
    assert.equal(result.grade, GRADE.PASS, kind);
    assert.equal(result.weakDemand, true);
    assert.ok(result.signals.includes(SIGNAL.WEAK_DEMAND));
    assert.ok(result.gradeReason.includes(kind === 'shortfall' ? '약한 수요: 같은 지구 앞 블록 1순위 미달' : '약한 수요: 같은 지구 앞 블록 무순위·임의공급'), result.gradeReason);
  }
  // 약한 수요가 있고 근거가 충분하며 -5% 이상이면 실거주형이다.
  assert.equal(gradeOf(evaluation({ margin: 500, marginRate: 0.01, upside: { ratio: 1.3 }, signals: { competition: null, weakDemand: { kind: 'leftover' } } }), newtown()), GRADE.REAL_HOME);
});

test('non-APT: 로또, 패스 (sufficient and not 로또, or repeated supply), 보류 (no estimate or weak evidence)', () => {
  for (const noticeValue of [remainder(), resupply(), arbitrary(), apt({ kind: 'lh', name: '합성지구 뉴홈 나눔형' }), apt({ houseSecd: '10' })]) {
    // 임의공급은 같은 단지 근거일 때만 패스다(비교 단지 추정만이면 보류, 아래 시험).
    const basis = noticeValue.kind === 'arbitrary' ? { evidence: { path: 'same', samples: 4, saleSamples: 4 } } : {};
    assert.equal(gradeOf(evaluation({ margin: 5000, marginRate: 0.05, ...basis }), noticeValue), GRADE.PASS, noticeValue.name);
    assert.equal(gradeOf(evaluation({ margin: -5000, marginRate: -0.05, ...basis }), noticeValue), GRADE.PASS, noticeValue.name);
    assert.equal(gradeOf(weak({ margin: 5000, marginRate: 0.05 }), noticeValue), GRADE.HOLD, noticeValue.name);
    assert.equal(gradeOf(evaluation({ status: STATUS.UNDETERMINED, margin: null, marginRate: null }), noticeValue), GRADE.HOLD, noticeValue.name);
    // 오를 신호가 있어도 APT 계열이 아니면 시세차익형이 없다.
    assert.notEqual(gradeOf(weak({ upside: { ratio: 1.5 }, margin: 1000, marginRate: 0.01 }), noticeValue), GRADE.UPSIDE, noticeValue.name);
  }
  // 반복 공급은 추정이 없어도 패스다.
  const repeated = graded(evaluation({ status: STATUS.NOT, margin: null, marginRate: null, repeatedRound: 3 }), remainder({ name: '합성단지 3차 무순위' }));
  assert.equal(repeated.grade, GRADE.PASS);
  assert.ok(repeated.gradeReason.startsWith('반복 공급(3차)'), repeated.gradeReason);
});

test('임의공급: a 1억 margin from comparables only is 보류; below 1억 with 중 comparables it is 패스 (the recorded rule)', () => {
  const result = graded(evaluation({ margin: 15000, marginRate: 0.15, evidence: { path: 'comparables', samples: 20 } }), arbitrary());
  assert.equal(result.grade, GRADE.HOLD);
  assert.equal(result.holdCode, HOLD.ARBITRARY_COMPARABLES);
  assert.equal(graded(evaluation({ margin: 10000, marginRate: 0.1, evidence: { path: 'comparables', samples: 20 } }), arbitrary()).holdCode, HOLD.ARBITRARY_COMPARABLES);
  // 비교 단지 신뢰도 중 이상이고 1억 미만이면 패스다(2026-12-04 사용자 기준, 4차 보정에서 되돌림).
  for (const margin of [9999, 5000, 0, -20000]) {
    const small = graded(evaluation({ margin, marginRate: margin / 100000, evidence: { path: 'comparables', samples: 20 } }), arbitrary());
    assert.equal(small.grade, GRADE.PASS, String(margin));
  }
  // 신뢰도 하이면 1억 미만이어도 근거 약함 보류다.
  const weak = graded(evaluation({ margin: 5000, marginRate: 0.05, confidence: '하', effectiveConfidence: '하', evidenceSufficient: true, evidence: { path: 'comparables', samples: 20 } }), arbitrary());
  assert.equal(weak.grade, GRADE.HOLD);
  assert.equal(weak.holdCode, HOLD.LOW_CONFIDENCE);
  // 같은 단지 근거로 1억 미만이면 패스다.
  assert.equal(gradeOf(evaluation({ margin: 5000, marginRate: 0.05, evidence: { path: 'same', samples: 4, saleSamples: 4 } }), arbitrary()), GRADE.PASS);
  // 반복 공급(2차 이상) 패스는 비교 단지 추정이어도 그대로다.
  assert.equal(gradeOf(evaluation({ margin: -5000, marginRate: -0.05, repeatedRound: 2 }), arbitrary({ name: '합성단지 임의공급 2차' })), GRADE.PASS);
});

test('the grade reason is one line inside the cap with margin, rate, basis and both margins for 나눔형', () => {
  const result = graded(evaluation({ margin: -2300, marginRate: -0.046, evidence: { path: 'same', samples: 5, saleSamples: 5 }, tradeSamples: 5 }));
  assert.equal(result.grade, GRADE.REAL_HOME);
  assert.equal(result.gradeReason, '안전 마진 -0.2억, 마진율 -4.6%; 그룹 그 외; 같은 단지 매매 5건');
  assert.equal(result.line, `등급: 실거주형 (${result.gradeReason})`);
  assert.equal(result.detail, result.gradeReason);
  const shared = graded(evaluation({ margin: 7000, marginRate: 0.07, sharedGain: { factor: 0.7, marginBefore: 10000, marginRateBefore: 0.1 } }), apt({ kind: 'lh', name: '합성지구 뉴홈 나눔형' }));
  assert.ok(shared.gradeReason.startsWith('안전 마진 0.7억(공유 전 1억), 마진율 7%(공유 전 10%)'), shared.gradeReason);
  // 신호가 많아도 한도 안이고 한 줄이며 공고 이름을 담지 않는다.
  const long = graded(weak({ margin: -1000, marginRate: -0.02, upside: { ratio: 1.3 }, reference: { margin: 30000 }, signals: { competition: { rate: 40 } }, weakEvidenceAlert: true }), redevelopment({ name: '아주긴합성단지이름' }));
  assert.ok(Array.from(long.gradeReason).length <= GRADE_REASON_MAX, long.gradeReason);
  assert.ok(long.gradeReason.endsWith('…'));
  assert.ok(long.gradeReason.startsWith('큰 마진·근거 약함; '));
  assert.ok(!long.gradeReason.includes('\n') && !long.gradeReason.includes('아주긴합성단지이름'));
  assert.equal(capGradeReason('가'.repeat(5), 3), '가가…');
});

test('제외 유형 and 대상 외 rows are 보류 with the reason', () => {
  assert.equal(graded(evaluation(), apt({ name: '합성 토지임대부' })).holdCode, HOLD.RESTRICTED);
  const out = graded(evaluation({ status: STATUS.OUT_OF_SCOPE, reason: '수도권 밖' }));
  assert.equal(out.grade, GRADE.HOLD);
  assert.equal(out.holdCode, HOLD.OUT_OF_SCOPE);
});

test('stored values map to internal statuses and grades, legacy values included', () => {
  const statuses = {
    로또: STATUS.LOTTO,
    시세차익형: STATUS.NOT,
    실거주형: STATUS.NOT,
    패스: STATUS.NOT,
    보류: STATUS.UNDETERMINED,
    로또청약: STATUS.LOTTO,
    고려: STATUS.NOT,
    '안전마진 없음': STATUS.NOT,
    '판정 보류': STATUS.UNDETERMINED,
    '직접 확인': STATUS.UNDETERMINED,
    아님: STATUS.NOT,
    '확인 필요': STATUS.CHECK,
    '판별 불가': STATUS.UNDETERMINED,
    '대상 외': STATUS.OUT_OF_SCOPE,
  };
  for (const [stored, status] of Object.entries(statuses)) assert.equal(statusFromStored(stored), status, stored);
  assert.equal(statusFromStored('모르는 값'), null);
  assert.equal(statusFromStored(null), null);
  const grades = {
    로또: GRADE.LOTTO,
    시세차익형: GRADE.UPSIDE,
    실거주형: GRADE.REAL_HOME,
    패스: GRADE.PASS,
    보류: GRADE.HOLD,
    로또청약: GRADE.LOTTO,
    고려: GRADE.REAL_HOME,
    '안전마진 없음': GRADE.REAL_HOME,
    '판정 보류': GRADE.HOLD,
    '직접 확인': GRADE.HOLD,
    '확인 필요': GRADE.HOLD,
    '판별 불가': GRADE.HOLD,
    '대상 외': GRADE.HOLD,
  };
  for (const [stored, grade] of Object.entries(grades)) assert.equal(gradeFromStored(stored), grade, stored);
  // 옛 아님은 어느 등급인지 몰라 등급을 지어내지 않는다.
  assert.equal(gradeFromStored('아님'), null);
  assert.equal(gradeFromStored(null), null);
  assert.deepEqual([STATUS.LOTTO, STATUS.CHECK, STATUS.UNDETERMINED, STATUS.OUT_OF_SCOPE, STATUS.NOT].map(gradeFromStatus), [GRADE.LOTTO, GRADE.HOLD, GRADE.HOLD, GRADE.HOLD, null]);
  // 근거 약함 알림 표시는 보류(옛 이름 포함)와 시세차익형에서만 읽는다.
  const text = `근거 ${WEAK_ALERT_MARK}`;
  for (const stored of ['보류', '판정 보류', '직접 확인', '확인 필요', '시세차익형']) assert.equal(weakAlertFromStored(stored, text), true, stored);
  for (const stored of ['로또', '실거주형', '패스', '대상 외', '아님']) assert.equal(weakAlertFromStored(stored, text), false, stored);
  assert.equal(weakAlertFromStored('보류', '근거'), false);
});

test('the grade line is appended and stays inside the Notion text limit', () => {
  assert.equal(appendGradeLine('근거', '등급: 실거주형'), '근거\n등급: 실거주형');
  assert.equal(appendGradeLine('', '등급: 실거주형'), '등급: 실거주형');
  assert.equal(appendGradeLine(null, '등급: 실거주형'), '등급: 실거주형');
  const long = '가'.repeat(2500);
  const line = '등급: 패스 (안전 마진 -0.5억, 마진율 -5.1%)';
  const result = appendGradeLine(long, line);
  assert.ok(result.length <= 2000, String(result.length));
  assert.ok(result.endsWith(`…\n${line}`));
  const fits = '가'.repeat(1900 - line.length);
  assert.equal(appendGradeLine(fits, line), `${fits}\n${line}`);
});

test('the notice carries the supply household count (TOT_SUPLY_HSHLDCO) for every kind, and null when it is absent or not positive', () => {
  const base = { HOUSE_MANAGE_NO: '1', PBLANC_NO: '1', HOUSE_NM: '합성단지' };
  for (const endpoint of ENDPOINTS) {
    assert.equal(normalizeDetail(endpoint, { ...base, TOT_SUPLY_HSHLDCO: '840' }).supplyUnits, 840, endpoint.kind);
    assert.equal(normalizeDetail(endpoint, base).supplyUnits, null, endpoint.kind);
  }
  const aptEndpoint = ENDPOINTS.find((endpoint) => endpoint.kind === 'apt');
  assert.equal(normalizeDetail(aptEndpoint, { ...base, TOT_SUPLY_HSHLDCO: '1,200' }).supplyUnits, 1200);
  for (const bad of ['0', 0, '', null, '알수없음', '-3']) assert.equal(normalizeDetail(aptEndpoint, { ...base, TOT_SUPLY_HSHLDCO: bad }).supplyUnits, null, String(bad));
  // 그룹을 가르는 청약홈 APT 상세 값을 읽는다.
  const flags = normalizeDetail(aptEndpoint, { ...base, IMPRMN_BSNS_AT: 'Y', SPECLT_RDN_EARTH_AT: 'Y', LRSCL_BLDLND_AT: 'N', MDAT_TRGET_AREA_SECD: 'Y' }).flags;
  assert.equal(flags.redevelopment, true);
  assert.equal(flags.speculative, true);
  assert.equal(flags.largeSite, false);
  assert.equal(flags.adjusted, true);
});

test('a first redevelopment with a negative margin is never 패스: what would be 패스 is 보류, 실거주형 stays 실거주형', () => {
  for (const reference of [{ first: true, margin: null, marginRate: null }, { first: true, margin: 5000, marginRate: 0.05 }]) {
    for (const rate of [-0.06, -0.3]) {
      const result = graded(evaluation({ reference, margin: rate * 50000, marginRate: rate }), redevelopment());
      assert.equal(result.grade, GRADE.HOLD, `${JSON.stringify(reference)} ${rate}`);
      assert.equal(result.holdCode, HOLD.FIRST_REDEVELOPMENT);
      assert.ok(result.gradeReason.startsWith('첫 재개발(주변 신축 없음), 마진 음수'), result.gradeReason);
    }
    // 마진율 -5% 이상(실거주형)은 그대로 실거주형이다.
    for (const rate of [-0.03, -0.05]) assert.equal(gradeOf(evaluation({ reference, margin: rate * 50000, marginRate: rate }), redevelopment()), GRADE.REAL_HOME, String(rate));
  }
  // 마진이 0 이상이면 보통 규칙(실거주형)이다. 첫 재개발이 아니면(reference 없음) 마진 음수는 그대로 패스다.
  assert.equal(gradeOf(evaluation({ reference: { first: true, margin: null }, margin: 0, marginRate: 0 }), redevelopment()), GRADE.REAL_HOME);
  assert.equal(gradeOf(evaluation({ margin: -15000, marginRate: -0.3 }), redevelopment()), GRADE.PASS);
  // 다른 그룹은 첫 재개발 표시를 보지 않는다.
  assert.equal(gradeOf(evaluation({ reference: { first: true, margin: null }, margin: -15000, marginRate: -0.3 }), apt()), GRADE.PASS);
  // 참고 마진 1억 이상이면 시세차익형이 먼저다.
  assert.equal(gradeOf(evaluation({ reference: { first: true, margin: 12000, marginRate: 0.12 }, margin: -2000, marginRate: -0.04 }), redevelopment()), GRADE.UPSIDE);
});
