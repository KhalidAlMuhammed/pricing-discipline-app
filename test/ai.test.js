// The Reem wrapper: request shape, key handling and every failure path, with a fake fetch (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askReem, buildDealConfig } from '../src/ai.js';
import { DEAL_SCHEMA } from '../src/knowledge.js';

const KEY = 'rk_org_testkey_abcdefghijklmnopqrstuvwxyz';
const ok = (body, status = 200) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('buildDealConfig sends the schema and instructions to /v1/org/messages and returns the parsed config', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({ object: 'org.message', status: 'completed', reply: '{}', usage: { calls: 1, input_tokens: 10, output_tokens: 5, cost_usd: 0.0001 }, error: null, json: { rationale: 'r', assumptions: ['a'], deal: { name: 'X' } } }), { status: 200 });
  };
  const out = await buildDealConfig({ name: 'X', freeText: 'a deal' }, { fetchImpl, key: KEY });
  assert.equal(seen.url, 'https://api.reem.chat/v1/org/messages');
  assert.equal(seen.init.headers.authorization, `Bearer ${KEY}`);
  const body = JSON.parse(seen.init.body);
  assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: { name: 'deal_config', schema: DEAL_SCHEMA } });
  assert.equal(typeof body.instructions, 'string');
  assert.match(body.input, /Company name: X/);
  assert.equal(body.temperature, 0);
  assert.deepEqual(out, { rationale: 'r', assumptions: ['a'], deal: { name: 'X' }, usage: { calls: 1, input_tokens: 10, output_tokens: 5, cost_usd: 0.0001 } });
});

test('a missing or non-org key is refused before any request', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return new Response('{}'); };
  await assert.rejects(askReem({ input: 'x' }, { fetchImpl, key: null }), /No Reem API key/);
  await assert.rejects(askReem({ input: 'x' }, { fetchImpl, key: 'sk-ant-123' }), /organization key/);
  assert.equal(called, false, 'no request without a valid key');
});

test("Reem's refusals and failed runs surface Reem's own message", async () => {
  await assert.rejects(askReem({ input: 'x' }, { fetchImpl: ok({ error: { message: 'This key reached its monthly limit of 50.00 USD.' } }, 429), key: KEY }), /monthly limit/);
  await assert.rejects(askReem({ input: 'x' }, { fetchImpl: ok({ status: 'failed', error: { message: 'model failed' } }), key: KEY }), /model failed/);
  await assert.rejects(askReem({ input: 'x' }, { fetchImpl: async () => new Response('not json', { status: 502 }), key: KEY }), /Reem answered 502/);
  await assert.rejects(askReem({ input: 'x' }, { fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, key: KEY }), /Could not reach Reem/);
});

test('a schema mismatch or missing JSON is an error, never a half-built deal', async () => {
  await assert.rejects(buildDealConfig({}, { fetchImpl: ok({ status: 'completed', error: { code: 'schema_mismatch', message: 'does not match' }, json: { rationale: 1 } }), key: KEY }), /does not match/);
  await assert.rejects(buildDealConfig({}, { fetchImpl: ok({ status: 'completed', error: null, json: null }), key: KEY }), /did not return a deal config/);
});
