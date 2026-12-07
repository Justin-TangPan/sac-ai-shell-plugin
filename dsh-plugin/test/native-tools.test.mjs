import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeReadTool, nativeAuthProjects, nativeOpenApiResponse, nativeToolPayload } from '../native-tools.js';

test('native tool response parser reads structured content and JSON text', () => {
  assert.deepEqual(nativeToolPayload({ value: { structuredContent: { status: 200 } } }), { status: 200 });
  assert.deepEqual(nativeToolPayload({ value: { content: [{ type: 'text', text: '{"status":200}' }] } }), { status: 200 });
});

test('aishell__auth text is converted only from explicit project ID and region rows', () => {
  const result = nativeAuthProjects('Authenticated with Huawei Cloud as operator; using stored credentials.\nProject id region description\n8966ec7b5e3b4bba8609666955971c71 cn-north-4 cn-north-4');
  assert.equal(result.authenticated, true);
  assert.deepEqual(result.projects, [{ id: '8966ec7b5e3b4bba8609666955971c71', name: 'cn-north-4', enabled: true }]);
  assert.throws(() => nativeAuthProjects('Authenticated with Huawei Cloud; no project table'), /可解析/);
});

test('native OpenAPI body shape preserves status, headers, and response data', () => {
  assert.deepEqual(nativeOpenApiResponse({ status: 200, headers: { 'x-request-id': 'r1' }, body: { vpcs: [] } }), {
    status: 200, headers: { 'x-request-id': 'r1' }, body: { vpcs: [] }
  });
  assert.throws(() => nativeOpenApiResponse({ text: 'HTTP 200' }), /状态码/);
});

test('native read bridge uses DSH root executor without re-entering Agent view context', async () => {
  let input;
  const read = createNativeReadTool(async (value) => {
    input = value;
    return { results: [{ result: { value: { structuredContent: { status: 200, body: { ok: true } } } } }] };
  }, { makeId: () => 'test-call' });
  const result = await read('aishell__openapi_request', { method: 'GET', url: 'https://example.test/read' });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true });
  assert.equal(input.agent, undefined, 'nested native call must use the root executor contract');
  assert.equal(input.calls[0].name, 'aishell__openapi_request');
  await assert.rejects(createNativeReadTool(async () => ({}))('aishell__openapi_request', { method: 'POST' }), /只允许.*GET/);
});

test('aishell__auth preserves a trusted domain id as non-sensitive metadata', () => {
  const auth = nativeAuthProjects({
    authenticated: true,
    domain: { id: 'domain-test-0001', name: 'example' },
    projects: [{ id: 'p1', name: 'cn-north-4', enabled: true }]
  });
  assert.equal(auth.domainId, 'domain-test-0001');
  assert.deepEqual(auth.projects, [{ id: 'p1', name: 'cn-north-4', enabled: true }]);
  assert.equal(nativeAuthProjects({ authenticated: true, projects: [{ id: 'p1', name: 'cn-north-4', enabled: true }] }).domainId, undefined);
});

test('native read bridge forwards custom request headers unchanged', async () => {
  let input;
  const read = createNativeReadTool(async (value) => {
    input = value;
    return { results: [{ result: { value: { structuredContent: { status: 200, body: { ok: true } } } } }] };
  }, { makeId: () => 'test-call' });
  await read('aishell__openapi_request', {
    method: 'GET', url: 'https://example.test/read', headers: { 'X-Domain-Id': 'domain-test-0001' }
  });
  const args = JSON.parse(input.calls[0].arguments);
  assert.deepEqual(args.headers, { 'X-Domain-Id': 'domain-test-0001' });
});
