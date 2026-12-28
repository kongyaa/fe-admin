// 실제 드라이버(postgres.js)와 저장 계층 사이의 확인. PGlite 앞에 TLS 로컬 소켓을 두고 진짜 연결로 돌린다(127.0.0.1만).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { connectPostgres, openDb } from '../src/store/db.js';
import { readSchema } from '../src/store/migrate.js';
import { createTradeStore } from '../src/store/trade-store.js';
import { createMolitClient } from '../src/sources/molit.js';
import { emptyDb, itemXml, molitFetch } from './db-helpers.js';
import { seoulFixture } from './map-fixtures.js';
import { createCa } from './tls-fixtures.js';

const noSleep = async () => {};
const ca = createCa();
const goodServer = ca.serverFor({ ip: '127.0.0.1' });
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

// SSLRequest에 'S'로 답하고 TLS로 바꾼다
const listenTls = (identity, onSecure) => listen((raw) => {
  raw.once('data', () => {
    raw.write('S');
    const socket = new tls.TLSSocket(raw, { isServer: true, ...identity });
    socket.on('error', () => {});
    onSecure(socket, raw);
  });
});

// 메시지 하나씩 잘라 PGlite에 넘긴다. 첫 메시지(시작)에는 종류 바이트가 없다. seen에는 받은 메시지를 글로 남긴다.
// muteOn: 이 글이 든 메시지부터 아무 답도 하지 않는다(연결은 열어 둔다).
async function serve(pg, muteOn = null) {
  await pg.waitReady;
  const state = { connections: 0, seen: [], muted: false };
  const mine = new Set();
  state.port = await listenTls(goodServer, (socket, raw) => {
    state.connections += 1;
    mine.add(raw);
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
        if (muteOn && Buffer.from(message).toString('latin1').includes(muteOn)) state.muted = true;
        if (state.muted) return;
        state.seen.push(Buffer.from(message).toString('latin1'));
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
  state.cut = () => mine.forEach((socket) => socket.destroy());
  return state;
}

const trusting = (cert) => (url) => connectPostgres(url, { ca: cert });
const urlFor = (port, tail = '') => `postgresql://postgres.ref:hidden-pw@127.0.0.1:${port}/postgres${tail}`;

// 한 문장을 보내 본 결과의 종류. 오류에 주소·비밀번호가 없는지도 본다.
async function kindOf(port, options = {}, tail = '') {
  const db = openDb({ url: urlFor(port, tail), connect: trusting(ca.cert), ...options });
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
}

test('postgres.js runs the schema and round-trips a month exactly like the API client', async () => {
  const { port } = await serve(emptyDb());
  const open = () => openDb({ url: urlFor(port), connect: trusting(ca.cert) });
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

test('the password goes only to a server whose certificate and name check out', async () => {
  // 비밀번호를 평문으로 요구하는 가짜 풀러. 받은 바이트를 모두 모은다.
  const fake = async (identity) => {
    const got = [];
    const port = await listenTls(identity, (socket) => {
      socket.on('data', (chunk) => {
        got.push(chunk);
        if (got.length === 1) socket.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 3])); // AuthenticationCleartextPassword
        else socket.destroy();
      });
    });
    return { port, text: () => Buffer.concat(got).toString('latin1') };
  };
  const other = createCa(); // 이름은 같고 키가 다른 인증 기관
  for (const [label, identity] of [
    ['다른 발급자', other.serverFor({ ip: '127.0.0.1' })],
    ['다른 호스트', ca.serverFor({ host: 'db.example' })],
    ['기간 지남', ca.serverFor({ ip: '127.0.0.1', validTo: new Date(Date.now() - 86400000) })],
  ]) {
    const server = await fake(identity);
    assert.equal(await kindOf(server.port), 'db_tls', label);
    assert.equal(server.text(), '', label);
  }
  // 기본값은 저장소의 Supabase 인증 기관이라 시험용 서버는 거절한다. 환경변수나 주소로 끌 수 없다.
  const server = await fake(goodServer);
  const saved = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  try {
    assert.equal(await kindOf(server.port, { connect: connectPostgres }, '?sslmode=no-verify'), 'db_tls');
  } finally {
    if (saved === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = saved;
  }
  assert.equal(server.text(), '');
  // 확인된 서버에는 보낸다(가짜 서버가 실제로 비밀번호를 받을 수 있는지에 대한 대조)
  await kindOf(server.port);
  assert.match(server.text(), /hidden-pw/);

  // TLS를 거절하는 서버에는 평문으로 이어 가지 않는다
  const bytes = [];
  const noTls = await listen((socket) => {
    socket.on('data', (chunk) => {
      bytes.push(chunk);
      socket.write('N');
    });
  });
  assert.equal(await kindOf(noTls, {}, '?sslmode=disable'), 'db_tls');
  assert.ok(bytes.length > 0 && bytes.every((chunk) => chunk.length === 8)); // SSLRequest만 보냈다
});

test('the bundled CA is the published Supabase root', () => {
  const cert = new X509Certificate(readFileSync(new URL('../src/store/supabase-ca-2021.crt', import.meta.url)));
  assert.match(cert.subject, /O=Supabase Inc\nCN=Supabase Root 2021 CA/);
  assert.equal(cert.ca && cert.verify(cert.publicKey), true);
  assert.equal(new Date(cert.validTo).toISOString().slice(0, 10), '2031-04-26');
  assert.equal(cert.fingerprint256, '80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA');
  assert.ok(readFileSync(new URL('../docs/DB.md', import.meta.url), 'utf8').includes(cert.fingerprint256));
});

test('a refused, silent or cut server becomes a kind and never hangs', async () => {
  const closed = net.createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const { port: deadPort } = closed.address();
  await new Promise((resolve) => closed.close(resolve));
  assert.equal(await kindOf(deadPort), 'db_connect');

  // 접속은 받지만 답이 없는 서버: 호출 제한으로 끝난다
  assert.equal(await kindOf(await listen(() => {}), { callTimeoutMs: 300 }), 'db_timeout');

  // 문장 도중에 끊긴 연결은 다시 잇지 않고 실패한다
  const server = await serve(emptyDb());
  const db = openDb({ url: urlFor(server.port), connect: trusting(ca.cert), callTimeoutMs: 3000 });
  await db.query('select 1 as one', []);
  server.muted = true;
  setTimeout(server.cut, 100);
  await assert.rejects(db.query('select 2 as two', []), { kind: 'db_connect' });
  assert.equal(server.connections, 1);
  await db.close();
});

test('a DB that stops answering never keeps the migration or the map build from exiting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chungyak-stall-'));
  const caFile = join(dir, 'ca.pem');
  writeFileSync(caFile, ca.cert);
  writeFileSync(join(dir, 'seoul.xlsx'), seoulFixture());
  const LIMIT_MS = 20000; // 호출 제한 1초로 도는 자식은 몇 초면 끝난다. 소켓이 남으면 영영 끝나지 않는다
  const runChild = async (entry, muteOn) => {
    const pg = emptyDb();
    await pg.waitReady;
    if (entry === 'map') await pg.exec(readSchema());
    const { port } = await serve(pg, muteOn);
    const child = spawn(process.execPath, [fileURLToPath(new URL('./stalled-child.js', import.meta.url)), entry, urlFor(port), caFile, dir], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { out += chunk; });
    const timer = setTimeout(() => child.kill(), LIMIT_MS);
    const code = await new Promise((resolve) => { child.on('close', resolve); });
    clearTimeout(timer);
    return { code, out };
  };
  try {
    for (const muteOn of ['set_config', 'create schema']) {
      const { code, out } = await runChild('migrate', muteOn);
      assert.deepEqual([code, out.trim()], [1, 'migrate=failed kind=db_timeout'], muteOn);
    }
    for (const muteOn of ['set_config', 'fetch_ledger', 'save_month']) {
      const { code, out } = await runChild('map', muteOn);
      assert.equal(code, 0, `${muteOn}: ${out}`);
      assert.match(out, /^db=down kind=db_timeout .* written=0/m, muteOn);
      assert.match(out, /^map network_causes /m); // 마지막 로그까지 남고
      assert.ok(JSON.parse(readFileSync(join(dir, 'projects.json'), 'utf8')).projects.length > 0); // 파일도 온전하다
      rmSync(join(dir, 'projects.json'));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a connection cut while idle is replaced with the same session settings before the next statement', async () => {
  const server = await serve(emptyDb());
  const db = openDb({ url: urlFor(server.port), readOnly: true, connect: trusting(ca.cert) });
  const settings = () => db.query(`select current_setting('statement_timeout') as timeout,
    current_setting('default_transaction_read_only') as read_only`, []);
  const expected = { timeout: '8s', read_only: 'on' };
  assert.deepEqual({ ...(await settings())[0] }, expected);
  server.cut();
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  server.seen.length = 0;
  assert.deepEqual({ ...(await settings())[0] }, expected);
  assert.equal(server.connections, 2);
  // PGlite는 세션이 하나라 값이 남아 있을 수 있다. 새 연결에서 설정을 먼저 보냈는지는 받은 순서로 본다.
  const order = ['set_config', 'current_setting'].map((word) => server.seen.findIndex((message) => message.includes(word)));
  assert.ok(order[0] > 0 && order[0] < order[1]);
  // 풀러가 버리는 시작 매개변수에 기대지 않는다
  assert.doesNotMatch(server.seen[0], /statement_timeout|read_only/);
  await db.close();
});
