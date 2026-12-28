import { AppError } from '../util.js';

// Postgres(Supabase) 연결. 접속 주소가 없으면 아무것도 불러오지 않는다(docs/DB.md).
// 드라이버 오류에는 호스트·SQL·값이 들어 있어 이 파일 밖으로는 종류(AppError의 kind)만 내보낸다.

export const CONNECT_TIMEOUT_S = 5;
export const STATEMENT_TIMEOUT_MS = 8000;
// 서버가 답 없이 끊긴 경우까지 막는 호출 쪽 제한. 연결 + 문장 제한보다 조금 길게 둔다.
export const CALL_TIMEOUT_MS = 15000;
const CLOSE_TIMEOUT_S = 2;

// 쓰기 주소가 있으면 그것, 없으면 읽기 전용 주소. 둘 다 없으면 null(DB 끔).
export function dbConfig(env = {}) {
  const url = String(env.CHUNGYAK_DB_URL ?? '').trim();
  if (url) return { url, readOnly: false };
  const readOnlyUrl = String(env.CHUNGYAK_DB_URL_RO ?? '').trim();
  return readOnlyUrl ? { url: readOnlyUrl, readOnly: true } : null;
}

const SQLSTATE_KINDS = [
  [/^28/, 'db_auth'],
  [/^(08|57P)|^53300$/, 'db_connect'],
  [/^57014$/, 'db_timeout'],
  [/^55P03$/, 'db_lock'],
  [/^42501$/, 'db_permission'],
  [/^(42P01|42703|42883|3F000)$/, 'db_schema'],
  [/^25006$/, 'db_read_only'],
  [/^53/, 'db_full'],
];

// 드라이버 오류 → 종류. 문구는 쓰지 않고 코드만 본다. SQLSTATE는 다섯 글자에 숫자가 있다(EPIPE 같은 소켓 코드와 구분).
export function dbErrorKind(error) {
  if (error instanceof AppError) return error.kind;
  const code = typeof error?.code === 'string' ? error.code : '';
  if (/^(?=.*\d)[0-9A-Z]{5}$/.test(code)) {
    return SQLSTATE_KINDS.find(([pattern]) => pattern.test(code))?.[1] ?? `db_sql_${code}`;
  }
  if (/TIMEOUT|TIMEDOUT/.test(code)) return 'db_timeout';
  if (/CERT|SSL|TLS/.test(code)) return 'db_tls';
  return code ? 'db_connect' : 'db_unexpected';
}

// 이 종류면 연결 자체를 못 쓴다고 본다(나머지는 그 문장만의 문제)
export const isConnectionKind = (kind) => ['db_connect', 'db_timeout', 'db_tls', 'db_auth', 'db_url'].includes(kind);

// 주소는 조각으로 나눠 넘긴다. 주소 뒤의 ?sslmode=disable 같은 값이나 PG* 환경변수가 TLS를 끄지 못하게 하기 위해서다.
// 틀린 주소의 오류 문구에는 주소가 들어가므로 종류로 바꾼다.
export function parseDbUrl(value) {
  try {
    const url = new URL(value);
    if (!/^postgres(ql)?:$/.test(url.protocol) || !url.hostname || !url.username) throw new AppError('db_url');
    return {
      host: url.hostname,
      port: Number(url.port || 5432),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: decodeURIComponent(url.pathname.slice(1)) || 'postgres',
    };
  } catch {
    throw new AppError('db_url');
  }
}

// postgres.js 연결. ssl: 'require'는 늘 암호화하되 인증서의 발급자는 확인하지 않는다(Supabase 풀러 인증서는 자체 발급자).
export async function connectPostgres(url, options = {}) {
  const target = parseDbUrl(url);
  const { default: postgres } = await import('postgres');
  const sql = postgres({
    ...target,
    ssl: 'require',
    max: 1,
    connect_timeout: CONNECT_TIMEOUT_S,
    prepare: false,
    fetch_types: false,
    onnotice: () => {},
    ...options,
  });
  return {
    query: (text, params = []) => sql.unsafe(text, params, { simple: false }),
    exec: (text) => sql.unsafe(text),
    close: () => sql.end({ timeout: CLOSE_TIMEOUT_S }),
  };
}

function withTimeout(promise, ms) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new AppError('db_timeout')), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/**
 * 연결 하나를 연다(실제 접속은 첫 문장에서). connect는 { query(text, params) → 행 배열, exec(text), close() }를 주는 함수로,
 * 테스트에서는 PGlite를 끼운다. 모든 오류는 AppError(종류)로 나온다. close는 예외를 내지 않는다.
 */
export function openDb({
  url, readOnly = false, connect = connectPostgres, callTimeoutMs = CALL_TIMEOUT_MS,
}) {
  let ready = null;
  let raw = null;
  const start = async () => {
    raw = await connect(url);
    // extra_float_digits 1: double precision을 잃지 않는 가장 짧은 표기로 받는다(Postgres 12+ 기본값을 못 박음)
    await raw.query(
      "select set_config('statement_timeout', $1::text, false), set_config('extra_float_digits', '1', false),"
        + " set_config('default_transaction_read_only', $2::text, false)",
      [String(STATEMENT_TIMEOUT_MS), readOnly ? 'on' : 'off'],
    );
    return raw;
  };
  const call = async (run) => {
    try {
      return await withTimeout((async () => {
        ready ??= start();
        return run(await ready);
      })(), callTimeoutMs);
    } catch (error) {
      throw new AppError(dbErrorKind(error));
    }
  };
  return {
    readOnly,
    query: (text, params) => call((db) => db.query(text, params)),
    exec: (text) => call((db) => db.exec(text)),
    async close() {
      if (!raw) return;
      try {
        await withTimeout(Promise.resolve(raw.close()), (CLOSE_TIMEOUT_S + 1) * 1000);
      } catch {
        // 닫기 실패는 결과에 영향이 없다
      }
    },
  };
}
