import { readFileSync } from 'node:fs';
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
  if (/CERT|SSL|TLS|VERIFY|INVALID_CA/.test(code)) return 'db_tls';
  return code ? 'db_connect' : 'db_unexpected';
}

// 이 종류면 연결 자체를 못 쓴다고 본다(나머지는 그 문장만의 문제)
export const isConnectionKind = (kind) => ['db_connect', 'db_timeout', 'db_tls', 'db_auth', 'db_url', 'db_port'].includes(kind);

// 주소는 조각으로 나눠 넘긴다. 주소 뒤의 ?sslmode=disable 같은 값이나 PG* 환경변수가 TLS를 끄지 못하게 하기 위해서다.
// 틀린 주소의 오류 문구에는 주소가 들어가므로 종류로 바꾼다.
// 6543은 트랜잭션 풀러라 연결에 건 설정(시간 제한, 읽기 전용)이 문장마다 다른 서버 연결로 흩어진다. 세션 풀러(5432)만 받는다.
export function parseDbUrl(value) {
  try {
    const url = new URL(value);
    if (!/^postgres(ql)?:$/.test(url.protocol) || !url.hostname || !url.username) throw new AppError('db_url');
    if (url.port === '6543') throw new AppError('db_port');
    return {
      host: url.hostname,
      port: Number(url.port || 5432),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: decodeURIComponent(url.pathname.slice(1)) || 'postgres',
    };
  } catch (error) {
    throw error instanceof AppError ? error : new AppError('db_url');
  }
}

// Supabase 데이터베이스 인증 기관(Supabase Root 2021 CA, 2031-04-26까지). 모든 프로젝트와 풀러가 같은 것을 쓴다.
// 출처와 지문은 docs/DB.md. 파일을 못 읽으면 확인 없이 잇지 않고 db_tls로 끝난다.
function readCa() {
  try {
    return readFileSync(new URL('./supabase-ca-2021.crt', import.meta.url), 'utf8');
  } catch {
    throw new AppError('db_tls');
  }
}

/**
 * postgres.js 연결 하나. 서버 인증서의 발급자와 호스트 이름을 확인한 뒤에만 비밀번호를 보낸다(확인하지 않는 길은 없다).
 * reserve로 실제 연결 하나에 묶는다. 그냥 쓰면 끊겼을 때 드라이버가 몰래 다시 이어, 연결에 건 설정이 사라진 채로 계속된다.
 * ca는 테스트에서 시험용 인증 기관을 넣는 자리다.
 */
export async function connectPostgres(url, { ca = readCa() } = {}) {
  const target = parseDbUrl(url);
  const { default: postgres } = await import('postgres');
  let closed = false;
  const sql = postgres({
    ...target,
    ssl: { ca, rejectUnauthorized: true },
    max: 1,
    connect_timeout: CONNECT_TIMEOUT_S,
    prepare: false,
    fetch_types: false,
    onnotice: () => {},
    onclose: () => {
      closed = true;
    },
  });
  let session;
  try {
    session = await sql.reserve();
  } catch (error) {
    await sql.end({ timeout: 0 }).catch(() => {});
    throw error;
  }
  return {
    query: (text, params = []) => session.unsafe(text, params, { simple: false }),
    exec: (text) => session.unsafe(text),
    isClosed: () => closed,
    close: async () => {
      session.release();
      await sql.end({ timeout: CLOSE_TIMEOUT_S });
    },
    // 인사 없이 소켓을 끊는다. 답이 없는 서버에 붙은 소켓은 프로세스가 끝나지 못하게 붙잡는다
    destroy: () => sql.end({ timeout: 0 }),
  };
}

function withTimeout(promise, ms, onTimeout = () => {}) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new AppError('db_timeout'));
    }, ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/**
 * 연결을 연다(실제 접속은 첫 문장에서). connect는 { query(text, params) → 행 배열, exec(text), isClosed?(), close(), destroy?() }를 주는 함수로,
 * 테스트에서는 PGlite를 끼운다. 모든 오류는 AppError(종류)로 나온다. close는 예외를 내지 않는다.
 * 쉬는 동안 끊긴 연결은 다음 문장에서 새로 잇고 설정도 다시 건다. 문장 도중에 끊기면 그 문장은 실패한다.
 * 시간 안에 답이 없는 연결은 어느 단계에서든(잇는 중, 설정, 문장, 닫기) 소켓까지 끊는다. 남겨 두면 일이 끝나도 프로세스가 끝나지 않는다.
 */
export function openDb({
  url, readOnly = false, connect = connectPostgres, callTimeoutMs = CALL_TIMEOUT_MS,
}) {
  // 지금 연결 { ready: 설정까지 마친 연결(Promise), raw: 이어진 드라이버 연결, dropped }
  let link = null;
  // 연결마다 첫 문장으로 건다. 시작 매개변수로 보내면 Supabase 풀러(Supavisor)가 알리지 않고 버려 읽기 전용도 시간 제한도 걸리지 않는다
  // (github.com/supabase/supavisor/issues/1272). extra_float_digits 1은 double precision을 잃지 않는 표기(Postgres 12+ 기본값을 못 박음).
  // 쓰기 연결에서는 읽기 전용 설정을 건드리지 않는다. Supabase가 디스크가 찼을 때 켜는 보호를 되돌리지 않기 위해서다.
  const settings = `select set_config('statement_timeout', '${STATEMENT_TIMEOUT_MS}', false), set_config('extra_float_digits', '1', false)${
    readOnly ? ", set_config('default_transaction_read_only', 'on', false)" : ''}`;
  const drop = (target) => {
    if (link === target) link = null;
    if (target.dropped) return;
    target.dropped = true;
    const { raw } = target;
    if (raw) (async () => (raw.destroy ?? raw.close)())().catch(() => {});
  };
  const start = () => {
    const target = { raw: null, dropped: false };
    target.ready = (async () => {
      const raw = await connect(url);
      target.raw = raw;
      // 잇는 사이에 이미 포기했다
      if (target.dropped) {
        target.dropped = false;
        drop(target);
        throw new AppError('db_timeout');
      }
      await raw.query(settings, []);
      return raw;
    })();
    target.ready.catch(() => drop(target));
    return target;
  };
  const connection = async () => {
    if (link) {
      const current = link;
      const raw = await current.ready;
      if (!raw.isClosed?.()) return raw;
      drop(current);
    }
    link ??= start();
    return link.ready;
  };
  const call = async (run) => {
    try {
      return await withTimeout((async () => {
        const raw = await connection();
        return run(raw);
      })(), callTimeoutMs, () => link && drop(link));
    } catch (error) {
      throw new AppError(dbErrorKind(error));
    }
  };
  return {
    readOnly,
    query: (text, params) => call((db) => db.query(text, params)),
    exec: (text) => call((db) => db.exec(text)),
    // 닫은 뒤 다시 쓰면 새로 잇는다(쉬는 동안 연결을 붙잡지 않으려고 단계마다 닫는다)
    async close() {
      const last = link;
      link = null;
      if (!last) return;
      try {
        await withTimeout(last.ready.then((raw) => raw.close()), (CLOSE_TIMEOUT_S + 1) * 1000, () => drop(last));
      } catch {
        // 잇지 못했거나 닫지 못해도 결과에는 영향이 없다
      }
    },
  };
}
