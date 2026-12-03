// 근거 약함·큰 마진 알림(lotto.weakEvidenceAlert). 값은 모두 합성이다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { GRADE, gradeNotice, weakAlertFromStored } from '../src/grade.js';
import { STATUS, WEAK_ALERT_MARK, badWeakAlertConfig, evaluateLotto, keepPreviousLotto, storedWeakAlert, weakAlertBar } from '../src/lotto.js';
import { droppedAsUnapplicable, isWeakAlert, keptForAlert, selectInterest, selectUrgent, selectWeekly } from '../src/main.js';
import { buildWeeklyMail } from '../src/notify-gmail.js';
import { WEAK_ALERT_NOTE, WEAK_ALERT_PREFIX, buildKakaoText, buildWeakAlertText } from '../src/notify-kakao.js';
import { parseExistingPage } from '../src/notion-store.js';

const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const today = '2026-11-05';
const regions = config.alertRegions;
const withLotto = (lotto) => ({ ...config, lotto: { ...config.lotto, ...lotto } });
const ungated = { ...config, market: { ...config.market, evidenceGate: { ...config.market.evidenceGate, enabled: false } } };

// 공고는 역삼동인데 비교 단지는 도곡동·개포동뿐이라 시군구로 넓힌다. 게이트가 켜져 있으면 신뢰도 하, 끄면 중이다.
const sale = (count, extra) => Array.from({ length: count }, () => ({ amount: 2000 * 84, area: 84, buildYear: 2024, dealDate: '2026-10-15', ...extra }));
// 역삼동 거래는 다른 평형 한 건뿐이다(공고 동이 거래 자료에 있어 동을 그대로 둔다, repairDong).
const outside = [...sale(5, { aptName: '합성도곡', umd: '도곡동', jibun: '7' }), ...sale(5, { aptName: '합성개포', umd: '개포동', jibun: '8' }), { amount: 30000, area: 30, buildYear: 2024, dealDate: '2026-10-15', aptName: '합성역삼소형', umd: '역삼동', jibun: '9' }];
const apt = (extra = {}) => ({
  key: '1-1', kind: 'apt', houseSecd: '01', region: '서울', name: '합성공고단지', address: '서울특별시 강남구 역삼동 1', flags: { priceCap: false, publicDistrict: false }, stages: [{ name: '1순위', start: today, end: today }], ...extra,
});
const remainder = (name) => apt({ key: '2-2', kind: 'remainder', houseSecd: '04', name });

// 분양가로 마진을 고른다(이 거래로 10억 → 마진율 약 65%, 14억 → 17%, 15억 → 9%).
const evaluate = (notice, price, settings = config) => evaluateLotto(notice, {
  config: settings,
  today,
  getModels: async () => [{ houseType: '084A', area: 84, price }],
  getTrades: async (code, months) => (months.includes('202610') ? outside : []),
  getPresale: async () => ({ rows: [], ok: true }),
});

const recordOf = (notice, evaluation) => ({ notice, status: evaluation.status, weakEvidenceAlert: evaluation.weakEvidenceAlert === true, shortReason: evaluation.shortReason, urgentDate: null, pageId: 'p' });

test('the weak bar is never looser than the 로또 bar in amount, keeps its own rate bar, and both must hold', () => {
  // 실제 설정: 로또 기준 1억(마진율 조건 없음, 2026-12), 근거 약함 기준 1억·20%
  assert.equal(config.lotto.minMarginManwon, 10000);
  assert.equal(Object.hasOwn(config.lotto, 'minMarginRate'), false);
  assert.deepEqual(weakAlertBar(config.lotto), { minMarginManwon: 10000, minMarginRate: 0.2 });
  // 로또 기준보다 느슨한 금액은 로또 기준으로 올린다. 마진율은 근거 약함 알림만의 기준이라 그대로 쓴다.
  assert.deepEqual(weakAlertBar(withLotto({ weakEvidenceAlert: { enabled: true, minMarginManwon: 0, minMarginRate: 0.05 } }).lotto), { minMarginManwon: 10000, minMarginRate: 0.05 });
  assert.deepEqual(weakAlertBar(withLotto({ weakEvidenceAlert: { enabled: true, minMarginManwon: 30000, minMarginRate: 0.05 } }).lotto), { minMarginManwon: 30000, minMarginRate: 0.05 });
  // 끄거나 없거나 값이 틀리면 알림 대상이 없다. 틀린 값만 soft로 알린다.
  assert.equal(weakAlertBar(withLotto({ weakEvidenceAlert: { ...config.lotto.weakEvidenceAlert, enabled: false } }).lotto), null);
  assert.equal(weakAlertBar(withLotto({ weakEvidenceAlert: undefined }).lotto), null);
  assert.equal(weakAlertBar(withLotto({ weakEvidenceAlert: { enabled: true, minMarginManwon: 10000, minMarginRate: 20 } }).lotto), null);
  assert.equal(badWeakAlertConfig(withLotto({ weakEvidenceAlert: { enabled: true, minMarginManwon: 10000, minMarginRate: 20 } }).lotto), true);
  assert.equal(badWeakAlertConfig(withLotto({ weakEvidenceAlert: 'on' }).lotto), true);
  assert.equal(badWeakAlertConfig(config.lotto), false);
  assert.equal(badWeakAlertConfig(withLotto({ weakEvidenceAlert: undefined }).lotto), false);
});

test('weak evidence with a big margin is 확인 필요 with the flag, graded 판정 보류, selected and sent with a distinct header', async () => {
  const notice = apt();
  const result = await evaluate(notice, 100000);
  assert.equal(result.confidence, '하');
  assert.ok(result.margin >= 10000 && result.marginRate >= 0.2, String(result.marginRate));
  assert.equal(result.status, STATUS.CHECK);
  assert.equal(result.weakEvidenceAlert, true);
  assert.ok(result.reason.startsWith(`시세 근거가 약함(신뢰도 하, 비교 범위 확대(시군구)); ${WEAK_ALERT_MARK}; 안전 마진 6.5억`), result.reason);
  // 카카오톡용 짧은 근거는 마진을 앞에 둔다.
  assert.ok(result.shortReason.startsWith('안전 마진 6.5억, 마진율 65%'), result.shortReason);
  // 등급은 판정 보류 그대로다(로또청약으로 올리지 않는다).
  assert.equal(gradeNotice({ evaluation: result, notice, config }).grade, GRADE.HOLD);

  const record = recordOf(notice, result);
  assert.equal(isWeakAlert(record), true);
  const [picked] = selectUrgent([record], today, regions);
  assert.equal(picked.stage.start, today);
  const text = buildWeakAlertText({ notice, stage: picked.stage, reason: picked.shortReason });
  assert.ok(text.startsWith(`${WEAK_ALERT_PREFIX} 합성공고단지\n1순위 오늘 시작 ${today}\n${WEAK_ALERT_NOTE}\n안전 마진 6.5억`), text);
  assert.ok(!text.includes('[로또 청약]'));
  assert.ok(Array.from(text).length <= 200);
  // 같은 공고를 로또로 알렸다면 머리말이 다르다.
  assert.ok(buildKakaoText({ notice, stage: picked.stage, reason: picked.shortReason }).startsWith('[로또 청약] '));
});

test('a same-day upgrade from a weak-evidence alert to 로또 sends one more alert; other same-day repeats stay suppressed', async () => {
  const notice = apt();
  const weak = recordOf(notice, await evaluate(notice, 100000));
  const lotto = recordOf(notice, await evaluate(notice, 100000, ungated));
  assert.equal(isWeakAlert(weak), true);
  assert.equal(lotto.status, STATUS.LOTTO);
  // 오전에 근거 약함 알림을 보낸 행(발송일 오늘, 저장된 표시)이 저녁에 로또가 되면 [로또 청약]을 보낸다.
  const [upgraded] = selectUrgent([{ ...lotto, urgentDate: today, weakUpgrade: true }], today, regions);
  assert.equal(upgraded.status, STATUS.LOTTO);
  assert.equal(isWeakAlert(upgraded), false);
  assert.ok(buildKakaoText({ notice, stage: upgraded.stage, reason: upgraded.shortReason }).startsWith('[로또 청약] '));
  // 근거 약함 → 근거 약함, 로또 → 로또는 같은 날 다시 보내지 않는다.
  assert.equal(selectUrgent([{ ...weak, urgentDate: today, weakUpgrade: true }], today, regions).length, 0);
  assert.equal(selectUrgent([{ ...lotto, urgentDate: today, weakUpgrade: false }], today, regions).length, 0);
  assert.equal(selectUrgent([{ ...weak, urgentDate: today, weakUpgrade: false }], today, regions).length, 0);
  // 다른 날 보낸 기록이면 예전처럼 오늘 단계로 고른다.
  assert.equal(selectUrgent([{ ...lotto, urgentDate: '2026-11-04', weakUpgrade: true }], today, regions).length, 1);
});

test('the same selection rules apply: region, stage starting today and already sent today; eligibility never blocks it', async () => {
  const notice = apt();
  const record = recordOf(notice, await evaluate(notice, 100000));
  assert.equal(selectUrgent([{ ...record, notice: { ...notice, region: '부산' } }], today, regions).length, 0);
  // 추천 전형이 없어도(자격 판단 결과 없음) 보낸다(2026-12).
  assert.equal(selectUrgent([{ ...record, recommendation: null }], today, regions).length, 1);
  assert.equal(selectUrgent([{ ...record, recommendation: { track: '일반 1순위' } }], today, regions).length, 1);
  assert.equal(selectUrgent([record], '2026-11-06', regions).length, 0);
  assert.equal(selectUrgent([{ ...record, urgentDate: today }], today, regions).length, 0);
  // 표시만 있고 상태가 확인 필요가 아니면 근거 약함 알림이 아니다.
  assert.equal(selectUrgent([{ ...record, status: STATUS.NOT }], today, regions).length, 0);
  assert.equal(selectUrgent([{ ...record, status: STATUS.UNDETERMINED }], today, regions).length, 0);
});

test('weak evidence with a margin rate between the 로또 bar and the weak bar gets no flag and no alert', async () => {
  const notice = apt();
  const result = await evaluate(notice, 140000);
  // 마진율 약 17%: 로또 기준(10%)은 넘지만 근거 약함 기준(20%)은 못 넘는다. 게이트를 끄면(신뢰도 중) 로또다.
  assert.ok(result.marginRate > 0.1 && result.marginRate < 0.2, String(result.marginRate));
  assert.equal(result.status, STATUS.CHECK);
  assert.equal(result.weakEvidenceAlert, undefined);
  assert.ok(!result.reason.includes(WEAK_ALERT_MARK));
  assert.ok(result.shortReason.startsWith('시세 근거가 약함'), result.shortReason);
  assert.equal(selectUrgent([recordOf(notice, result)], today, regions).length, 0);
  assert.equal((await evaluate(notice, 140000, ungated)).status, STATUS.LOTTO);
});

test('a looser weak config is clamped to the 로또 amount bar', async () => {
  // 근거 약함 금액 기준을 0으로 낮춰도 로또 기준 1억으로 올려 쓰므로, 1억 미만 마진은 표시가 없다.
  const loose = withLotto({ weakEvidenceAlert: { enabled: true, minMarginManwon: 0, minMarginRate: 0.01 } });
  const result = await evaluate(apt(), 156000, loose);
  assert.ok(result.margin > 0 && result.margin < 10000, String(result.margin));
  assert.ok(result.marginRate > 0.01, String(result.marginRate));
  assert.equal(result.status, STATUS.CHECK);
  assert.equal(result.weakEvidenceAlert, undefined);
  // 1억을 넘으면(1.3억, 마진율 약 9%) 낮춘 마진율 기준으로 표시가 붙는다.
  assert.equal((await evaluate(apt(), 150000, loose)).weakEvidenceAlert, true);
  // 끈 설정은 마진이 커도 표시가 없다.
  const off = withLotto({ weakEvidenceAlert: { ...config.lotto.weakEvidenceAlert, enabled: false } });
  assert.equal((await evaluate(apt(), 100000, off)).weakEvidenceAlert, undefined);
});

test('확인 필요 because the 1억 bar was missed at confidence 중 gets no flag', async () => {
  const notice = apt();
  const result = await evaluate(notice, 156000, ungated);
  assert.equal(result.confidence, '중');
  assert.equal(result.status, STATUS.CHECK);
  assert.ok(result.reason.startsWith('마진이 기준에 못 미침'), result.reason);
  assert.equal(result.weakEvidenceAlert, undefined);
  assert.equal(selectUrgent([recordOf(notice, result)], today, regions).length, 0);
});

test('a trigger notice gets the flag too, but a repeated-round 무순위 stays 아님', async () => {
  const second = await evaluate(remainder('합성무순위단지(2차)'), 100000);
  assert.equal(second.status, STATUS.CHECK);
  assert.equal(second.weakEvidenceAlert, true);
  assert.ok(second.reason.startsWith(`수도권 무순위·잔여세대 해당이나 시세 근거가 약함(신뢰도 하, 비교 범위 확대(시군구)); ${WEAK_ALERT_MARK}; 안전 마진`), second.reason);
  assert.ok(second.shortReason.startsWith('수도권 무순위·잔여세대; 안전 마진 6.5억'), second.shortReason);
  const repeated = await evaluate(remainder('합성무순위단지(14차)'), 100000);
  assert.equal(repeated.status, STATUS.NOT);
  assert.equal(repeated.repeatedRound, 14);
  assert.equal(repeated.weakEvidenceAlert, undefined);
  assert.ok(!repeated.reason.includes(WEAK_ALERT_MARK));
  assert.equal(selectUrgent([recordOf(remainder('합성무순위단지(14차)'), repeated)], today, regions).length, 0);
});

test('a normal 로또 is unchanged: no flag, 로또청약, the usual header', async () => {
  const notice = apt();
  const result = await evaluate(notice, 100000, ungated);
  assert.equal(result.status, STATUS.LOTTO);
  assert.equal(result.weakEvidenceAlert, undefined);
  assert.ok(!result.reason.includes(WEAK_ALERT_MARK));
  assert.equal(gradeNotice({ evaluation: result, notice, config }).grade, GRADE.LOTTO);
  const record = recordOf(notice, result);
  assert.equal(isWeakAlert(record), false);
  assert.equal(selectUrgent([record], today, regions).length, 1);
});

test('the flag survives in the stored 판별 근거 text, only for a 판정 보류 row', async () => {
  const result = await evaluate(apt(), 100000);
  const page = (grade, reason) => ({
    id: 'p',
    properties: {
      '고유 키': { rich_text: [{ plain_text: '1-1' }] },
      '청약 등급': { select: { name: grade } },
      // Notion은 긴 글을 여러 조각으로 줄 수 있다.
      '판별 근거': { rich_text: [{ plain_text: reason.slice(0, 30) }, { plain_text: reason.slice(30) }] },
    },
  });
  const stored = parseExistingPage(page('판정 보류', result.reason));
  assert.equal(stored.weakEvidenceAlert, true);
  assert.equal(stored.lotto, STATUS.UNDETERMINED);
  assert.equal(parseExistingPage(page('판정 보류', '시세 근거가 약함(신뢰도 하); 안전 마진 2.4억')).weakEvidenceAlert, false);
  assert.equal(parseExistingPage(page('로또청약', result.reason)).weakEvidenceAlert, false);
  assert.equal(parseExistingPage({ id: 'p', properties: {} }).weakEvidenceAlert, false);
  assert.equal(weakAlertFromStored('확인 필요', `x; ${WEAK_ALERT_MARK}`), true);
  assert.equal(weakAlertFromStored('고려', `x; ${WEAK_ALERT_MARK}`), false);
});

test('a stored weak-evidence flag is re-checked against the current config and the stored margin and rate', () => {
  const row = { weakEvidenceAlert: true, margin: 30000, marginRate: 0.3 };
  assert.equal(storedWeakAlert(row, config.lotto), true);
  // 표시가 없거나 알림을 끈 설정이면 아니다.
  assert.equal(storedWeakAlert({ ...row, weakEvidenceAlert: false }, config.lotto), false);
  assert.equal(storedWeakAlert(row, withLotto({ weakEvidenceAlert: { ...config.lotto.weakEvidenceAlert, enabled: false } }).lotto), false);
  assert.equal(storedWeakAlert(row, withLotto({ weakEvidenceAlert: undefined }).lotto), false);
  // 기준을 저장된 값보다 올렸으면 아니다. 안전 마진과 마진율을 각각 본다.
  assert.equal(storedWeakAlert(row, withLotto({ weakEvidenceAlert: { enabled: true, minMarginManwon: 40000, minMarginRate: 0.2 } }).lotto), false);
  assert.equal(storedWeakAlert(row, withLotto({ weakEvidenceAlert: { enabled: true, minMarginManwon: 10000, minMarginRate: 0.4 } }).lotto), false);
  // 값이 없으면 표시만 본다. 하나만 있으면 그 값만 본다.
  assert.equal(storedWeakAlert({ weakEvidenceAlert: true, margin: null, marginRate: null }, config.lotto), true);
  assert.equal(storedWeakAlert({ weakEvidenceAlert: true, margin: 5000, marginRate: null }, config.lotto), false);
  assert.equal(storedWeakAlert(null, config.lotto), false);
  // 저장된 마진율은 새 열과 옛 열(차익률)에서 읽는다.
  const page = (properties) => parseExistingPage({ id: 'p', properties: { '고유 키': { rich_text: [{ plain_text: '1-1' }] }, ...properties } });
  assert.equal(page({ 마진율: { number: 0.25 } }).marginRate, 0.25);
  assert.equal(page({ 차익률: { number: 0.15 } }).marginRate, 0.15);
  assert.equal(page({}).marginRate, null);
});

test('a lookup failure keeps a stored weak-evidence alert as 확인 필요 with the flag, like a stored 로또', () => {
  const failed = { status: STATUS.UNDETERMINED, reason: '실거래 조회 실패', lookupFailed: true };
  const kept = keepPreviousLotto(failed, STATUS.UNDETERMINED, { previousWeakAlert: true });
  assert.equal(kept.status, STATUS.CHECK);
  assert.equal(kept.weakEvidenceAlert, true);
  assert.ok(kept.reason.startsWith(`이전 판별 유지(${WEAK_ALERT_MARK}) (이번 실행: `), kept.reason);
  // 다시 저장해도 표시가 남는다.
  assert.equal(weakAlertFromStored('판정 보류', kept.reason), true);
  // 시세로 정한 판정과 표시 없는 행은 그대로다.
  assert.equal(keepPreviousLotto({ status: STATUS.NOT, reason: 'x' }, STATUS.UNDETERMINED, { previousWeakAlert: true }).status, STATUS.NOT);
  assert.equal(keepPreviousLotto(failed, STATUS.UNDETERMINED).status, STATUS.UNDETERMINED);
  // 이전 로또는 예전처럼 로또로 유지한다.
  assert.equal(keepPreviousLotto(failed, STATUS.LOTTO, { previousWeakAlert: true }).status, STATUS.LOTTO);
});

test('an interest alert is not sent again for a notice that got a weak-evidence alert', async () => {
  const notice = apt();
  const urgent = selectUrgent([recordOf(notice, await evaluate(notice, 100000))], today, regions);
  const handledKeys = new Set(urgent.map((record) => record.notice.key));
  const rows = [{ key: '1-1', interest: true, start: today, urgentDate: null, name: '합성공고단지' }, { key: '9-9', interest: true, start: today, urgentDate: null, name: '합성관심단지' }];
  assert.deepEqual(selectInterest(rows, today, handledKeys).map((row) => row.notice.key), ['9-9']);
});

test('the weekly mail tags a weak-evidence 보류 item and says which 보류 items get an alert', async () => {
  const notice = apt();
  const weak = await evaluate(notice, 100000);
  const plain = await evaluate(apt({ key: '3-3', name: '합성보류단지' }), 140000);
  const graded = (evaluation, n) => ({ ...recordOf(n, evaluation), grade: GRADE.HOLD, gradeDetail: gradeNotice({ evaluation, notice: n, config }).detail });
  const items = selectWeekly([graded(weak, notice), graded(plain, apt({ key: '3-3', name: '합성보류단지' }))], '2026-11-02', '2026-11-08', regions);
  assert.equal(items[0].weakEvidenceAlert, true);
  assert.equal('weakEvidenceAlert' in items[1], false);
  const mail = buildWeeklyMail({ items, monday: '2026-11-02', sunday: '2026-11-08' });
  assert.ok(mail.text.includes('- 합성공고단지 (서울) 1순위 2026-11-05 / 큰 마진·근거 약함; 시세 근거 약함('), mail.text);
  assert.ok(mail.text.includes('- 합성보류단지 (서울) 1순위 2026-11-05 / 시세 근거 약함('), mail.text);
  assert.ok(mail.text.includes('긴급 알림은 "큰 마진·근거 약함" 표시 공고에만 접수 시작일에 보냅니다.'), mail.text);
  assert.ok(mail.html.includes('표시 공고에만 접수 시작일에 보냅니다'), mail.html);
});

test('eligibility does not drop a 로또 or a weak-evidence alert while the notice receipt is open', () => {
  const today = '2026-11-05';
  const open = { overallEnd: '2026-11-06' };
  const closed = { overallEnd: '2026-11-04' };
  const lotto = { status: STATUS.LOTTO, unapplicable: 'ended' };
  const weakAlert = { status: STATUS.CHECK, weakEvidenceAlert: true, unapplicable: 'region' };
  const plain = { status: STATUS.CHECK, unapplicable: 'ended' };
  assert.equal(keptForAlert(lotto, open, today), true);
  assert.equal(keptForAlert(weakAlert, open, today), true);
  assert.equal(keptForAlert(plain, open, today), false);
  assert.equal(keptForAlert(lotto, closed, today), false);
  assert.equal(droppedAsUnapplicable(lotto, null, open, today), false);
  assert.equal(droppedAsUnapplicable(weakAlert, null, open, today), false);
  assert.equal(droppedAsUnapplicable(lotto, null, closed, today), true);
  assert.equal(droppedAsUnapplicable(plain, null, open, today), true);
  assert.equal(droppedAsUnapplicable(plain, { interest: true }, open, today), false);
  assert.equal(droppedAsUnapplicable({ status: STATUS.LOTTO }, null, open, today), false);
});
