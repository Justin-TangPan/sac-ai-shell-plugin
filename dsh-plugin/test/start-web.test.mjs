import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assertAiShellInstall, buildDeploymentPresetBlock, buildHostArgs, buildPreviewPresetOverrides, configurePluginDependency, startSupervisedChild,
  DEFAULT_WEB_PORT, DEFAULT_ADMIN_PORT, resolveAiShellInstall
} from '../start-web.js';

const hostCli = ['app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js'];

test('deployment preset copies the installed Standard composition and preserves conditional tools', () => {
  const source = '- id: preset-standard\n  name: preset\n  config:\n    id: standard\n    plugins:\n      - id: tool-pwsh\n        disabled: !!js process.platform !== "win32"\n- id: preset-ptc\n  config:\n    id: ptc\n';
  const block = buildDeploymentPresetBlock(source);
  assert.match(block, /id: preset-deployment/);
  assert.match(block, /id: deployment/);
  assert.match(block, /name: 部署模式/);
  assert.match(block, /!!js process\.platform/);
  assert.doesNotMatch(block, /preset-ptc/);
});

test('Linux launcher resolves the official install.sh layout under ~/.aishell-app', () => {
  const install = resolveAiShellInstall({ platform: 'linux', env: {}, homedir: '/home/dev' });
  assert.equal(install.installDir, '/home/dev/.aishell-app/linux-unpacked');
  assert.equal(install.executable, '/home/dev/.aishell-app/linux-unpacked/@deepseek-aidsh-desktop');
  assert.equal(install.cli, '/home/dev/.aishell-app/linux-unpacked/resources/' + hostCli.join('/'));
  assert.equal(install.preinstall, '/home/dev/.aishell-app/linux-unpacked/resources/aishell-payload/aishell-preinstall.mjs');
});

test('Linux launcher honours SAC_AI_SHELL_INSTALL', () => {
  const install = resolveAiShellInstall({ platform: 'linux', env: { SAC_AI_SHELL_INSTALL: '/opt/aishell' }, homedir: '/home/dev' });
  assert.equal(install.executable, '/opt/aishell/@deepseek-aidsh-desktop');
  assert.equal(install.cli, '/opt/aishell/resources/' + hostCli.join('/'));
});

test('Windows launcher keeps the desktop installer layout', () => {
  const install = resolveAiShellInstall({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' } });
  assert.equal(install.executable, 'C:\\Users\\dev\\AppData\\Local\\Programs\\AI Shell\\AI Shell.exe');
  assert.equal(install.cli, 'C:\\Users\\dev\\AppData\\Local\\Programs\\AI Shell\\resources\\' + hostCli.join('\\'));
});

test('launcher rejects unsupported platforms explicitly', () => {
  assert.throws(() => resolveAiShellInstall({ platform: 'darwin', env: {}, homedir: '/Users/dev' }), /仅支持 Windows 与 Linux/);
});

test('launcher reports every missing install file instead of an opaque spawn failure', () => {
  const install = resolveAiShellInstall({ platform: 'linux', env: {}, homedir: '/home/dev' });
  const checked = [];
  assert.throws(() => assertAiShellInstall(install, (file) => { checked.push(file); return false; }), (error) => {
    assert.match(error.message, /@deepseek-aidsh-desktop/);
    assert.match(error.message, /aishell-preinstall\.mjs/);
    assert.match(error.message, /SAC_AI_SHELL_INSTALL/);
    return true;
  });
  assert.equal(checked[1], '/home/dev/.aishell-app/linux-unpacked/resources/app.asar', 'checks the asar archive itself, not a path inside it');
  assert.doesNotThrow(() => assertAiShellInstall(install, () => true));
});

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


test('supervised child restarts after exit, survives spawn errors, and never restarts after stop', async () => {
  const { EventEmitter } = await import('node:events');
  const children = [];
  const startChild = () => {
    const child = new EventEmitter();
    child.killed = false;
    child.kill = () => { child.killed = true; };
    children.push(child);
    return child;
  };
  const stop = startSupervisedChild({ label: 'test', delayMs: 1 }, startChild);
  children[0].emit('error', new Error('spawn ENOENT'));
  children[0].emit('exit', null, null); // error followed by exit must restart only once
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(children.length, 2, 'restarts once after a spawn error');
  stop();
  assert.equal(children[1].killed, true, 'stop kills the running child');
  children[1].emit('exit', null, 'SIGTERM');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(children.length, 2, 'no restart after stop');
});

test('SIGTERM stops the AI Shell host and admin instead of orphaning or restarting them', { skip: process.platform === 'win32' }, async (t) => {
  const { chmod, mkdir } = await import('node:fs/promises');
  const { spawn } = await import('node:child_process');
  const root = await mkdtemp(path.join(os.tmpdir(), 'sac-start-web-signal-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  // Fake linux-unpacked layout: the "Electron binary" answers the two setup calls and then idles as the host.
  const install = path.join(root, 'linux-unpacked');
  await mkdir(path.join(install, 'resources', 'aishell-payload'), { recursive: true });
  await writeFile(path.join(install, 'resources', 'app.asar'), '');
  await writeFile(path.join(install, 'resources', 'aishell-payload', 'aishell-preinstall.mjs'), '');
  const pids = path.join(root, 'host.pids');
  const binary = path.join(install, '@deepseek-aidsh-desktop');
  await writeFile(binary, [
    '#!/bin/sh',
    'case " $* " in',
    '  *" --dump-default-config "*) exit 0 ;;',
    '  *aishell-preinstall.mjs*) mkdir -p "$3"; printf \'{"name":"p","dependencies":{},"dsh":{"profile":{"bundles":[]}}}\' > "$3/package.json"; exit 0 ;;',
    'esac',
    'echo $$ >> "$FAKE_HOST_PIDS"',
    'exec sleep 600',
    ''
  ].join('\n'));
  await chmod(binary, 0o755);

  const launcher = spawn(process.execPath, [
    new URL('../start-web.js', import.meta.url).pathname,
    '--port', '0', '--admin-port', '0', '--state-dir', path.join(root, 'state')
  ], { env: { ...process.env, SAC_AI_SHELL_INSTALL: install, FAKE_HOST_PIDS: pids }, stdio: 'ignore' });
  const exited = new Promise((resolve) => launcher.once('exit', (code, signal) => resolve({ code, signal })));
  t.after(() => launcher.kill('SIGKILL'));

  let hostPid;
  for (let i = 0; i < 100 && !hostPid; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    hostPid = Number((await readFile(pids, 'utf8').catch(() => '')).split('\n')[0]) || undefined;
  }
  assert.ok(hostPid, 'fake AI Shell host started');
  t.after(() => { try { process.kill(hostPid, 'SIGKILL'); } catch { /* already gone */ } });

  launcher.kill('SIGTERM');
  const result = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve('timeout'), 10_000))]);
  assert.notEqual(result, 'timeout', 'launcher exits once both supervised children are stopped');
  assert.throws(() => process.kill(hostPid, 0), { code: 'ESRCH' }, 'host process is not orphaned');
  assert.equal((await readFile(pids, 'utf8')).trim().split('\n').length, 1, 'host was not restarted during shutdown');
});
