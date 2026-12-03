import { spawn } from 'node:child_process';
import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const pluginDir = fileURLToPath(new URL('.', import.meta.url));
const defaultStateDir = path.resolve(pluginDir, '../.sac-web');
const packageName = '@local/ai-deploy-workbench';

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

async function linkPlugin(profileDir) {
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

async function main() {
  if (process.platform !== 'win32') throw new Error('本地启动器需要 Windows AI Shell 桌面安装。');
  const { values } = parseArgs({ options: {
    port: { type: 'string', default: '0' },
    profile: { type: 'string', default: 'web' },
    'state-dir': { type: 'string' },
    'catalog-dir': { type: 'string' },
    'preview-draft-id': { type: 'string' },
    'preview-draft-revision': { type: 'string' },
    'no-open': { type: 'boolean', default: false },
    'enable-cloud': { type: 'boolean', default: false }
  } });
  if (!/^\d{1,5}$/.test(values.port) || Number(values.port) > 65535) throw new Error('端口须在 0–65535 之间。');
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(values.profile)) throw new Error('profile 须为小写字母开头的短名称。');
  if (values['preview-draft-id'] && !/^[a-z0-9][a-z0-9-]{1,63}$/.test(values['preview-draft-id'])) throw new Error('草稿 Solution ID 无效。');
  if (values['preview-draft-id'] && (!values['catalog-dir'] || !values['state-dir'] || values['enable-cloud'] ||
      !/^\d+$/.test(values['preview-draft-revision'] || ''))) {
    throw new Error('隔离草稿预览须指定独立 state-dir、catalog-dir、草稿 revision，且不得启用云凭据。');
  }
  const stateDir = path.resolve(values['state-dir'] || defaultStateDir);
  const profileDir = path.join(stateDir, 'profiles', values.profile);
  const entryWorkspacePath = path.join(stateDir, 'workspaces', 'solutions');

  const installDir = process.env.SAC_AI_SHELL_INSTALL || path.join(process.env.LOCALAPPDATA, 'Programs', 'AI Shell');
  const executable = path.join(installDir, 'AI Shell.exe');
  const resources = path.join(installDir, 'resources');
  const cli = path.join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
  const preinstall = path.join(resources, 'aishell-payload', 'aishell-preinstall.mjs');
  const env = {
    ...process.env,
    DSH_HOME: stateDir,
    SAC_DSH_PROFILE_DIR: profileDir,
    AISHELL_POSTURE_DECLARE: 'read_only',
    DSH_PERMISSION_MODE: 'read-only',
    ELECTRON_RUN_AS_NODE: '1'
  };

  await run(executable, ['--expose-internals', cli, '--profile', values.profile, '--dump-default-config'], env, ['ignore', 'ignore', 'inherit']);
  await run(executable, ['--expose-internals', preinstall, profileDir], env);
  await linkPlugin(profileDir);
  await mkdir(entryWorkspacePath, { recursive: true });

  const overlay = path.join(stateDir, 'workbench.patch.yml');
  await writeFile(overlay, JSON.stringify([{
    id: 'ai-deploy-workbench', name: packageName,
    config: {
      catalogDir: values['catalog-dir'] ? path.resolve(values['catalog-dir']) : path.join(stateDir, 'catalog'),
      dataFile: path.join(stateDir, 'state.json'),
      eventsFile: path.join(stateDir, 'events.json'),
      entryWorkspacePath,
      credentialsDisabled: !values['enable-cloud'],
      draftPreview: values['preview-draft-id'] ? { id: values['preview-draft-id'], revision: Number(values['preview-draft-revision']) } : null
    }
  }], null, 2) + '\n');
  const args = ['--expose-internals', cli, '--profile', values.profile, '--patch', overlay, '--host', '127.0.0.1', '--port', values.port];
  if (values['no-open']) args.push('--no-open');
  await run(executable, args, env);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
