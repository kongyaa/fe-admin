import { monthsForCode } from './sgg-codes.js';

// 같은 단지 조회 창 확대(market.sameComplex.windowMonths)와 시세 상향 검사(market.upsideCheck)가 쓰는 추가 조회.
// 기본 창(lotto.tradeMonths) 밖의 달만 부른다. 기본 창 조회기와 따로 만든 국토부 조회기(getTrades, getPresale)를 받아 장애 상태를 나눈다.
// 추가 호출량: 시군구 코드 하나에 12개월 창은 매매·분양권 각 6개월(12건), 24개월 창은 각 12개월 더(24건)이고, 시세 상향 검사만 할 때는
// 분양권 6개월(6건)이다. 달마다 1건으로 세고(페이지가 더 있으면 실제 호출은 조금 더 많다), 이미 부른 코드·달은 다시 세지 않는다.
// 실행당 maxCalls건과 budgetMs(첫 추가 조회부터)까지만 부른다. 상한을 넘을 조회는 아예 부르지 않아 일부만 읽은 창을 쓰지 않는다.
// 첫 장애(조회 예외, 분양권 조회 실패, 상한, 시간) 뒤에는 이번 실행에서 더 부르지 않고 onSoft로 한 번만 알린다.
// 읽은 행은 코드·달·종류(매매 t, 분양권 p)별로 이 조회기에 둔다. 국토부 조회기는 장애 뒤에 캐시한 달도 돌려주지 않으므로(src/sources/molit.js)
// 따로 둔다. 이미 읽은 코드·달만으로 채울 수 있는 요청은 멈춘 뒤에도 호출 없이 돌려준다. 같은 시군구의 두 번째 공고가 상한 뒤에 빈손이 되지 않게 한다.
export function createWindowReader({ getTrades, getPresale, maxCalls, budgetMs, now = () => Date.now(), onSoft = () => {} }) {
  const seen = new Set();
  const cache = new Map();
  let calls = 0;
  let startedAt = null;
  let stopped = null;
  const stop = (kind) => {
    if (!stopped) {
      stopped = kind;
      onSoft(kind);
    }
  };
  const reserve = (keys) => {
    if (stopped) return false;
    startedAt ??= now();
    if (now() - startedAt >= budgetMs) {
      stop('same_window_budget');
      return false;
    }
    const fresh = keys.filter((key) => !seen.has(key));
    if (calls + fresh.length > maxCalls) {
      stop('same_window_capped');
      return false;
    }
    fresh.forEach((key) => seen.add(key));
    calls += fresh.length;
    return true;
  };
  const keyOf = (type, code, ym) => `${type}|${code}|${ym}`;
  // 아직 읽지 않은 코드·달을 달마다 부른다. 한 달이라도 실패하면 멈추고 false다.
  const load = async (codes, months, trades) => {
    try {
      for (const code of codes) {
        if (trades) {
          for (const ym of months) {
            const key = keyOf('t', code, ym);
            if (!cache.has(key)) cache.set(key, await getTrades(code, [ym]));
          }
        }
        for (const ym of months) {
          const key = keyOf('p', code, ym);
          if (cache.has(key)) continue;
          const presale = await getPresale(code, [ym]);
          if (!presale.ok) {
            stop('same_window_failed');
            return false;
          }
          cache.set(key, presale.rows);
        }
      }
      return true;
    } catch {
      stop('same_window_failed');
      return false;
    }
  };
  return {
    // 코드마다 months의 매매(trades가 true일 때)와 분양권·입주권 행을 읽어 합친다. 부르지 못했거나(상한, 시간, 멈춤) 실패하면 null이다.
    // 인천 개편 전후 코드는 그 코드가 쓰이던 달만 읽는다(src/sgg-codes.js의 monthsForCode).
    async read(codes, months, { trades = true } = {}) {
      if (months.length === 0) return [];
      const plan = codes.map((code) => ({ code, months: monthsForCode(code, months) })).filter((item) => item.months.length > 0);
      // 코드가 있는데 그 코드가 쓰이던 달이 하나도 없으면 읽은 것이 아니다. 빈 결과(거래 0건)로 돌려주지 않고 null(못 읽음)이다.
      if (codes.length > 0 && plan.length === 0) return null;
      const keys = [...new Set(plan.flatMap(({ code, months: valid }) => valid.flatMap((ym) => [...(trades ? [keyOf('t', code, ym)] : []), keyOf('p', code, ym)])))];
      const missing = keys.filter((key) => !cache.has(key));
      if (missing.length > 0) {
        if (!reserve(missing)) return null;
        for (const { code, months: valid } of plan) {
          if (!(await load([code], valid, trades))) return null;
        }
      }
      const rows = [];
      for (const { code, months: valid } of plan) {
        if (trades) for (const ym of valid) rows.push(...cache.get(keyOf('t', code, ym)));
        for (const ym of valid) rows.push(...cache.get(keyOf('p', code, ym)));
      }
      return rows;
    },
    stats: () => ({ calls, stopped }),
  };
}
