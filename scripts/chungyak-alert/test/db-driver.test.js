// 실제 드라이버(postgres.js)와 저장 계층 사이의 확인. PGlite 앞에 로컬 소켓을 두고 진짜 연결로 돌린다(127.0.0.1만, TLS 없음).
import assert from 'node:assert/strict';
import net from 'node:net';
import { after, test } from 'node:test';
import { connectPostgres, openDb } from '../src/store/db.js';
import { readSchema } from '../src/store/migrate.js';
import { createTradeStore } from '../src/store/trade-store.js';
import { createMolitClient } from '../src/sources/molit.js';
import { emptyDb, itemXml, molitFetch } from './db-helpers.js';

const noSleep = async () => {};
const sockets = new Set();
const servers = [];
after(() => {
  sockets.forEach((socket) => socket.destroy());
  servers.forEach((server) => server.close());
});

async function listen(onSocket) {
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    onSocket(socket);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return server.address().port;
}

// 메시지 하나씩 잘라 PGlite에 넘긴다. 첫 메시지(시작)에는 종류 바이트가 없다.
async function serve(pg) {
  await pg.waitReady;
  const mine = new Set();
  let muted = false;
  const port = await listen((socket) => {
    mine.add(socket);
    let buffer = Buffer.alloc(0);
    let started = false;
    let queue = Promise.resolve();
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const head = started ? 1 : 0;
        if (buffer.length < head + 4) return;
        const size = head + buffer.readUInt32BE(head);
        if (buffer.length < size) return;
        const message = Uint8Array.from(buffer.subarray(0, size));
        buffer = buffer.subarray(size);
        started = true;
        if (muted) return;
        if (head && message[0] === 0x58) { // Terminate
          socket.end();
          return;
        }
        queue = queue.then(async () => {
          const reply = await pg.execProtocolRaw(message);
          if (reply.length && !socket.destroyed) socket.write(reply);
        });
      }
    });
  });
  // mute: 받기만 하고 답하지 않는다. cut: 연결을 끊는다.
  return {
    port,
    mute: () => {
      muted = true;
    },
    cut: () => mine.forEach((socket) => socket.destroy()),
  };
}

const plain = (url) => connectPostgres(url, { ssl: false });

test('postgres.js runs the schema and round-trips a month exactly like the API client', async () => {
  const { port } = await serve(emptyDb());
  const open = () => openDb({ url: `postgresql://postgres:pw@127.0.0.1:${port}/postgres`, connect: plain });
  const migration = open();
  await migration.exec(readSchema());
  await migration.exec(readSchema());
  await migration.close();

  const items = [itemXml(), itemXml({ floor: null, buildYear: null, dealDay: null, aptNm: "따옴표 ' \" \\ 단지", excluUseAr: '59.99999' })];
  const calls = [];
  const client = () => createMolitClient({ fetch: molitFetch(() => items, calls), key: 'k', sleep: noSleep });
  const direct = await client().getTrades('41450', ['202609', '202608']);
  const run = async () => {
    const store = createTradeStore({ db: open() });
    const rows = await store.wrapSale(client()).getTrades('41450', ['202609', '202608']);
    await store.finish();
    return { rows, line: store.line() };
  };
  const first = await run();
  assert.equal(first.line, 'db=ok hit=0 refreshed=2 stale=0 written=2');
  const before = calls.length;
  const second = await run();
  assert.equal(second.line, 'db=ok hit=2 refreshed=0 stale=0 written=0');
  assert.equal(calls.length, before);
  assert.deepEqual(first.rows, direct);
  assert.deepEqual(second.rows, direct);
  assert.equal(JSON.stringify(second.rows), JSON.stringify(direct));
});

test('a refused, silent, cut or non-TLS server becomes a kind and never hangs', async () => {
  const kindOf = async (url, options = {}) => {
    const db = openDb({ url, ...options });
    try {
      await db.query('select 1 as one', []);
      return 'ok';
    } catch (error) {
      assert.equal(error.name, 'AppError');
      assert.doesNotMatch(`${error.message} ${error.stack}`, /127\.0\.0\.1:|hidden-pw/);
      return error.kind;
    } finally {
      await db.close();
    }
  };
  const closed = net.createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const { port: deadPort } = closed.address();
  await new Promise((resolve) => closed.close(resolve));
  assert.equal(await kindOf(`postgresql://u:hidden-pw@127.0.0.1:${deadPort}/postgres`), 'db_connect');

  // 접속은 받지만 답이 없는 서버: 호출 제한으로 끝난다
  const silent = await listen(() => {});
  assert.equal(await kindOf(`postgresql://u:hidden-pw@127.0.0.1:${silent}/postgres`, { callTimeoutMs: 300 }), 'db_timeout');

  // TLS를 거절하는 서버에는 평문으로 이어 가지 않는다. 주소의 sslmode=disable도 듣지 않는다.
  const bytes = [];
  const noTls = await listen((socket) => {
    socket.on('data', (chunk) => {
      bytes.push(chunk);
      socket.write('N');
    });
  });
  assert.equal(await kindOf(`postgresql://u:hidden-pw@127.0.0.1:${noTls}/postgres?sslmode=disable`), 'db_tls');
  assert.ok(bytes.length > 0 && bytes.every((chunk) => chunk.length === 8)); // SSLRequest만 보냈다

  // 도중에 끊긴 연결
  const { port, mute, cut } = await serve(emptyDb());
  const db = openDb({ url: `postgresql://postgres:pw@127.0.0.1:${port}/postgres`, connect: plain, callTimeoutMs: 3000 });
  await db.query('select 1 as one', []);
  mute();
  setTimeout(cut, 100);
  await assert.rejects(db.query('select 2 as two', []), { kind: 'db_connect' });
  await db.close();
});
