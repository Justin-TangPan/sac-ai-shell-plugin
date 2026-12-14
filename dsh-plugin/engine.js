// engine.js — AI 商用部署工作台业务引擎（纯 ESM，无 Cordis 依赖，可独立单测）。
//
// PRD 核心规则（全部在引擎层强制）：
//  §3.1 固定 RFS 模板：参数白名单（SCHEMA），AI 不可增删资源/改拓扑；
//  §3.2 配置/询价/校验同一份状态；参数变化 → 原报价立即失效，必须重新询价；
//  §3.3 历史会话与方案实例完全解耦：删除会话不触碰实例；
//  §3.4 部署守卫：确认 + 有效报价 + 校验通过 + 幂等（防重复提交/扣费）；
//  §3.5 任务在 Host 进程推进并持久化：页面刷新不中断；失败先查真实状态再决定重试；
//  §6.2 可重试故障（超时）与需工单故障（VPC/名称冲突）区分，不自动越权删除/重建；
//  §7   卸载需双重确认；已卸载记录保留、访问地址失效。
// 全部外部云能力为 Mock（mock:true 标识），真实接入见 docs/engineering/外部接口适配说明.md。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BUILTIN_SOLUTIONS } from './solutions.js';
import { parameterValueAllowed, fieldLabel, fieldHelp, redactConfig, redactValue } from './parameter-schema.js';

export const uid = (p) => `${p}-${crypto.randomBytes(5).toString('hex')}`;
const nowIso = () => new Date().toISOString();

export const SOLUTION = BUILTIN_SOLUTIONS['sol-dsh']; // 兼容导出：单方案时代入口；资产数据源已迁移 solutions.js 注册表

export const RFS_STEPS = Object.freeze([
  { name: '创建网络与安全组', detail: 'VPC / 安全组' },
  { name: '创建云服务器', detail: 'Flexus 云服务器' },
  { name: '配置磁盘与公网访问', detail: 'EVS / EIP' },
  { name: '安装 DeepSeek Harness', detail: '容器及应用初始化' },
  { name: '应用健康检查', detail: '生成访问入口' }
]);

// ================= AI 动态设计方案（V0.3 主场景：AI 设计 → 客户选择 → 面板联动） =================
/** 允许 AI 设计中引用的产品类型（结构校验白名单；价格一律由引擎模拟定价，AI 不得自带价格）。 */
export const PRODUCT_TYPES = Object.freeze({
  ecs: { label: '云服务器', category: 'compute' },
  evs: { label: '云硬盘', category: 'storage' },
  eip: { label: '弹性公网IP', category: 'network' },
  vpc: { label: 'VPC/子网', category: 'network' },
  sg: { label: '安全组', category: 'security' },
  rds: { label: '云数据库', category: 'database' },
  dcs: { label: '缓存', category: 'database' },
  elb: { label: '弹性负载均衡', category: 'network' },
  nat: { label: 'NAT网关', category: 'network' },
  cce: { label: '云容器引擎', category: 'compute' },
  obs: { label: '对象存储', category: 'storage' }
});

/** 模拟定价规则（离线版；真实化替换为 BSS 询价，见外部接口适配说明）。 */
function mockUnitPrice(type, spec, count) {
  const n = Number(count) || 1;
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  switch (type) {
    case 'ecs': {
      const m = String(spec || '').match(/(\d+)\s*核\s*(\d+)\s*G/i);
      if (m) return (num(m[1], 2) * 12 + num(m[2], 4) * 4) * n; // 模拟：每核12元 + 每GB 4元
      return 60 * n;
    }
    case 'cce': return 120 * n;
    case 'evs': {
      const m = String(spec || '').match(/(\d+)\s*G/i);
      return (m ? num(m[1], 40) : 40) * 0.3 * n;
    }
    case 'obs': return 12 * n;
    case 'eip': {
      const m = String(spec || '').match(/(\d+)\s*M/i);
      return (m ? num(m[1], 3) : 3) * 8 * n;
    }
    case 'rds': return 100 * n;
    case 'dcs': return 60 * n;
    case 'elb': return 50 * n;
    case 'nat': return 80 * n;
    case 'vpc': case 'sg': return 0 * n;
    default: return 30 * n;
  }
}
const CATEGORY_LABELS = Object.freeze({ compute: '计算', storage: '存储', network: '网络', security: '安全', database: '数据库' });

/** BOM → 引擎模拟定价（统一入口：固定方案与动态方案共用；真实化替换为 BSS 询价适配器）。 */
function priceOfResources(resources) {
  const items = (resources || []).map((r) => {
    const unit = mockUnitPrice(r.type, r.spec, r.count);
    const approx = !['ecs', 'evs', 'eip', 'vpc', 'sg'].includes(r.type);
    return { name: `${r.label || r.type} ${r.name}${r.spec ? ' · ' + r.spec : ''}${r.count > 1 ? ' ×' + r.count : ''}`, type: r.type, unit, amount: unit.toFixed(2), approx };
  });
  const total = items.reduce((s, it) => s + Number(it.unit), 0);
  return { items, total: total.toFixed(2), unit: '元 / 月（模拟估算）', mock: true };
}

// —— Terraform 文本解析（固定方案核心：真实解析 HCL，不虚构资源） ——
/** resource type 字符串 → 产品类型映射（华为云 provider 常见命名）。 */
function mapResourceType(tfType) {
  const t = String(tfType || '').toLowerCase();
  if (t.includes('compute_instance') || t === 'huaweicloud_ecs_instance') return 'ecs';
  if (t.includes('evs') || t.includes('disk')) return 'evs';
  if (t.includes('eip') || t.includes('vpc_bandwidth')) return 'eip';
  if (t.includes('elb') || t.includes('lb')) return 'elb';
  if (t.includes('nat')) return 'nat';
  if (t.includes('rds')) return 'rds';
  if (t.includes('dcs') || t.includes('redis')) return 'dcs';
  if (t.includes('cce') || t.includes('cluster')) return 'cce';
  if (t.includes('obs') || t.includes('bucket')) return 'obs';
  if (t.includes('vpc') || t.includes('subnet')) return 'vpc';
  if (t.includes('security_group') || t.includes('sg')) return 'sg';
  return null; // 未知类型 → 'other'（引擎仍计数，面板如实展示）
}
/** 从 Terraform 文本提取 variables/resources/outputs（正则块级解析；复杂语法由真实化 hcl2-parser 替换）。 */
export function parseTerraform(src) {
  const text = String(src || '');
  const variables = [];
  const vRe = /variable\s+"([\w-]+)"\s*\{([\s\S]*?)\n\}/g;
  let m;
  while ((m = vRe.exec(text)) !== null) {
    const body = m[2];
    const dm = body.match(/default\s*=\s*(?:"([^"]*)"|'([^']*)'|(-?\d+(?:\.\d+)?)|true|false|null)/);
    const descM = body.match(/description\s*=\s*(?:"([^"]*)"|'([^']*)')/);
    variables.push({
      name: m[1],
      default: dm ? (dm[1] ?? dm[2] ?? (dm[3] !== undefined ? Number(dm[3]) : dm[0].includes('true') ? true : dm[0].includes('false') ? false : null)) : null,
      required: !dm,
      description: descM ? (descM[1] ?? descM[2]) : ''
    });
  }
  const resources = [];
  const rRe = /resource\s+"([\w-]+)"\s+"([\w-]+)"/g;
  while ((m = rRe.exec(text)) !== null) {
    resources.push({ tfType: m[1], name: m[2], type: mapResourceType(m[1]) || 'other' });
  }
  const outputs = [];
  const oRe = /output\s+"([\w-]+)"\s*\{([\s\S]*?)\n\}/g;
  while ((m = oRe.exec(text)) !== null) {
    const descM = m[2].match(/description\s*=\s*(?:"([^"]*)"|'([^']*)')/);
    outputs.push({ name: m[1], description: descM ? (descM[1] ?? descM[2]) : '' });
  }
  return { variables, resources, outputs };
}
/** 动态方案 → 可执行 Terraform（R2：provider/变量/资源/输出完整结构；真实化前作为版本快照存档，terraform validate 由外部校验）。 */
export function renderHclSnapshot(d) {
  const tfTypeOf = (t) => ({
    ecs: 'huaweicloud_compute_instance', evs: 'huaweicloud_evs', eip: 'huaweicloud_vpc_eip',
    vpc: 'huaweicloud_vpc', sg: 'huaweicloud_security_group', rds: 'huaweicloud_rds_instance',
    dcs: 'huaweicloud_dcs_instance', elb: 'huaweicloud_elb_loadbalancer', nat: 'huaweicloud_nat_gateway',
    cce: 'huaweicloud_cce_cluster', obs: 'huaweicloud_obs_bucket'
  }[t] || `huaweicloud_${t}_resource`);
  const specOf = (r) => String(r.spec || '');
  const lines = [
    '# 由解决方案实践工作台生成（动态方案 Terraform 快照 · 模拟环境）',
    `# 方案：${d.name}${d.description ? ' — ' + d.description : ''}`,
    'terraform {',
    '  required_providers {',
    '    huaweicloud = { source = "huaweicloud/huaweicloud" }',
    '  }',
    '}',
    '',
    'provider "huaweicloud" {',
    `  region = "${d.region}"`,
    '}',
    '',
    `variable "region" {`,
    `  description = "部署区域"`,
    `  default     = "${d.region}"`,
    '}',
    ''
  ];
  for (const r of d.resources) {
    const tf = tfTypeOf(r.type);
    lines.push(`resource "${tf}" "${r.name.replace(/[^\w]/g, '_')}" {`);
    if (r.type === 'ecs') {
      const m = specOf(r).match(/(\d+)\s*核\s*(\d+)\s*G/i);
      lines.push(`  name              = "${r.name}"`);
      if (m) lines.push(`  # 规格 ${r.spec}（映射 flavor 需按区域实际售卖选择，真实化接入 ECS 规格查询）`);
      lines.push(`  count             = ${r.count}`);
      lines.push('  image_id          = var.image_id');
    } else if (r.type === 'evs') {
      const m = specOf(r).match(/(\d+)\s*G/i);
      lines.push(`  name = "${r.name}"`);
      if (m) lines.push(`  size = ${m[1]}`);
    } else if (r.type === 'eip') {
      const m = specOf(r).match(/(\d+)\s*M/i);
      lines.push(`  name = "${r.name}"`);
      if (m) lines.push(`  bandwidth = ${m[1]}`);
    } else {
      lines.push(`  name = "${r.name}"`);
      if (r.spec) lines.push(`  # 规格：${r.spec}（按产品实际属性展开）`);
    }
    lines.push('}');
    lines.push('');
  }
  lines.push('output "app_url" {');
  lines.push('  description = "应用访问地址（由资源输出绑定后填充）"');
  lines.push('  value       = "https://app.example"');
  lines.push('}');
  return lines.join('\n');
}
/** 内置离线样例模板（固定方案解析链路的真实测试样本；真实模式从 OBS URL 拉取）。 */
export const SAMPLE_TERRAFORM = [
  'variable "region" {',
  '  description = "部署区域"',
  '  default = "cn-north-4"',
  '}',
  'variable "instance_count" {',
  '  description = "应用节点数量"',
  '  default = 1',
  '}',
  'variable "ecs_password" {',
  '  description = "云服务器密码（无默认，必须由客户提供）"',
  '}',
  'resource "huaweicloud_vpc" "app_vpc" {',
  '  name = "hermes-vpc"',
  '  cidr = "192.168.0.0/16"',
  '}',
  'resource "huaweicloud_security_group" "app_sg" {',
  '  name = "hermes-sg"',
  '}',
  'resource "huaweicloud_compute_instance" "app_server" {',
  '  name = "hermes-server"',
  '  flavor = "c7.large.2"',
  '  count = var.instance_count',
  '}',
  'resource "huaweicloud_evs" "system_disk" {',
  '  name = "hermes-disk"',
  '  size = 40',
  '}',
  'resource "huaweicloud_vpc_eip" "public_eip" {',
  '  bandwidth = 5',
  '}',
  'output "app_url" {',
  '  description = "应用访问地址"',
  '  value = "https://hermes.example.com"',
  '}'
].join('\n');

export const FAULTS = Object.freeze({
  timeout: { step: 1, code: 'REQUEST_TIMEOUT', message: '创建云服务器失败：模拟临时接口超时（REQUEST_TIMEOUT）', retriable: true },
  vpc: { step: 0, code: 'DEMO_VPC_CONFLICT', message: '创建网络与安全组失败：VPC 网段与现有网络冲突（DEMO_VPC_CONFLICT）', retriable: false },
  name: { step: 1, code: 'DEMO_NAME_CONFLICT', message: '创建云服务器失败：资源名称冲突（DEMO_NAME_CONFLICT）', retriable: false }
});
export const TICKET_URL = 'https://console.huaweicloud.com/ticket/';

const secretFieldValue = (schema, key, value) => {
  if (!value) return '';
  return crypto.createHash('sha256').update(`${key}:${String(value)}`).digest('hex');
};

const resourceFingerprintOf = (sol, cfg) => Object.keys(sol.schema).sort()
  .filter((k) => sol.schema[k]?.type !== 'secret')
  .map((k) => `${k}=${cfg[k]}`).join('|');

const fingerprintOf = (sol, cfg) => Object.keys(sol.schema).sort().map((k) => {
  const field = sol.schema[k];
  const value = field?.type === 'secret' ? secretFieldValue(sol.schema, k, cfg[k]) : cfg[k];
  return `${k}=${value}`;
}).join('|');

const sanitizePersistedConfig = (schema, config) => {
  const out = {};
  for (const [key, value] of Object.entries(config || {})) {
    if (schema?.[key]?.type !== 'secret') out[key] = value;
  }
  return out;
};

const safeQuoteRecord = (sol, quote) => ({
  ...quote,
  config: sanitizePersistedConfig(sol.schema, quote.config)
});

const sanitizeConversationPersist = (solOfConversation, conversation) => ({
  ...conversation,
  config: sanitizePersistedConfig(solOfConversation?.schema || {}, conversation.config)
});

function clearSecretValues(c, persistAfter = false) {
  if (!c?.release?.schema) return;
  for (const [key, field] of Object.entries(c.release.schema)) {
    if (field?.type === 'secret') delete c.config?.[key];
  }
  if (persistAfter) persistSoon();
}

const fail = (code, message, data) => (data !== undefined ? { ok: false, error: { code, message }, data } : { ok: false, error: { code, message } });

export function createEngine(options = {}) {
  const opts = {
    dataFile: options.dataFile || null,
    stepMs: options.stepMs || 1350,
    quoteTtlMin: options.quoteTtlMin || 30,
    sessionLimit: options.sessionLimit || 100,
    mode: options.mode || 'mock',
    solutions: options.solutions || BUILTIN_SOLUTIONS,
    defaultSolutionId: options.defaultSolutionId || 'sol-dsh',
    onEvent: options.onEvent || null,
    // 真实适配器（mode='real' 时必填；缺失或调用失败→明确报错，不回落 mock——红线：不得冒充真实结果）
    adapters: options.adapters || null,
    // V1.2：RFS 受控执行通道。真实部署/卸载不得回落本地 Terraform 或通用 OpenAPI 写入。
    deployChannel: options.deployChannel || null,
    // 固定发布方案只读预检通道；与 mock 动态方案隔离，不提供任何云写能力。
    publishedValidate: options.publishedValidate || null
  };
  const isReal = () => opts.mode === 'real';
  const realAdapters = () => {
    if (!isReal()) return null;
    return opts.adapters || {};
  };

  const db = { conversations: new Map(), quotes: new Map(), tasks: new Map(), instances: new Map(), removedInstanceIds: new Set(), designs: new Map(), nextInstance: 1, sessionSeq: 0 };
  const timers = new Map();      // taskId -> interval
  const armedFaults = new Map(); // conversationId -> 'timeout'|'vpc'|'name'
  const solutions = opts.solutions;
  const solOf = (c) => c?.release ?? (Object.hasOwn(solutions, c?.solutionId) ? solutions[c.solutionId] : undefined) ?? solutions[opts.defaultSolutionId] ?? Object.values(solutions)[0];
  // 业务埋点出口（V2.6 字典）：埋点异常绝不阻断业务（AN-03）
  const ev = (name, extra = {}, c = null) => {
    try {
      const base = c ? { solution_id: solOf(c).id, asset_version: solOf(c).assetVersion || null, session_id: c.id, stage: c.stage } : {};
      opts.onEvent?.({ name, extra: { ...base, ...extra } });
    } catch { /* ignore */ }
  };

  // —— 持久化（原子写）——
  let persistScheduled = false;
  function persist() {
    if (!opts.dataFile) return;
    try {
      fs.mkdirSync(path.dirname(opts.dataFile), { recursive: true });
      const conversations = [...db.conversations.values()].map((conversation) =>
        sanitizeConversationPersist(conversation.release || conversation.solutionId
          ? solOf(conversation)
          : null, conversation));
      const quotes = [...db.quotes.values()].map((quote) => {
        const conversation = db.conversations.get(quote.conversationId);
        const sol = conversation ? solOf(conversation) : null;
        if (!sol?.schema) return {
          ...quote,
          config: sanitizePersistedConfig({}, quote.config)
        };
        return safeQuoteRecord(sol, quote);
      });
      const doc = {
        v: 1, mode: opts.mode,
        conversations,
        quotes,
        tasks: [...db.tasks.values()].map((task) => {
          const taskConversation = db.conversations.get(task.conversationId);
          const taskSol = taskConversation ? solOf(taskConversation) : null;
          return {
            ...task,
            config: sanitizePersistedConfig(taskSol?.schema || {}, task.config)
          };
        }),
        instances: [...db.instances.values()].map((instance) => {
          const instanceConversation = db.conversations.get(instance.conversationId);
          const instanceSol = instanceConversation ? solOf(instanceConversation) : null;
          return {
            ...instance,
            deployedConfig: sanitizePersistedConfig(instanceSol?.schema || {}, instance.deployedConfig)
          };
        }),
        removedInstanceIds: [...db.removedInstanceIds],
        designs: [...db.designs.values()],
        nextInstance: db.nextInstance, sessionSeq: db.sessionSeq
      };
      const tmp = opts.dataFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(doc), 'utf8');
      fs.renameSync(tmp, opts.dataFile);
    } catch { /* 持久化失败不阻断业务；下次变更重试 */ }
  }
  function persistSoon() {
    if (persistScheduled || !opts.dataFile) return;
    persistScheduled = true;
    setTimeout(() => { persistScheduled = false; persist(); }, 50).unref?.();
  }
  function load() {
    if (!opts.dataFile || !fs.existsSync(opts.dataFile)) return false;
    try {
      const doc = JSON.parse(fs.readFileSync(opts.dataFile, 'utf8'));
      for (const c of doc.conversations || []) { if (!c.solutionId) c.solutionId = opts.defaultSolutionId; c.draft ??= false; db.conversations.set(c.id, c); }
      for (const d of doc.designs || []) db.designs.set(d.id, d);
      for (const q of doc.quotes || []) db.quotes.set(q.id, q);
      for (const t of doc.tasks || []) db.tasks.set(t.id, t);
      for (const i of doc.instances || []) db.instances.set(i.id, i);
      for (const id of doc.removedInstanceIds || []) if (typeof id === 'string') db.removedInstanceIds.add(id);
      for (const c of db.conversations.values()) {
        const sol = solOf(c);
        c.config = sanitizePersistedConfig(sol.schema, c.config);
      }
      for (const q of db.quotes.values()) {
        const c = db.conversations.get(q.conversationId);
        const sol = c ? solOf(c) : null;
        if (sol?.schema) {
          q.config = sanitizePersistedConfig(sol.schema, q.config);
          q.configFingerprint = resourceFingerprintOf(sol, { ...(sol.defaults || {}), ...(q.config || {}) });
        }
      }
      db.nextInstance = doc.nextInstance || db.instances.size + 1;
      db.sessionSeq = doc.sessionSeq || db.conversations.size;
      setTimeout(() => persistSoon(), 0);
      return true;
    } catch { return false; }
  }

  // —— 会话记录辅助 ——
  const getConv = (id) => db.conversations.get(id);
  const msg = (c, content, kind = 'text') => { c.messages.push({ seq: c.messages.length + 1, role: 'assistant', kind, content, at: nowIso() }); };
  const trace = (c, title, detail = '模拟') => { c.trace.push({ at: nowIso(), title, detail }); };
  const touch = (c) => { c.updatedAt = nowIso(); };
  const markUsed = (c) => { c.draft = false; };

  const activeTaskOf = (c) => (c.activeTaskId ? db.tasks.get(c.activeTaskId) : null);
  const instanceOf = (c) => (c.instanceId ? db.instances.get(c.instanceId) : null);
  const designOf = (c) => (c?.designId ? db.designs.get(c.designId) || null : null);

  const instanceState = (i) => i.state === 'uninstalled' ? 'uninstalled' : i.cleanup?.status === 'running' ? 'deleting' : ['stack_missing', 'query_failed'].includes(i.cloudCheck?.status) ? 'unknown' : i.state;
  function statusOf(c) {
    if (c.rfsProgress?.status === 'running') return '部署中';
    if (c.rfsProgress?.status === 'failed') return '部署失败';
    if (!c.rfsProgress && c.rfsSubmission?.status === 'submitting') return '提交中';
    if (!c.rfsProgress && c.rfsSubmission?.status === 'rejected') return '提交未通过';
    const instance = instanceOf(c);
    if (instance?.cleanup?.status === 'running') return '卸载中';
    if (instance?.cleanup?.status === 'failed') return '卸载失败';
    if (instance?.simulated === false && instanceState(instance) === 'unknown') return '云端状态待核验';
    if (instance?.simulated === false) return instance.state === 'uninstalled' ? '已卸载' : '部署成功';
    const t = activeTaskOf(c);
    if (t) {
      if (t.status === 'running') return '部署中';
      if (t.status === 'succeeded') return instanceOf(c)?.state === 'uninstalled' ? '已卸载' : '部署成功';
      if (t.status === 'failed') return instanceOf(c)?.state === 'uninstalled' ? '已卸载' : '部署失败';
    }
    return '未部署';
  }
  const locked = (c) => {
    if (c.rfsSubmission?.status === 'submitting' && !c.rfsProgress) return true;
    if (c.rfsProgress?.status === 'running') return true;
    if (instanceOf(c)?.simulated === false && instanceOf(c)?.state !== 'uninstalled') return true;
    const t = activeTaskOf(c);
    if (t && (t.status === 'running')) return true;
    return !!(t && t.status === 'succeeded' && instanceOf(c)?.state === 'running');
  };
  const validQuoteOf = (c) => {
    const q = c.activeQuoteId ? db.quotes.get(c.activeQuoteId) : null;
    if (!q || q.status !== 'valid') return null;
    if (new Date(q.expiresAt).getTime() < Date.now()) { q.status = 'stale'; persistSoon(); return null; }
    return q;
  };

  // —— 公共视图（供工具结果与面板渲染）——
  /** 方案视图：分组资源（架构）+ 价格明细（AI 设计方案）。 */
  function designView(d) {
    const groups = {};
    for (const r of d.resources) {
      const cat = r.category || 'compute';
      (groups[cat] = groups[cat] || { label: CATEGORY_LABELS[cat] || cat, items: [] }).items.push(r);
    }
    return {
      id: d.id, name: d.name, description: d.description, region: d.region, topology: d.topology,
      type: d.type || null, scenario: d.scenario || '', value: d.value || '', deliveryNotes: d.deliveryNotes || '',
      templateHash: d.templateHash || null, templateSource: d.templateSource || null,
      architecture: Object.values(groups),
      price: d.price, createdAt: d.createdAt
    };
  }
  function viewOf(c) {
    const sol = solOf(c);
    const q = c.activeQuoteId ? db.quotes.get(c.activeQuoteId) : null;
    const t = activeTaskOf(c);
    const inst = instanceOf(c);
    const stepsDef = t ? stepsOf(c) : null;
    const steps = t ? stepsDef.map((s, i) => ({
      name: s.name, detail: s.detail,
      status: i < t.currentStep ? 'done' : t.status === 'failed' && i === t.currentStep ? 'err' : t.status === 'running' && i === t.currentStep ? 'run' : 'wait'
    })) : null;
    return {
      mode: c.release ? 'published' : opts.mode,
      solution: { id: sol.id, name: sol.name, templateId: sol.templateId, templateName: sol.templateName, assetVersion: sol.assetVersion || null, published: !!c.release, draftPreview: !!c.release?.draftPreview, previewOnly: !!sol.previewOnly, plan: c.release?.plan || null, summary: sol.summary, topology: sol.topology, description: sol.description || '', usage: sol.usage || '', presetPrompts: sol.presetPrompts || [], delivery: sol.delivery && typeof sol.delivery === 'object' ? sol.delivery : null, region: sol.region || null, regions: sol.regions || [] },
      design: (c.designId && db.designs.get(c.designId)) ? designView(db.designs.get(c.designId)) : null,
      conversation: { id: c.id, name: c.name, stage: c.stage, status: statusOf(c), createdAt: c.createdAt, updatedAt: c.updatedAt, archived: !!c.archived, deleted: !!c.deleted, draft: !!c.draft, redeployedFrom: c.redeployedFrom || null, solutionId: c.solutionId || opts.defaultSolutionId, dshSessionId: c.dshSessionId || null, configVersion: c.configVersion || 1 },
      config: redactConfig(sol.schema, c.config), configLocked: locked(c),
      quote: q ? { id: q.id, status: q.status, total: q.total, unit: q.unit, items: q.items, expiresAt: q.expiresAt, real: !!q.real } : null,
      validation: c.validation || { ok: !c.release, errors: [], checkedAt: null },
      rfsSubmission: c.rfsSubmission || null,
      previousDeployments: (c.rfsHistory || []).slice(-5),
      task: c.rfsProgress || (t ? {
        id: t.id, status: t.status, currentStep: t.currentStep, steps, events: t.events.slice(-30),
        failCode: t.failCode || null, failMessage: t.failMessage || null,
        externalTaskId: t.externalTaskId, stackId: t.stackId, orderId: t.orderId,
        repair: t.repairKey ? { key: t.repairKey, state: t.repairState } : null,
        submittedAt: t.submittedAt, finishedAt: t.finishedAt || null
      } : null),
      instance: inst ? {
        id: inst.id, label: inst.label, state: instanceState(inst), cloudCheck: inst.cloudCheck || null, health: inst.health ?? 'unknown', region: inst.region, spec: inst.spec,
        telemetry: inst.telemetry || null, stackId: inst.stackId || null, stackName: inst.stackName || null, source: inst.source || null,
        cleanup: inst.cleanup || null,
        accessUrl: ['uninstalled', 'unknown'].includes(instanceState(inst)) ? null : inst.accessUrl,
        resources: inst.resources || [], createdAt: inst.createdAt
      } : null,
      trace: c.trace.slice(-20),
      messages: c.messages.slice(-30)
    };
  }

  function ensureSession() {
    const active = [...db.conversations.values()].filter((c) => !c.deleted && !c.archived);
    if (active.length) return active.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    const r = api.newSession({});
    return r.ok ? getConv(r.payload.sessionId) : null;
  }

  // —— 配额/可售预检（Mock 规则）——
  function runValidate(c) {
    const real = realAdapters();
    const publishedValidate = c.release && opts.publishedValidate;
    if (c.release && !(real && real.validate) && !publishedValidate) {
      const errors = [{ code: 'QUOTA_ADAPTER_REQUIRED', message: '固定方案真实预检通道尚未接通。' }];
      c.validation = { ok: false, errors, checkedAt: nowIso(), real: false };
      return c.validation;
    }
    const sol = solOf(c);
    const d = designOf(c);
    const errors = [];
    if (publishedValidate) {
      try {
        const rv = publishedValidate(c, { sol, d });
        if (rv && Array.isArray(rv.errors)) errors.push(...rv.errors);
      } catch (e) {
        errors.push({ code: 'PRECHECK_EVIDENCE_ERROR', message: `真实预检证据读取失败，未知即阻断部署：${e?.message || e}` });
      }
    } else if (real) {
      // 真实模式：走 adapters.validate（index.js 组合 cloudapi.ecsQuotas）；同步签名保持兼容（validate() 的 async 包装处理 adapter 异步）
      if (real.validate) {
        try {
          const rv = real.validate(c, { sol, d });
          if (rv && Array.isArray(rv.errors)) {
            for (const e of rv.errors) errors.push(e);
          }
        } catch (e) {
          errors.push({ code: 'QUOTA_QUERY_FAILED', message: `真实配额查询异常：${e?.message || e}。配额未知时禁止提交部署（红线）。`, advice: '请检查凭据（/wb credstatus）后重新预检。' });
        }
      } else {
        errors.push({ code: 'REAL_ADAPTER_MISSING', message: '真实模式缺少配额适配器（validate）：请在插件 config 中配置 mode=real 并确保适配器已注册。' });
      }
    } else {
      // 模拟模式：演示配额/可售规则
      if (c.config.spec === '16核32GB') {
        errors.push({ code: 'QUOTA_FAIL', message: '当前所选规格所需配额不足（模拟）', advice: '请前往华为云工单系统提交配额提升申请，审批通过后重新预检。' });
      }
      if (c.config.region === '亚太-新加坡' && c.config.billing === '按需计费') {
        errors.push({ code: 'NOT_SELLABLE', message: '当前区域暂不支持所选计费模式（模拟可售校验）', advice: '请切换为包年包月，或选择其他区域。' });
      }
    }
    if (d) {
      for (const r of d.resources) {
        if (!r.name) errors.push({ code: 'DESIGN_INVALID', message: '方案存在未命名资源' });
      }
    } else {
      for (const [k, f] of Object.entries(sol.schema)) {
        if (f?.type !== 'secret' && !parameterValueAllowed(f, c.config[k])) {
          errors.push({ code: 'PARAM_OUT_OF_SCHEMA', message: `参数「${f.label}」的值 ${redactValue(sol.schema, k, c.config[k])} 不在固定模板允许范围内` });
        }
      }
    }
    c.validation = { ok: errors.length === 0, errors, checkedAt: nowIso(), real: !!real || !!publishedValidate };
    trace(c, real || publishedValidate ? '配额与可售预检（真实）' : '配额与可售预检', c.validation.ok ? '通过' : '未通过');
    persistSoon();
    return c.validation;
  }

  // —— 任务推进（Host 侧定时器；真实环境由 RFS 回调/轮询驱动）——
  function stepsOf(c) {
    const sol = c ? solOf(c) : null;
    if (c?.release && sol?.delivery?.nodeMapping?.length > 0) {
      return sol.delivery.nodeMapping.map((m) => ({ name: m.node, detail: m.resource || '' }));
    }
    const d = c ? designOf(c) : null;
    if (!d) return RFS_STEPS;
    // AI 设计方案：按资源清单动态生成执行节点
    const list = d.resources
      .filter((r) => !['vpc', 'sg'].includes(r.type))
      .map((r) => ({ name: `创建${r.label}`, detail: `${r.name}${r.spec ? ' · ' + r.spec : ''}${r.count > 1 ? ' ×' + r.count : ''}` }));
    const net = d.resources.filter((r) => ['vpc', 'sg'].includes(r.type));
    if (net.length) list.unshift({ name: '创建网络与安全组', detail: net.map((r) => r.name).join(' / ') });
    list.push({ name: '应用初始化与配置', detail: '容器及应用初始化' });
    list.push({ name: '应用健康检查', detail: '生成访问入口' });
    return list;
  }
  function tick(taskId) {
    const t = db.tasks.get(taskId);
    if (!t || t.status !== 'running') { stopTimer(taskId); return; }
    const c = getConv(t.conversationId);
    const armed = armedFaults.get(t.conversationId);
    if (armed && FAULTS[armed].step === t.currentStep) {
      armedFaults.delete(t.conversationId);
      return failTask(t, armed);
    }
    const steps = stepsOf(c);
    const step = steps[Math.min(t.currentStep, steps.length - 1)];
    t.currentStep += 1;
    t.events.push({ at: nowIso(), level: 'info', message: `${step.name}：完成` });
    if (c) trace(c, `${step.name}：完成`, step.detail);
    if (t.currentStep >= steps.length) succeedTask(t);
    persistSoon();
  }
  function startTimer(taskId) { stopTimer(taskId); timers.set(taskId, setInterval(() => tick(taskId), opts.stepMs)); }
  function stopTimer(taskId) { const h = timers.get(taskId); if (h) { clearInterval(h); timers.delete(taskId); } }

  function succeedTask(t) {
    stopTimer(t.id);
    t.status = 'succeeded'; t.finishedAt = nowIso();
    const c = getConv(t.conversationId);
    const steps = stepsOf(c);
    const last = steps[steps.length - 1];
    t.events.push({ at: nowIso(), level: 'info', message: `${last?.name ?? '应用健康检查'}：完成` });
    // RFS 输出 → 应用访问地址（PRD §3.5/§7.1）
    const accessUrl = `https://application-${t.stackId.toLowerCase().replace('mock-stack-', 'ins-')}.example`;
    t.events.push({ at: nowIso(), level: 'info', message: `资源栈输出：应用访问地址 ${accessUrl}` });
    ev('deploy_task_status', { task_id: t.externalTaskId, stack_id: t.stackId, state_version: t.currentStep, status: 'success', dedupe_key: `task:${t.id}:success` }, c);
    ev('delivery_ready_result', { task_id: t.externalTaskId, stack_id: t.stackId, result: 'success', dedupe_key: `delivery:${t.id}` }, c);
    const sol = c ? solOf(c) : Object.values(solutions)[0];
    const d = c ? designOf(c) : null;
    const id = `INS-${String(db.nextInstance++).padStart(4, '0')}`;
    const cfg = t.config;
    const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
    const resources = d
      ? d.resources.map((r) => ({ type: r.type, id: `MOCK-${r.type.toUpperCase()}-${suffix}`, name: r.name, detail: [r.spec, r.count > 1 ? `×${r.count}` : null].filter(Boolean).join(' · ') || '—', state: '运行中' }))
      : [
        { type: 'ecs', id: `MOCK-ECS-${suffix}`, name: 'Flexus 云服务器', detail: cfg.spec, state: '运行中' },
        { type: 'evs', id: `MOCK-EVS-${suffix}`, name: '系统盘', detail: `${cfg.disk} GB`, state: '已挂载' },
        { type: 'eip', id: `MOCK-EIP-${suffix}`, name: '弹性公网IP', detail: `${cfg.band} Mbit/s`, state: '已绑定' },
        { type: 'vpc', id: `MOCK-VPC-${suffix}`, name: 'VPC / 安全组', detail: '由固定 RFS 模板创建', state: '已配置' }
      ];
    db.instances.set(id, {
      id, conversationId: t.conversationId, label: c ? c.name : `${sol.name} 实例`,
      region: d ? d.region : cfg.region,
      spec: d ? (d.resources.find((r) => r.type === 'ecs')?.spec || cfg.spec) : cfg.spec,
      disk: cfg.disk, band: cfg.band, designId: d?.id || null,
      solutionId: c?.solutionId || opts.defaultSolutionId,
      solutionVersion: d?.templateHash || 'v1',
      enterpriseProjectId: c?.enterpriseProjectId || null,
      iamProjectId: null, accountId: null,
      state: 'running', health: 'unknown', accessUrl, taskId: t.id, stackId: t.stackId, createdAt: nowIso(), updatedAt: nowIso(),
      resources
    });
    if (c) {
      c.instanceId = id;
      c.stage = 'use'; // 部署成功自动进入应用使用阶段（PRD DP-03）
      msg(c, '<b>部署已完成。</b> 方案应用访问入口已生成（模拟地址）。可在右侧「解决方案实践工作台」打开应用，或使用 solution_instances 工具查看实例。');
      trace(c, '部署任务完成', `实例 ${id} 已交付（模拟）`);
    }
    persistSoon();
  }

  function failTask(t, kind) {
    stopTimer(t.id);
    const def = FAULTS[kind];
    t.status = 'failed'; t.failCode = def.code; t.failMessage = def.message; t.finishedAt = nowIso();
    t.events.push({ at: nowIso(), level: 'error', message: def.message });
    const c = getConv(t.conversationId);
    ev('deploy_task_status', { task_id: t.externalTaskId, stack_id: t.stackId, state_version: t.currentStep, status: 'failed', reason_code: def.code, dedupe_key: `task:${t.id}:failed` }, c);
    ev('diagnosis_result', { task_id: t.externalTaskId, error_category: kind, result: 'simulated', recommended_action: def.retriable ? 'retry' : 'ticket', dedupe_key: `diag:${t.id}:${def.code}` }, c);
    if (def.retriable) {
      const key = uid('r');
      t.repairKey = key; t.repairState = 'pending';
      t.events.push({ at: nowIso(), level: 'info', message: '自动诊断：模拟核查资源状态，未创建云服务器；可从失败节点安全重试' });
      if (c) {
        msg(c, '检测到部署异常（模拟 REQUEST_TIMEOUT）：已核查资源状态，未发现已创建的云服务器。建议保留已完成的网络与安全组，从失败节点重试，不改变规格与模板。等待用户授权后重试。', 'repair');
        trace(c, '部署异常自动诊断', '临时接口超时；等待用户授权');
      }
    } else {
      const info = def.code === 'DEMO_VPC_CONFLICT'
        ? { name: 'VPC 网段冲突', node: '创建网络与安全组' }
        : { name: '资源名称冲突', node: '创建云服务器' };
      t.repairKey = null;
      if (c) {
        msg(c, `检测到 RFS 部署异常 · ${info.name}（模拟 ${def.code}）：失败节点「${info.node}」。无法确认安全的自动修复方式，不自动删除或重建资源。请提交工单（${TICKET_URL}），附上任务编号、区域、失败节点及日志。`, 'repair');
        trace(c, '自动诊断', `${info.name}，建议工单支持`);
      }
    }
    persistSoon();
  }

  // ================= 公共 API =================
  const api = {
    load, viewOf, persist,

    recordInstanceCloudCheck({ instanceId, evidence } = {}) {
      const i = db.instances.get(instanceId);
      if (!i || i.simulated !== false || i.state === 'uninstalled') return false;
      i.cloudCheck = evidence; persistSoon(); return true;
    },

    recordInstanceTelemetry({ instanceId, telemetry } = {}) {
      const i = db.instances.get(instanceId);
      if (!i || i.simulated !== false || i.state === 'uninstalled') return false;
      i.telemetry = telemetry || null;
      if (['pass', 'fail', 'unknown'].includes(telemetry?.health?.status)) i.health = telemetry.health.status;
      const effectiveUrl = telemetry?.health?.checks?.application?.effectiveUrl;
      if (typeof effectiveUrl === 'string' && /^https?:\/\//.test(effectiveUrl)) i.accessUrl = effectiveUrl;
      i.updatedAt = nowIso();
      persistSoon();
      return true;
    },

    recordRfsCleanup({ instanceId, status, message } = {}) {
      const instance = db.instances.get(instanceId);
      if (!instance) return false;
      const at = nowIso();
      const previous = instance.cleanup || { startedAt: at, events: [] };
      instance.cleanup = {
        ...previous,
        status,
        updatedAt: at,
        ...(status === 'succeeded' ? { finishedAt: at } : {}),
        message: String(message || previous.message || ''),
        events: [...(previous.events || []), { at, status, message: String(message || '') }].slice(-20)
      };
      instance.updatedAt = at;
      persistSoon();
      return true;
    },

    recordRfsSubmission({ sessionId, error = null } = {}) {
      const c = getConv(sessionId);
      if (!c?.release) return false;
      let message = String(error?.message || '');
      for (const [key, field] of Object.entries(solOf(c).schema || {})) {
        if (field.type === 'secret' && c.config[key]) message = message.split(String(c.config[key])).join('[REDACTED]');
      }
      if (!error && c.rfsProgress?.status === 'failed') {
        c.rfsHistory = [...(c.rfsHistory || []), c.rfsProgress].slice(-10);
        c.rfsProgress = null;
      }
      c.rfsSubmission = { id: error ? (c.rfsSubmission?.id || uid('submission')) : uid('submission'), at: nowIso(), status: error ? 'rejected' : 'submitting', error: error ? { code: error.code || 'RFS_SUBMIT_FAILED', message } : null };
      c.stage = 'deliver';
      touch(c); persistSoon(); return true;
    },

    saveRfsDiagnostics({ sessionId, diagnostics } = {}) {
      const c = getConv(sessionId);
      if (!c?.rfsProgress || c.rfsProgress.stackId !== diagnostics?.stackId) return false;
      c.rfsProgress.diagnostics = diagnostics; touch(c); persistSoon(); return true;
    },

    reportRfsProgress({ sessionId, step = 0, status = 'running', message, stackId, stackName, externalTaskId } = {}) {
      const c = getConv(sessionId);
      if (!c?.release) return false;
      const names = ['读取固定模板', '创建资源栈', '生成执行计划', '执行资源部署', '登记交付结果'];
      const previous = c.rfsProgress;
      const prev = step === 0 && status === 'running' && previous?.status !== 'running' ? null : previous;
      let safeMessage = String(message || names[Math.min(step, 4)]);
      for (const [key, field] of Object.entries(solOf(c).schema || {})) {
        if (field.type === 'secret' && c.config[key]) safeMessage = safeMessage.split(String(c.config[key])).join('[REDACTED]');
      }
      c.rfsProgress = {
        id: prev?.id || uid('rfs'), source: 'rfs', status, currentStep: step, total: 5,
        submittedAt: prev?.submittedAt || nowIso(), finishedAt: status === 'running' ? null : nowIso(),
        stackName: stackName || prev?.stackName || null, diagnostics: prev?.diagnostics || null,
        stackId: stackId || prev?.stackId || null, externalTaskId: externalTaskId || prev?.externalTaskId || null,
        events: [...(prev?.events || []), { at: nowIso(), message: safeMessage }].slice(-30),
        failMessage: status === 'failed' ? safeMessage : null,
        steps: names.map((name, i) => ({ name, detail: i === step ? safeMessage : '', status: i < step || status === 'succeeded' ? 'done' : i === step ? (status === 'failed' ? 'err' : 'run') : 'wait' }))
      };
      c.rfsSubmission = { ...(c.rfsSubmission || {}), status: status === 'running' ? 'accepted' : status, error: null };
      c.stage = 'deliver'; touch(c); persistSoon();
      return true;
    },

    syncHostDeployment({ sessionId, evidence } = {}) {
      const c = getConv(sessionId);
      if (!c?.release || evidence?.status !== 'verified' || evidence.configVersion !== c.configVersion
        || evidence.solutionId !== c.release.id || evidence.version !== c.release.version) return false;
      const deployment = evidence.deployment;
      if (!deployment?.applied && !deployment?.destroyed) return false;
      let instance = instanceOf(c);
      if (!instance && deployment.destroyed) return false;
      if (!instance) {
        const id = `INS-${String(db.nextInstance++).padStart(4, '0')}`;
        instance = { id, conversationId: c.id, label: c.name, solutionId: c.release.id, solutionName: c.release.name,
          solutionVersion: c.release.version, createdAt: nowIso(), simulated: false,
          region: deployment.region || c.release.region || c.config.region || '以 Terraform 工作区为准', spec: c.config.ecs_flavor || c.config.spec || '',
          disk: null, band: null, stackId: deployment.stackId || null, stackName: deployment.stackName || null,
          taskId: deployment.taskId || null,
          resources: [], state: 'running', source: deployment.source || 'rfs',
          deployedConfig: Object.fromEntries(Object.entries(c.config).filter(([key]) => c.release.schema?.[key]?.type !== 'secret')),
          deployments: [{ action: deployment.source === 'rfs' ? 'rfs_apply' : 'terraform_apply', state: 'succeeded', createdAt: deployment.lastOperationAt || nowIso(),
            resourceCount: deployment.resources.length }], operations: [] };
        db.instances.set(id, instance);
        c.instanceId = id;
        c.stage = 'use';
      }
      const resources = deployment.resources.map((resource) => ({ type: resource.type, id: resource.id || resource.address,
        name: resource.address, detail: deployment.source === 'rfs' ? 'RFS 资源栈记录；运行健康待云上核验' : 'Terraform 状态记录；运行健康待云上核验', state: '已记录' }));
      const next = { state: deployment.destroyed ? 'uninstalled' : 'running', accessUrl: deployment.accessUrl,
        resources, health: 'unknown', simulated: false, source: deployment.source || 'rfs',
        outputs: deployment.outputs || [], taskId: deployment.taskId || instance.taskId || null,
        stackId: deployment.stackId || instance.stackId || null, stackName: deployment.stackName || instance.stackName || null };
      const destroyAction = deployment.source === 'rfs' ? 'rfs_destroy' : 'terraform_destroy';
      if (deployment.destroyed && !instance.operations?.some((operation) => operation.action === destroyAction)) {
        instance.operations ??= [];
        instance.operations.push({ action: destroyAction, status: 'succeeded', at: deployment.lastOperationAt || nowIso() });
      }
      if (deployment.destroyed) clearSecretValues(c, false);
      if (JSON.stringify(next) !== JSON.stringify(Object.fromEntries(Object.keys(next).map((key) => [key, instance[key]])))) {
        Object.assign(instance, next, { updatedAt: nowIso() });
        touch(c); persistSoon();
      }
      return true;
    },

    overview({ sessionId } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      const v = viewOf(c);
      const list = [...db.conversations.values()].filter((x) => !x.deleted && !x.archived);
      return {
        ok: true, payload: {
          summary: `工作台模式：${c.release ? (c.release.draftPreview ? '未发布草稿隔离预览' : c.release.previewOnly ? '已发布只读预览' : '已发布固定方案（执行受 AI Shell 宿主审批）') : opts.mode === 'mock' ? '模拟环境（不创建真实资源）' : '真实'}；会话 ${list.length}/${opts.sessionLimit}。固定模板：${solOf(c).templateName}。当前阶段：${c.stage}；状态：${statusOf(c)}。`,
          schema: solOf(c).schema, defaults: solOf(c).defaults, presetPrompts: solOf(c).presetPrompts || [], rfsSteps: RFS_STEPS,
          counts: { sessions: list.length, limit: opts.sessionLimit, instances: db.instances.size },
          view: v, sessionId: c.id
        }
      };
    },

    sessions({ archived = false, q = '' } = {}) {
      const rows = [...db.conversations.values()]
        .filter((c) => !c.deleted && !!c.archived === !!archived)
        .filter((c) => !q || c.name.toLowerCase().includes(q.toLowerCase()))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((c) => ({ id: c.id, name: c.name, status: statusOf(c), stage: c.stage, updatedAt: c.updatedAt, solutionId: c.solutionId || opts.defaultSolutionId, solutionName: solOf(c).name, dshSessionId: c.dshSessionId || null }));
      return { ok: true, payload: { sessions: rows, counts: { sessions: rows.length, active: [...db.conversations.values()].filter((c) => !c.deleted && !c.archived && !c.draft).length, limit: opts.sessionLimit } } };
    },

    newSession({ redeployFrom, solutionId, dshSessionId, release } = {}) {
      if (!release && solutionId && !Object.hasOwn(solutions, solutionId)) return fail('BAD_SOLUTION', '方案不存在或未发布');
      const sol = release || solutions[solutionId || opts.defaultSolutionId];
      if (!redeployFrom) {
        const reused = [...db.conversations.values()].filter((c) => !c.deleted && !c.archived && !c.release && c.solutionId === sol.id && c.draft === true && (!dshSessionId || c.dshSessionId === dshSessionId))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        if (reused) return { ok: true, payload: { sessionId: reused.id, view: viewOf(reused), reused: true } };
      }
      const activeCount = [...db.conversations.values()].filter((c) => !c.deleted && !c.archived && !c.draft).length;
      if (activeCount >= opts.sessionLimit) return fail('SESSION_LIMIT', `已达会话上限（${opts.sessionLimit} 条），请归档或删除历史会话；已有实例仍可管理`);
      let config = { ...sol.defaults };
      let srcName = null;
      if (redeployFrom) {
        const src = getConv(redeployFrom);
        if (!src || src.deleted) return fail('SESSION_NOT_FOUND', '来源会话不存在或已删除');
        config = { ...src.config }; // 复用配置；报价/任务不继承（PRD §3.1 再次部署）
        srcName = src.name;
      }
      const id = uid('c');
      const c = {
        id, name: `${sol.name} · ${String(++db.sessionSeq).padStart(2, '0')}`,
        createdAt: nowIso(), updatedAt: nowIso(), archived: false, deleted: false, draft: true,
        stage: 'plan', config, configVersion: 1, validation: null, activeQuoteId: null, activeTaskId: null,
        instanceId: null, ...(release ? { release: structuredClone(release) } : {}), redeployedFrom: redeployFrom || null, solutionId: sol.id, dshSessionId: dshSessionId || null, messages: [], trace: []
      };
      db.conversations.set(id, c);
      ev('session_created', { create_reason: redeployFrom ? 'redeploy' : 'first', solution_id: sol.id }, c);
      msg(c, `已为你准备好 <b>${sol.name}</b> 的部署方案。` +
        (srcName ? `已沿用「${srcName}」的资源配置，报价与部署任务需重新发起。` : '') +
        '你可以直接开始配置资源、查看费用预估；需要我先介绍这个方案吗？');
      trace(c, release ? '加载已发布 Terraform 模板与参数 Schema' : '加载固定 RFS 模板与参数 Schema', sol.templateId);
      trace(c, '校验模板参数并生成配置清单', '通过');
      persistSoon();
      return { ok: true, payload: { sessionId: c.id, view: viewOf(c) } };
    },

    session({ sessionId } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      return { ok: true, payload: { view: viewOf(c) } };
    },

    setStage({ sessionId, stage } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      const st = stage === 'manage' ? 'ops' : stage; // 兼容 V0.1 的 manage 命名
      if (!['plan', 'select', 'deliver', 'use', 'ops'].includes(st)) return fail('BAD_STAGE', '非法阶段');
      if ((st === 'use' || st === 'ops') && statusOf(c) !== '部署成功') return fail('NOT_DEPLOYED', '该阶段需要先完成部署');
      if (st === 'deliver' && !activeTaskOf(c) && !c.release) return fail('NO_TASK', '尚无部署任务，请先在资源选购确认配置并部署');
      c.stage = st; touch(c); persistSoon();
      return { ok: true, payload: { view: viewOf(c) } };
    },

    renameSession({ sessionId, name } = {}) {
      const c = getConv(sessionId);
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      if (!name || !String(name).trim()) return fail('NAME_REQUIRED', '会话名称不能为空');
      const nextName = String(name).trim();
      if (nextName.length > 60) return fail('NAME_TOO_LONG', '会话名称最多 60 个字符');
      c.name = nextName; markUsed(c); touch(c); persistSoon();
      return { ok: true, payload: { view: viewOf(c) } };
    },

    archiveSession({ sessionId, archived } = {}) {
      const c = getConv(sessionId);
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      if (archived && statusOf(c) === '部署中') return fail('TASK_RUNNING', '部署任务执行中，暂不能归档');
      c.archived = !!archived; touch(c); persistSoon();
      return { ok: true, payload: { archived: !!archived, note: archived ? '已归档，资源与实例不受影响' : '已恢复会话' } };
    },

    // 删除会话：仅会话数据（PRD §3.3 会话/实例解耦）
    deleteSession({ sessionId } = {}) {
      const c = getConv(sessionId);
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      if (!['未部署', '已卸载'].includes(statusOf(c))) {
        return fail('SESSION_PROTECTED', '会话关联运行中、执行中或可能残留的资源；请先完成卸载或由技术支持确认资源已释放，也可归档保留管理入口');
      }
      c.deleted = true; c.updatedAt = nowIso(); persistSoon();
      const inst = instanceOf(c);
      return {
        ok: true, payload: {
          note: '历史对话已删除；不删除云资源、部署任务或独立的方案实例记录（模拟环境）',
          instancePreserved: inst ? { id: inst.id, state: inst.state } : null
        }
      };
    },

    updateConfig({ sessionId, key, value, source = 'assistant' } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      if (locked(c)) return fail('CONFIG_LOCKED', '当前方案已提交部署或部署成功，配置已锁定，仅供查看');
      const sol = solOf(c);
      // 固定方案模板参数（paramSource 中的键）
      if (c.paramSource && Array.isArray(c.paramSource)) {
        const p = c.paramSource.find((x) => x.name === key);
        if (p) {
          if (value === undefined || value === null || String(value) === '') return fail('PARAM_REQUIRED', `参数「${p.label || p.name}」的值不能为空`);
          const from = c.params?.[key];
          const secret = p.type === 'secret' || sol.schema[key]?.type === 'secret';
          if (from !== value) {
            c.params[key] = value;
            if (!secret) c.configVersion = (c.configVersion || 1) + 1;
            markUsed(c);
            trace(c, `模板参数（${source === 'form' ? '表单' : '对话'}）：${p.label || key} → ${redactValue(sol.schema, key, value)}`, 'Terraform 变量');
            const q = c.activeQuoteId ? db.quotes.get(c.activeQuoteId) : null;
            if (!secret && q && q.status === 'valid') q.status = 'stale';
          }
          const validation = runValidate(c);
          ev('config_update_result', { config_version: c.configVersion || 1, change_source: source === 'form' ? 'form' : 'AI', param_keys: [key], result: 'success' }, c);
          touch(c); persistSoon();
          return { ok: true, payload: { view: viewOf(c), changed: from !== value, validation } };
        }
      }
      const f = sol.schema[key];
      if (!parameterValueAllowed(f, value)) {
        trace(c, '模板参数拦截', `参数 ${key}=${redactValue(sol.schema, key, value)} 超出白名单`);
        ev('config_update_result', { config_version: c.configVersion || 1, change_source: source === 'form' ? 'form' : 'AI', param_keys: [key], result: 'rejected', reason_code: 'PARAM_OUT_OF_SCHEMA' }, c);
        return fail('PARAM_OUT_OF_SCHEMA', `该参数不在固定模板允许范围内（${f ? f.type === 'secret' ? `${f.label || key} 需为 ${f.minLength}-${f.maxLength} 位可打印字符且不能包含控制字符` : f.type === 'text' ? `${f.label || key} 需填写符合格式要求的非敏感文本` : `${f.label} 可选：${f.options.join(' / ')}` : `未知参数 ${key}`}）。已有配置保持不变。`);
      }
      const from = c.config[key];
      const secret = f?.type === 'secret';
      if (from !== value) {
        c.config[key] = value;
        if (!secret) c.configVersion = (c.configVersion || 1) + 1;
        markUsed(c);
        trace(c, `参数变更（${source === 'form' ? '表单' : '对话'}）：${f.label} → ${redactValue(sol.schema, key, value)}`, '双向同步');
        // Only resource-visible parameters invalidate the quote. Deployment
        // secrets are validated at submit time and do not alter the resource set.
        const q = c.activeQuoteId ? db.quotes.get(c.activeQuoteId) : null;
        if (!secret && q && q.status === 'valid') { q.status = 'stale'; }
      }
      const validation = runValidate(c);
      if (from !== value) {
        if (!secret) c.stage = c.stage === 'plan' ? 'select' : c.stage;
        msg(c, secret
          ? `已更新${f.label}。密码仅在最终部署时使用，不会影响资源配额或报价。`
          : `已更新${f.label}：<b>${redactValue(sol.schema, key, value)}</b>。${validation.ok ? '资源参数校验通过。' : '当前配额或资源参数仍需处理，原配置已保留。'}原报价已失效，请重新询价。`);
      }
      touch(c); persistSoon();
      ev('config_update_result', { config_version: c.configVersion || 1, change_source: source === 'form' ? 'form' : 'AI', param_keys: [key], result: 'success' }, c);
      return { ok: true, payload: { view: viewOf(c), changed: from !== value, validation } };
    },

    async quote({ sessionId } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      const configVersion = c.configVersion;
      if (locked(c)) return fail('CONFIG_LOCKED', '当前方案已提交部署或部署成功，无需询价');
      const d = designOf(c);
      const sol = solOf(c);
      const fp = d ? `design:${d.id}` : resourceFingerprintOf(sol, c.config);
      const existing = validQuoteOf(c);
      if (existing && !!existing.real === isReal() && existing.configFingerprint === fp) {
        return { ok: true, payload: { view: viewOf(c), note: '已有有效报价（同配置），无需重复询价' } };
      }
      if (c.release && !isReal()) {
        return fail('QUOTE_ADAPTER_REQUIRED', '当前方案需要通过当前 AI 对话执行 Host plan 和 price_resources 真实询价；面板直接询价渠道尚未启用真实报价。', viewOf(c));
      }
      let q;
      // —— 真实模式（mode='real'）：必须经 adapters.bssQuote 获取真实报价；失败明确报错，不回落模拟 ——
      const adapters = realAdapters();
      if (adapters) {
        if (!adapters.bssQuote) return fail('REAL_ADAPTER_MISSING', '真实模式缺少询价适配器（bssQuote）：请在插件 config 中配置 mode=real 并确保适配器已注册');
        const bssItems = c.release ? [
          { type: 'ecs', name: '云服务器', spec: c.config.ecs_flavor_id || c.config.ecs_flavor || c.config.spec || '', count: 1 },
          { type: 'evs', name: '系统盘', spec: `${c.config.system_disk_size || 100}G`, count: 1 },
          { type: 'eip', name: 'EIP', spec: `${c.config.eip_size || c.config.bandwidth_size || 300}M`, count: 1 }
        ].map((r) => ({ ...r, region: c.release.region || 'cn-north-4', billing: c.config.charging_mode || 'postPaid', term: Number(c.config.charging_period) || 1 }))
          : (d ? d.resources : [
            { type: 'ecs', name: `Flexus ${c.config.spec}`, spec: c.config.spec, count: 1 },
            { type: 'evs', name: `EVS ${c.config.disk}GB`, spec: `${c.config.disk}G`, count: 1 },
            { type: 'eip', name: `EIP ${c.config.band}M`, spec: `${c.config.band}M`, count: 1 }
          ]).map((r) => ({ type: r.type, name: r.name, spec: r.spec, count: r.count, region: c.config.region || (d && d.region), billing: c.config.billing || '包年包月', term: Number(c.config.term) || 1 }));
        const real = await adapters.bssQuote({ items: bssItems });
        if (c.deleted || c.configVersion !== configVersion || designOf(c) !== d) {
          return fail('QUOTE_STALE', '询价期间配置已变更，请重新询价。', viewOf(c));
        }
        if (!real?.ok || real.total == null || !Number.isFinite(Number(real.total))) {
          ev('quote_result', { result: 'failure', reason_code: real?.error?.code || 'BSS_QUOTE_FAILED', dedupe_key: `quote_fail:${c.id}:${nowIso().slice(0, 13)}` }, c);
          return fail('QUOTE_FAILED', `真实询价失败：${real?.error?.message || 'BSS 接口不可达或凭据未配置'}。报价未知时禁止提交部署；请检查凭据（/wb credstatus）或稍后重试。`, viewOf(c));
        }
        q = {
          id: uid('q'), conversationId: c.id, config: { ...c.config }, configFingerprint: fp,
          items: real.items || [{ name: '（BSS 返回无明细）', amount: real.total }],
          total: String(real.total), unit: real.unit || '元/月', real: true,
          expiresAt: new Date(Date.now() + opts.quoteTtlMin * 60000).toISOString(),
          status: 'valid', createdAt: nowIso()
        };
        trace(c, '真实询价（BSS）', `${q.total} ${q.unit}`);
      } else if (d) {
        // AI 设计方案：以引擎定价为准（模拟估算；真实化=BSS 按资源清单询价）
        q = {
          id: uid('q'), conversationId: c.id, config: { ...c.config }, configFingerprint: fp,
          items: d.price.items.map((it) => ({ name: it.name, amount: it.amount })),
          total: d.price.total,
          unit: '元 / 月（模拟估算）',
          expiresAt: new Date(Date.now() + opts.quoteTtlMin * 60000).toISOString(),
          status: 'valid', createdAt: nowIso()
        };
      } else {
        // Mock 询价（真实接入：BSS 询价接口，见 docs/engineering/外部接口适配说明.md）
        const r = sol.priceRules;
        const compute = r.compute[c.config.spec];
        const disk = Number(c.config.disk) * r.diskPerGb;
        const net = Number(c.config.band) * r.eipPerMbps;
        const factor = r.regionFactor[c.config.region] ?? 1;
        const monthly = (compute + disk + net) * factor;
        const term = Number(c.config.term);
        const mult = c.config.billing === '包年包月' ? term : 1 / 720;
        q = {
          id: uid('q'), conversationId: c.id, config: { ...c.config }, configFingerprint: fp,
          items: [
            { name: `Flexus ${c.config.spec}`, amount: (compute * factor * mult).toFixed(2) },
            { name: `EVS ${c.config.disk} GB`, amount: (disk * factor * mult).toFixed(2) },
            { name: `EIP ${c.config.band} Mbit/s`, amount: (net * factor * mult).toFixed(2) }
          ],
          total: (monthly * mult).toFixed(2),
          unit: c.config.billing === '包年包月' ? `元 / ${term}个月` : '元/小时',
          expiresAt: new Date(Date.now() + opts.quoteTtlMin * 60000).toISOString(),
          status: 'valid', createdAt: nowIso()
        };
      }
      db.quotes.set(q.id, q);
      c.activeQuoteId = q.id;
      markUsed(c);
      if (!adapters) trace(c, '自动询价（模拟）', `${q.total} ${q.unit}`);
      ev('quote_result', { quote_id: q.id, config_version: c.configVersion || 1, billing_mode: c.config.billing, result: 'success', quote_amount: q.total, currency: 'CNY', real: !!adapters, dedupe_key: `quote:${q.id}` }, c);
      touch(c); persistSoon();
      return { ok: true, payload: { view: viewOf(c), quoteId: q.id } };
    },

    validate({ sessionId } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      const validation = runValidate(c);
      ev('quota_result', { check_id: uid('chk'), config_version: c.configVersion || 1, result: validation.ok ? 'success' : 'failure', reason_code: validation.errors?.[0]?.code || null, dedupe_key: `quota:${c.id}:${validation.checkedAt}` }, c);
      touch(c);
      return { ok: true, payload: { view: viewOf(c), validation } };
    },

    deploy({ sessionId, confirm, consent, enterpriseProjectId } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      if (!confirm) return fail('CONFIRM_REQUIRED', '需要客户确认资源配置与费用后才能部署：先向用户展示最终配置与报价，得到明确同意后将 confirm 设为 true');
      // 真实模式守卫：固定方案只接受 RFS action；不得从引擎 submit 回落 Terraform CLI 或通用 OpenAPI 写入。
      const adapters = realAdapters();
      if (c.release || adapters) {
        return fail('USE_RFS_ACTION', '固定方案真实部署必须通过 solution_deploy action=rfs 且 confirm=true 执行；不得改用 Terraform CLI、submit 或通用 OpenAPI。', viewOf(c));
      }
      // SR-12 授权绑定：consent 摘要必须与当前会话的报价/参数/版本一致，防止过期确认
      if (consent) {
        if (consent.quoteId !== c.activeQuoteId || consent.paramsHash !== fingerprintOf(solOf(c), c.config) || consent.version !== (c.configVersion || 1)) {
          return fail('CONSENT_MISMATCH', '确认已失效：配置或报价已变化，请重新确认');
        }
      }
      const prev = activeTaskOf(c);
      if (prev && prev.status === 'running') return fail('DUPLICATE_TASK', '当前方案已提交部署，不可重复部署', viewOf(c));
      if (prev && prev.status === 'succeeded' && instanceOf(c)?.state === 'running') return fail('DUPLICATE_TASK', '当前方案已完成部署，无需重复部署', viewOf(c));
      const d = designOf(c);
      const sol = solOf(c);
      const q = validQuoteOf(c);
      if (d) {
        // 守卫（AI 设计方案）：方案完整 + 未变更（报价指纹=方案版本）
        if (!q || q.configFingerprint !== `design:${d.id}`) {
          return fail('QUOTE_STALE', '方案的报价已失效或未询价，请先对该方案询价（quote）', viewOf(c));
        }
      } else {
        // 守卫（预制模板）：模板参数
        for (const [k, f] of Object.entries(sol.schema)) {
          if (!parameterValueAllowed(f, c.config[k])) return fail('PARAM_OUT_OF_SCHEMA', '模板参数校验未通过，无法部署', viewOf(c));
        }
        // 守卫：报价有效且与当前配置一致（PRD §3.2/§3.4）
        if (!q || q.configFingerprint !== resourceFingerprintOf(sol, c.config)) {
          return fail('QUOTE_STALE', '报价已失效或与当前配置不一致，请先重新询价', viewOf(c));
        }
      }
      // 守卫：配额/可售
      const validation = runValidate(c);
      if (!validation.ok) return fail('VALIDATION_FAILED', '校验未通过，暂不可部署', viewOf(c));
      // 交易确认（Mock 订单）→ RFS 提交（Mock 任务）
      const orderId = `MOCK-ORDER-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const externalTaskId = `MOCK-RFS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const stackId = `MOCK-STACK-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const t = {
        id: uid('t'), conversationId: c.id, config: { ...c.config }, configFingerprint: d ? `design:${d.id}` : fingerprintOf(solOf(c), c.config),
        quoteId: q.id, status: 'running', currentStep: 0, events: [], failCode: null, failMessage: null,
        orderId, externalTaskId, stackId, repairKey: null, repairState: null,
        submittedAt: nowIso(), finishedAt: null,
        ...(consent ? { consent: { quoteId: consent.quoteId, paramsHash: consent.paramsHash, version: consent.version } } : {})
      };
      t.events.push({ at: nowIso(), level: 'info', message: '已锁定模板及结构化参数' });
      t.events.push({ at: nowIso(), level: 'info', message: `订单已确认（模拟）：${orderId}` });
      t.events.push({ at: nowIso(), level: 'info', message: `RFS 部署任务已提交（模拟）：${externalTaskId}` });
      db.tasks.set(t.id, t);
      c.activeTaskId = t.id;
      markUsed(c);
      c.stage = 'deliver';
      c.enterpriseProjectId = enterpriseProjectId || c.enterpriseProjectId || null; // R7：企业项目归属（真实创建/选择由适配层）
      c.linkedSessions = c.linkedSessions || [];
      msg(c, '已收到部署确认。资源参数已锁定，正在执行部署任务（模拟 RFS，不创建真实资源）。可用任务状态查询跟进进度。');
      trace(c, '部署任务已提交', externalTaskId);
      ev('deploy_authorization_result', { authorization_ref: `auth-${t.id}`, config_version: c.configVersion || 1, quote_id: q.id, result: 'confirmed', ...(consent ? { consent_quote_id: consent.quoteId, consent_params_hash: consent.paramsHash, consent_version: consent.version } : {}) }, c);
      ev('deploy_submit_result', { request_id: t.id, attempt_id: t.id, task_id: externalTaskId, result: 'success' }, c);
      ev('deploy_task_status', { task_id: externalTaskId, stack_id: t.stackId, state_version: t.currentStep, status: 'running', dedupe_key: `task:${t.id}:running:v${t.events.length}` }, c);
      touch(c); persistSoon();
      startTimer(t.id);
      return { ok: true, payload: { taskId: t.id, externalTaskId, view: viewOf(c), panel: { action: 'open', stage: 'deliver' } } };
    },

    task({ sessionId } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      const t = activeTaskOf(c);
      // 超时恢复语义：直接查询当前真实（引擎）状态，不做假设（PRD §6.2）
      return { ok: true, payload: { view: viewOf(c), hasTask: !!t } };
    },

    diagnose({ sessionId } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      const t = activeTaskOf(c);
      if (!t || t.status !== 'failed') return fail('NO_FAULT', '当前没有待处理的部署异常');
      const retriable = !!(t.failCode && Object.values(FAULTS).find((f) => f.code === t.failCode)?.retriable);
      if (retriable) {
        if (t.repairState !== 'pending') {
          const key = uid('r');
          t.repairKey = key; t.repairState = 'pending'; persistSoon();
        }
        t.events.push({ at: nowIso(), level: 'info', message: 'AI 诊断：重新生成修复建议，等待用户授权' });
        msg(c, 'AI 诊断（模拟）：失败节点「创建云服务器」，原因为临时接口超时；已核查资源状态，未发现已创建的云服务器。建议从失败节点重试，不改变规格与模板。等待用户授权。', 'repair');
      }
      const advice = retriable
        ? '可安全重试：从失败节点继续，保留已完成步骤。'
        : `需工单支持：请附上任务编号 #${t.externalTaskId}、区域、失败节点及日志，前往 ${TICKET_URL}。不自动删除、重命名资源或修改模板。`;
      return { ok: true, payload: { view: viewOf(c), diagnosis: { retriable, failCode: t.failCode, advice } } };
    },

    retry({ sessionId, repairKey } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      const t = activeTaskOf(c);
      if (!t || t.status !== 'failed') return fail('NO_FAILED_TASK', '当前没有可重试的部署异常');
      const def = Object.values(FAULTS).find((f) => f.code === t.failCode);
      if (!def?.retriable) return fail('NOT_RETRIABLE', '此异常需技术支持核查资源冲突，暂不直接重试', viewOf(c));
      if (!repairKey || t.repairKey !== repairKey || t.repairState !== 'pending') {
        return fail('REPAIR_KEY_MISMATCH', '修复授权已过期或已处理，请先重新诊断获取新的授权卡', viewOf(c));
      }
      const validation = runValidate(c);
      if (!validation.ok) return fail('VALIDATION_FAILED', '配额预检未通过，暂不可重试', viewOf(c));
      t.repairState = 'authorized';
      ev('retry_result', { task_id: t.externalTaskId, attempt_id: t.id, authorization_ref: `repair-${repairKey}`, result: 'success' }, c);
      ev('deploy_task_status', { task_id: t.externalTaskId, stack_id: t.stackId, state_version: t.currentStep, status: 'running', dedupe_key: `task:${t.id}:running:v${t.events.length}` }, c);
      t.status = 'running'; t.finishedAt = null;
      t.events.push({ at: nowIso(), level: 'info', message: `用户授权修复（repairKey ${repairKey}）：已核查资源状态，从失败节点重试` });
      msg(c, '已开始模拟修复与重试，保留已完成步骤。');
      trace(c, '用户已授权', '仅重试失败节点，保持模板及配置');
      persistSoon();
      startTimer(t.id);
      return { ok: true, payload: { view: viewOf(c) } };
    },

    declineRepair({ sessionId, repairKey } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      const t = activeTaskOf(c);
      if (!t || !repairKey || t.repairKey !== repairKey || t.repairState !== 'pending') {
        return fail('REPAIR_KEY_MISMATCH', '修复授权已过期或已处理');
      }
      t.repairState = 'declined'; persistSoon();
      msg(c, '已暂停，未执行资源变更。可随时让我重新诊断并授权重试，或返回资源选购调整参数。');
      return { ok: true, payload: { view: viewOf(c) } };
    },

    // 故障演示注入（仅模拟环境；对应 PRD §6.2 异常覆盖验证）
    armFault({ sessionId, kind } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      const t = activeTaskOf(c);
      if (!t || t.status !== 'running') return fail('NO_RUNNING_TASK', '仅部署执行中可预置模拟故障');
      if (!FAULTS[kind]) return fail('BAD_FAULT', '未知故障类型，可选：timeout / vpc / name');
      const def = FAULTS[kind];
      if (t.currentStep > def.step) return fail('FAULT_MISSED', `失败节点（第 ${def.step + 1} 步）已过，无法注入该故障`);
      armedFaults.set(c.id, kind);
      return { ok: true, payload: { note: `已预置模拟故障 ${def.code}，将在「${RFS_STEPS[def.step].name}」节点触发` } };
    },

    instances() {
      const rows = [...db.instances.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((i) => ({ id: i.id, label: i.label, state: instanceState(i), cloudCheck: i.cloudCheck || null, health: i.health ?? 'unknown', region: i.region, spec: i.spec, createdAt: i.createdAt, simulated: i.simulated !== false }));
      return { ok: true, payload: { instances: rows } };
    },

    instance({ id } = {}) {
      const i = db.instances.get(id);
      if (!i) return fail('INSTANCE_NOT_FOUND', '方案实例不存在');
      return {
        ok: true, payload: {
          instance: {
            id: i.id, label: i.label, state: instanceState(i), cloudCheck: i.cloudCheck || null, region: i.region, spec: i.spec, disk: i.disk, band: i.band, simulated: i.simulated !== false,
            solutionId: i.solutionId || null, solutionName: i.solutionName || null, solutionVersion: i.solutionVersion || null,
            deliverySessionId: getConv(i.conversationId)?.deleted ? null : getConv(i.conversationId)?.dshSessionId || null,
            deployedConfig: i.deployedConfig || null,
            deployments: i.deployments || [], operations: i.operations || [],
            stackId: i.stackId, stackName: i.stackName, taskId: i.taskId, createdAt: i.createdAt,
            source: i.source || null, outputs: i.outputs || [],
            telemetry: i.telemetry || null,
            cleanup: i.cleanup || null,
            enterpriseProjectId: i.enterpriseProjectId || null,
            iamProjectId: i.iamProjectId || null, accountId: i.accountId || null,
            ownership: (i.resources || []).map((r) => ({ ...r, ownership: 'owned' })),
            accessUrl: ['uninstalled', 'unknown'].includes(instanceState(i)) ? null : i.accessUrl, resources: i.resources
          }
        }
      };
    },

    /** Clear only an already uninstalled local instance record. A durable
     * tombstone prevents stale OBS recovery from restoring it after restart. */
    removeInstance({ id, confirm } = {}) {
      const instance = db.instances.get(id);
      if (!instance) return fail('INSTANCE_NOT_FOUND', '方案实例不存在或已清除');
      if (instance.state !== 'uninstalled') return fail('INSTANCE_NOT_UNINSTALLED', '仅已卸载实例可清除记录；请先完成并核验资源栈卸载。');
      if (confirm !== true) return fail('CONFIRM_REQUIRED', '清除已卸载实例记录前须明确确认。');
      db.instances.delete(id);
      db.removedInstanceIds.add(id);
      for (const conversation of db.conversations.values()) {
        if (conversation.instanceId === id) {
          conversation.instanceId = null;
          touch(conversation);
        }
      }
      persist();
      return { ok: true, payload: { instanceId: id, removed: true } };
    },

    uninstall({ id, agree, confirm } = {}) {
      const i = db.instances.get(id);
      if (!i) return fail('INSTANCE_NOT_FOUND', '方案实例不存在');
      if (i.simulated === false) return fail('REAL_UNINSTALL_CHANNEL', '请通过当前交付面板执行 RFS 一键清理（solution_deploy action=cleanup，confirm=true）。');
      if (!agree || !confirm) return fail('CONFIRM_REQUIRED', '卸载为高风险操作：需向用户说明释放范围与数据风险，获得明确同意后将 agree 与 confirm 均设为 true');
      if (i.state === 'uninstalled') return fail('ALREADY_UNINSTALLED', '该实例已卸载');
      if (i.state !== 'running') return fail('NOT_RUNNING', '仅运行中的实例可卸载');
      if (isReal()) return fail('REAL_UNINSTALL_CHANNEL', '真实卸载须通过 RFS 执行并核查资源释放。');
      // 受控释放（Mock；真实接入：RFS 资源栈删除）
      i.state = 'uninstalled'; i.accessUrl = null; i.updatedAt = nowIso();
      i.resources = i.resources.map((r) => ({ ...r, state: '已释放' }));
      const c = getConv(i.conversationId);
      ev('uninstall_result', { stack_id: i.stackId, task_id: i.taskId, authorization_ref: `uninstall-${i.id}`, status: 'success', residual_flag: false, state_version: 1, dedupe_key: `uninstall:${i.id}` }, c);
      if (c && !c.deleted) {
        trace(c, '方案实例已卸载', `实例 ${i.id} 关联资源已释放（模拟）`);
        msg(c, `实例 ${i.id} 已卸载（模拟）：关联资源释放完成。历史记录保留，可查询但不再提供访问地址。历史会话未受影响。`);
      }
      persistSoon();
      return { ok: true, payload: { instanceId: i.id, note: '方案卸载完成（模拟），历史会话未受影响', panel: { action: 'open', stage: 'ops' } } };
    },

    // —— 面板辅助 action：运维快照 / 会话绑定 / 工作台入口 ——
    ops({ sessionId } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      if (c.release) {
        const inst = instanceOf(c);
        if (!inst) return fail('NOT_RUNNING', '当前固定方案尚未部署实例。', viewOf(c));
        return {
          ok: true,
          payload: {
            instanceId: inst.id,
            state: inst.state,
            accessUrl: inst.state === 'uninstalled' ? null : inst.accessUrl,
            stackId: inst.stackId || null,
            stackName: inst.stackName || null,
            source: inst.source || null,
            resources: inst.resources || [],
            outputs: inst.outputs || [],
            operations: inst.operations || [],
            deployments: inst.deployments || [],
            monitorAvailable: !!inst.telemetry?.monitoring,
            telemetry: inst.telemetry || null,
            view: viewOf(c)
          }
        };
      }
      const inst = instanceOf(c);
      if (!inst || inst.state !== 'running') return fail('NOT_RUNNING', '仅运行中的实例可查询运维信息');
      ev('ops_action_result', { stack_id: inst.stackId, operation_type: 'status_query', result: 'success', dedupe_key: `ops:${inst.id}:${nowIso().slice(0, 13)}` }, c);
      return {
        ok: true, payload: {
          metrics: { cpu: 18, memory: 42, health: '正常', mock: true },
          logs: [
            { at: nowIso(), level: 'info', message: 'INFO Application started（模拟日志）' },
            { at: nowIso(), level: 'info', message: 'Health check passed（模拟日志）' }
          ],
          view: viewOf(c),
          panel: { action: 'open', stage: 'ops' }
        }
      };
    },

    // —— 面板辅助 action：运维快照 / 会话绑定 / 工作台入口 / 资源扩容 ——
    // ============ AI 动态设计方案（V0.3 主场景） ============
    // 方案数据模型：{ id, sessionId, type('fixed'|'dynamic'), name, description, region, resources[...], topology, price, paramSchema, outputs, templateUrl, templateVersion, terraformText, createdAt }

    /** 固定方案导入（§3.1）：预置背景 + Terraform 模板 → 真实解析 → Solution Definition。 */
    async importSolution({ name, background, templateUrl, terraformText } = {}) {
      if (!name || !String(name).trim()) return fail('SOLUTION_NAME_REQUIRED', '方案名称不能为空');
      let tfText = typeof terraformText === 'string' && terraformText.trim() ? terraformText : null;
      let sourceNote = '内置离线样例模板';
      if (!tfText && templateUrl) {
        // 真实模式：从 OBS URL 拉取模板（adapters.obsGetTemplate）；当前离线版未配置真实通道时降级样例并如实标注
        const got = opts.fetchTemplate ? await opts.fetchTemplate(templateUrl) : null;
        if (got?.ok) { tfText = got.text; sourceNote = `OBS 模板（${templateUrl}）`; }
        else sourceNote = `OBS 模板（${templateUrl}）拉取失败（${got?.error || '离线模式未启用真实通道'}），已使用内置样例模板——正式环境必须以 OBS 模板为准`;
      }
      if (!tfText) tfText = SAMPLE_TERRAFORM;
      const parsed = parseTerraform(tfText);
      if (parsed.resources.length === 0) return fail('TEMPLATE_PARSE_EMPTY', '模板中未解析到任何 resource 声明，无法生成方案（请检查模板内容）');
      // resources → BOM（未知类型归 other，如实展示）
      const bomMap = new Map();
      for (const r of parsed.resources) {
        const key = r.type;
        const exist = bomMap.get(key) || { type: r.type, name: `${r.tfType}.${r.name}`, count: 0, spec: '' };
        exist.count += 1;
        bomMap.set(key, exist);
      }
      const resources = [...bomMap.values()].map((r) => {
        const t = PRODUCT_TYPES[r.type];
        return { type: r.type, label: t?.label || `云资源(${r.type})`, category: t?.category || 'other', name: r.name, spec: r.spec, count: r.count };
      });
      // 变量 → 参数 Schema（required 无默认值参数部署前必须客户提供）
      const paramSchema = parsed.variables.map((v) => ({ name: v.name, label: fieldLabel(v.name, v.description), help: fieldHelp(v.name, v.description), default: v.default, required: v.required }));
      const price = priceOfResources(resources);
      const d = {
        id: uid('d'), sessionId: null, type: 'fixed',
        name: String(name).trim(), description: String(background || '').trim(),
        region: '华北-北京四',
        resources, topology: '', templateUrl: templateUrl || null, templateVersion: 'v1',
        paramSchema, outputs: parsed.outputs, price,
        terraformText: tfText, templateSource: sourceNote,
        templateHash: crypto.createHash('sha256').update(tfText).digest('hex').slice(0, 16),
        createdAt: nowIso()
      };
      db.designs.set(d.id, d);
      ev('solution_imported', { design_id: d.id, source: templateUrl || 'inline', resource_count: resources.length, variable_count: paramSchema.length }, null);
      persistSoon();
      return { ok: true, payload: { designId: d.id, design: designView(d), templateSource: sourceNote, panel: { action: 'open', stage: 'plan' } } };
    },

    /** 我的解决方案（§八）：账号下的解决方案实例清单（与会话独立管理）。IN-03：状态/类型筛选。 */
    mine({ q: kw, status, solutionType } = {}) {
      const rows = [...db.instances.values()]
        .filter((i) => !kw || `${i.label} ${i.id} ${i.solutionName || ''} ${i.enterpriseProjectId || ''} ${i.region}`.toLowerCase().includes(String(kw).toLowerCase()))
        .filter((i) => !status || instanceState(i) === status)
        .filter((i) => {
          if (!solutionType) return true;
          const d = i.designId ? db.designs.get(i.designId) : null;
          return (d?.type || 'fixed') === solutionType;
        })
        .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))
        .map((i) => {
          const d = i.designId ? db.designs.get(i.designId) : null;
          return {
            instanceId: i.id, name: i.label, solutionType: d?.type || 'fixed', simulated: i.simulated !== false,
            solutionId: i.solutionId || null, solutionName: i.solutionName || null, solutionVersion: i.solutionVersion || null,
            deliverySessionId: getConv(i.conversationId)?.deleted ? null : getConv(i.conversationId)?.dshSessionId || null,
            region: i.region, enterpriseProjectId: i.enterpriseProjectId || null,
            stackId: i.stackId, state: instanceState(i), cloudCheck: i.cloudCheck || null, resourceCount: instanceState(i) === 'unknown' ? null : (i.resources || []).length,
            accessUrl: instanceState(i) === 'running' ? i.accessUrl : null,
            createdAt: i.createdAt, updatedAt: i.updatedAt,
            monthlyCost: d?.price?.total || null, linkedSessions: i.linkedSessions || [],
            design: d ? designView(d) : null
          };
        });
      return { ok: true, payload: { instances: rows } };
    },

    /** OBS 持久化：返回完整实例对象（含 id/resources/stackId 等，供 obs-store.putInstance 落盘索引）。 */
    instancesSnapshot() {
      return [...db.instances.values()];
    },

    /** OBS 恢复：把 recover 返回的实例索引行（instanceEntry 形状）灌回内存。仅在本地无实例时调用，避免覆盖完整状态；真实资源状态仍以 RFS State 为准。 */
    hydrateInstances(entries) {
      if (db.instances.size > 0) return 0;
      let n = 0;
      for (const row of entries || []) {
        const id = String(row?.id);
        if (!id || db.removedInstanceIds.has(id)) continue;
        db.instances.set(id, {
          id,
          label: row.name ?? row.solutionName ?? `实例 ${id}`,
          region: row.region ?? null,
          spec: row.spec ?? null,
          disk: null, band: null, designId: null, conversationId: null,
          solutionId: row.solutionId ?? opts.defaultSolutionId,
          solutionVersion: row.solutionVersion ?? null,
          enterpriseProjectId: row.enterpriseProjectId ?? null,
          iamProjectId: null, accountId: null,
          state: row.state ?? 'unknown',
          accessUrl: row.accessUrl ?? null,
          taskId: null, stackId: row.stackId ?? null,
          createdAt: row.updatedAt ?? nowIso(), updatedAt: row.updatedAt ?? nowIso(),
          resources: [],
          simulated: false, restoredFrom: 'obs'
        });
        n++;
      }
      if (n) { db.nextInstance = Math.max(db.nextInstance, n + 1); persistSoon(); }
      return n;
    },

    /** OP-05：资源启停/重启（授权后执行；模拟环境仅状态流转 + 记录）。 */
    power({ sessionId, instanceId, action, confirm } = {}) {
      const valid = ['stop', 'start', 'restart'];
      if (!valid.includes(action)) return fail('BAD_ACTION', `action 必须为 ${valid.join('/')}`);
      const c = sessionId ? getConv(sessionId) : null;
      const inst = instanceId ? db.instances.get(instanceId) : (c ? instanceOf(c) : [...db.instances.values()].find((i) => i.state === 'running'));
      if (!inst) return fail('INSTANCE_NOT_FOUND', '实例不存在');
      if (inst.simulated === false) return fail('REAL_POWER_CHANNEL', '真实启停需要云服务授权与实际回执，不能执行模拟启停。');
      if (!confirm) return fail('CONFIRM_REQUIRED', '启停/重启会影响业务访问：需向客户展示影响并取得明确同意后（confirm=true）执行');
      if (action === 'stop' && inst.state !== 'running') return fail('NOT_RUNNING', '仅运行中的实例可停止');
      if ((action === 'start' || action === 'restart') && inst.state !== 'running' && inst.state !== 'stopped') return fail('STATE_INVALID', `当前状态 ${inst.state} 不支持该操作`);
      inst.state = action === 'stop' ? 'stopped' : 'running';
      inst.updatedAt = nowIso();
      if (inst.state === 'stopped') inst.accessUrl = null;
      else if (!inst.accessUrl) inst.accessUrl = `https://application-ins-${String(inst.id).slice(4).toLowerCase()}.example`;
      ev('ops_action_result', { stack_id: inst.stackId, operation_type: action, result: 'success', authorization_ref: `power-${inst.id}-${nowIso()}` }, c);
      if (c && !c.deleted) { trace(c, `资源${action === 'stop' ? '停止' : action === 'start' ? '启动' : '重启'}（模拟）`, `实例 ${inst.id}`); msg(c, `已执行实例 ${inst.id} 的模拟${action === 'stop' ? '停止' : action === 'start' ? '启动' : '重启'}操作。`); }
      persistSoon();
      return { ok: true, payload: { instanceId: inst.id, state: inst.state, note: `模拟执行成功；真实环境将调用云服务 API（R9）` } };
    },

    /** OP-06：费用查询（区分报价与账单；模拟环境返回方案报价口径 + 真实账单接入位）。 */
    cost({ sessionId, instanceId } = {}) {
      const c = sessionId ? getConv(sessionId) : null;
      const inst = instanceId ? db.instances.get(instanceId) : (c ? instanceOf(c) : null);
      if (!inst) return fail('INSTANCE_NOT_FOUND', '实例不存在');
      if (inst.simulated === false) return fail('REAL_BILLING_CHANNEL', '真实账单需在当前 AI 对话中查询已授权的华为云计费数据；方案报价不代表账单。');
      const d = inst.designId ? db.designs.get(inst.designId) : null;
      return {
        ok: true, payload: {
          instanceId: inst.id,
          quoteMonthly: d?.price?.total || null,
          currency: 'CNY',
          caliber: '报价口径（模拟估算）',
          note: '真实账单依赖授权计费数据（AN-02）；报价≠账单；模拟环境以引擎估算展示，实际以华为云账单为准。'
        }
      };
    },

    /** AI 提交设计方案：结构校验 + 引擎模拟定价（拒绝 AI 自带价格——价格只能由引擎计算，红线）。 */
    submitDesign({ sessionId, name, description, scenario, value, deliveryNotes, region, resources, topology } = {}) {
      if (!name || !String(name).trim()) return fail('DESIGN_NAME_REQUIRED', '方案名称不能为空');
      if (!Array.isArray(resources) || resources.length === 0) return fail('DESIGN_RESOURCES_REQUIRED', '资源清单不能为空（resources: [{type,name,spec,count}]）');
      const cleaned = [];
      for (let i = 0; i < resources.length; i++) {
        const r = resources[i] || {};
        const t = PRODUCT_TYPES[r.type];
        if (!t) return fail('PRODUCT_NOT_ALLOWED', `resources[${i}].type "${r.type}" 不在允许的产品类型内（允许：${Object.keys(PRODUCT_TYPES).join('、')}）`);
        if (!r.name || !String(r.name).trim()) return fail('DESIGN_RESOURCE_NAME_REQUIRED', `resources[${i}].name 不能为空`);
        const count = Math.max(1, Math.min(100, Number(r.count) || 1));
        cleaned.push({ type: r.type, label: t.label, category: t.category, name: String(r.name).trim(), spec: String(r.spec || ''), count });
      }
      const price = priceOfResources(cleaned);
      const d = {
        id: uid('d'), sessionId: sessionId || null, type: 'dynamic',
        name: String(name).trim(), description: String(description || '').trim(),
        scenario: String(scenario || '').trim(), value: String(value || '').trim(), deliveryNotes: String(deliveryNotes || '').trim(),
        region: String(region || '华北-北京四'),
        resources: cleaned, topology: String(topology || '').trim(),
        paramSchema: [], outputs: [], price,
        terraformText: '', createdAt: nowIso()
      };
      d.terraformText = renderHclSnapshot(d); // 动态方案 Terraform 快照（版本存档，§3.2）
      d.templateHash = crypto.createHash('sha256').update(d.terraformText).digest('hex').slice(0, 16); // TF-08：模板校验值
      db.designs.set(d.id, d);
      ev('design_submitted', { design_id: d.id, resource_count: cleaned.length, quote_amount: d.price.total, currency: 'CNY' }, null);
      persistSoon();
      return { ok: true, payload: { designId: d.id, design: designView(d) } };
    },

    listDesigns({ sessionId } = {}) {
      const rows = [...db.designs.values()]
        .filter((d) => !sessionId || !d.sessionId || d.sessionId === sessionId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(designView);
      return { ok: true, payload: { designs: rows } };
    },

    /** 客户选定方案 → 绑定会话、阶段回落 plan、面板联动数据就绪（openPanel 由 Client 在工具结果中触发）。 */
    selectDesign({ sessionId, designId } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      if (locked(c)) return fail('CONFIG_LOCKED', '当前会话已提交部署或部署成功，配置已锁定；如需换方案请通过「再次部署」新建会话');
      const d = db.designs.get(designId);
      if (!d) return fail('DESIGN_NOT_FOUND', '方案不存在');
      c.designId = d.id;
      c.activeQuoteId = null; // 换方案 → 旧报价失效（与参数变更同语义）
      c.stage = 'plan';
      // 固定方案：模板变量 → 参数 Schema 注入会话（required 无默认值的参数部署前必须客户提供）
      if (d.type === 'fixed' && Array.isArray(d.paramSchema) && d.paramSchema.length) {
        c.paramSource = d.paramSchema;
        c.params = {};
        for (const p of d.paramSchema) c.params[p.name] = p.default ?? '';
      } else {
        c.paramSource = null; c.params = null;
      }
      // 从设计中提取展示性配置（部署前仍可经引擎统一确认）
      const ecs = d.resources.find((r) => r.type === 'ecs');
      if (ecs) c.config.spec = ecs.spec || c.config.spec;
      c.config.region = d.region || c.config.region;
      trace(c, '客户选定 AI 设计方案', `${d.name}（${d.price.total} 元/月 模拟）`);
      msg(c, `已选定方案「<b>${d.name}</b>」。右侧「解决方案 AI 工作台」已同步该方案的架构、明细与价格（模拟估算）。可继续调整或让我发起确认部署。`);
      ev('design_selected', { design_id: d.id, session_id: c.id, quote_amount: d.price.total }, c);
      touch(c); persistSoon();
      return { ok: true, payload: { designId: d.id, view: viewOf(c), panel: { action: 'open', stage: 'plan' } } };
    },

    getDesign({ designId } = {}) {
      const d = db.designs.get(designId);
      if (!d) return fail('DESIGN_NOT_FOUND', '方案不存在');
      return { ok: true, payload: { design: designView(d) } };
    },

    dshSessions({ sessionId } = {}) {
      const rows = [...db.conversations.values()]
        .filter((c) => !c.deleted && !c.archived)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((c) => {
          const inst = instanceOf(c);
          return {
            id: c.id, name: c.name, solutionId: c.solutionId || opts.defaultSolutionId, solutionName: solOf(c).name,
            stage: c.stage, status: statusOf(c), updatedAt: c.updatedAt,
            dshSessionId: c.dshSessionId || null, solutionVersion: c.release?.assetVersion || solOf(c).assetVersion || null,
            instanceId: inst?.id || null, instanceState: inst?.state || null
          };
        });
      return { ok: true, payload: { sessions: rows, current: sessionId || null } };
    },

    resize({ sessionId, spec, agree, confirm } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      if (c.release) return fail('REAL_RESIZE_CHANNEL', '真实实例改配须在固定模板参数范围内生成新计划、报价和审批，不使用模拟扩容。');
      const inst = instanceOf(c);
      if (!inst || inst.state !== 'running') return fail('NOT_RUNNING', '仅运行中的实例可扩容');
      const sol = solOf(c);
      const opts = sol.schema.spec?.options || [];
      if (!opts.includes(spec)) return fail('PARAM_OUT_OF_SCHEMA', '目标规格不在固定模板允许范围内');
      const cur = opts.indexOf(inst.spec);
      const target = opts.indexOf(spec);
      if (target <= cur) return fail('DOWNGRADE_NOT_SUPPORTED', '仅支持升配（目标规格需高于当前规格）；扩容会产生新增费用，不支持降配');
      if (!agree || !confirm) return fail('CONFIRM_REQUIRED', '扩容会变更资源并产生新增费用：需向客户说明变更范围、业务影响及新增费用，获得明确同意后将 agree 与 confirm 均设为 true');
      const oldMonthly = sol.priceRules.compute?.[inst.spec] ?? 0;
      const newMonthly = sol.priceRules.compute?.[spec] ?? 0;
      const diff = Math.max(0, newMonthly - oldMonthly);
      const from = inst.spec;
      inst.spec = spec;
      inst.resources = (inst.resources || []).map((r) => (r.type === 'ecs' ? { ...r, detail: spec } : r));
      inst.updatedAt = nowIso();
      ev('ops_action_result', { stack_id: inst.stackId, operation_type: 'resize', result: 'success', authorization_ref: `resize-${inst.id}-${nowIso()}` }, c);
      trace(c, '资源扩容（模拟）', `${from} → ${spec}；新增费用约 ¥${diff.toFixed(2)}/月（模拟报价）`);
      msg(c, `已按授权完成模拟扩容：${from} → <b>${spec}</b>。变更范围仅云服务器规格，新增费用约 ¥${diff.toFixed(2)}/月（模拟）；实际费用以账单为准。`);
      persistSoon();
      return { ok: true, payload: { view: viewOf(c), costNote: `扩容完成（模拟）：${from} → ${spec}，新增费用约 ¥${diff.toFixed(2)}/月`, panel: { action: 'open', stage: 'ops' } } };
    },

    bind({ sessionId, dshSessionId } = {}) {
      const c = sessionId ? getConv(sessionId) : ensureSession();
      if (!c || c.deleted) return fail('SESSION_NOT_FOUND', '会话不存在或已删除');
      if (dshSessionId) { c.dshSessionId = String(dshSessionId); persistSoon(); }
      return { ok: true, payload: { dshSessionId: c.dshSessionId || null, view: viewOf(c) } };
    },

    boundSession(dshSessionId) {
      if (!dshSessionId) return null;
      return [...db.conversations.values()].find((c) => !c.deleted && !c.archived && c.dshSessionId === dshSessionId) || null;
    },

    deploymentSession(session) {
      if (!session?.deploymentSessionId) return session;
      return { ...session, id: session.deploymentSessionId, configVersion: session.deploymentConfigVersion };
    },

    releaseForInstance(instanceId) {
      const instance = db.instances.get(instanceId);
      if (!instance) return null;
      return { solutionId: instance.solutionId, release: getConv(instance.conversationId)?.release || null,
        simulated: instance.simulated !== false };
    },

    openOperation({ instanceId, dshSessionId }) {
      const instance = db.instances.get(instanceId);
      if (!instance || instance.state === 'uninstalled') return fail('INSTANCE_NOT_FOUND', '实例不存在或已卸载');
      if (instance.cleanup?.status === 'running') return fail('CLEANUP_RUNNING', '实例正在卸载，请等待云端完成资源释放。');
      if (!dshSessionId || api.boundSession(dshSessionId)) return fail('SESSION_IN_USE', '请为运维创建独立会话');
      const source = getConv(instance.conversationId);
      const result = api.newSession({ solutionId: source?.solutionId ?? instance.solutionId ?? undefined, release: source?.release, dshSessionId });
      if (!result.ok) return result;
      const session = getConv(result.payload.sessionId);
      session.instanceId = instance.id;
      session.activeTaskId = instance.taskId || null;
      session.config = { ...(source?.config || session.config) };
      session.configVersion = source?.configVersion || 1;
      if (instance.simulated === false && source) {
        session.deploymentSessionId = source.deploymentSessionId || source.id;
        session.deploymentConfigVersion = source.deploymentConfigVersion || source.configVersion;
      }
      session.stage = 'ops';
      session.name = instance.label + ' · 运维';
      persistSoon();
      return api.overview({ sessionId: session.id });
    },

    openRelease(release, dshSessionId) {
      const existing = api.boundSession(dshSessionId);
      if (existing) {
        if (existing.release?.id !== release.id || existing.release?.assetVersion !== release.version) {
          return fail('SESSION_IN_USE', '此会话已绑定其他方案或版本，请使用新会话');
        }
        return api.overview({ sessionId: existing.id });
      }
      const next = api.newSession({
        dshSessionId,
        release: { ...release, templateId: release.checksum, templateName: release.name, assetVersion: release.version }
      });
      if (!next.ok) return next;
      const overview = api.overview({ sessionId: next.payload.sessionId });
      return { ...overview, payload: { ...overview.payload, created: true, panel: { action: 'open', stage: 'plan' } } };
    },

    // 内置演示方案入口。
    entry({ solutionId, version, dshSessionId } = {}) {
      const sid = solutionId || opts.defaultSolutionId;
      if (!Object.hasOwn(solutions, sid)) return fail('BAD_SOLUTION', '方案不存在或未发布');
      if (version && version !== solutions[sid].assetVersion) return fail('BAD_SOLUTION_VERSION', '方案版本不存在或未发布');
      const active = [...db.conversations.values()].filter((c) => !c.deleted && !c.archived && !c.release &&
        (c.solutionId || opts.defaultSolutionId) === sid && (!dshSessionId || c.dshSessionId === dshSessionId));
      let c = active.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
      let created = false;
      if (!c) {
        const r = api.newSession({ solutionId: sid, dshSessionId });
        if (!r.ok) return r;
        c = getConv(r.payload.sessionId);
        created = true;
      } else if (dshSessionId) {
        c.dshSessionId = String(dshSessionId);
      }
      touch(c); persistSoon();
      ev('workspace_enter', { entry_source: 'url', route: 'plugin', result: 'success' }, c);
      ev('session_restore_result', { restore_type: created ? 'first' : 'restore', result: 'success', stage: c.stage }, c);
      return { ok: true, payload: { created, sessionId: c.id, view: viewOf(c) } };
    },

    // Host 重启恢复：续跑 running 任务（PRD §3.5 页面/进程重启不中断）
    resumeRunning() {
      let n = 0;
      for (const t of db.tasks.values()) {
        if (t.status === 'running') {
          t.events.push({ at: nowIso(), level: 'info', message: '服务重启：任务状态已恢复，继续执行' });
          startTimer(t.id); n++;
        }
      }
      return n;
    },

    dispose() { for (const id of [...timers.keys()]) stopTimer(id); persist(); }
  };

  return api;
}
