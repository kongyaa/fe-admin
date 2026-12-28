// DB 테스트 도구: PGlite를 openDb에 끼우는 어댑터와 가짜 국토부 응답. 네트워크는 쓰지 않는다.
import { after } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/store/migrate.js';
import { openDb } from '../src/store/db.js';
import { createTradeStore } from '../src/store/trade-store.js';

export const WRITE_ENV = { CHUNGYAK_DB_URL: 'postgresql://writer:s3cret-pw@db.invalid:5432/postgres' };
export const READ_ENV = { CHUNGYAK_DB_URL_RO: 'postgresql://reader:s3cret-ro@db.invalid:5432/postgres' };

// calls에 실행한 문장을 남긴다. fail(text)이 오류를 돌려주면 그 문장에서 던진다.
export const connectTo = (pg, { calls = [], fail = () => null } = {}) => async () => {
  const guard = (text) => {
    calls.push(text);
    const error = fail(text);
    if (error) throw error;
  };
  return {
    query: async (text, params) => {
      guard(text);
      return (await pg.query(text, params)).rows;
    },
    exec: async (text) => {
      guard(text);
      return pg.exec(text);
    },
    // PGlite는 세션이 하나라 연결을 닫을 때 저장 계층이 건 설정을 되돌린다
    close: async () => {
      await pg.exec('reset statement_timeout; reset default_transaction_read_only');
    },
  };
};

// 빈 PGlite. 문장 시간 제한 타이머가 남아 프로세스를 붙잡으므로 끝에 닫는다.
const opened = [];
after(() => Promise.all(opened.map((pg) => pg.close())));
export function emptyDb() {
  const pg = new PGlite();
  opened.push(pg);
  return pg;
}

export async function freshDb() {
  const pg = emptyDb();
  const code = await migrate({ env: WRITE_ENV, connect: connectTo(pg), log: () => {} });
  if (code !== 0) throw new Error('migrate failed');
  return pg;
}

export const storeOn = (pg, { readOnly = false, calls, fail, ...options } = {}) => createTradeStore({
  db: openDb({ url: 'unused', readOnly, connect: connectTo(pg, { calls, fail }) }), ...options,
});

export const itemXml = (fields) => `<item>${Object.entries({
  aptNm: '가나 1단지', umdNm: '망월동', buildYear: '2020', dealAmount: '82,500', excluUseAr: '84.9871', floor: '12',
  dealingGbn: '중개거래', dealYear: '2026', dealMonth: '9', dealDay: '3', jibun: '12-3', aptSeq: '41450-1', landLeaseholdGbn: 'N', ...fields,
}).map(([name, value]) => (value === null ? '' : `<${name}>${value}</${name}>`)).join('')}</item>`;

export const bodyXml = (items) => '<response><header><resultCode>000</resultCode></header>'
  + `<body><items>${items.join('')}</items><totalCount>${items.length}</totalCount></body></response>`;

// respond({ kind, code, ym }) → item 배열 | Response | 던질 Error. calls에는 'sale:41450-202609' 꼴로 남긴다.
export function molitFetch(respond, calls = []) {
  return async (address) => {
    const url = new URL(address);
    if (url.hostname !== 'apis.data.go.kr') throw new Error('unexpected host');
    const kind = url.pathname.includes('SilvTrade') ? 'presale' : 'sale';
    const code = url.searchParams.get('LAWD_CD');
    const ym = url.searchParams.get('DEAL_YMD');
    calls.push(`${kind}:${code}-${ym}`);
    const result = respond({ kind, code, ym });
    if (result instanceof Error) throw result;
    return result instanceof Response ? result : new Response(bodyXml(result));
  };
}
