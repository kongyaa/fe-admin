import { AppError, kstToday, safeError } from '../util.js';
import { dbConfig, isConnectionKind, openDb } from './db.js';
import { EMPTY_CONFIRM_DAYS, isFresh } from './freshness.js';
import {
  KINDS, decodeRows, encodeRows, selectColumns,
} from './trade-rows.js';

// 실거래 조회기(createMolitClient·createPresaleClient)를 감싸 저장된 달을 먼저 쓴다. getTrades의 모양과 실패 계약은 그대로다.
// - 매매는 실패하면 throw, 분양권은 { rows, ok }.
// - 저장된 달이 오래됐으면 다시 받고, 못 받으면 저장된 값을 쓴다(stale). 저장된 값이 없으면 API의 실패를 그대로 낸다.
// - DB 읽기가 한 번 실패하면 이번 실행은 DB를 끄고 API로만 돈다. 어떤 DB 오류도 밖으로 나가지 않는다.
// - 쓰기는 모아 두었다가 finish에서 한다. 분양권 조회기의 시간 예산은 벽시계라 중간에 쓰면 저장 시간이 예산을 깎는다.

export const REFRESH_BUDGET_MS = 60000;
export const WRITE_BUDGET_MS = 60000;
// 읽기가 이만큼 걸리면 DB가 느린 것으로 보고 끈다(평소 몇 초)
export const READ_BUDGET_MS = 30000;

const scopeOf = (lawdCode, dealYm) => `${lawdCode}-${dealYm}`;

async function loadMonths(db, kind, lawdCode, months) {
  const rows = await db.query(
    `select l.scope, (extract(epoch from l.fetched_at) * 1000)::float8 as fetched_ms, l.row_count, l.parser_version,
       coalesce(l.empty_days, 0) as empty_days, l.empty_on,
       coalesce((
         select json_agg(json_build_array(${selectColumns(kind)}) order by t.seq) from chungyak.trades t
         where t.kind = l.kind and t.lawd_code = $2::text and t.deal_ym = right(l.scope, 6)
       ), '[]'::json)::text as rows
     from chungyak.fetch_ledger l
     where l.kind = $1::text and l.scope = any(string_to_array($3::text, ','))`,
    [kind, lawdCode, months.map((ym) => scopeOf(lawdCode, ym)).join(',')],
  );
  const found = new Map();
  for (const row of rows) {
    const trades = decodeRows(kind, row.rows);
    found.set(row.scope, {
      emptyDays: row.empty_days,
      emptyOn: row.empty_on,
      // 한 번도 성공하지 못했거나 장부와 행 수가 다르면 저장된 값이 없는 것으로 본다
      value: row.fetched_ms === null || trades.length !== row.row_count ? null : {
        rows: trades, fetchedOn: kstToday(new Date(row.fetched_ms)), parserVersion: row.parser_version, emptyDays: row.empty_days,
      },
    });
  }
  return found;
}

/**
 * db: openDb의 결과. now는 받은 시각·KST 날짜, clock은 걸린 시간(ms)용 시계.
 * refreshBudgetMs: 이미 저장된 달을 다시 받는 데 쓸 수 있는 시간. 다 쓰면 남은 달은 저장된 값을 쓰고 다음 실행으로 미룬다.
 * 저장된 값이 없는 달은 이 예산과 관계없이 지금처럼 API가 정한 한도 안에서 받는다.
 */
export function createTradeStore({
  db, now = () => new Date(), clock = () => performance.now(),
  refreshBudgetMs = REFRESH_BUDGET_MS, writeBudgetMs = WRITE_BUDGET_MS, readBudgetMs = READ_BUDGET_MS,
}) {
  const counts = { hit: 0, refreshed: 0, stale: 0, written: 0 };
  // 0이 아닐 때만 로그에 붙이는 건수: 보류한 0건, 저장하지 않은 달(다른 실행이 저장함, 되살릴 수 없음, 시간 부족)
  const extra = { empty: 0, unsaved: 0 };
  const apiErrors = new Set();
  const saves = [];
  const notes = new Map();
  let down = null;
  let writeError = null;
  let refreshSpent = 0;
  let readSpent = 0;
  let finished = null;

  const note = (kind, scope, error, empty = {}) => notes.set(`${kind}:${scope}`, {
    kind, scope, at_ms: now().getTime(), error, empty_days: empty.days ?? null, empty_on: empty.on ?? null,
  });

  function wrap(kind, fetchMonth) {
    const { parserVersion } = KINDS[kind];
    const months = new Map();

    async function load(lawdCode, dealYms) {
      const wanted = [...new Set(dealYms)].filter((ym) => !months.has(scopeOf(lawdCode, ym)));
      if (down || wanted.length === 0) return;
      const started = clock();
      try {
        const found = await loadMonths(db, kind, lawdCode, wanted);
        for (const ym of wanted) {
          const scope = scopeOf(lawdCode, ym);
          months.set(scope, { stored: found.get(scope) ?? null, rows: null });
        }
      } catch (error) {
        down = safeError(error);
      }
      readSpent += clock() - started;
      if (!down && readSpent > readBudgetMs) down = 'db_slow';
    }

    // 받은 달을 저장 목록에 넣고 이번 실행에서 쓸 행을 고른다
    function accept(lawdCode, dealYm, rows, stored, startedAt) {
      const scope = scopeOf(lawdCode, dealYm);
      let empty = { days: 0, on: null };
      if (rows.length === 0) {
        const today = kstToday(now());
        const before = stored?.emptyDays ?? 0;
        empty = { days: stored?.emptyOn === today ? before : before + 1, on: today };
        if (stored?.value?.rows.length > 0 && empty.days < EMPTY_CONFIRM_DAYS) {
          extra.empty += 1;
          counts.stale += 1;
          note(kind, scope, 'empty_response', empty);
          return stored.value.rows;
        }
      }
      counts.refreshed += 1;
      saves.push({
        kind, lawdCode, dealYm, rows, parserVersion, startedAt, empty,
      });
      return rows;
    }

    async function month(lawdCode, dealYm) {
      const scope = scopeOf(lawdCode, dealYm);
      if (!months.has(scope)) months.set(scope, { stored: null, rows: null });
      const entry = months.get(scope);
      if (entry.rows) return entry.rows;
      const value = entry.stored?.value ?? null;
      if (value && isFresh(value, {
        kind, scope, today: kstToday(now()), parserVersion,
      })) {
        counts.hit += 1;
        entry.rows = value.rows;
        return entry.rows;
      }
      if (value && refreshSpent >= refreshBudgetMs) {
        counts.stale += 1;
        entry.rows = value.rows;
        return entry.rows;
      }
      const startedAt = now().getTime();
      const started = clock();
      try {
        entry.rows = accept(lawdCode, dealYm, await fetchMonth(lawdCode, dealYm), entry.stored, startedAt);
      } catch (error) {
        const reason = safeError(error);
        apiErrors.add(reason);
        note(kind, scope, reason);
        if (!value) throw error;
        counts.stale += 1;
        entry.rows = value.rows;
      } finally {
        if (value) refreshSpent += clock() - started;
      }
      return entry.rows;
    }

    return async (lawdCode, dealYms) => {
      await load(lawdCode, dealYms);
      const rows = [];
      for (const ym of dealYms) rows.push(...(await month(lawdCode, ym)));
      return rows;
    };
  }

  // 저장이 막히면(연결·권한·용량) false
  async function saveMonths() {
    const started = clock();
    for (const [index, item] of saves.entries()) {
      if (clock() - started >= writeBudgetMs) {
        extra.unsaved += saves.length - index;
        return true;
      }
      const json = encodeRows(item.kind, item.rows);
      let result = null;
      if (json === null) {
        writeError = 'db_row_shape';
      } else {
        try {
          [{ result }] = await db.query(
            `select chungyak.save_month($1::text, $2::text, $3::text, $4::text, $5::integer, $6::float8, $7::integer, $8::text) as result`,
            [item.kind, item.lawdCode, item.dealYm, json, item.parserVersion, item.startedAt, item.empty.days, item.empty.on],
          );
        } catch (error) {
          writeError = safeError(error);
          // 그 달의 값 문제(22·23 계열)면 그 달만 건너뛰고, 나머지는 이어서 실패하므로 멈춘다
          if (!/^db_sql_2[23]/.test(writeError)) {
            extra.unsaved += saves.length - index;
            return false;
          }
        }
      }
      if (result === 'saved') counts.written += 1;
      else extra.unsaved += 1;
    }
    return true;
  }

  // 받지 못한 달과 보류한 0건의 기록. 한 번에 쓴다. 0건 횟수는 실패로 끊기지 않게 새 값이 있을 때만 바꾼다.
  async function saveNotes() {
    if (notes.size === 0) return;
    try {
      await db.query(
        `insert into chungyak.fetch_ledger as l (kind, scope, last_attempt_at, last_error, empty_days, empty_on)
         select r.kind, r.scope, to_timestamp(r.at_ms / 1000), r.error, r.empty_days, r.empty_on
         from json_to_recordset($1::text::json) as r(
           kind text, scope text, at_ms float8, error text, empty_days integer, empty_on text
         )
         on conflict (kind, scope) do update set
           last_attempt_at = excluded.last_attempt_at, last_error = excluded.last_error,
           empty_days = coalesce(excluded.empty_days, l.empty_days), empty_on = coalesce(excluded.empty_on, l.empty_on)`,
        [JSON.stringify([...notes.values()])],
      );
    } catch (error) {
      writeError = safeError(error);
    }
  }

  return {
    wrapSale(client) {
      return { ...client, getTrades: wrap('sale', (code, ym) => client.getTrades(code, [ym])) };
    },
    // lastError: 분양권 조회기는 실패 종류를 onSoft로만 알리므로 장부에 적을 종류를 따로 받는다
    wrapPresale(client, lastError = () => null) {
      const read = wrap('presale', async (code, ym) => {
        const result = await client.getTrades(code, [ym]);
        if (!result.ok) throw new AppError(lastError() ?? 'presale_failed');
        return result.rows;
      });
      return {
        ...client,
        async getTrades(code, months) {
          try {
            return { rows: await read(code, months), ok: true };
          } catch {
            return { rows: [], ok: false };
          }
        },
      };
    },
    // 모아 둔 달을 저장하고 연결을 닫는다. 예외를 내지 않는다.
    finish() {
      finished ??= (async () => {
        if (!down && !db.readOnly) {
          if (await saveMonths()) await saveNotes();
          if (isConnectionKind(writeError)) down = writeError;
        }
        await db.close();
      })();
      return finished;
    },
    // 로그 한 줄. 건수와 종류만.
    line() {
      const parts = [down ? `db=down kind=${down}` : 'db=ok', ...Object.entries(counts).map(([name, count]) => `${name}=${count}`)];
      for (const [name, count] of Object.entries(extra)) if (count) parts.push(`${name}=${count}`);
      if (db.readOnly) parts.push('mode=read_only');
      if (writeError && !down) parts.push(`write_error=${writeError}`);
      if (apiErrors.size) parts.push(`api_errors=${[...apiErrors].join(',')}`);
      return parts.join(' ');
    },
  };
}

// 환경변수에 접속 주소가 없으면 null(DB 없이 지금과 같은 동작)
export function openTradeStore({ env = process.env, connect, ...options } = {}) {
  const config = dbConfig(env);
  return config ? createTradeStore({ db: openDb({ ...config, ...(connect ? { connect } : {}) }), ...options }) : null;
}
