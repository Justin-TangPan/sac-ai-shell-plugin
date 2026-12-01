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
const editor = 'test-editor-role-token-0001';
const publisher = 'test-publisher-role-token-0001';
const template = JSON.stringify({ resource: { huaweicloud_vpc: { base: { name: 'lab', cidr: '10.0.0.0/16' } } } });
const draft = {
  id: 'web-vpc', version: '1.2.3', name: 'Web VPC', app: 'VPC', description: 'Published VPC',
  prompt: 'Describe this versioned VPC.', epsVar: 'none', output: 'none', previewOnly: true,
  templateUrl: 'https://unit-test.obs.cn-north-4.myhuaweicloud.com/main.tf.json',
  checksum: createHash('sha256').update(template).digest('hex')
};
const query = 'solution_id=web-vpc&version=1.2.3';

function environment(dir, web) {
  const env = { ...process.env, SAC_ADMIN_PORT: '0', SAC_CATALOG_DIR: dir, SAC_EDITOR_TOKEN: editor, SAC_PUBLISHER_TOKEN: publisher };
  if (web) env.SAC_WORKBENCH_WEB_URL = web;
  else delete env.SAC_WORKBENCH_WEB_URL;
  return env;
}

async function startAdmin(t, web) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-admin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = 'globalThis.fetch = async () => new Response(' + JSON.stringify(template) + '); await import("./admin.js");';
  const child = spawn(process.execPath, ['--input-type=module', '-e', fixture], {
    cwd, env: environment(dir, web), stdio: ['ignore', 'pipe', 'pipe']
  });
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
  return (action, token, body) => fetch(origin + '/api/' + action, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

test('published operator rows return configured Web and desktop links and honor role and offline checks', { timeout: 8000 }, async (t) => {
  const request = await startAdmin(t, 'https://workbench.example.test');
  assert.equal((await request('catalog')).status, 401);
  assert.equal((await request('save', editor, draft)).status, 200);
  const drafts = await (await request('catalog', editor)).json();
  assert.equal(drafts.rows[0].entryLinks, null);
  assert.equal((await request('publish', editor, { id: draft.id })).status, 403);
  const response = await request('publish', publisher, { id: draft.id });
  const published = await response.json();
  assert.equal(response.status, 200, published.error);
  const expectedLinks = {
    web: 'https://workbench.example.test/deploy?' + query,
    desktop: 'aishell://workbench?' + query,
    canPreviewWeb: true
  };
  assert.deepEqual(published.entryLinks, expectedLinks);
  const listed = await (await request('catalog', editor)).json();
  assert.deepEqual(listed.rows[0].entryLinks, expectedLinks);
  const offline = await (await request('offline', publisher, { id: draft.id })).json();
  assert.equal(offline.entryLinks, null);
  assert.equal((await (await request('catalog', editor)).json()).rows[0].entryLinks, null);
});

test('entry links fall back to the relative Web route when no operator origin is configured', { timeout: 8000 }, async (t) => {
  const request = await startAdmin(t);
  assert.equal((await request('save', editor, draft)).status, 200);
  const response = await request('publish', publisher, { id: draft.id });
  const published = await response.json();
  assert.equal(response.status, 200, published.error);
  assert.deepEqual(published.entryLinks, {
    web: '/deploy?' + query,
    desktop: 'aishell://workbench?' + query,
    canPreviewWeb: false
  });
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
