import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMolitClient, createPresaleClient, fetchMonth, fetchPresaleMonth } from '../src/sources/molit.js';

// 공공데이터포털 게이트웨이 오류 응답. resultCode가 없고 returnReasonCode가 있다.
const gateway = (code = '04') => `<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>SERVICE ERROR</errMsg><returnAuthMsg>HTTP_ERROR</returnAuthMsg><returnReasonCode>${code}</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>`;
const ok = (count = 0) => `<response><header><resultCode>000</resultCode></header><body><items></items><totalCount>${count}</totalCount></body></response>`;

function scripted(bodies) {
  const state = { calls: 0, sleeps: [] };
  const queue = [...bodies];
  state.fetch = async () => {
    state.calls += 1;
    return new Response(queue.length > 1 ? queue.shift() : queue[0]);
  };
  state.sleep = async (ms) => { state.sleeps.push(ms); };
  return state;
}
const month = (state, fn = fetchMonth) => fn({ key: 'k', lawdCode: '11680', dealYm: '202610', fetch: state.fetch, sleep: state.sleep });

test('a gateway error is classified by its reason code after two short retries', async () => {
  const state = scripted([gateway('04')]);
  await assert.rejects(month(state), { kind: 'molit_gateway_04' });
  assert.equal(state.calls, 3);
  assert.deepEqual(state.sleeps, [2000, 2000]);
});

test('presale uses its own kind and retries once', async () => {
  const state = scripted([gateway('04')]);
  await assert.rejects(month(state, fetchPresaleMonth), { kind: 'presale_gateway_04' });
  assert.equal(state.calls, 2);
  assert.equal(state.sleeps.length, 1);
});

test('a gateway error that clears on retry returns the rows of the retried call', async () => {
  const state = scripted([gateway('04'), ok()]);
  assert.deepEqual(await month(state), []);
  assert.equal(state.calls, 2);
  assert.equal(state.sleeps.length, 1);
});

test('a body without any reason code stays molit_parse and is not retried', async () => {
  for (const body of ['<OpenAPI_ServiceResponse/>', '<html>bad gateway</html>', '<a><returnReasonCode> </returnReasonCode></a>']) {
    const state = scripted([body]);
    await assert.rejects(month(state), { kind: 'molit_parse' }, body);
    assert.equal(state.calls, 1);
    assert.equal(state.sleeps.length, 0);
  }
  // 결과 코드가 있으면 기존 분류다.
  const state = scripted([`<r><resultCode>30</resultCode>${gateway('04')}</r>`]);
  await assert.rejects(month(state), { kind: 'molit_result_30' });
  assert.equal(state.calls, 1);
});

test('the reason code is sanitised before it becomes an error kind', async () => {
  const state = scripted([gateway('9 9<x>')]);
  await assert.rejects(month(state), (error) => /^molit_gateway_[A-Za-z0-9_]{1,10}$/.test(error.kind));
});

test('after a gateway failure the client does not retry later calls and keeps the call count low', async () => {
  const state = scripted([gateway('04')]);
  const client = createMolitClient({ fetch: state.fetch, key: 'k', sleep: state.sleep });
  await assert.rejects(client.getTrades('11680', ['202610']), { kind: 'molit_gateway_04' });
  assert.equal(state.calls, 3);
  await assert.rejects(client.getTrades('11680', ['202609']), { kind: 'molit_gateway_04' });
  assert.equal(state.calls, 4);
  assert.equal(state.sleeps.length, 2);
  // 같은 달은 캐시된 실패를 다시 쓰고 호출하지 않는다.
  await assert.rejects(client.getTrades('11680', ['202610']), { kind: 'molit_gateway_04' });
  assert.equal(state.calls, 4);
});

test('the presale client reports a gateway failure once as a soft error and stops calling', async () => {
  const state = scripted([gateway('04')]);
  const soft = [];
  const client = createPresaleClient({ fetch: state.fetch, key: 'k', sleep: state.sleep, budgetMs: 100000, onSoft: (kind) => soft.push(kind) });
  assert.deepEqual(await client.getTrades('11680', ['202610', '202609']), { rows: [], ok: false });
  assert.deepEqual(soft, ['presale_gateway_04']);
  assert.equal(state.calls, 2);
  await client.getTrades('11680', ['202608']);
  assert.equal(state.calls, 2);
});

test('a client built without sleep (map build) retries gateway errors with the real timer instead of a TypeError', async () => {
  const state = scripted([gateway('04'), ok()]);
  const client = createMolitClient({ fetch: state.fetch, key: 'k', gatewayRetryMs: 1 });
  assert.deepEqual(await client.getTrades('11680', ['202610']), []);
  assert.equal(state.calls, 2);

  const failing = scripted([gateway('04')]);
  const failedClient = createMolitClient({ fetch: failing.fetch, key: 'k', gatewayRetryMs: 1 });
  await assert.rejects(failedClient.getTrades('11680', ['202610']), { kind: 'molit_gateway_04' });
  assert.equal(failing.calls, 3);
  // fetchMonth를 직접 불러도 같다.
  await assert.rejects(fetchMonth({ key: 'k', lawdCode: '1', dealYm: '2', fetch: scripted([gateway('04')]).fetch, gatewayRetryMs: 1 }), { kind: 'molit_gateway_04' });
});
