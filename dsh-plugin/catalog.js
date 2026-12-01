import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import hcl from 'hcl2-parser';
import { createCatalogAssetFetcher, parseManagedTemplateUrl } from './managed-assets.js';

const maxBytes = 8 * 1024 * 1024;
const solutionId = /^[a-z0-9][a-z0-9-]{1,63}$/;
const versionId = /^\d+\.\d+\.\d+$/;
const templateName = /\.(?:tf(?:\.json)?|zip)$/i;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const text = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
const own = (obj, key) => Object.hasOwn(obj, key);

function normalize(draft) {
  const id = text(draft.id, 64);
  const version = text(draft.version, 48);
  if (!solutionId.test(id) || !versionId.test(version)) throw new Error('请填写合法的 Solution ID 和版本（如 1.0.0）。');
  if (draft.parameterOptions != null && (typeof draft.parameterOptions !== 'object' || Array.isArray(draft.parameterOptions))) {
    throw new Error('参数白名单须为 JSON 对象。');
  }
  const presetPrompts = draft.presetPrompts ?? [];
  if (!Array.isArray(presetPrompts) || presetPrompts.length > 12) throw new Error('预置提示词最多 12 条。');
  const promptIds = new Set();
  const prompts = presetPrompts.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('预置提示词格式无效。');
    const id = text(item.id, 48);
    const label = text(item.label, 40);
    const prompt = text(item.prompt, 1000);
    const stages = item.stages == null ? [] : item.stages;
    if (!/^[a-z0-9-]+$/.test(id) || !label || !prompt || !Array.isArray(stages) ||
        stages.some((stage) => !['plan', 'select', 'deliver', 'use', 'ops'].includes(stage)) || promptIds.has(id)) {
      throw new Error('预置提示词须有唯一 ID、名称、内容及有效阶段。');
    }
    promptIds.add(id);
    return { id, label, prompt, stages: [...new Set(stages)] };
  });
  const asset = {
    id, version, name: text(draft.name, 160), app: text(draft.app, 160),
    description: text(draft.description, 2500), category: text(draft.category, 160),
    usage: text(draft.usage, 2500), prompt: text(draft.prompt, 10000),
    skill: text(draft.skill, 12000), epsVar: text(draft.epsVar, 128), previewOnly: draft.previewOnly === true,
    presetPrompts: prompts,
    output: text(draft.output, 128), templateUrl: text(draft.templateUrl, 2048),
    checksum: text(draft.checksum, 64).toLowerCase(),
    parameterOptions: Object.fromEntries(Object.entries(draft.parameterOptions || {}))
  };
  if (!asset.name) throw new Error('请填写方案名称。');
  return asset;
}

function checkedUrl(raw) {
  if (String(raw).startsWith('catalog:')) {
    parseManagedTemplateUrl(raw);
    return new URL(raw);
  }
  let url;
  try { url = new URL(raw); } catch { throw new Error('请输入有效的 Terraform OBS HTTPS 地址。'); }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || url.search ||
      !/^(?:[a-z0-9-]+\.)*obs\.[a-z0-9-]+\.myhuaweicloud\.(?:com|eu)$/.test(url.hostname) ||
      !templateName.test(url.pathname)) {
    throw new Error('模板地址须为华为云 OBS HTTPS 对象地址，格式为 tf、tf.json 或 zip，且不携带凭证或查询参数。');
  }
  return url;
}

async function boundedDownload(url, fetcher) {
  const response = await fetcher(url.href, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok || !response.body) throw new Error('OBS 模板不可读（HTTP ' + response.status + '）。');
  if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('Terraform 模板超过 8 MB。');
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Terraform 模板超过 8 MB。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export function isRootTemplateName(name) {
  return typeof name === 'string' && !name.startsWith('.') && !/[<>:"/\\|?*\u0000-\u001f]/.test(name)
    && /\.tf(?:\.json)?$/.test(name) && !/(?:^|_)override\.tf(?:\.json)?$/.test(name);
}

function filesOf(url, bytes) {
  if (!/\.zip$/i.test(url.pathname)) {
    const name = path.posix.basename(url.pathname);
    if (!isRootTemplateName(name)) throw new Error('Terraform 根模块文件名无效或使用了 override 文件。');
    return [[name, bytes]];
  }
  const entries = new AdmZip(bytes).getEntries();
  if (entries.length > 150 || entries.reduce((sum, entry) => sum + entry.header.size, 0) > maxBytes) {
    throw new Error('Terraform 压缩包展开后超过 8 MB 或 150 个条目。');
  }
  const files = entries.filter((e) => !e.isDirectory && /\.tf(?:\.json)?$/i.test(e.entryName));
  const root = path.posix.dirname(files[0]?.entryName || '.');
  if (!files.length || files.some((e) => path.posix.dirname(e.entryName) !== root ||
      /(^\/|\\|(^|\/)\.\.(?:\/|$)|:)/.test(e.entryName))) {
    throw new Error('请将根模块的 Terraform 文件放在压缩包中的同一目录。');
  }
  const names = files.map((entry) => path.posix.basename(entry.entryName));
  if (!names.every(isRootTemplateName) || new Set(names.map((name) => name.toLowerCase())).size !== names.length) {
    throw new Error('Terraform 根模块文件名无效、重复或使用了 override 文件。');
  }
  return files.map((entry, index) => [names[index], entry.getData()]);
}

function blocks(value) {
  return Object.entries(value || {}).map(([name, item]) => {
    if (Array.isArray(item) && item.length !== 1) throw new Error('Terraform 块重复：' + name);
    return [name, Array.isArray(item) ? item[0] : item];
  });
}

function add(map, key, value) {
  if (map.has(key)) throw new Error('Terraform 块重复：' + key);
  map.set(key, value);
}

export function parseTerraformFile(name, contents) {
  const source = contents.toString('utf8');
  if (name.endsWith('.tf.json')) {
    const result = JSON.parse(source);
    if (result && typeof result === 'object' && !Array.isArray(result)) return result;
  } else {
    const [result, error] = hcl.parseToObject(source);
    if (!error && result) return result;
  }
  throw new Error('Terraform 语法校验失败：' + name);
}

function parseTemplateFiles(files, asset) {
  const resources = new Map();
  const variables = new Map();
  const outputs = new Map();
  for (const [name, contents] of files) {
    const doc = parseTerraformFile(name, contents);
    if (Object.keys(doc.module || {}).length) throw new Error('此版本的发布校验要求展开 Terraform module 后提供根模块。');
    for (const [resourceType, group] of Object.entries(doc.resource || {})) {
      for (const [name, value] of blocks(group)) add(resources, resourceType + '.' + name, value);
    }
    for (const [key, value] of blocks(doc.variable)) add(variables, key, value);
    for (const [key, value] of blocks(doc.output)) add(outputs, key, value);
  }
  if (!resources.size) throw new Error('模板未声明可管理的 Terraform 资源。');
  if (!variables.has(asset.epsVar) && (!asset.previewOnly || asset.epsVar !== 'none')) {
    throw new Error('模板缺少企业项目变量：' + asset.epsVar);
  }
  if (asset.output !== 'none' && !outputs.has(asset.output)) throw new Error('模板缺少交付 Output：' + asset.output);
  const schema = Object.create(null);
  const expansion = [...resources.values()].map(({ count, for_each: forEach }) => JSON.stringify([count, forEach]));
  for (const [key, options] of Object.entries(asset.parameterOptions)) {
    const v = variables.get(key);
    if (options?.type === 'text' && !Array.isArray(options)) {
      if (!v || key === asset.epsVar || v.sensitive || typeof v.default !== 'string' ||
          !/^[a-zA-Z0-9_-]+$/.test(key) || ['__proto__', 'constructor'].includes(key) ||
          Object.keys(options).some((name) => !['type', 'required', 'maxLength'].includes(name)) ||
          typeof options.required !== 'boolean' || !Number.isInteger(options.maxLength) || options.maxLength < 1 || options.maxLength > 150 ||
          (v.default !== '' && (!/^[A-Za-z0-9_-]+$/.test(v.default) || v.default.length > options.maxLength))) {
        throw new Error('文本参数须为非敏感字符串，限制长度及字母、数字、下划线和连字符：' + key);
      }
      if (expansion.some((expression) => expression.includes('var.' + key))) throw new Error('影响资源数量或集合的变量不可向客户开放：' + key);
      schema[key] = { label: text(v.description, 200) || key, type: 'text', required: options.required,
        maxLength: options.maxLength, pattern: '^[A-Za-z0-9_-]+$', default: v.default };
      continue;
    }
    if (!v || key === asset.epsVar || v.sensitive || !/^[a-zA-Z0-9_-]+$/.test(key) || key === '__proto__' || key === 'constructor' ||
      !Array.isArray(options) || !options.length || options.length > 100 ||
      !['string', 'number', 'boolean'].includes(typeof v.default) ||
      options.some((option) => typeof option !== typeof v.default || String(option).length > 150) ||
      !options.includes(v.default)) {
      throw new Error('参数白名单无效，须为非敏感标量且包含模板默认值：' + key);
    }
    if (expansion.some((expression) => expression.includes('var.' + key))) {
      throw new Error('影响资源数量或集合的变量不可向客户开放：' + key);
    }
    schema[key] = { label: text(v.description, 200) || key, options: [...new Set(options.map(String))], default: String(v.default) };
  }
  const addresses = [...resources.keys()].sort();
  const nodes = addresses.map((address) => {
    const body = JSON.stringify(resources.get(address));
    const references = new Set(body.match(/\b[A-Za-z_][\w-]*\.[A-Za-z_][\w-]*(?=\.|\[|["}\s,])/g) || []);
    return { address, type: address.split('.')[0], dependsOn: addresses.filter((item) => item !== address && references.has(item)) };
  });
  return {
    schema, defaults: Object.fromEntries(Object.entries(schema).map(([key, field]) => [key, field.default])),
    plan: { resources: nodes, requiredVariables: [...variables].filter(([key, v]) => key !== asset.epsVar && !own(v, 'default')).map(([key]) => key), outputs: [...outputs.keys()] },
    templateFileDigests: Object.fromEntries(files.map(([name, contents]) => [name, hash(contents)]))
  };
}

export function parseTemplate(url, bytes, asset) {
  return parseTemplateFiles(filesOf(url, bytes), asset);
}

export async function verifyTemplate(asset, fetcher = fetch) {
  const url = checkedUrl(asset.templateUrl);
  if (url.protocol === 'catalog:' && parseManagedTemplateUrl(asset.templateUrl).checksum !== asset.checksum) throw new Error('受管模板地址与发布摘要不一致。');
  if (!/^[a-f0-9]{64}$/.test(asset.checksum)) throw new Error('请填写 Terraform 文件的 SHA-256 摘要。');
  const bytes = await boundedDownload(url, fetcher);
  if (hash(bytes) !== asset.checksum) throw new Error('Terraform 下载结果与发布摘要不一致。');
  return parseTemplate(url, bytes, asset);
}

export async function readVerifiedTemplateFiles(asset, fetcher = fetch) {
  const url = checkedUrl(asset.templateUrl);
  if (url.protocol === 'catalog:' && parseManagedTemplateUrl(asset.templateUrl).checksum !== asset.checksum) throw new Error('受管模板地址与发布摘要不一致。');
  const bytes = await boundedDownload(url, fetcher);
  if (hash(bytes) !== asset.checksum) throw new Error('Terraform 下载结果与发布摘要不一致。');
  const files = filesOf(url, bytes);
  parseTemplateFiles(files, asset);
  return files.map(([name, contents]) => ({ name, contents }));
}

export function createCatalog({ dir, fetcher = fetch }) {
  fetcher = createCatalogAssetFetcher({ dir, fetcher });
  const file = path.join(dir, 'catalog.json');
  let tail = Promise.resolve();
  const read = async () => {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return {}; }
  };
  const mutate = (op) => {
    const result = tail.then(async () => {
      const catalog = await read();
      const value = await op(catalog);
      await mkdir(dir, { recursive: true });
      await writeFile(file + '.tmp', JSON.stringify(catalog, null, 2), { mode: 0o600 });
      await rename(file + '.tmp', file);
      return value;
    });
    tail = result.catch(() => {});
    return result;
  };
  const validate = async (input) => {
    const asset = normalize(input);
    if (!asset.app || !asset.description || !asset.prompt || !asset.epsVar || !asset.output) {
      throw new Error('请填写应用名称、方案说明、预置 Prompt、企业项目参数和交付 Output。');
    }
    return { asset, ...await verifyTemplate(asset, fetcher) };
  };
  const appendAudit = (row, action, operator, version, checksum) => {
    row.audit.push({ action, operator, version, checksum, at: new Date().toISOString() });
  };
  return {
    list: async () => Object.values(await read()),
    validate,
    save: (input) => mutate((catalog) => {
      const draft = normalize(input);
      const now = new Date().toISOString();
      const row = own(catalog, draft.id) ? catalog[draft.id] : { id: draft.id, releases: {}, audit: [], activeVersion: null };
      catalog[draft.id] = { ...row, draft, updatedAt: now };
      return catalog[draft.id];
    }),
    publish: (id, operator) => mutate(async (catalog) => {
      const row = own(catalog, id) && catalog[id];
      if (!row?.draft) throw new Error('请先保存草稿。');
      if (own(row.releases, row.draft.version)) throw new Error('该发布版本已存在，请填写新版本。');
      const { asset, ...parsed } = await validate(row.draft);
      row.releases[asset.version] = { ...asset, ...parsed };
      row.activeVersion = asset.version;
      row.updatedAt = new Date().toISOString();
      appendAudit(row, 'publish', operator, asset.version, asset.checksum);
      return row;
    }),
    offline: (id, operator) => mutate((catalog) => {
      const row = own(catalog, id) && catalog[id];
      if (!row?.activeVersion) throw new Error('方案当前无在线版本。');
      const version = row.activeVersion;
      row.activeVersion = null;
      row.updatedAt = new Date().toISOString();
      appendAudit(row, 'offline', operator, version, row.releases[version].checksum);
      return row;
    }),
    resolve: async (id, version) => {
      if (!solutionId.test(id || '') || (version && !versionId.test(version))) return null;
      const catalog = await read();
      const row = own(catalog, id) && catalog[id];
      if (!row?.activeVersion) return null;
      const release = row.releases[version || row.activeVersion];
      if (!release) return null;
      const parsed = await verifyTemplate(release, fetcher);
      return { ...release, ...parsed };
    }
  };
}

export const defaultCatalogDir = () => path.join(os.homedir(), '.aishell', 'solution-catalog');
