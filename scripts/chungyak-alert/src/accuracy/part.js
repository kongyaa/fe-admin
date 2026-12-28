// 점검 항목 하나의 결과 꼴. kind: accuracy(맞았는지), coverage(읽은 비율, 정확도가 아님), chance(묶어서 보는 비율). checked(맞춰 본 수)와 matched(맞은 수), notCheckable(맞춰 볼 수 없는 수와 이유), waiting(답을 기다리는 예측 수),
// items(살펴볼 것: 공개된 이름과 숫자로 된 한 줄), notes(읽을 때 알아야 할 것).

// 이보다 적은 사례로는 비율이나 중간값을 내지 않고, 모두 맞아도 '괜찮음'이라 하지 않는다
export const MIN_CASES = 5;

export function createPart(id, title, kind = 'accuracy') {
  const reasons = new Map();
  const part = {
    id, title, kind, checked: 0, matched: 0, waiting: 0, items: [], notes: [],
  };
  return {
    part,
    check(matched, item = null) {
      part.checked += 1;
      if (matched) part.matched += 1;
      else if (item) part.items.push(item);
    },
    skip(reason, count = 1) {
      if (count > 0) reasons.set(reason, (reasons.get(reason) ?? 0) + count);
    },
    finish(extra = {}) {
      const byReason = Object.fromEntries(reasons);
      return {
        few: part.checked > 0 && part.checked < MIN_CASES,
        ...part,
        ...extra,
        notCheckable: { total: Object.values(byReason).reduce((sum, count) => sum + count, 0), reasons: byReason },
      };
    },
  };
}

export const listOf = (value) => (Array.isArray(value) ? value : []);
export const objectsOf = (value) => listOf(value).filter((item) => item && typeof item === 'object' && !Array.isArray(item));
export const won = (value) => `${Math.round(value).toLocaleString('en-US')}만원`;
