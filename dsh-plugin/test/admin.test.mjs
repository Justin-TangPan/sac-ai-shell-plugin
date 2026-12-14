import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const admin = 'test-admin-password-0001';
const template = JSON.stringify({ resource: { huaweicloud_vpc: { base: { name: 'lab', cidr: '10.0.0.0/16' } } } });
const draft = {
  id: 'web-vpc', version: '1.2.3', name: 'Web VPC', app: 'VPC', description: 'Published VPC',
  prompt: 'Describe this versioned VPC.', epsVar: 'none', output: 'none', previewOnly: true,
  templateUrl: 'https://unit-test.obs.cn-north-4.myhuaweicloud.com/main.tf.json',
  checksum: createHash('sha256').update(template).digest('hex')
};
const query = 'solution_id=web-vpc&version=1.2.3';

function environment(dir, web, password = admin) {
  const env = { ...process.env, SAC_ADMIN_PORT: '0', SAC_CATALOG_DIR: dir, SAC_ADMIN_PASSWORD: password };
  if (password == null) delete env.SAC_ADMIN_PASSWORD;
  if (web) env.SAC_WORKBENCH_WEB_URL = web;
  else delete env.SAC_WORKBENCH_WEB_URL;
  return env;
}

async function startAdmin(t, web, password) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-admin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = 'globalThis.fetch = async () => new Response(' + JSON.stringify(template) + '); await import("./admin.js");';
  const child = spawn(process.execPath, ['--input-type=module', '-e', fixture], {
    cwd, env: environment(dir, web, password), stdio: ['ignore', 'pipe', 'pipe']
  });
  let errors = '';
  child.stderr.on('data', (chunk) => { errors += chunk; });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = once(child, 'close');
    child.kill();
    await closed;
  });
  const origin = await new Promise((resolve, reject) => {
    let output = '';
    let errors = '';
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error('运营后台提前退出（' + code + '）：' + errors)));
    child.stderr.on('data', (chunk) => { errors += chunk; });
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) resolve(match[0]);
    });
  });
  return async (action, token, body) => {
    try { return await fetch(origin + '/api/' + action, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token ? { Authorization: 'Basic ' + Buffer.from('admin:' + token).toString('base64') } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    }); } catch (error) { throw new Error(`${action} request failed (server exit ${child.exitCode}): ${errors}`, { cause: error }); }
  };
}

test('operator publishes a validated draft directly', { timeout: 8000 }, async (t) => {
  const request = await startAdmin(t, 'https://workbench.example.test');
  assert.equal((await request('catalog')).status, 401);
  assert.equal((await request('save', admin, draft)).status, 200);
  const drafts = await (await request('catalog', admin)).json();
  assert.equal(drafts.rows[0].entryLinks, null);
  assert.equal((await request('publish', 'wrong-token', { id: draft.id })).status, 401);
  const published = await request('publish', admin, { id: draft.id });
  assert.equal(published.status, 200);
  const listed = await (await request('catalog', admin)).json();
  assert.equal(listed.rows[0].entryLinks.web, 'https://workbench.example.test/deploy?' + query);
});

test('only an authenticated admin session can create a developer-mode handoff URL', { timeout: 8000 }, async (t) => {
  const request = await startAdmin(t, 'https://workbench.example.test');
  assert.equal((await request('developer-mode', 'wrong-token', {})).status, 401);
  const response = await request('developer-mode', admin, {});
  assert.equal(response.status, 200);
  const session = await response.json();
  assert.match(session.url, /^https:\/\/workbench\.example\.test\/#developer-mode=[a-f0-9]{64}$/);
  assert.equal(Number.isFinite(Date.parse(session.expiresAt)), true);
});

test('operator registers a managed solution from name, prompt, and template', { timeout: 8000 }, async (t) => {
  const request = await startAdmin(t, 'https://workbench.example.test');
  const response = await request('register', admin, {
    name: '轻量 VPC',
    prompt: '请介绍方案并引导配置。',
    template: { name: 'main.tf.json', contentBase64: Buffer.from(template).toString('base64') }
  });
  assert.equal(response.status, 200);
  const row = await response.json();
  assert.match(row.id, /^(?:solution|vpc)-[a-f0-9]{8}$/);
  assert.equal(row.activeVersion, '1.0.0');
  assert.equal(row.draftStatus, 'published');
  assert.match(row.draft.templateUrl, /^catalog:\/\/sha256\//);
  assert.equal(row.entryLinks.regionLinks[0].region, 'cn-north-4');
  const listed = await (await request('catalog', admin)).json();
  assert.equal(listed.rows.find((entry) => entry.id === row.id).activeVersion, '1.0.0');
});

test('lite operator reads, drafts, publishes, and offlines a solution without technical fields', { timeout: 12000 }, async (t) => {
  const request = await startAdmin(t, 'https://workbench.example.test');
  const region = {
    region: 'cn-north-4',
    template: { name: 'main.tf.json', contentBase64: Buffer.from(template).toString('base64') }
  };
  const inspectedResponse = await request('read-template', admin, region);
  assert.equal(inspectedResponse.status, 200);
  const inspected = await inspectedResponse.json();
  assert.equal(inspected.region, 'cn-north-4');
  assert.equal(inspected.resources[0].address, 'huaweicloud_vpc.base');
  assert.match(inspected.checksum, /^[a-f0-9]{64}$/);
  const urlInspected = await request('read-template', admin, {
    region: 'cn-north-4',
    templateUrl: 'https://unit-test.obs.cn-north-4.myhuaweicloud.com/main.tf.json'
  });
  assert.equal(urlInspected.status, 200);
  assert.equal((await urlInspected.json()).resources[0].address, 'huaweicloud_vpc.base');

  const body = {
    name: '运营极简 VPC',
    category: '企业应用',
    description: '只填写基本信息、模板和提示词即可发布。',
    prompt: '请介绍方案并引导用户完成配置和部署。',
    recommended: true,
    displayOrder: 3,
    regions: [region]
  };
  const savedResponse = await request('light/save', admin, body);
  assert.equal(savedResponse.status, 200);
  const saved = await savedResponse.json();
  assert.equal(saved.activeVersion, null);
  assert.equal(saved.draftStatus, 'draft');
  assert.match(saved.id, /^[a-z0-9-]+-[a-f0-9]{8}$/);
  assert.equal(saved.draft.regions[0].region, 'cn-north-4');

  const publishedResponse = await request('light/publish', admin, {
    ...body,
    id: saved.id,
    revision: saved.revision
  });
  assert.equal(publishedResponse.status, 200);
  const published = await publishedResponse.json();
  assert.equal(published.activeVersion, '1.0.0');
  assert.equal(published.draft.recommended, true);
  assert.equal(published.entryLinks.regionLinks[0].region, 'cn-north-4');

  const offlineResponse = await request('offline', admin, { id: saved.id });
  assert.equal(offlineResponse.status, 200);
  assert.equal((await offlineResponse.json()).activeVersion, null);
});

test('relative customer entry becomes available after direct publication', { timeout: 8000 }, async (t) => {
  const request = await startAdmin(t);
  assert.equal((await request('save', admin, draft)).status, 200);
  assert.equal((await request('publish', admin, { id: draft.id })).status, 200);
  const listed = await (await request('catalog', admin)).json();
  assert.equal(listed.rows[0].entryLinks.web, 'http://127.0.0.1:5000/deploy?' + query);
});

test('operator rejects a cleartext remote or credential-bearing Web URL', () => {
  for (const origin of ['http://workbench.example.test', 'https://workbench.example.test/?token=placeholder']) {
    const child = spawnSync(process.execPath, ['admin.js'], {
      cwd, env: environment(os.tmpdir(), origin), encoding: 'utf8', timeout: 5000
    });
    assert.equal(child.status, 1);
    assert.match(child.stderr, /SAC_WORKBENCH_WEB_URL/);
    assert.doesNotMatch(child.stderr, /placeholder/);
  }
});

test('admin startup defaults to 1234 without SAC_ADMIN_PASSWORD', { timeout: 8000 }, async (t) => {
  const request = await startAdmin(t, undefined, null);
  assert.equal((await request('catalog')).status, 401);
  assert.equal((await request('catalog', '1234')).status, 200);
  assert.equal((await request('catalog', 'wrong-token')).status, 401);
});

test('admin startup accepts explicit password 1234 and authorizes the catalog API', { timeout: 8000 }, async (t) => {
  const request = await startAdmin(t, undefined, '1234');
  assert.equal((await request('catalog')).status, 401);
  assert.equal((await request('catalog', '1234')).status, 200);
});

test('admin password authorizes all backend workflows without role or solution scopes', { timeout: 8000 }, async (t) => {
  const request = await startAdmin(t);
  assert.equal((await request('catalog')).status, 401);
  const saved = await request('save', admin, draft);
  assert.equal(saved.status, 200);
  assert.equal((await request('save', admin, { ...draft, id: 'other-solution' })).status, 200);
  const catalog = await (await request('catalog', admin)).json();
  assert.equal(catalog.role, undefined);
  assert.deepEqual(catalog.rows.map((row) => row.id).sort(), ['other-solution', 'web-vpc']);
  const revision = catalog.rows.find((row) => row.id === draft.id).revision;
  assert.equal((await request('validate', admin, draft)).status, 200);
  assert.equal((await request('submit-review', admin, { id: draft.id })).status, 200);
  assert.equal((await request('review', admin, { id: draft.id, decision: 'approve' })).status, 200);
  const snap = await request('preview-draft', admin, { id: draft.id });
  assert.equal(snap.status, 200);
  assert.equal((await snap.json()).revision, revision);
  assert.equal((await request('record-test', admin, { id: draft.id, revision, result: 'fail' })).status, 200);
  const published = await request('publish', admin, { id: draft.id, skipTest: true });
  assert.equal(published.status, 200);
  const adminCatalog = await (await request('catalog', admin)).json();
  assert.equal(adminCatalog.rows.find((row) => row.id === draft.id).activeVersion, '1.2.3');
  const audit = adminCatalog.rows.find((row) => row.id === draft.id).audit;
  assert.ok(audit.length > 0);
  assert.ok(audit.every((entry) => entry.operator === 'admin'));
  assert.equal((await request('offline', admin, { id: draft.id })).status, 200);
  assert.equal((await request('rollback', admin, { id: draft.id, version: '1.2.3' })).status, 200);
});

test('SR-07 admin save carries a revision and surfaces optimistic lock conflicts', { timeout: 8000 }, async (t) => {
  const request = await startAdmin(t, null);
  assert.equal((await request('save', admin, { ...draft, revision: 0 })).status, 200);
  const catalog = await (await request('catalog', admin)).json();
  assert.equal(catalog.rows[0].revision, 1);
  const stale = await request('save', admin, { ...draft, revision: 0 });
  assert.equal(stale.status, 400);
  assert.match((await stale.json()).error, /并发冲突/);
});

test('admin publication does not require a test record', { timeout: 8000 }, async (t) => {
  const request = await startAdmin(t, null);
  assert.equal((await request('save', admin, draft)).status, 200);
  let rows = await (await request('catalog', admin)).json();
  const revision = rows.rows[0].revision;
  const snap = await request('preview-draft', admin, { id: draft.id });
  assert.equal(snap.status, 200);
  assert.equal((await snap.json()).revision, revision);
  const published = await request('publish', admin, { id: draft.id });
  assert.equal(published.status, 200);
  const listedRows = await (await request('catalog', admin)).json();
  assert.equal(listedRows.rows.find((row) => row.id === draft.id).activeVersion, '1.2.3');
});
