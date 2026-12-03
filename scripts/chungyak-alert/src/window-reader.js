// 같은 단지 조회 창 확대(market.sameComplex.windowMonths)와 시세 상향 검사(market.upsideCheck)가 쓰는 추가 조회.
// 기본 창(lotto.tradeMonths) 밖의 달만 부른다. 기본 창 조회기와 따로 만든 국토부 조회기(getTrades, getPresale)를 받아 장애 상태를 나눈다.
// 추가 호출량: 시군구 코드 하나에 12개월 창은 매매·분양권 각 6개월(12건), 24개월 창은 각 12개월 더(24건)이고, 시세 상향 검사만 할 때는
// 분양권 6개월(6건)이다. 달마다 1건으로 세고(페이지가 더 있으면 실제 호출은 조금 더 많다), 이미 부른 코드·달은 다시 세지 않는다.
// 실행당 maxCalls건과 budgetMs(첫 추가 조회부터)까지만 부른다. 상한을 넘을 조회는 아예 부르지 않아 일부만 읽은 창을 쓰지 않는다.
// 첫 장애(조회 예외, 분양권 조회 실패, 상한, 시간) 뒤에는 이번 실행에서 더 부르지 않고 onSoft로 한 번만 알린다.
export function createWindowReader({ getTrades, getPresale, maxCalls, budgetMs, now = () => Date.now(), onSoft = () => {} }) {
  const seen = new Set();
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
    const fresh = [...new Set(keys)].filter((key) => !seen.has(key));
    if (calls + fresh.length > maxCalls) {
      stop('same_window_capped');
      return false;
    }
    fresh.forEach((key) => seen.add(key));
    calls += fresh.length;
    return true;
  };
  return {
    // 코드마다 months의 매매(trades가 true일 때)와 분양권·입주권 행을 읽어 합친다. 부르지 않았거나 실패하면 null이다.
    async read(codes, months, { trades = true } = {}) {
      if (months.length === 0) return [];
      const keys = codes.flatMap((code) => months.flatMap((ym) => [...(trades ? [`t|${code}|${ym}`] : []), `p|${code}|${ym}`]));
      if (!reserve(keys)) return null;
      try {
        const rows = [];
        for (const code of codes) {
          if (trades) rows.push(...(await getTrades(code, months)));
          const presale = await getPresale(code, months);
          if (!presale.ok) {
            stop('same_window_failed');
            return null;
          }
          rows.push(...presale.rows);
        }
        return rows;
      } catch {
        stop('same_window_failed');
        return null;
      }
    },
    stats: () => ({ calls, stopped }),
  };
}
