import { lstat, mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { isRootTemplateName, readVerifiedTemplateFiles } from './catalog.js';
import { parameterValueAllowed, SECRET_MASK } from './parameter-schema.js';
import { createCatalogAssetFetcher } from './managed-assets.js';

const variablesFile = 'solution.auto.tfvars.json';
const digest = (value) => createHash('sha256').update(value).digest('hex');
const digestPattern = /^[a-f0-9]{64}$/;

// 华为云本地 filesystem mirror。Hermes 模板声明 huawei.com/provider/huaweicloud 源，
// 原生默认 network_mirror 只覆盖 registry.terraform.io/huaweicloud/*，二者不匹配。
const HUAWEICLOUD_PROVIDER_MIRROR = 'C:/Users/Administrator/.aishell/profiles/desktop/aiwb-verify/tf-mirror';

function variablesText(release, config) {
  if (Object.keys(config).some((name) => !release.schema[name])) throw new Error('配置包含未注册参数');
  const variables = Object.fromEntries(Object.keys(release.schema).map((name) => {
    const value = config[name];
    const field = release.schema[name];
    if (!parameterValueAllowed(field, value)) throw new Error('配置缺失或超出固定模板白名单：' + name);
    const option = Array.isArray(release.parameterOptions?.[name])
      ? release.parameterOptions[name].find((item) => String(item) === value)
      : value;
    return [name, field.type === 'secret' ? SECRET_MASK : ((field.type === 'text' || field.type === 'secret') ? value : option)];
  }));
  return JSON.stringify(variables, null, 2);
}

function otherInputs(entries, expectedNames) {
  return entries.some(({ name }) => !expectedNames.has(name) && (/\.tf(?:\.json)?$/i.test(name)
    || (name !== variablesFile && /^(?:terraform\.tfvars(?:\.json)?|.+\.auto\.tfvars(?:\.json)?)$/i.test(name))));
}

function verificationError(status, message) {
  return Object.assign(new Error(message), { workspaceStatus: status });
}

export async function readFixedWorkspace({ workspace, manifest, release, config }) {
  const names = manifest.templateFiles;
  if (!Array.isArray(names) || !names.length || !names.every(isRootTemplateName)
    || new Set(names.map((name) => name.toLowerCase())).size !== names.length) {
    throw verificationError('invalid-manifest', '固定方案工作区的模板文件清单无效。');
  }
  if (!digestPattern.test(release.checksum || '') || manifest.checksum !== release.checksum) {
    throw verificationError('template-digest-mismatch', 'Terraform 发布摘要校验失败。');
  }

  // Before per-file digests, a single published file carried its raw digest.
  // Multi-file roots require digests derived from the verified archive bytes.
  const expected = release.templateFileDigests ?? (names.length === 1 ? { [names[0]]: release.checksum } : {});
  if (Object.keys(expected).length !== names.length || !names.every((name) => Object.hasOwn(expected, name) && digestPattern.test(expected[name]))) {
    throw verificationError('invalid-manifest', '固定方案工作区的模板文件清单与已验证发布资产不一致。');
  }

  const entries = await readdir(workspace, { withFileTypes: true });
  const regularFiles = new Set(entries.filter((entry) => entry.isFile()).map(({ name }) => name));
  if (!names.every((name) => regularFiles.has(name))) {
    throw verificationError('invalid-manifest', '固定方案工作区缺少已验证的 Terraform 根模块文件。');
  }
  const templates = await Promise.all([...names].sort().map(async (name) => {
    const contents = await readFile(path.join(workspace, name));
    if (digest(contents) !== expected[name]) {
      throw verificationError('template-digest-mismatch', 'Terraform 模板摘要校验失败，拒绝使用已变更文件。');
    }
    return { name, contents };
  }));
  const variablesPath = path.join(workspace, variablesFile);
  let variablesStat = null;
  if (regularFiles.has(variablesFile)) {
    const variables = await readFile(variablesPath);
    if (digest(variables) === manifest.variablesChecksum
      && (!config || !release.schema || variables.toString('utf8') === variablesText(release, config))) {
      const stat = await lstat(variablesPath);
      if (stat.isFile()) variablesStat = stat;
    }
  }
  // DSH hashes the UTF-8 configuration in sorted path order, excluding tfvars.
  const currentHash = digest(templates.map(({ name, contents }) => name + digest(contents.toString('utf8'))).join(''));
  return {
    templates, currentHash, variablesStat,
    variablesExpected: !!release.templateFileDigests || !!manifest.variablesChecksum || entries.some(({ name }) => name === variablesFile),
    unexpectedFile: otherInputs(entries, new Set(names))
  };
}

async function writeOnce(file, content, alteredMessage) {
  try { await writeFile(file, content, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!(await lstat(file)).isFile() || !(await readFile(file)).equals(Buffer.from(content))) {
      throw new Error(alteredMessage);
    }
  }
}function terraformrcContent(mirrorPath) {
  return [
    'provider_installation {',
    '  filesystem_mirror {',
    '    path = ' + JSON.stringify(mirrorPath),
    '    include = ["huawei.com/provider/huaweicloud"]',
    '  }',
    '  direct {',
    '    exclude = ["huawei.com/provider/huaweicloud"]',
    '  }',
    '}',
    ''
  ].join('\n');
}

async function writeProviderMirror(directory) {
  await writeOnce(
    path.join(directory, '.terraformrc'),
    terraformrcContent(HUAWEICLOUD_PROVIDER_MIRROR),
    '工作区 .terraformrc 与固定方案 provider 镜像配置不一致，请重新创建部署草稿。'
  );
}


export async function prepareFixedDeployment({ release, config, configVersion, sessionId, root, catalogDir }) {
  if (!release || !/^[a-zA-Z0-9-]+$/.test(sessionId)) throw new Error('固定方案会话无效。');
  const directory = path.join(root, sessionId, 'config-' + Number(configVersion || 1));
  await mkdir(directory, { recursive: true });
  let snapshot;
  try { snapshot = JSON.parse(await readFile(path.join(directory, '.deployment.json'), 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    snapshot = { created_with: 'aishell-deploy', status: {} };
    await writeFile(path.join(directory, '.deployment.json'), JSON.stringify(snapshot, null, 2), { flag: 'wx', mode: 0o600 });
  }
  if (snapshot.created_with !== 'aishell-deploy' || typeof snapshot.status !== 'object') {
    throw new Error('工作区不是由 AI Shell 部署进程创建的部署目录。');
  }
  const files = await readVerifiedTemplateFiles(release, createCatalogAssetFetcher({ dir: catalogDir }));
  await mkdir(directory, { recursive: true });
  for (const file of files) {
    const destination = path.join(directory, file.name);
    try {
      const previous = await readFile(destination);
      if (!previous.equals(file.contents)) throw new Error('工作区模板被改动，请重新创建部署草稿。');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await writeFile(destination, file.contents, { flag: 'wx', mode: 0o600 });
    }
  }
  if (Object.keys(config).some((name) => !release.schema[name])) throw new Error('配置包含未注册参数');
  const variables = Object.fromEntries(Object.keys(release.schema).map((name) => {
    const value = config[name];
    const field = release.schema[name];
    if (!parameterValueAllowed(field, value)) throw new Error('配置缺失或超出固定模板白名单：' + name);
    const options = release.parameterOptions?.[name];
    const original = field.type === 'secret'
      ? SECRET_MASK
      : (field.type === 'text' || field.type === 'secret')
      ? value
      : (Array.isArray(options) ? options.find((option) => String(option) === value) : value);
    return [name, original];
  }));
  const variablesText = JSON.stringify(variables, null, 2);
  const variablesPath = path.join(directory, 'solution.auto.tfvars.json');
  try {
    const previous = await readFile(variablesPath, 'utf8');
    if (previous !== variablesText) throw new Error('工作区参数文件被改动，请重新创建部署草稿。');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await writeFile(variablesPath, variablesText, { flag: 'wx', mode: 0o600 });
  }
  const manifest = {
    solutionId: release.id, version: release.assetVersion, checksum: release.checksum,
    sessionId, configVersion, templateFiles: files.map((file) => file.name),
    variablesChecksum: createHash('sha256').update(variablesText).digest('hex')
  };
  await writeFile(path.join(directory, 'solution-manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  await writeProviderMirror(directory);
  return { directory, manifest, requiredVariables: release.plan.requiredVariables };
}

export async function prepareFixedPrecheckWorkspace({ release, configVersion, sessionId, root, catalogDir }) {
  if (!release || !/^[a-zA-Z0-9-]+$/.test(sessionId)) throw new Error('固定方案会话无效。');
  const directory = path.join(root, sessionId, 'config-' + configVersion);
  await mkdir(directory, { recursive: true });
  let snapshot;
  try { snapshot = JSON.parse(await readFile(path.join(directory, '.deployment.json'), 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    snapshot = { created_with: 'aishell-deploy', status: {} };
    await writeFile(path.join(directory, '.deployment.json'), JSON.stringify(snapshot, null, 2), { flag: 'wx', mode: 0o600 });
  }
  if (snapshot.created_with !== 'aishell-deploy' || typeof snapshot.status !== 'object') {
    throw new Error('工作区不是由 AI Shell 部署进程创建的部署目录。');
  }
  const files = await readVerifiedTemplateFiles(release, createCatalogAssetFetcher({ dir: catalogDir }));
  await mkdir(directory, { recursive: true });
  for (const file of files) {
    const destination = path.join(directory, file.name);
    try {
      const previous = await readFile(destination);
      if (!previous.equals(file.contents)) throw new Error('工作区模板被改动，请重新创建部署草稿。');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await writeFile(destination, file.contents, { flag: 'wx', mode: 0o600 });
    }
  }
  const manifest = {
    solutionId: release.id,
    version: release.assetVersion,
    checksum: release.checksum,
    sessionId,
    configVersion,
    templateFiles: files.map((file) => file.name)
  };
  await writeFile(path.join(directory, 'solution-manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  await writeProviderMirror(directory);
  return { directory, manifest };
}
