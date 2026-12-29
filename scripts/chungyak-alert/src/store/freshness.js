import { createHash } from 'node:crypto';

// 저장된 달을 언제 다시 받을지. 거래는 계약 뒤 30일 안에 신고하고 취소도 늦게 올라오므로 최근 달일수록 자주 받는다.
// - 이번 달과 지난 2개월: 하루 한 번(KST 날짜가 바뀌면)
// - 3~12개월 전: 30일, 그보다 오래된 달: 180일. 한꺼번에 만료되지 않게 달마다 정해진 비율(±20%)로 흩뿌린다.

export const DAILY_MAX_AGE = 2;
export const MONTHLY_MAX_AGE = 12;
export const MONTHLY_DAYS = 30;
export const YEARLY_DAYS = 180;
export const SPREAD = 0.2;

// 0건 응답을 믿기까지의 날수. 포털이 자료를 다시 올리는 동안 정상 코드로 빈 목록을 줄 수 있는데, 지도는 하루 두 번 도니
// 같은 날의 반복은 한 번으로 치고 서로 다른 사흘 이어지면 진짜(모두 취소되었거나 거래 없음)로 본다.
// 그동안은 옛 값을 쓰므로 잃는 것이 없고, 사흘 뒤에는 받아들이므로 옛 값에 묶이지도 않는다.
export const EMPTY_CONFIRM_DAYS = 3;

const monthIndex = (year, month) => Number(year) * 12 + Number(month);

// 달(YYYYMM)이 오늘(YYYY-MM-DD)의 달보다 몇 달 전인지. 이번 달은 0.
export function monthAge(dealYm, today) {
  return monthIndex(today.slice(0, 4), today.slice(5, 7)) - monthIndex(dealYm.slice(0, 4), dealYm.slice(4, 6));
}

const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

// 달마다 늘 같은 0.8~1.2 배수
function spreadFactor(key) {
  const unit = createHash('sha256').update(key).digest().readUInt32BE(0) / 2 ** 32;
  return 1 - SPREAD + 2 * SPREAD * unit;
}

// 다시 받는 간격(일). 1이면 날짜가 바뀔 때마다.
export function refreshDays({ kind, scope, today }) {
  const age = monthAge(scope.slice(-6), today);
  if (age <= DAILY_MAX_AGE) return 1;
  return Math.round((age <= MONTHLY_MAX_AGE ? MONTHLY_DAYS : YEARLY_DAYS) * spreadFactor(`${kind}:${scope}`));
}

/**
 * 저장된 달을 그대로 써도 되는지. stored = { fetchedOn(KST 날짜), parserVersion, rows, emptyDays }
 * 해석 버전이 다르면 오래된 것으로 본다. 아직 사흘 확인하지 못한 0건은 오래된 달이어도 날마다 다시 본다.
 */
export function isFresh(stored, {
  kind, scope, today, parserVersion,
}) {
  if (stored.parserVersion !== parserVersion) return false;
  const unconfirmed = stored.rows.length === 0 && stored.emptyDays < EMPTY_CONFIRM_DAYS;
  const days = unconfirmed ? 1 : refreshDays({ kind, scope, today });
  return days === 1 ? stored.fetchedOn === today : daysBetween(stored.fetchedOn, today) < days;
}
