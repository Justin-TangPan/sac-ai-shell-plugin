import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildHostArgs, buildPreviewPresetOverrides, configurePluginDependency, DEFAULT_WEB_PORT, DEFAULT_ADMIN_PORT } from '../start-web.js';

const packageName = '@local/ai-deploy-workbench';

test('launcher keeps the workbench bundle exactly once and links the local dependency', async (t) => {
  const profileDir = await mkdtemp(path.join(os.tmpdir(), 'sac-start-web-profile-'));
  t.after(() => rm(profileDir, { recursive: true, force: true }));
  const manifestFile = path.join(profileDir, 'package.json');
  const defaults = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-agent-presets'];
  await writeFile(manifestFile, JSON.stringify({
    name: 'isolated-preview',
    dependencies: {},
    dsh: { profile: { bundles: [...defaults, packageName] } }
  }));

  await configurePluginDependency(profileDir);
  await configurePluginDependency(profileDir);

  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  assert.deepEqual(manifest.dsh.profile.bundles, [...defaults, packageName], 'workbench bundle is preserved exactly once, never stripped');
  assert.equal(manifest.dependencies[packageName].startsWith('link:'), true);
  assert.equal((await readFile(path.join(profileDir, 'node_modules', packageName, 'package.json'), 'utf8')).includes(packageName), true);
});

test('launcher adds the workbench bundle when it is missing from the profile', async (t) => {
  const profileDir = await mkdtemp(path.join(os.tmpdir(), 'sac-start-web-profile-'));
  t.after(() => rm(profileDir, { recursive: true, force: true }));
  const manifestFile = path.join(profileDir, 'package.json');
  const defaults = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-agent-presets'];
  await writeFile(manifestFile, JSON.stringify({
    name: 'isolated-preview',
    dependencies: {},
    dsh: { profile: { bundles: [...defaults] } }
  }));

  await configurePluginDependency(profileDir);

  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  assert.deepEqual(manifest.dsh.profile.bundles, [...defaults, packageName], 'workbench bundle is added exactly once when missing');
  assert.equal(manifest.dependencies[packageName].startsWith('link:'), true);
});

test('launcher injects the configured plugin once through the runtime --patch argument', () => {
  const args = buildHostArgs({
    cli: 'host-cli.js', profile: 'web', overlay: 'workbench.patch.yml', port: '60476', noOpen: true
  });
  assert.equal(args.filter((arg) => arg === '--patch').length, 1);
  assert.deepEqual(args.slice(-5), ['--host', '127.0.0.1', '--port', '60476', '--no-open']);
  assert.ok(args.includes('workbench.patch.yml'));
});

test('web client defaults to port 5000', () => {
  assert.equal(DEFAULT_WEB_PORT, '5000');
});

test('admin defaults to a browser-safe persistent port', () => {
  assert.equal(DEFAULT_ADMIN_PORT, '6001');
});

test('isolated preview keeps all built-in preset identities without re-registering shared prompt plugins', () => {
  const presets = buildPreviewPresetOverrides();
  assert.deepEqual(presets.map(({ config }) => config.id), ['standard', 'ptc', 'cordis']);
  assert.deepEqual(presets.map(({ id }) => id), ['preset-standard', 'preset-ptc', 'preset-cordis']);
  assert.deepEqual(presets[0].config.plugins, [], 'standard inherits shared tools and prompt from the base profile');
  assert.deepEqual(presets[1].config.plugins, [
    { id: 'tool-executor-ptc', name: '@deepseek-ai/dsh-tool-executor-ptc' }
  ]);
  assert.deepEqual(presets[2].config.plugins, [
    { id: 'tool-cordis', name: '@deepseek-ai/dsh-tool-cordis' }
  ]);
  assert.equal(JSON.stringify(presets).includes('@deepseek-ai/dsh-persona'), false);
  assert.equal(JSON.stringify(presets).includes('@deepseek-ai/dsh-tool-fs'), false);
});

