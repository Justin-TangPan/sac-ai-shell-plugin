import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCatalog } from './catalog-test-harness.mjs';
import { testAttestation } from './catalog-test-harness.mjs';
import { apply } from '../index.js';

test('native tool transcript exposes the simulated instance with its provenance', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-host-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const dataFile = path.join(dir, 'state.json');
  await writeFile(dataFile, JSON.stringify({ instances: [{ id: 'INS-0001', state: 'running', label: 'Hermes Agent', createdAt: '2026-11-28' }] }));
  const tools = new Map();
  const guards = [];
  const routes = new Map();
  const effectDisposers = [];
  let prompt;
  apply({
    commands: { register() {} },
    tools: { register(tool) { tools.set(tool.name, tool); }, guard(guard) { guards.push(guard); return () => {}; } },
    systemPrompt: { section(section) { prompt = section; } },
    connection: { fetch: { register(route) { routes.set(route.path, route); } } },
    inject() {},
    effect(install) { const dispose = install(); if (typeof dispose === 'function') effectDisposers.push(dispose); }
  }, { dataFile, catalogDir: dir });
  t.after(() => effectDisposers.forEach((dispose) => dispose()));
  assert(!tools.has('solution_design'));
  assert.equal(guards.length, 1, 'Host registers the preview-only write guard');
  assert.match(prompt.text({ agent: { id: 'unbound' } }), /普通问答/);
  const instanceTool = tools.get('solution_instances');
  const args = { action: 'list' };
  const value = await instanceTool.execute(args, { agent: { id: 'unbound' } });
  assert.equal(value.instances[0].simulated, true);
  const rendered = instanceTool.render ? instanceTool.render(args, value) : instanceTool.output.render(args, value);
  assert.match(JSON.stringify(rendered), /INS-0001.*simulated/);
  const route = routes.get('/api/aiwb');
  const query = await route.fetch({ method: 'GET', url: '/api/aiwb?action=instance&id=INS-0001', headers: new Headers() });
  const queryBody = await query.json();
  assert.equal(queryBody.instance.simulated, true);
  assert.equal(typeof queryBody.panelToken, 'string');
  const blockedEntry = await route.fetch({ method: 'GET', url: '/api/aiwb?action=entry&solution_id=sol-dsh&version=1.0.0&dsh=some-session', headers: new Headers() });
  assert.equal(blockedEntry.status, 405);
  const blockedUninstall = await route.fetch({ method: 'GET', url: '/api/aiwb?action=uninstall&id=INS-0001&agree=true&confirm=true', headers: new Headers() });
  assert.equal(blockedUninstall.status, 405);
  assert.equal((await tools.get('solution_instances').execute({ action: 'get', id: 'INS-0001' })).instance.state, 'running');
  const unauthorized = await route.fetch({
    method: 'POST', url: '/api/aiwb', headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify({ action: 'entry', solution_id: 'sol-dsh', demo: true, dsh: 'regression-session' })
  });
  assert.equal(unauthorized.status, 403);
  const badVersion = await route.fetch({
    method: 'POST', url: '/api/aiwb', headers: new Headers({ 'content-type': 'application/json', 'x-aiwb-token': queryBody.panelToken }),
    text: async () => JSON.stringify({ action: 'entry', solution_id: 'sol-dsh', version: '1.0.0', dsh: 'some-session' })
  });
  assert.equal((await badVersion.json()).error.code, 'BAD_SOLUTION_VERSION');
  const demo = await route.fetch({
    method: 'POST', url: '/api/aiwb', headers: new Headers({ 'content-type': 'application/json', 'x-aiwb-token': queryBody.panelToken }),
    text: async () => JSON.stringify({ action: 'entry', solution_id: 'sol-dsh', demo: true, dsh: 'regression-session' })
  });
  assert.equal((await demo.json()).ok, true);
  const overview = await tools.get('solution_workbench').execute({ action: 'overview' }, { agent: { id: 'regression-session' } });
  const assertJsonValue = (value) => {
    assert.notEqual(value, undefined, 'Tool output must omit undefined fields');
    if (Array.isArray(value)) value.forEach(assertJsonValue);
    else if (value && typeof value === 'object') Object.values(value).forEach(assertJsonValue);
  };
  assertJsonValue(overview);
  assert.equal(overview.view.solution.id, 'sol-dsh');
});

test('published entry resolves without creating a draft, pins versions and restores only matching bound history', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-host-entry-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const template = JSON.stringify({
    resource: { huaweicloud_vpc: { base: { name: 'lab', cidr: '10.0.0.0/16' } } }
  });
  let bytes = template;
  t.mock.method(globalThis, 'fetch', async () => new Response(bytes));
  const catalog = createCatalog({ dir });
  const draft = {
    id: 'fixed-vpc', version: '1.0.0', name: 'Fixed VPC', app: 'VPC', description: 'Published VPC',
    prompt: 'Describe the registered VPC.', epsVar: 'none', output: 'none', previewOnly: true,
    templateUrl: 'https://unit-test.obs.cn-north-4.myhuaweicloud.com/main.tf.json',
    checksum: createHash('sha256').update(template).digest('hex')
  };
  const saved = await catalog.save(draft);
  await catalog.submitReview(draft.id, 'publisher');
  await catalog.review(draft.id, 'approve', 'publisher');
  await catalog.recordTest(draft.id, { revision: saved.revision, attestation: testAttestation(saved.revision, draft.checksum) }, 'publisher');
  await catalog.publish(draft.id, 'publisher');

  const routes = new Map();
  const disposers = [];
  let credentialConsumers = 0;
  let nativeCloudCalls = 0;
  apply({
    commands: { register() {} },
    tools: { register() {}, guard() { return () => {}; }, execute() { nativeCloudCalls++; } },
    systemPrompt: { section() {} },
    connection: { fetch: { register(route) { routes.set(route.path, route); } } },
    inject(names) { if (names.includes('credentials')) credentialConsumers++; },
    effect(install) { const dispose = install(); if (typeof dispose === 'function') disposers.push(dispose); }
  }, { dataFile: path.join(dir, 'state.json'), catalogDir: dir, credentialsDisabled: true });
  t.after(() => disposers.forEach((dispose) => dispose()));
  const route = routes.get('/api/aiwb');
  const get = async (query) => (await route.fetch({
    method: 'GET', url: '/api/aiwb?' + new URLSearchParams(query), headers: new Headers()
  })).json();
  const preflight = await get({ action: 'resolveentry', solution_id: draft.id });
  assert.deepEqual(
    { ok: preflight.ok, solutionId: preflight.solutionId, version: preflight.version, previewOnly: preflight.previewOnly },
    { ok: true, solutionId: 'fixed-vpc', version: '1.0.0', previewOnly: true }
  );
  assert.equal(preflight.templateUrl, undefined);
  assert.equal(preflight.release, undefined);
  assert.equal(preflight.workspacePath, path.join(dir, 'workspaces', 'solutions'));
  assert.deepEqual((await get({ action: 'dshsessions' })).sessions, []);
  const invalid = await get({ action: 'resolveentry', solution_id: draft.id, version: '9.0.0' });
  assert.equal(invalid.error.code, 'BAD_SOLUTION_VERSION');

  const post = async (body) => (await route.fetch({
    method: 'POST', url: '/api/aiwb', headers: new Headers({ 'x-aiwb-token': preflight.panelToken }),
    text: async () => JSON.stringify({ action: 'entry', solution_id: draft.id, version: preflight.version, ...body })
  })).json();
  const missingHistory = await post({ dsh: 'unbound-chat', resume: true });
  assert.equal(missingHistory.error.code, 'DSH_SESSION_UNBOUND');

  const next = await catalog.save({ ...draft, version: '2.0.0', name: 'Next VPC' });
  await catalog.submitReview(draft.id, 'publisher');
  await catalog.review(draft.id, 'approve', 'publisher');
  await catalog.recordTest(draft.id, { revision: next.revision, attestation: testAttestation(next.revision, draft.checksum) }, 'publisher');
  await catalog.publish(draft.id, 'publisher');
  assert.equal((await get({ action: 'resolveentry', solution_id: draft.id })).version, '2.0.0');
  bytes = 'tampered';
  assert.equal((await get({ action: 'resolveentry', solution_id: draft.id })).error.code, 'ASSET_UNAVAILABLE');
  assert.equal((await post({ dsh: 'pinned-chat' })).error.code, 'ASSET_UNAVAILABLE');
  assert.deepEqual((await get({ action: 'dshsessions' })).sessions, []);
  bytes = template;

  const opened = await post({ dsh: 'pinned-chat' });
  assert.equal(opened.ok, true);
  assert.equal(opened.created, true);
  assert.equal(opened.view.solution.assetVersion, '1.0.0');
  const workflow = await post({ action: 'workflow', operation: 'quote', dsh: 'pinned-chat', sid: opened.sessionId });
  assert.equal(workflow.workflow.dshSessionId, 'pinned-chat');
  assert.match(workflow.workflow.prompt, /price_resources/);
  assert.equal((await post({ action: 'workflow', operation: 'deploy', dsh: 'pinned-chat', sid: opened.sessionId })).error.code, 'PREVIEW_ONLY');
  assert.equal((await post({ action: 'workflow', operation: 'quote', dsh: 'wrong-chat', sid: opened.sessionId })).error.code, 'WORKBENCH_UNBOUND');
  assert.equal((await get({ action: 'credstatus' })).configured, false);
  assert.equal((await post({ action: 'precheck', dsh: 'pinned-chat', sid: opened.sessionId })).error.code, 'PRECHECK_FAILED');
  assert.equal(credentialConsumers, 0);
  assert.equal(nativeCloudCalls, 0);
  assert.equal((await post({ dsh: 'pinned-chat' })).sessionId, opened.sessionId);
  assert.equal((await post({ dsh: 'pinned-chat', version: '2.0.0', resume: true })).error.code, 'SESSION_IN_USE');
  const separate = await post({ dsh: 'another-chat' });
  assert.notEqual(separate.sessionId, opened.sessionId);

  await catalog.offline(draft.id, 'publisher');
  assert.equal((await get({ action: 'resolveentry', solution_id: draft.id })).error.code, 'BAD_SOLUTION_VERSION');
  assert.equal((await post({ dsh: 'fresh-chat' })).error.code, 'BAD_SOLUTION_VERSION');
  assert.equal((await post({ dsh: 'pinned-chat', resume: true })).sessionId, opened.sessionId);
});
