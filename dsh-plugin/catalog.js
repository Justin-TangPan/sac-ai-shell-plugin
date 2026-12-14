import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import hcl from 'hcl2-parser';
import { createCatalogAssetFetcher, importManagedTemplate, parseManagedTemplateUrl } from './managed-assets.js';
import { fieldLabel, fieldHelp } from './parameter-schema.js';

const maxBytes = 8 * 1024 * 1024;
const solutionId = /^[a-z0-9][a-z0-9-]{1,63}$/;
const versionId = /^\d+\.\d+\.\d+$/;
const regionId = /^[a-z]{2,3}-[a-z]+-\d+$/;
const templateName = /\.(?:tf(?:\.json)?|zip)$/i;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const text = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
const own = (obj, key) => Object.hasOwn(obj, key);

function strictText(value, max, field) {
  if (value == null) return '';
  if (typeof value !== 'string') throw new Error(field + ' 字段须为文本。');
  const trimmed = value.trim();
  if (trimmed.length > max) throw new Error(field + ' 字段长度不能超过 ' + max + ' 字。');
  return trimmed;
}

function userVariablesOf(value) {
  if (value == null || value.length === 0) return [];
  if (!Array.isArray(value)) throw new Error('userVariables 字段须为数组。');
  const seen = new Set();
  return value.map((name, index) => {
    const field = 'userVariables[' + index + ']';
    const trimmed = strictText(name, 128, field);
    if (!/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(trimmed)) throw new Error(field + ' 须为合法 Terraform 变量名。');
    if (seen.has(trimmed)) throw new Error(field + ' 重复。');
    seen.add(trimmed);
    return trimmed;
  });
}

function httpsUrl(value, field) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string') throw new Error(field + ' 字段须为文本。');
  const url = value.trim();
  if (!url) return '';
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error(field + ' 字段须为合法 HTTPS URL。'); }
  if (parsed.protocol !== 'https:') throw new Error(field + ' 字段须为合法 HTTPS URL。');
  return url;
}

function managedOrHttpsUrl(value, field) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string') throw new Error(field + ' 字段须为文本。');
  const url = value.trim();
  if (!url) return '';
  if (url.startsWith('catalog://')) {
    parseManagedTemplateUrl(url);
    return url;
  }
  return httpsUrl(url, field);
}

function visibilityOf(value) {
  if (value == null) return 'internal_test';
  if (!['internal_test', 'public'].includes(value)) throw new Error('visibility 字段须为 internal_test 或 public。');
  return value;
}

function regionsOf(value) {
  if (value == null || value.length === 0) return [];
  if (!Array.isArray(value)) throw new Error('regions 字段须为数组。');
  if (!value.length) throw new Error('regions 字段须至少包含一个区域资产。');
  return value.map((item, index) => {
    const field = 'regions[' + index + ']';
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(field + ' 字段须为对象。');
    const region = strictText(item.region, 32, field + '.region');
    if (!regionId.test(region)) throw new Error(field + '.region 须为有效区域 ID，例如 cn-north-4。');
    const templateUrl = managedOrHttpsUrl(item.templateUrl, field + '.templateUrl');
    const checksum = strictText(item.checksum, 64, field + '.checksum').toLowerCase();
    if (!templateUrl || !checksum) throw new Error(field + ' 须包含区域、模板地址和 SHA-256。');
    const output = strictText(item.output, 128, field + '.output');
    const epsVar = strictText(item.epsVar, 128, field + '.epsVar');
    return {
      region, templateUrl, checksum,
      ...(output ? { output } : {}),
      ...(epsVar ? { epsVar } : {})
    };
  });
}

function bomOf(value) {
  const bom = value ?? [];
  if (!Array.isArray(bom)) throw new Error('bom 字段须为数组。');
  if (bom.length > 200) throw new Error('bom 字段最多 200 条。');
  return bom.map((item, index) => {
    const field = 'bom[' + index + ']';
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(field + ' 字段须为对象。');
    const name = strictText(item.name, 128, field + '.name');
    const type = strictText(item.type, 64, field + '.type');
    if (!name) throw new Error(field + '.name 字段为必填。');
    if (!type) throw new Error(field + '.type 字段为必填。');
    if (typeof item.count !== 'number' || !Number.isFinite(item.count) || item.count < 0) {
      throw new Error(field + '.count 字段须为非负数。');
    }
    return { name, type, count: item.count, note: strictText(item.note, 250, field + '.note') };
  });
}

function plainObject(value, field) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(field + ' 字段须为 JSON 对象。');
  return value;
}

function booleanOf(value, field) {
  if (value == null) return false;
  if (typeof value !== 'boolean') throw new Error(field + ' 字段须为布尔值。');
  return value;
}

function deliveryOf(value) {
  if (value == null) value = {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('delivery 字段须为对象。');
  const nodeMapping = value.nodeMapping ?? [];
  if (!Array.isArray(nodeMapping)) throw new Error('delivery.nodeMapping 字段须为数组。');
  if (nodeMapping.length > 100) throw new Error('delivery.nodeMapping 字段最多 100 条。');
  const nodes = nodeMapping.map((item, index) => {
    const field = 'delivery.nodeMapping[' + index + ']';
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(field + ' 字段须为对象。');
    const node = strictText(item.node, 64, field + '.node');
    if (!node) throw new Error(field + '.node 字段为必填。');
    return { node, resource: strictText(item.resource, 64, field + '.resource') };
  });
  const healthCheck = value.healthCheck ?? {};
  if (typeof healthCheck !== 'object' || Array.isArray(healthCheck)) throw new Error('delivery.healthCheck 字段须为对象。');
  const capability = value.capability ?? {};
  if (typeof capability !== 'object' || Array.isArray(capability)) throw new Error('delivery.capability 字段须为对象。');
  return {
    nodeMapping: nodes,
    stateMapping: plainObject(value.stateMapping, 'delivery.stateMapping'),
    healthCheck: {
      enabled: booleanOf(healthCheck.enabled, 'delivery.healthCheck.enabled'),
      type: strictText(healthCheck.type, 32, 'delivery.healthCheck.type'),
      urlTemplate: strictText(healthCheck.urlTemplate, 256, 'delivery.healthCheck.urlTemplate')
    },
    exceptionPolicy: plainObject(value.exceptionPolicy, 'delivery.exceptionPolicy'),
    capability: {
      monitor: booleanOf(capability.monitor, 'delivery.capability.monitor'),
      logs: booleanOf(capability.logs, 'delivery.capability.logs'),
      resize: booleanOf(capability.resize, 'delivery.capability.resize'),
      uninstall: booleanOf(capability.uninstall, 'delivery.capability.uninstall')
    },
    supportTicket: strictText(value.supportTicket, 256, 'delivery.supportTicket')
  };
}

const HERMES_ECS_PASSWORD_PARAMETER = Object.freeze({ type: 'secret', required: true, minLength: 8, maxLength: 26 });

const HERMES_LEGACY_LOGIN_SECTION_START = '### 登录方式';

const HERMES_LEGACY_MARKERS = /keypair_name|key_pair|keypair|SSH 密钥|密钥对/;
const LIGHT_REGION = 'cn-north-4';
const REGION_ID = /^[a-z]{2}(?:-[a-z]+)+-\d+$/;
const LIGHT_COMMON_VARIABLES = [
  'ecs_name', 'ecs_flavor_id', 'ecs_flavor', 'ecs_password', 'system_disk_size',
  'eip_size', 'bandwidth_size', 'charging_mode', 'charging_unit', 'charging_period',
  'vpc_name', 'secgroup_name', 'security_group_name'
];

function replaceHermesText(text, pairs) {
  let value = text;
  for (const [from, to] of pairs) value = value.split(from).join(to);
  return value;
}

function migrateHermesDraft(row) {
  if (!row || row.id !== 'hermes-agent' || !row.draft || typeof row.draft !== 'object') return;
  const draft = row.draft;
  let changed = false;

  const options = Object.fromEntries(Object.entries(draft.parameterOptions || {}));
  if (Object.prototype.hasOwnProperty.call(options, 'keypair_name') ||
      Object.prototype.hasOwnProperty.call(options, 'key_pair') ||
      Object.prototype.hasOwnProperty.call(options, 'keypair')) {
    delete options.keypair_name;
    delete options.key_pair;
    delete options.keypair;
    options.ecs_password = { ...HERMES_ECS_PASSWORD_PARAMETER };
    changed = true;
  }

  let skill = typeof draft.skill === 'string' ? draft.skill : '';
  if (skill && HERMES_LEGACY_MARKERS.test(skill)) {
    const start = skill.indexOf(HERMES_LEGACY_LOGIN_SECTION_START);
    if (start !== -1) {
      const searchFrom = start + HERMES_LEGACY_LOGIN_SECTION_START.length;
      const nextHeading = skill.indexOf('\n### ', searchFrom);
      const end = nextHeading === -1 ? skill.length : nextHeading;
      const replacement = [
        '### 登录方式（实例密码）',
        '- 实例登录使用 `ecs_password` 敏感参数，部署前必填，长度 8-26 位且不得含控制字符。工作台仅以密码输入框接收，不回显、不写入对话、日志、输出或 user_data。',
        '- Terraform 仅以 `admin_pass` 注入实例；部署前需真实预检核对该参数已设置且符合长度约束。不得要求客户提供其他登录参数，也不得在 Agent 对话中索取或复述密码。',
        ''
      ].join('\n');
      skill = skill.slice(0, start) + replacement + skill.slice(end);
    }
    skill = replaceHermesText(skill, [
      ['Hermes 用途、区域、单机架构、SSH 登录与 9119 隧道访问方式', 'Hermes 用途、区域、单机架构、实例密码与 9119 隧道访问方式'],
      ['强调 `keypair_name` 必填且为账号已有密钥对名称；规格须', '强调密码必填且仅经敏感参数通道设置；规格须'],
      ['部署前核对密钥对存在性、`cn-north-4` 区域', '部署前核对密码已设置、`cn-north-4` 区域'],
      ['- 私钥、模型 API Key、镜像凭据等秘密一律不进入工作台、对话、模板或日志。', '- 实例密码、模型 API Key、镜像凭据等秘密不得进入对话、输出、日志或非敏感配置；实例密码仅经受保护的工作台敏感变量通道进入 Terraform。']
    ]);
    if (HERMES_LEGACY_MARKERS.test(skill)) {
      skill = skill.split('\n').filter((line) => !HERMES_LEGACY_MARKERS.test(line)).join('\n');
    }
    changed = true;
  }

  if (!changed) return;
  row.draft = { ...draft, parameterOptions: options, skill };
}


function normalize(draft) {
  const id = text(draft.id, 64);
  const version = text(draft.version, 48);
  if (!solutionId.test(id) || !versionId.test(version)) throw new Error('请填写合法的 Solution ID 和版本（如 1.0.0）。');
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
  const owner = strictText(draft.owner, 128, 'owner');
  const detailUrl = httpsUrl(draft.detailUrl, 'detailUrl');
  const docs = strictText(draft.docs, 2500, 'docs');
  const visibility = visibilityOf(draft.visibility);
  const recommended = draft.recommended === true;
  const displayOrder = Number(draft.displayOrder ?? 0);
  if (!Number.isInteger(displayOrder) || displayOrder < 0 || displayOrder > 9999) throw new Error('展示顺序须为 0–9999 的整数。');
  const changelog = strictText(draft.changelog, 2500, 'changelog');
  const entryParams = strictText(draft.entryParams, 256, 'entryParams');
  const bom = bomOf(draft.bom);
  const delivery = deliveryOf(draft.delivery);
  const regions = regionsOf(draft.regions);
  const asset = {
    id, version, name: text(draft.name, 160), app: text(draft.app, 160),
    description: text(draft.description, 2500), category: text(draft.category, 160),
    usage: text(draft.usage, 2500), prompt: text(draft.prompt, 10000),
    skill: text(draft.skill, 12000), epsVar: text(draft.epsVar, 128), previewOnly: draft.previewOnly === true,
    presetPrompts: prompts,
    userVariables: userVariablesOf(draft.userVariables),
    output: text(draft.output, 128), templateUrl: text(draft.templateUrl, 2048),
    checksum: text(draft.checksum, 64).toLowerCase(),
    parameterOptions: {},
    regions,
    owner, detailUrl, docs, visibility, recommended, displayOrder, changelog, entryParams, bom, delivery
  };
  if (!asset.name) throw new Error('请填写方案名称。');
  return asset;
}

function lightSolutionId(name) {
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const suffix = hash(name).slice(0, 8);
  const stem = slug.length >= 2 ? slug.slice(0, 47) : 'solution';
  return `${stem}-${suffix}`;
}

function nextSemver(value) {
  const match = String(value || '').match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return '1.0.0';
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

function templateDefinitions(files) {
  const variables = new Map();
  const outputs = new Set();
  for (const [name, contents] of files) {
    const doc = parseTerraformFile(name, contents);
    for (const [key, value] of blocks(doc.variable)) add(variables, key, value);
    for (const [key] of blocks(doc.output)) outputs.add(key);
  }
  return { variables, outputs: [...outputs] };
}

function templateRegion(files) {
  const regions = new Set();
  for (const [name, contents] of files) {
    const provider = parseTerraformFile(name, contents).provider?.huaweicloud;
    for (const block of (Array.isArray(provider) ? provider : [provider])) {
      const raw = block?.region;
      const region = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw[0] : null;
      if (typeof region === 'string' && REGION_ID.test(region)) regions.add(region);
    }
  }
  if (regions.size > 1) throw new Error('轻量注册模板声明了多个固定区域，请拆分方案资产。');
  return [...regions][0] || LIGHT_REGION;
}

function preferredOutput(outputs) {
  if (!outputs.length) return 'none';
  const preferred = outputs.find((name) => /url|address|endpoint|domain|ip|entry|access/i.test(name));
  return preferred || outputs.sort()[0];
}

function lightUserVariables(variables, epsVar) {
  const selected = new Set();
  for (const name of LIGHT_COMMON_VARIABLES) {
    if (variables.has(name)) selected.add(name);
  }
  for (const [name, variable] of variables) {
    if (name !== epsVar && (!own(variable, 'default') || variable.sensitive === true)) selected.add(name);
  }
  return [...selected];
}

function lightDefaults(name, prompt, output, region) {
  const delivery = {
    nodeMapping: [],
    stateMapping: {},
    healthCheck: { enabled: false, type: '', urlTemplate: '' },
    exceptionPolicy: {},
    capability: { monitor: false, logs: false, resize: false, uninstall: true },
    supportTicket: ''
  };
  return {
    app: name,
    category: '固定方案',
    description: `由轻量注册接入的 ${name} 固定方案。`,
    usage: output === 'none'
      ? '部署完成后，请按 Terraform Outputs 与实例访问方式使用应用。'
      : `部署完成后，通过 Terraform Output「${output}」访问应用。`,
    prompt,
    skill: `${name} 是固定 Terraform 方案。区域固定 ${region}；访问地址以 Terraform Outputs 为准。`,
    epsVar: 'none',
    previewOnly: false,
    presetPrompts: [{
      id: 'start',
      label: '开始使用',
      prompt,
      stages: ['plan', 'select', 'deliver', 'use', 'ops']
    }],
    owner: 'solution-practice',
    detailUrl: '',
    docs: '',
    visibility: 'public',
    recommended: false,
    changelog: `轻量注册 ${name}`,
    entryParams: '',
    bom: [],
    delivery
  };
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

function checkedRemoteTemplateUrl(raw) {
  let url;
  try { url = new URL(String(raw)); } catch {
    throw new Error('请输入有效的 HTTP(S) Terraform 模板地址。');
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash ||
      !templateName.test(url.pathname)) {
    throw new Error('模板地址须为 HTTP(S) 对象地址，格式为 tf、tf.json 或 zip，且不能包含账号、密码或片段。');
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') ||
      hostname === '0.0.0.0' || hostname === '::1' || hostname === '::' ||
      /^127\./.test(hostname) || /^10\./.test(hostname) || /^192\.168\./.test(hostname) ||
      /^169\.254\./.test(hostname) || /^172\.(?:1[6-9]|2\d|3[01])\./.test(hostname)) {
    throw new Error('模板地址不能指向本机、内网或链路本地地址。');
  }
  return url;
}

function regionArtifactOf(asset, region) {
  if (!asset?.regions?.length) return asset;
  if (!region && asset.regions.length > 1) return null;
  const artifact = region
    ? asset.regions.find((item) => item.region === region)
    : asset.regions[0];
  if (!artifact) return null;
  return { ...asset, ...artifact };
}

async function boundedDownload(url, fetcher) {
  let current = url;
  let response;
  for (let redirects = 0; redirects <= 5; redirects++) {
    response = await fetcher(current.href, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const location = response.headers.get('location');
    if (!location) throw new Error('模板地址返回了缺少目标地址的重定向。');
    current = checkedRemoteTemplateUrl(new URL(location, current).href);
    if (redirects === 5) throw new Error('模板地址重定向次数过多。');
  }
  if (!response.ok || !response.body) throw new Error('Terraform 模板不可读（HTTP ' + response.status + '）。');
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

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function validationConditionOf(variable) {
  const validation = Array.isArray(variable?.validation) ? variable.validation[0] : variable?.validation;
  return String(validation?.condition || '');
}

function enumOptionsOf(condition, key) {
  const match = condition.match(/contains\(\[([^\]]+)\]\s*,\s*([^)]+)\)/);
  if (!match || !String(match[2]).includes('var.' + key)) return null;
  const values = [];
  const literal = /\s*(?:"((?:\\.|[^"])*)"|(-?\d+(?:\.\d+)?)|(true|false))\s*/g;
  let item;
  while ((item = literal.exec(match[1]))) {
    if (item[1] !== undefined) values.push(JSON.parse('"' + item[1] + '"'));
    else if (item[2] !== undefined) values.push(Number(item[2]));
    else values.push(item[3] === 'true');
  }
  return values.length ? values : null;
}

function patternOf(condition, key) {
  const match = condition.match(new RegExp('regexall\\("((?:\\\\.|[^"])*)"\\s*,\\s*var\\.' + escapeRegExp(key) + '\\)'));
  if (!match) return null;
  try {
    const pattern = JSON.parse('"' + match[1] + '"');
    new RegExp(pattern);
    return pattern;
  } catch {
    return null;
  }
}

function lengthBoundsOf(condition, key) {
  const min = condition.match(new RegExp('length\\(var\\.' + escapeRegExp(key) + '\\)\\s*>=\\s*(\\d+)'));
  const max = condition.match(new RegExp('length\\(var\\.' + escapeRegExp(key) + '\\)\\s*<=\\s*(\\d+)'));
  return {
    min: min ? Number(min[1]) : null,
    max: max ? Number(max[1]) : null
  };
}

function deriveTemplateParameterOptions(variables, epsVar, expansion, allowedVariables = null) {
  const options = Object.create(null);
  for (const [key, variable] of variables) {
    if (key === epsVar || !/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(key) || ['__proto__', 'constructor'].includes(key)) continue;
    if (allowedVariables && !allowedVariables.has(key)) continue;
    if (expansion.some((expression) => expression.includes('var.' + key))) continue;
    if (variable.sensitive !== true && /(?:password|passwd|secret|token)/i.test(key)) {
      throw new Error('敏感密码参数对应的 Terraform variable 必须声明 sensitive：' + key);
    }
    const hasDefault = own(variable, 'default');
    if (variable.sensitive === true) {
      if (hasDefault && variable.default !== '' && variable.default != null) {
        throw new Error('敏感密码参数不得携带明文默认值：' + key);
      }
      const hasUsableDefault = hasDefault && variable.default !== '' && variable.default != null;
      const bounds = lengthBoundsOf(validationConditionOf(variable), key);
      options[key] = {
        type: 'secret',
        required: !hasUsableDefault || variable.nullable === false,
        minLength: bounds.min ?? 8,
        maxLength: bounds.max ?? 26
      };
      continue;
    }
    const condition = validationConditionOf(variable);
    const enumOptions = enumOptionsOf(condition, key);
    if (enumOptions) {
      if (hasDefault && !enumOptions.some((value) => String(value) === String(variable.default))) {
        throw new Error('Terraform 默认值不在 validation 枚举内：' + key);
      }
      options[key] = enumOptions;
      continue;
    }
    const pattern = patternOf(condition, key);
    options[key] = {
      type: 'text',
      required: !hasDefault || variable.nullable === false,
      maxLength: 150,
      ...(pattern ? { pattern } : {})
    };
  }
  return options;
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
  if (asset.epsVar !== 'none' && !variables.has(asset.epsVar) && (!asset.previewOnly || asset.epsVar !== 'none')) {
    throw new Error('模板缺少企业项目变量：' + asset.epsVar);
  }
  if (asset.output !== 'none' && !outputs.has(asset.output)) throw new Error('模板缺少交付 Output：' + asset.output);
  const userVariables = asset.userVariables || [];
  const allowedVariables = userVariables.length ? new Set(userVariables) : null;
  if (allowedVariables) {
    for (const [key, variable] of variables) {
      if (allowedVariables.has(key) || key === asset.epsVar) continue;
      if (!own(variable, 'default')) {
        throw new Error('未暴露给用户的 Terraform 变量必须提供默认值：' + key);
      }
    }
    for (const key of userVariables) {
      if (!variables.has(key)) throw new Error('userVariables 包含模板中不存在的变量：' + key);
    }
  }
  const schema = Object.create(null);
  const expansion = [...resources.values()].map(({ count, for_each: forEach }) => JSON.stringify([count, forEach]));
  for (const [key, options] of Object.entries(deriveTemplateParameterOptions(variables, asset.epsVar, expansion, allowedVariables))) {
    const v = variables.get(key);
    if (options?.type === 'secret' && !Array.isArray(options)) {
      if (!v || v.sensitive !== true || (v.default != null && v.default !== '') ||
          options.required !== true || !Number.isInteger(options.minLength) || options.minLength < 1 ||
          !Number.isInteger(options.maxLength) || options.maxLength < options.minLength || options.maxLength > 150) {
        throw new Error('敏感密码参数须声明 sensitive，且不得提供非空默认值：' + key);
      }
      schema[key] = { label: fieldLabel(key, v.description), help: fieldHelp(key, v.description), type: 'secret', required: options.required,
        minLength: options.minLength, maxLength: options.maxLength, default: '' };
      continue;
    }
    if (options?.type === 'text' && !Array.isArray(options)) {
      if (!v || typeof options.required !== 'boolean' || !Number.isInteger(options.maxLength) ||
          options.maxLength < 1 || options.maxLength > 150) {
        throw new Error('模板文本参数配置无效：' + key);
      }
      schema[key] = { label: fieldLabel(key, v.description), help: fieldHelp(key, v.description), type: 'text', required: options.required,
        maxLength: options.maxLength, ...(options.pattern ? { pattern: options.pattern } : {}),
        default: v.default == null ? '' : String(v.default) };
      continue;
    }
    if (!Array.isArray(options) || !options.length || options.length > 100) {
      throw new Error('模板枚举参数无效：' + key);
    }
    const hasDefault = own(v, 'default');
    if (hasDefault && !options.some((option) => String(option) === String(v.default))) {
      throw new Error('模板默认值不在枚举参数内：' + key);
    }
    schema[key] = { label: fieldLabel(key, v.description), help: fieldHelp(key, v.description), options: [...new Set(options.map(String))], default: String(v.default) };
  }
  const addresses = [...resources.keys()].sort();
  const nodes = addresses.map((address) => {
    const body = JSON.stringify(resources.get(address));
    const references = new Set(body.match(/\b[A-Za-z_][\w-]*\.[A-Za-z_][\w-]*(?=\.|\[|["}\s,])/g) || []);
    return { address, type: address.split('.')[0], dependsOn: addresses.filter((item) => item !== address && references.has(item)) };
  });
  return {
    schema, defaults: Object.fromEntries(Object.entries(schema).map(([key, field]) => [key, field.default])),
    plan: {
      resources: nodes,
      requiredVariables: [...variables].filter(([key, v]) => key !== asset.epsVar && !own(v, 'default')).map(([key]) => key),
      outputs: [...outputs.keys()],
      enterpriseProject: asset.epsVar && asset.epsVar !== 'none' && variables.has(asset.epsVar)
        ? (() => {
            const variable = variables.get(asset.epsVar);
            const sensitive = variable.sensitive === true;
            const hasDefault = own(variable, 'default');
            return {
              variable: asset.epsVar,
              declared: true,
              sensitive,
              hasDefault,
              ...(!sensitive && hasDefault ? { defaultValue: variable.default } : {}),
              ...(!sensitive && typeof variable.description === 'string' ? { description: variable.description } : {})
            };
          })()
        : null
    },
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

function safeUploadedTemplateName(name, bytes) {
  const raw = typeof name === 'string' ? path.posix.basename(name) : '';
  if (/^[A-Za-z0-9][A-Za-z0-9_-]*\.tf\.json$/i.test(raw)) return raw;
  if (/^[A-Za-z0-9][A-Za-z0-9_-]*\.tf$/i.test(raw)) return raw;
  if (/^[A-Za-z0-9][A-Za-z0-9_-]*\.zip$/i.test(raw)) return raw;
  if (/\.tf\.json$/i.test(raw)) return 'template-' + hash(bytes).slice(0, 12) + '.tf.json';
  if (/\.tf$/i.test(raw)) return 'template-' + hash(bytes).slice(0, 12) + '.tf';
  if (/\.zip$/i.test(raw)) return 'template-' + hash(bytes).slice(0, 12) + '.zip';
  throw new Error('Terraform 模板文件名须以 tf、tf.json 或 zip 结尾。');
}

function nextReleasedVersion(row) {
  const versions = Object.keys(row?.releases || {}).filter((version) => versionId.test(version))
    .sort((a, b) => {
      const aa = a.split('.').map(Number);
      const bb = b.split('.').map(Number);
      return aa[0] - bb[0] || aa[1] - bb[1] || aa[2] - bb[2];
    });
  return nextSemver(versions.at(-1) || row?.draft?.version);
}

function templateVariableSummary(variables, parsed) {
  return [...variables].map(([name, variable]) => {
    const field = parsed.schema[name];
    const options = Array.isArray(field?.options) ? field.options :
      Array.isArray(field) ? field : null;
    const rawType = typeof variable.type === 'string' ? variable.type : field?.type || 'unknown';
    const type = rawType.replace(/^\$\{|\}$/g, '').trim() || 'unknown';
    return {
      name,
      label: field?.label || variable.description || name,
      type,
      sensitive: variable.sensitive === true,
      required: !own(variable, 'default') || variable.nullable === false,
      defaultValue: variable.sensitive === true || !own(variable, 'default') ? null : variable.default,
      constraints: options ? options.join(' / ') :
        field?.pattern ? field.pattern :
        field?.minLength != null || field?.maxLength != null
          ? `${field.minLength != null ? `至少 ${field.minLength}` : ''}${field.minLength != null && field.maxLength != null ? '，' : ''}${field.maxLength != null ? `最多 ${field.maxLength}` : ''} 字符`
          : ''
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

async function inspectLightTemplate(input, fetcher) {
  const selectedRegion = strictText(input?.region, 32, 'region');
  if (!REGION_ID.test(selectedRegion)) throw new Error('请选择有效的部署区域。');
  let bytes;
  let templateFileName;
  let sourceUrl;
  if (input?.templateBytes != null) {
    if (!(input.templateBytes instanceof Uint8Array) || !input.templateBytes.length) {
      throw new Error('请导入有效的 Terraform 模板文件。');
    }
    bytes = Buffer.from(input.templateBytes);
    if (bytes.length > maxBytes) throw new Error('Terraform 模板超过 8 MB。');
    templateFileName = safeUploadedTemplateName(input.templateName, bytes);
    sourceUrl = new URL('https://light-registration.invalid/' + encodeURIComponent(templateFileName));
  } else {
    const raw = strictText(input?.templateUrl, 2048, 'templateUrl');
    if (!raw) throw new Error('请输入 Terraform 模板地址或导入模板文件。');
    sourceUrl = raw.startsWith('catalog:') ? checkedUrl(raw) : checkedRemoteTemplateUrl(raw);
    bytes = await boundedDownload(sourceUrl, fetcher);
    templateFileName = safeUploadedTemplateName(path.posix.basename(decodeURIComponent(sourceUrl.pathname)), bytes);
  }
  const files = filesOf(sourceUrl, bytes);
  const detectedRegion = templateRegion(files);
  if (detectedRegion !== selectedRegion) {
    throw new Error(`模板声明的区域 ${detectedRegion} 与所选区域 ${selectedRegion} 不一致。`);
  }
  const { variables, outputs } = templateDefinitions(files);
  const epsVar = variables.has('enterprise_project_id') ? 'enterprise_project_id' : 'none';
  const output = preferredOutput(outputs);
  const userVariables = lightUserVariables(variables, epsVar);
  const parsed = parseTemplateFiles(files, {
    epsVar, output, userVariables, previewOnly: false
  });
  if (Object.hasOwn(parsed.schema, 'admin_password') || Object.hasOwn(parsed.schema, 'keypair_name')) {
    throw new Error('模板须统一使用 ecs_password，不能使用 admin_password 或 keypair_name。');
  }
  return {
    bytes,
    checksum: hash(bytes),
    templateFileName,
    region: detectedRegion,
    output,
    epsVar,
    userVariables,
    parsed,
    summary: {
      checksum: hash(bytes),
      region: detectedRegion,
      templateName: templateFileName,
      variables: templateVariableSummary(variables, parsed),
      resources: parsed.plan.resources.map(({ address, type }) => ({ address, type })),
      outputs: parsed.plan.outputs,
      selectedOutput: output
    }
  };
}

export function createCatalog({ dir, fetcher = fetch, verifyTestAttestation = null }) {
  fetcher = createCatalogAssetFetcher({ dir, fetcher });
  const file = path.join(dir, 'catalog.json');
  let tail = Promise.resolve();
  const read = async () => {
    try {
      const catalog = JSON.parse(await readFile(file, 'utf8'));
      for (const row of Object.values(catalog)) {
        if (row && typeof row === 'object') {
          row.revision ??= 0;
          row.draftStatus ??= 'draft';
          row.testRecords ??= [];
          migrateHermesDraft(row);
        }
      }
      return catalog;
    } catch (error) { if (error.code !== 'ENOENT') throw error; return {}; }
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
    const parsed = await verifyTemplate(asset, fetcher);
    if (Object.hasOwn(parsed.schema, 'admin_password') || Object.hasOwn(parsed.schema, 'keypair_name')) {
      throw new Error('新发布模板须统一使用 ecs_password，不能使用 admin_password 或 keypair_name。');
    }
    if (asset.regions?.length) {
      parsed.regionArtifacts = {};
      for (const region of asset.regions) {
        const regionAsset = regionArtifactOf(asset, region.region);
        parsed.regionArtifacts[region.region] = await verifyTemplate(regionAsset, fetcher);
        if (Object.hasOwn(parsed.regionArtifacts[region.region].schema, 'admin_password') ||
            Object.hasOwn(parsed.regionArtifacts[region.region].schema, 'keypair_name')) {
          throw new Error('区域 ' + region.region + ' 的模板须统一使用 ecs_password。');
        }
      }
    }
    const addresses = new Set(parsed.plan.resources.map((resource) => resource.address));
    for (const mapping of asset.delivery.nodeMapping) {
      if (mapping.resource && !addresses.has(mapping.resource)) {
        throw new Error('交付节点映射引用未知资源：' + mapping.resource);
      }
    }
    return { asset, ...parsed };
  };
  const appendAudit = (row, action, operator, version, checksum, extra = {}) => {
    row.audit.push({ action, operator, version, checksum, at: new Date().toISOString(), ...extra });
  };
  const catalog = {
    list: async () => Object.values(await read()),
    listPublished: async () => Object.values(await read()).flatMap((row) => {
      const release = row.activeVersion && row.releases?.[row.activeVersion];
      return release ? [{ id: row.id, version: row.activeVersion, name: release.name,
        app: release.app, description: release.description, category: release.category,
        prompt: release.prompt, visibility: release.visibility, recommended: release.recommended === true,
        displayOrder: release.displayOrder || 0, regions: (release.regions || []).map(({ region }) => region),
        updatedAt: row.updatedAt || '' }] : [];
    }).sort((a, b) =>
      a.displayOrder - b.displayOrder ||
      String(b.updatedAt).localeCompare(String(a.updatedAt)) ||
      a.name.localeCompare(b.name, 'zh-CN')),
    validate,
    save: (input, expectedRevision) => mutate((catalog) => {
      const draft = normalize(input);
      const now = new Date().toISOString();
      const row = own(catalog, draft.id) ? catalog[draft.id] : { id: draft.id, releases: {}, audit: [], activeVersion: null, revision: 0, draftStatus: 'draft', testRecords: [] };
      if (expectedRevision != null && expectedRevision !== row.revision) {
        throw new Error('并发冲突：草稿已被他人更新，请刷新后重试');
      }
      catalog[draft.id] = { ...row, draft, updatedAt: now, revision: row.revision + 1, draftStatus: 'draft' };
      return catalog[draft.id];
    }),
    submitReview: (id, operator) => mutate(async (catalog) => {
      const row = own(catalog, id) && catalog[id];
      if (!row?.draft) throw new Error('请先保存草稿。');
      await validate(row.draft);
      row.draftStatus = 'pending';
      row.updatedAt = new Date().toISOString();
      appendAudit(row, 'submit_review', operator, row.draft.version, row.draft.checksum);
      return row;
    }),
    review: (id, decision, operator) => mutate((catalog) => {
      const row = own(catalog, id) && catalog[id];
      if (!row?.draft) throw new Error('请先保存草稿。');
      if (row.draftStatus !== 'pending') throw new Error('草稿当前不在待审核状态。');
      if (decision === 'approve') {
        row.draftStatus = 'approved';
        appendAudit(row, 'review_approve', operator, row.draft.version, row.draft.checksum);
      } else if (decision === 'reject') {
        row.draftStatus = 'draft';
        appendAudit(row, 'review_reject', operator, row.draft.version, row.draft.checksum);
      } else {
        throw new Error('审核决定须为 approve 或 reject。');
      }
      row.updatedAt = new Date().toISOString();
      return row;
    }),
    previewDraft: async (id) => {
      const catalog = await read();
      const row = own(catalog, id) && catalog[id];
      if (!row?.draft) throw new Error('请先保存草稿。');
      return { id: row.id, revision: row.revision ?? 0, checksum: row.draft.checksum, draft: row.draft };
    },
    recordTest: (id, { revision, attestation }, operator) => mutate(async (catalog) => {
      const row = own(catalog, id) && catalog[id];
      if (!row?.draft) throw new Error('请先保存草稿。');
      if (!Number.isInteger(revision) || revision !== row.revision) throw new Error('测试执行与当前草稿 revision 不一致。');
      if (typeof verifyTestAttestation !== 'function') throw new Error('隔离测试执行器未接入，拒绝登记测试结果。');
      const verified = await verifyTestAttestation({ id, revision, checksum: row.draft.checksum, draft: structuredClone(row.draft), attestation });
      if (!verified || !['pass', 'fail'].includes(verified.result) ||
          typeof verified.runId !== 'string' || !verified.runId ||
          typeof verified.evidenceChecksum !== 'string' || !/^[a-f0-9]{64}$/.test(verified.evidenceChecksum) ||
          verified.revision !== revision || verified.checksum !== row.draft.checksum) {
        throw new Error('隔离测试执行器未提供与当前草稿摘要绑定的可验证结果。');
      }
      const result = verified.result;
      row.testRecords.push({ revision, checksum: row.draft.checksum, result, verified: true,
        runId: verified.runId, evidenceChecksum: verified.evidenceChecksum,
        environment: String(verified.environment || '').slice(0, 80), at: new Date().toISOString(), operator });
      row.updatedAt = new Date().toISOString();
      appendAudit(row, 'record_test', operator, row.draft.version, row.draft.checksum, { result });
      return row;
    }),
    publish: (id, operator, options = {}) => mutate(async (catalog) => {
      const row = own(catalog, id) && catalog[id];
      if (!row?.draft) throw new Error('请先保存草稿。');
      if (own(row.releases, row.draft.version)) throw new Error('该发布版本已存在，请填写新版本。');
      const { asset, ...parsed } = await validate(row.draft);
      row.releases[asset.version] = { ...asset, ...parsed };
      row.activeVersion = asset.version;
      row.draftStatus = 'published';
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
    rollback: (id, version, operator) => mutate((catalog) => {
      const row = own(catalog, id) && catalog[id];
      if (!row) throw new Error('方案不存在。');
      if (!own(row.releases, version)) throw new Error('回退版本不存在。');
      const from = row.activeVersion;
      row.activeVersion = version;
      row.updatedAt = new Date().toISOString();
      appendAudit(row, 'rollback', operator, version, row.releases[version].checksum, { from, to: version });
      return row;
    }),
    resolve: async (id, version, region) => {
      if (!solutionId.test(id || '') || (version && !versionId.test(version))) return null;
      const catalog = await read();
      const row = own(catalog, id) && catalog[id];
      if (!row?.activeVersion) return null;
      const release = row.releases[version || row.activeVersion];
      if (!release) return null;
      const asset = regionArtifactOf(release, region);
      if (!asset) return null;
      const parsed = await verifyTemplate(asset, fetcher);
      return { ...asset, ...parsed };
    },
    inspectTemplate: async (input) => (await inspectLightTemplate(input, fetcher)).summary,
    saveLight: async (input) => {
      const solutionName = strictText(input?.name, 160, '方案名称');
      if (!solutionName) throw new Error('请填写方案名称。');
      const category = strictText(input?.category, 160, '方案分类');
      const description = strictText(input?.description, 2500, '方案简介');
      if (!description) throw new Error('请填写方案简介。');
      const solutionPrompt = strictText(input?.prompt, 1000, '用户预置提示词');
      if (!solutionPrompt) throw new Error('请填写用户预置提示词。');
      const detailUrl = httpsUrl(input?.detailUrl, '官网详情页地址');
      const recommended = booleanOf(input?.recommended, '首页推荐');
      const displayOrder = Number(input?.displayOrder ?? 0);
      if (!Number.isInteger(displayOrder) || displayOrder < 0 || displayOrder > 9999) {
        throw new Error('推荐顺序须为 0–9999 的整数。');
      }
      if (!Array.isArray(input?.regions) || !input.regions.length) throw new Error('请至少添加一个部署区域。');
      if (input.regions.length > 50) throw new Error('部署区域最多 50 个。');
      const seenRegions = new Set();
      const currentCatalog = await read();
      const requestedId = strictText(input?.id, 64, '方案 ID');
      if (requestedId && !solutionId.test(requestedId)) throw new Error('方案 ID 无效。');
      const id = requestedId || lightSolutionId(solutionName);
      const existing = own(currentCatalog, id) && currentCatalog[id];
      if (requestedId && !existing) throw new Error('待编辑方案不存在。');
      if (!requestedId && existing) throw new Error('同名方案已存在，请从方案列表进入编辑。');

      const preparedRegions = [];
      const userVariables = new Set();
      for (const regionInput of input.regions) {
        const region = strictText(regionInput?.region, 32, '部署区域');
        if (!REGION_ID.test(region)) throw new Error('请选择有效的部署区域。');
        if (seenRegions.has(region)) throw new Error('部署区域不能重复。');
        seenRegions.add(region);
        const inspected = await inspectLightTemplate({ ...regionInput, region }, fetcher);
        const expectedChecksum = strictText(regionInput?.expectedChecksum, 64, '模板校验值').toLowerCase();
        if (expectedChecksum && expectedChecksum !== inspected.checksum) {
          throw new Error(`区域 ${region} 的模板在读取后发生变化，请重新读取模板。`);
        }
        const managed = await importManagedTemplate({
          dir,
          name: inspected.templateFileName,
          bytes: inspected.bytes
        });
        preparedRegions.push({
          region,
          templateUrl: managed.templateUrl,
          checksum: managed.checksum,
          output: inspected.output,
          epsVar: inspected.epsVar
        });
        for (const name of inspected.userVariables) userVariables.add(name);
      }

      const firstRegion = preparedRegions[0];
      const previous = existing?.draft || {};
      const regionSummary = preparedRegions.map(({ region }) => region).join('、');
      const version = existing
        ? (previous.version && !own(existing.releases, previous.version) ? previous.version : nextReleasedVersion(existing))
        : '1.0.0';
      const defaults = lightDefaults(solutionName, solutionPrompt, firstRegion.output, regionSummary);
      const previousPrompts = Array.isArray(previous.presetPrompts) ? previous.presetPrompts : [];
      const startPrompt = previousPrompts.find((item) => item?.id === 'start') || defaults.presetPrompts[0];
      const draft = {
        ...defaults,
        ...previous,
        id,
        version,
        name: solutionName,
        app: previous.app || solutionName,
        category,
        description,
        detailUrl,
        prompt: solutionPrompt,
        skill: previous.skill || `${solutionName} 是固定 Terraform 方案。支持区域 ${regionSummary}；访问地址以 Terraform Outputs 为准。`,
        epsVar: preparedRegions.every((item) => item.epsVar === firstRegion.epsVar) ? firstRegion.epsVar : 'none',
        output: firstRegion.output,
        userVariables: [...userVariables],
        presetPrompts: [
          {
            ...startPrompt,
            id: 'start',
            label: '开始使用',
            prompt: solutionPrompt,
            stages: ['plan', 'select', 'deliver', 'use', 'ops']
          },
          ...previousPrompts.filter((item) => item?.id !== 'start')
        ],
        templateUrl: firstRegion.templateUrl,
        checksum: firstRegion.checksum,
        regions: preparedRegions,
        visibility: 'public',
        recommended,
        displayOrder
      };
      return catalog.save(draft, input.revision);
    },
    registerLight: async ({ name, prompt, templateName, templateBytes }) => {
      const solutionName = strictText(name, 160, 'name');
      if (!solutionName) throw new Error('请填写方案名称。');
      const solutionPrompt = strictText(prompt, 1000, 'prompt');
      if (!solutionPrompt) throw new Error('请填写预置提示词。');
      const solutionTemplateName = strictText(templateName, 128, 'templateName');
      if (!(templateBytes instanceof Uint8Array) || !templateBytes.length) {
        throw new Error('请上传 Terraform 模板文件。');
      }

      const bytes = Buffer.from(templateBytes);
      const checksum = hash(bytes);
      const id = lightSolutionId(solutionName);
      const currentCatalog = await read();
      const existing = own(currentCatalog, id) && currentCatalog[id];
      if (existing?.activeVersion) {
        const active = existing.releases?.[existing.activeVersion];
        if (active?.checksum === checksum && active?.prompt === solutionPrompt) return existing;
      }

      const files = filesOf(
        new URL('https://light-registration.invalid/' + encodeURIComponent(solutionTemplateName)),
        bytes,
      );
      const { variables, outputs } = templateDefinitions(files);
      const region = templateRegion(files);
      const epsVar = variables.has('enterprise_project_id') ? 'enterprise_project_id' : 'none';
      const output = preferredOutput(outputs);
      const version = nextSemver(existing?.activeVersion || existing?.draft?.version);
      const maxDisplayOrder = Math.max(0, ...Object.values(currentCatalog)
        .map((row) => Number(row.draft?.displayOrder ?? 0)));
      const draft = {
        id,
        version,
        name: solutionName,
        ...lightDefaults(solutionName, solutionPrompt, output, region),
        output,
        userVariables: lightUserVariables(variables, epsVar),
        regions: [{ region, templateUrl: '', checksum: '' }],
        displayOrder: maxDisplayOrder >= 9999 ? 0 : maxDisplayOrder + 1,
      };
      draft.epsVar = epsVar;
      parseTemplateFiles(files, draft);

      const managed = await importManagedTemplate({ dir, name: solutionTemplateName, bytes });
      draft.templateUrl = managed.templateUrl;
      draft.checksum = managed.checksum;
      draft.regions = [{ region, templateUrl: managed.templateUrl, checksum: managed.checksum }];
      await catalog.save(draft);
      return catalog.publish(id, 'admin');
    }
  };
  return catalog;
}

export const defaultCatalogDir = () => path.join(os.homedir(), '.aishell', 'solution-catalog');
