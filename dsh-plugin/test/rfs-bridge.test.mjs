import assert from 'node:assert/strict';
import test from 'node:test';
import { createRfsBridge, createSignedRfsTransport } from '../rfs-bridge.js';

const credentials = { ak: 'AKEXAMPLE', sk: 'SKEXAMPLE' };

test('signed RFS transport injects SDK-HMAC-SHA256 authorization', async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    return new Response(JSON.stringify({ stack_id: 'stack-1' }), { status: 201 });
  };
  const transport = createSignedRfsTransport({ getCredentials: async () => credentials, fetchImpl });
  const result = await transport('https://aos.example/v1/project-1/stacks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Client-Request-Id': 'request-id-1' },
    body: { stack_name: 'demo-stack' }
  });
  assert.equal(result.status, 201);
  assert.equal(result.json.stack_id, 'stack-1');
  assert.equal(requests[0].init.method, 'POST');
  assert.match(requests[0].init.headers.Authorization, /^SDK-HMAC-SHA256 Access=AKEXAMPLE,/);
  assert.equal(requests[0].init.headers['Client-Request-Id'], 'request-id-1');
});

test('RFS bridge maps official client operations', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ stack_id: 'stack-1' }), { status: 201 });
  const bridge = createRfsBridge({
    endpoint: 'https://aos.example',
    projectId: 'project-1',
    getCredentials: async () => credentials,
    fetchImpl
  });
  const result = await bridge.createStack({
    stackName: 'demo-stack',
    clientRequestId: 'request-id-1'
  });
  assert.equal(result.ok, true);
  assert.equal(result.data.stack_id, 'stack-1');
});
