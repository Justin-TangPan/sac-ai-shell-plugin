import { spawn } from 'node:child_process';
import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const pluginDir = fileURLToPath(new URL('.', import.meta.url));
const defaultStateDir = path.resolve(pluginDir, '../.sac-web');
const packageName = '@local/ai-deploy-workbench';
export const DEFAULT_WEB_PORT = '5000';
export const DEFAULT_ADMIN_PORT = '6001';

function run(executable, args, env, stdio = 'inherit') {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { env, stdio, windowsHide: true });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`AI Shell exited with ${signal ?? code}.`));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runSupervised({ label, delayMs = 3000 }, start) {
  while (true) {
    try {
      await start();
    } catch (error) {
      console.error(`[${label}] ${error.message}`);
    }
    await sleep(delayMs);
  }
}

function startSupervisedChild({ label, delayMs = 3000 }, startChild) {
  let child;
  let stopped = false;
  const start = () => {
    child = startChild();
    child.once('exit', onExit);
  };
  const onExit = async () => {
    if (stopped) return;
    console.error(`[${label}] 进程退出，${Math.ceil(delayMs / 1000)} 秒后自动重启。`);
    await sleep(delayMs);
    if (!stopped) start();
  };
  start();
  return () => {
    stopped = true;
    child?.kill();
  };
}

export async function configurePluginDependency(profileDir) {
  const manifestFile = path.join(profileDir, 'package.json');
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  const link = path.join(profileDir, 'node_modules', packageName);
  await mkdir(path.dirname(link), { recursive: true });
  try { await symlink(pluginDir, link, 'junction'); }
  catch (error) {
    if (error.code !== 'EEXIST' || await realpath(link) !== await realpath(pluginDir)) throw error;
  }
  const dependency = 'link:' + pluginDir.replaceAll('\\', '/').replace(/\/$/, '');
  const bundles = manifest.dsh.profile.bundles;
  if (manifest.dependencies[packageName] === dependency && bundles.includes(packageName)) return;
  manifest.dependencies[packageName] = dependency;
  if (!bundles.includes(packageName)) bundles.push(packageName);
  await writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
}

export function buildHostArgs({ cli, profile, overlay, port, noOpen }) {
  const args = ['--expose-internals', cli, '--profile', profile, '--patch', overlay, '--host', '127.0.0.1', '--port', port];
  if (noOpen) args.push('--no-open');
  return args;
}

/**
 * Return preview-only Agent preset overrides.
 *
 * The AI Shell base bundle already mounts the shared prompt, instructions,
 * and tool plugins at profile scope. The web preinstall patch repeats those
 * plugins inside each preset. Their prompt registrations are tied to the
 * profile-scoped SystemPrompt service, so mounting them again through a
 * preset collides with sections such as deployment:persona-prefix and
 * context:file-reference. Keep the public preset identities and add only
 * preset-specific capabilities; shared plugins remain available from base.
 */
export function buildPreviewPresetOverrides() {
  return [
    {
      id: 'preset-standard',
      name: '@deepseek-ai/dsh-agent-preset',
      config: { id: 'standard', order: 1, plugins: [] }
    },
    {
      id: 'preset-ptc',
      name: '@deepseek-ai/dsh-agent-preset',
      config: {
        id: 'ptc', order: 2,
        plugins: [{ id: 'tool-executor-ptc', name: '@deepseek-ai/dsh-tool-executor-ptc' }]
      }
    },
    {
      id: 'preset-cordis',
      name: '@deepseek-ai/dsh-agent-preset',
      config: {
        id: 'cordis', order: 4,
        plugins: [{ id: 'tool-cordis', name: '@deepseek-ai/dsh-tool-cordis' }]
      }
    }
  ];
}

async function main() {
  if (process.platform !== 'win32') throw new Error('本地启动器需要 Windows AI Shell 桌面安装。');
  const { values } = parseArgs({ options: {
    port: { type: 'string', default: DEFAULT_WEB_PORT },
    'admin-port': { type: 'string', default: DEFAULT_ADMIN_PORT },
    profile: { type: 'string', default: 'web' },
    'state-dir': { type: 'string' },
    'catalog-dir': { type: 'string' },
    'preview-draft-id': { type: 'string' },
    'preview-draft-revision': { type: 'string' },
    'no-open': { type: 'boolean', default: true },
    'enable-cloud': { type: 'boolean', default: true },
    'huaweicloud-permission': { type: 'string', default: 'read-write' }
  } });
  if (!/^\d{1,5}$/.test(values.port) || Number(values.port) > 65535) throw new Error('端口须在 0–65535 之间。');
  if (!/^\d{1,5}$/.test(values['admin-port']) || Number(values['admin-port']) > 65535) throw new Error('运营端端口须在 0–65535 之间。');
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(values.profile)) throw new Error('profile 须为小写字母开头的短名称。');
  if (values['preview-draft-id'] && !/^[a-z0-9][a-z0-9-]{1,63}$/.test(values['preview-draft-id'])) throw new Error('草稿 Solution ID 无效。');
  if (values['preview-draft-id'] && (!values['catalog-dir'] || !values['state-dir'] || values['enable-cloud'] ||
      !/^\d+$/.test(values['preview-draft-revision'] || ''))) {
    throw new Error('隔离草稿预览须指定独立 state-dir、catalog-dir、草稿 revision，且不得启用云凭据。');
  }
  if (!['read-only', 'read-write'].includes(values['huaweicloud-permission'])) throw new Error('--huaweicloud-permission 仅支持 read-only 或 read-write。');
  const posture = values['huaweicloud-permission'] === 'read-write' ? 'read_write' : 'read_only';
  const permissionMode = values['huaweicloud-permission'] === 'read-write' ? 'danger-full-access' : 'read-only';
  const stateDir = path.resolve(values['state-dir'] || defaultStateDir);
  const profileDir = path.join(stateDir, 'profiles', values.profile);
  const entryWorkspacePath = path.join(stateDir, 'workspaces', 'solutions');
  const catalogDir = values['catalog-dir'] ? path.resolve(values['catalog-dir']) : path.join(stateDir, 'catalog');

  const installDir = process.env.SAC_AI_SHELL_INSTALL || path.join(process.env.LOCALAPPDATA, 'Programs', 'AI Shell');
  const executable = path.join(installDir, 'AI Shell.exe');
  const resources = path.join(installDir, 'resources');
  const cli = path.join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
  const preinstall = path.join(resources, 'aishell-payload', 'aishell-preinstall.mjs');
  const env = {
    ...process.env,
    DSH_HOME: stateDir,
    SAC_DSH_PROFILE_DIR: profileDir,
    AISHELL_POSTURE_DECLARE: posture,
    DSH_PERMISSION_MODE: permissionMode,
    ELECTRON_RUN_AS_NODE: '1'
  };

  await run(executable, ['--expose-internals', cli, '--profile', values.profile, '--dump-default-config'], env, ['ignore', 'ignore', 'inherit']);
  await run(executable, ['--expose-internals', preinstall, profileDir], env);
  await configurePluginDependency(profileDir);
  await mkdir(entryWorkspacePath, { recursive: true });

  const overlay = path.join(stateDir, 'workbench.patch.yml');
  const overlayEntries = [{
    id: 'ai-deploy-workbench', name: packageName,
    config: {
      catalogDir,
      dataFile: path.join(stateDir, 'state.json'),
      eventsFile: path.join(stateDir, 'events.json'),
      entryWorkspacePath,
      mode: values['enable-cloud'] ? 'real' : 'mock',
      credentialsDisabled: !values['enable-cloud'],
      draftPreview: values['preview-draft-id'] ? { id: values['preview-draft-id'], revision: Number(values['preview-draft-revision']) } : null
    }
  }];
  overlayEntries.push({
    id: 'connection',
    name: '@deepseek-ai/dsh-client-connection',
    config: {
      proxyAuth: true
    }
  });
  if (values['preview-draft-id']) overlayEntries.push(...buildPreviewPresetOverrides());
  await writeFile(overlay, JSON.stringify(overlayEntries, null, 2) + '\n');
  const args = buildHostArgs({ cli, profile: values.profile, overlay, port: values.port, noOpen: values['no-open'] });
  const adminEnv = {
    ...env,
    SAC_ADMIN_PORT: values['admin-port'],
    SAC_CATALOG_DIR: catalogDir,
    SAC_WORKBENCH_WEB_URL: `http://127.0.0.1:${values.port}`
  };
  let stopAdmin = null;
  process.once('SIGINT', () => stopAdmin?.());
  process.once('SIGTERM', () => stopAdmin?.());
  stopAdmin = startSupervisedChild({ label: 'sac-admin' }, () => spawn(process.execPath, [path.join(pluginDir, 'admin.js')], {
    env: adminEnv,
    stdio: ['ignore', 'inherit', 'inherit'],
    windowsHide: true
  }));
  await runSupervised({ label: 'sac-web' }, () => run(executable, args, env));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
