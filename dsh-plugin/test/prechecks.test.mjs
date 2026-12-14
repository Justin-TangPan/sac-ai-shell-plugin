// prechecks.test.mjs — P3 真实预检回归：runPrechecks 三态、engine 预检门、host-evidence 投影。
// 契约依据 docs/engineering/p3-precheck-mapping.md；红线：未知即阻断，不得 Mock 顶替。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCloudApi, cidrV4Overlap } from '../cloudapi.js';
import { createEngine } from '../engine.js';
import { readHostDeploymentEvidence } from '../host-evidence.js';

const FIXED_DATE = new Date('2026-11-30T12:00:00Z');
const AK = { getCredentials: async () => ({ ak: 'A', sk: 'S' }) };

/** 按 URL 子串分发的 mock fetch（全部只读样例）。 */
function mkFetch(routes) {
  return async (url) => {
    for (const [pattern, res] of routes) {
      if (url.includes(pattern)) {
        const r = typeof res === 'function' ? res(url) : res;
        return new Response(r.body, {
          status: r.status || 200,
          headers: { 'content-type': 'application/json', 'x-request-id': r.requestId || 'req-x' }
        });
      }
    }
    return new Response(JSON.stringify({ unmatched: url }), { status: 500 });
  };
}

const PLAN = {
  ecs: { count: 1, flavorId: 'x1.2u.4g', coresPer: 2, ramGBPer: 4, imageName: 'Ubuntu 22.04 server 64bit', name: 'deploying-hermes-agent-demo', sellMode: 'postPaid' },
  vpc: { count: 1, name: 'deploying-hermes-agent-demo', cidr: '172.16.0.0/16' },
  subnet: { count: 1, name: 'deploying-hermes-agent-demo-subnet', cidr: '172.16.1.0/24' },
  securityGroup: { count: 1, name: 'deploying-hermes-agent-demo-sg', ruleCount: 2 },
  eip: { count: 1, bandwidthSize: 300, chargeMode: 'traffic' },
  epsId: null
};

const LIMITS_OK = { absolute: { maxTotalInstances: 200, totalInstancesUsed: 40, maxTotalCores: 3001, totalCoresUsed: 203, maxTotalRAMSize: 999999, totalRAMUsed: 99999, maxTotalFloatingIps: 10, totalFloatingIpsUsed: 0 } };
const QUOTAS_OK = { quotas: { resources: [
  { type: 'vpc', used: 40, quota: 200 }, { type: 'subnet', used: 41, quota: 100 },
  { type: 'securityGroup', used: 244, quota: 300 }, { type: 'securityGroupRule', used: 2123, quota: 5000 },
  { type: 'publicIp', used: 61, quota: 300 }
] } };

function greenRoutes({ limits = LIMITS_OK, quotas = QUOTAS_OK, vpcs = [], subnets = [], servers = [], flavors = [{ id: 'x1.2u.4g', name: 'x1.2u.4g', vcpus: 2, memory: 4096 }] } = {}) {
  return [
    ['iam.myhuaweicloud.com/v3/auth/projects', { body: JSON.stringify({ projects: [{ id: 'p1', name: 'cn-north-4', enabled: true }] }) }],
    ['cloudservers/limits', { body: JSON.stringify(limits) }],
    ['vpc.cn-north-4.myhuaweicloud.com/v1/pid-1/quotas', { body: JSON.stringify(quotas) }],
    ['vpc.cn-north-4.myhuaweicloud.com/v3/pid-1/vpc/quotas', { body: JSON.stringify({ quota: { security_group_rule: 5000, vpc: 200, virsubnet: -1 } }) }],
    ['ims.cn-north-4.myhuaweicloud.com/v1/cloudimages/quota', { body: JSON.stringify({ quotas: { resources: [{ type: 'image', used: 14, quota: 200 }] } }) }],
    ['cloudservers/flavors?flavor_id=', { body: JSON.stringify({ flavors }) }],
    ['flavor-sell-policies', { body: JSON.stringify({ count: 1, sell_policies: [{ flavor_id: 'x1.2u.4g', sell_mode: 'postPaid', sell_status: 'available' }] }) }],
    ['ims.cn-north-4.myhuaweicloud.com/v2/cloudimages', { body: JSON.stringify({ images: [{ id: 'img-1', name: 'Ubuntu 22.04 server 64bit', status: 'active', min_disk: 10 }] }) }],
    ['eip-bandwidth-limits', { body: JSON.stringify({ eip_bandwidth_limits: [
      { charge_mode: 'traffic', min_size: 1, max_size: 300 }, { charge_mode: 'bandwidth', min_size: 1, max_size: 2000 }
    ] }) }],
    ['vpc.cn-north-4.myhuaweicloud.com/v1/pid-1/vpcs', { body: JSON.stringify({ vpcs }) }],
    ['vpc.cn-north-4.myhuaweicloud.com/v1/pid-1/subnets', { body: JSON.stringify({ subnets }) }],
    ['vpc.cn-north-4.myhuaweicloud.com/v1/pid-1/security-groups', { body: JSON.stringify({ security_groups: [{ id: 'sg-a', name: 'other-sg' }] }) }],
    ['cloudservers/detail', { body: JSON.stringify({ servers }) }],
    ['eps.myhuaweicloud.com', { status: 401, body: JSON.stringify({ error_code: 'EPS.0003', error_msg: 'Unauthorized user.' }) }]
  ];
}

const mkApi = (routes) => createCloudApi({
  ...AK, fetchImpl: mkFetch(routes), now: () => FIXED_DATE,
  region: 'cn-north-4', projectId: 'pid-1'
});

test('P3 预检：EPS 声明降级 pass，但 Flexus X 可售性因 postPaid 通道不支持保持 unknown', async () => {
  const api = mkApi(greenRoutes());
  const r = await api.runPrechecks({ region: 'cn-north-4', projectId: 'pid-1', plan: PLAN, epsAcknowledged: true });
  assert.equal(r.allKnown, false, 'flavor_sellable 恒 unknown，未知即阻断');
  assert.equal(r.allPass, false);
  assert.equal(r.items.length, 12, '12 个预检项');
  const byItem = Object.fromEntries(r.items.map((x) => [x.item, x]));
  assert.equal(byItem.iam_auth_scope.status, 'pass');
  assert.equal(byItem.ecs_quota.status, 'pass');
  assert.equal(byItem.vpc_quota.status, 'pass');
  assert.equal(byItem.flavor_sellable.status, 'unknown');
  assert.equal(byItem.image_usable.status, 'pass');
  assert.equal(byItem.eip_bandwidth_limit.status, 'pass');
  assert.equal(byItem.name_conflict.status, 'pass');
  assert.equal(byItem.cidr_conflict.status, 'pass');
  assert.equal(byItem.eps_scope.status, 'pass');
  assert.match(byItem.eps_scope.api, /declared/, 'EPS 降级须记录声明');
  assert.match(byItem.eps_scope.summary.declaration, /未指定 enterprise_project_id/);
  assert.match(byItem.eps_scope.summary.declaration, /不证明实际 EPS ID、权限或资源归属/);
  assert.equal(byItem.ecs_quota.summary.need.instances, 1, '第五参数中的补充摘要必须写入证据');
  assert.equal(byItem.vpc_quota.summary.vpc.need, 1);
  assert.equal(byItem.flavor_sellable.summary.available, null);
  assert.equal(byItem.flavor_sellable.summary.sellModeUnsupported, true);
  assert.equal(byItem.flavor_sellable.summary.flexusX, true);
  assert.equal(byItem.flavor_sellable.summary.policies, undefined);
  assert.equal(byItem.image_usable.summary.id, 'img-1');
  assert.equal(byItem.eip_bandwidth_limit.summary.size, 300);
  assert.equal(byItem.name_conflict.summary.vpcs, 0);
  assert.equal(byItem.cidr_conflict.summary.subnets, 0);
  // 证据字段齐备（可落盘 prechecks.json）
  for (const x of r.items) assert.ok(x.evidence?.checked_at && x.evidence?.api, `证据字段：${x.item}`);
});

test('V1.1 资源配额检查只保留配额相关项，不执行 EPS、名称、CIDR 或可售性检查', async () => {
  const api = mkApi(greenRoutes());
  const r = await api.runPrechecks({ region: 'cn-north-4', projectId: 'pid-1', plan: PLAN, scope: 'quota' });
  assert.equal(r.scope, 'quota');
  assert.deepEqual(r.items.map((x) => x.item), [
    'iam_project', 'iam_auth_scope', 'ecs_quota', 'vpc_quota', 'vpc_quota_v3', 'ims_image_quota', 'eip_bandwidth_limit'
  ]);
  assert.equal(r.items.some((x) => ['flavor_sellable', 'image_usable', 'name_conflict', 'cidr_conflict', 'eps_scope'].includes(x.item)), false);
  assert.equal(r.allKnown, true);
  assert.equal(r.allPass, true);
});

test('P3 预检：EPS 未确认 → unknown，allKnown=false（未知即阻断）', async () => {
  const api = mkApi(greenRoutes());
  const r = await api.runPrechecks({ region: 'cn-north-4', projectId: 'pid-1', plan: PLAN, epsAcknowledged: false });
  assert.equal(r.allKnown, false);
  const eps = r.items.find((x) => x.item === 'eps_scope');
  assert.equal(eps.status, 'unknown');
  assert.match(eps.reason, /EPS_DOMAIN_CONTEXT_REQUIRED/);
});

test('P3 预检：区域项目直查 401 时使用 auth/projects 精确匹配回退，不因单接口失败中断整份预检', async () => {
  let authCalls = 0;
  const routes = [
    ['iam.myhuaweicloud.com/v3/projects?', { status: 401, body: JSON.stringify({ error_code: 'unauthorized' }) }],
    ['iam.myhuaweicloud.com/v3/auth/projects', () => {
      authCalls++;
      return { body: JSON.stringify({ projects: [{ id: 'resolved-p1', name: 'cn-north-4', enabled: true }] }) };
    }]
  ];
  const api = createCloudApi({ ...AK, fetchImpl: mkFetch(routes), now: () => FIXED_DATE, region: 'cn-north-4' });
  const r = await api.runPrechecks({ region: 'cn-north-4', plan: PLAN, epsAcknowledged: false });
  const project = r.items.find((x) => x.item === 'iam_project');
  assert.equal(project.status, 'pass');
  assert.equal(project.summary.project_id, 'resolved-p1');
  assert.equal(project.summary.discovery_method, 'auth_projects_exact_region_match');
  assert.equal(authCalls, 2, '一次用于回退解析，一次用于权限范围核验');
  assert.equal(r.items.length, 12, '项目回退后仍执行其余预检，不以 IAM 单接口错误提前结束');
});

test('P3 预检：项目解析与 IAM 范围均 401 时仍返回完整检查清单，项目级项目标 unknown', async () => {
  const routes = [
    ['iam.myhuaweicloud.com/v3/projects?', { status: 401, body: '{}' }],
    ['iam.myhuaweicloud.com/v3/auth/projects', { status: 401, body: '{}' }],
    ['eps.myhuaweicloud.com', { status: 401, body: '{}' }]
  ];
  const api = createCloudApi({ ...AK, fetchImpl: mkFetch(routes), now: () => FIXED_DATE, region: 'cn-north-4' });
  const r = await api.runPrechecks({ region: 'cn-north-4', plan: PLAN });
  assert.equal(r.items.length, 12, 'IAM 失败不能让其他检查项消失');
  assert.equal(r.items.find((x) => x.item === 'iam_project').status, 'unknown');
  assert.equal(r.items.find((x) => x.item === 'iam_auth_scope').status, 'unknown');
  assert.equal(r.items.find((x) => x.item === 'ecs_quota').status, 'unknown');
  assert.equal(r.items.find((x) => x.item === 'image_usable').status, 'unknown', '区域级检查也须保留真实失败状态');
  assert.equal(r.allKnown, false);
  assert.equal(r.allPass, false);
});

test('P3 预检：配额不足 → fail（如 instances 200/200）', async () => {
  const api = mkApi(greenRoutes({ limits: { absolute: { ...LIMITS_OK.absolute, totalInstancesUsed: 200 } } }));
  const r = await api.runPrechecks({ region: 'cn-north-4', projectId: 'pid-1', plan: PLAN, epsAcknowledged: true });
  const eq = r.items.find((x) => x.item === 'ecs_quota');
  assert.equal(eq.status, 'fail');
  assert.equal(r.allPass, false);
  assert.equal(r.allKnown, false, 'quota fail 之外 flavor_sellable 恒 unknown');
});

test('P3 预检：ECS RAM 配额字段缺失 → unknown，不得按 pass 放行', async () => {
  const absolute = { ...LIMITS_OK.absolute };
  delete absolute.maxTotalRAMSize;
  delete absolute.totalRAMUsed;
  const r = await mkApi(greenRoutes({ limits: { absolute } })).runPrechecks({
    region: 'cn-north-4', projectId: 'pid-1', plan: PLAN, epsAcknowledged: true
  });
  const ecs = r.items.find((x) => x.item === 'ecs_quota');
  assert.equal(ecs.status, 'unknown');
  assert.match(ecs.reason, /缺少.*内存上限字段/);
  assert.equal(ecs.summary.need.ramMB, 4096);
  assert.equal(r.allKnown, false);
});

test('P3 预检：规格详情没有 vCPU/内存时 ECS 配额按 unknown 阻断，不按 0 通过', async () => {
  const api = mkApi(greenRoutes({ flavors: [{ id: 'x1.2u.4g', name: 'x1.2u.4g' }] }));
  const plan = structuredClone(PLAN);
  delete plan.ecs.coresPer;
  delete plan.ecs.ramGBPer;
  const r = await api.runPrechecks({ region: 'cn-north-4', projectId: 'pid-1', plan, epsAcknowledged: true });
  assert.equal(r.items.find((x) => x.item === 'ecs_quota').status, 'unknown');
  assert.equal(r.items.find((x) => x.item === 'flavor_sellable').status, 'unknown');
  assert.equal(r.allPass, false);
});

test('P3 预检：Flexus X 规格可售性不走 ECS flavor-sell-policies，按 unknown 阻断', async () => {
  const r = await mkApi(greenRoutes()).runPrechecks({ region: 'cn-north-4', projectId: 'pid-1', plan: PLAN, epsAcknowledged: true });
  const flavor = r.items.find((x) => x.item === 'flavor_sellable');
  assert.equal(flavor.status, 'unknown');
  assert.equal(flavor.summary.exists, true);
  assert.equal(flavor.summary.available, null);
  assert.equal(flavor.summary.sellModeUnsupported, true);
  assert.equal(flavor.summary.flexusX, true);
  assert.match(flavor.reason, /Flexus X/);
  assert.match(flavor.reason, /不走 ECS flavor-sell-policies/);
  assert.equal(r.allKnown, false);
  assert.equal(r.allPass, false);
});

test('P3 预检：ECS 名称查询失败为 unknown，不伪装成重名 fail', async () => {
  const routes = greenRoutes();
  const serverRoute = routes.findIndex(([pattern]) => pattern === 'cloudservers/detail');
  routes[serverRoute][1] = { status: 500, body: JSON.stringify({ error_code: 'INTERNAL_ERROR' }) };
  const r = await mkApi(routes).runPrechecks({ region: 'cn-north-4', projectId: 'pid-1', plan: PLAN, epsAcknowledged: true });
  const name = r.items.find((x) => x.item === 'name_conflict');
  assert.equal(name.status, 'unknown');
  assert.match(name.reason, /无法确认服务器是否重名/);
});

test('P3 预检：名称与 CIDR 冲突（复刻历史 Hermes 网络冲突场景）→ fail', async () => {
  const api = mkApi(greenRoutes({
    vpcs: [{ id: 'vpc-hermes', name: 'hermes-agent-cgea-vpc', cidr: '172.16.0.0/16', status: 'OK' }],
    subnets: [{ id: 'subnet-hermes', name: 'hermes-agent-cgea-subnet', cidr: '172.16.1.0/24', vpc_id: 'vpc-hermes', status: 'ACTIVE' }],
    servers: [{ id: 'srv-1', name: 'need-fss-84169368-hermes', status: 'SHUTOFF' }]
  }));
  const r = await api.runPrechecks({
    region: 'cn-north-4', projectId: 'pid-1', plan: PLAN, epsAcknowledged: true,
  });
  const nc = r.items.find((x) => x.item === 'name_conflict');
  const cc = r.items.find((x) => x.item === 'cidr_conflict');
  // 计划名称与历史不同名 → name_conflict 应 pass（服务器检索命中的是模糊结果但无同名）
  assert.equal(nc.status, 'pass', '无同名资源');
  // 计划 172.16.0.0/16 与历史 VPC 同段 → CIDR 冲突必须 fail
  assert.equal(cc.status, 'fail');
  assert.match(cc.reason, /hermes-agent-cgea-vpc/);
});

test('P3 预检：未提供名称/网段清单 → 相应项 unknown（不猜）', async () => {
  const api = mkApi(greenRoutes());
  const r = await api.runPrechecks({ region: 'cn-north-4', projectId: 'pid-1', plan: { eip: PLAN.eip }, epsAcknowledged: true });
  assert.equal(r.allKnown, false);
  assert.equal(r.items.find((x) => x.item === 'name_conflict').status, 'unknown');
  assert.equal(r.items.find((x) => x.item === 'cidr_conflict').status, 'unknown');
  assert.equal(r.items.find((x) => x.item === 'flavor_sellable').status, 'unknown');
});

test('cidrV4Overlap 单元：包含/相交/分离', () => {
  assert.equal(cidrV4Overlap('172.16.0.0/16', '172.16.1.0/24'), true, '子网含于网段');
  assert.equal(cidrV4Overlap('172.16.1.0/24', '172.16.1.1/32'), true);
  assert.equal(cidrV4Overlap('10.1.0.0/24', '172.16.0.0/16'), false, '分离');
  assert.equal(cidrV4Overlap('bogus', '172.16.0.0/16'), null, '不可解析→null→调用方按 unknown');
});

// —— engine 预检门：release 会话在 real+validate 适配器下接管；无适配器/mock 保持原路径 ——
const REL = {
  id: 'hermes-agent-preview', name: 'Hermes', templateId: 'tpl', templateName: 'tpl',
  defaults: { system_disk_size: '100' }, schema: {}, version: '1.0.0', assetVersion: '1.0.0',
  checksum: 'ck', previewOnly: true, plan: { resources: [] }
};

test('engine：release 会话 validate 门（real 适配器接管；QUOTA_ADAPTER_REQUIRED 仅无适配器/mock 模式）', async () => {
  // real + validate 适配器：适配器错误（预检门）原样进入 validation，real=true
  const e1 = createEngine({ dataFile: null, mode: 'real', adapters: { validate: () => ({ errors: [{ code: 'PRECHECKS_UNKNOWN', message: '存在 1 项未知预检（eps_scope）：未知即不可部署（红线）。' }] }) } });
  e1.load();
  const sid1 = e1.newSession({ release: { ...REL } }).payload.sessionId;
  const v1 = e1.validate({ sessionId: sid1 });
  assert.equal(v1.ok, true);
  assert.equal(v1.payload.validation.ok, false);
  assert.equal(v1.payload.validation.real, true);
  assert.ok(v1.payload.validation.errors.some((x) => x.code === 'PRECHECKS_UNKNOWN'));
  // 部署守卫：release 会话先触发报价通道缺失（原行为顺序），失败不冒充
  const d1 = await e1.deploy({ sessionId: sid1, confirm: true });
  assert.equal(d1.ok, false);

  // real 无 validate 适配器：保持 QUOTA_ADAPTER_REQUIRED
  const e2 = createEngine({ dataFile: null, mode: 'real', adapters: {} });
  const sid2 = e2.newSession({ release: { ...REL } }).payload.sessionId;
  const v2 = e2.validate({ sessionId: sid2 });
  assert.ok(v2.payload.validation.errors.some((x) => x.code === 'QUOTA_ADAPTER_REQUIRED'));
  assert.equal(v2.payload.validation.real, false);

  // mock 模式：release 保持原路径（不受 real 适配器存在影响）
  const e3 = createEngine({ dataFile: null, mode: 'mock', adapters: { validate: () => ({ errors: [] }) } });
  const sid3 = e3.newSession({ release: { ...REL } }).payload.sessionId;
  const v3 = e3.validate({ sessionId: sid3 });
  assert.ok(v3.payload.validation.errors.some((x) => x.code === 'QUOTA_ADAPTER_REQUIRED'), 'mock 模式 release 保持原阻断');
});

test('engine：release+real 且预检全通过（适配器 errors=[]）→ validation.ok=true', async () => {
  const e = createEngine({ dataFile: null, mode: 'real', adapters: { validate: () => ({ errors: [] }) } });
  e.load();
  const sid = e.newSession({ release: { ...REL } }).payload.sessionId;
  const v = e.validate({ sessionId: sid });
  assert.equal(v.payload.validation.ok, true);
  assert.equal(v.payload.validation.real, true);
});

test('engine：preview-only 发布方案可使用独立只读真实预检通道，未知项仍阻断', () => {
  const e = createEngine({ dataFile: null, mode: 'mock', publishedValidate: () => ({ errors: [{ code: 'PRECHECKS_UNKNOWN', message: 'unknown' }] }) });
  e.load();
  const sid = e.newSession({ release: { ...REL } }).payload.sessionId;
  const v = e.validate({ sessionId: sid });
  assert.equal(v.payload.validation.real, true);
  assert.equal(v.payload.validation.ok, false);
  assert.equal(v.payload.validation.errors[0].code, 'PRECHECKS_UNKNOWN');
});

// —— host-evidence：prechecks.json 投影与警告 ——
test('host-evidence：投影 prechecks（unknownItems → 警告「未知即禁止部署」）', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prechecks-ev-'));
  const ws = path.join(root, 'c-1', 'config-1');
  fs.mkdirSync(ws, { recursive: true });
  const tpl = 'terraform {}\n';
  const crypto = await import('node:crypto');
  const digest = crypto.createHash('sha256').update(tpl, 'utf8').digest('hex');
  fs.writeFileSync(path.join(ws, 'tpl.tf'), tpl);
  fs.writeFileSync(path.join(ws, 'solution-manifest.json'), JSON.stringify({
    solutionId: 'sol-1', version: '1.0.0', checksum: digest, sessionId: 'c-1', configVersion: 1, templateFiles: ['tpl.tf']
  }));
  fs.writeFileSync(path.join(ws, '.deployment.json'), JSON.stringify({ created_with: 'aishell-deploy', status: {} }));
  fs.writeFileSync(path.join(ws, 'prechecks.json'), JSON.stringify({
    session_id: 'c-1', solution_id: 'sol-1', release_version: '1.0.0', config_version: 1, plan_digest: digest,
    checked_at: '2026-11-30T12:00:00.000Z', all_known: false, all_pass: false,
    items: [{ item: 'eps_scope', status: 'unknown', reason: 'EPS_TOKEN_REQUIRED' }, { item: 'vpc_quota', status: 'pass' }]
  }));
  const ev = await readHostDeploymentEvidence({
    deploymentsRoot: root,
    session: { id: 'c-1', configVersion: 1 },
    release: { id: 'sol-1', version: '1.0.0', checksum: digest }
  });
  assert.equal(ev.available, true);
  assert.equal(ev.prechecks.allKnown, false);
  assert.deepEqual(ev.prechecks.unknownItems, ['eps_scope']);
  assert.equal(ev.prechecks.epsVerified, false);
  assert.equal(ev.prechecks.epsDeclarationOnly, false);
  assert.ok(ev.warnings.some((w) => w.includes('未知预检') && w.includes('eps_scope')));
  fs.writeFileSync(path.join(ws, 'prechecks.json'), JSON.stringify({
    session_id: 'c-1', solution_id: 'sol-1', release_version: '1.0.0', config_version: 1, plan_digest: digest,
    checked_at: '2026-11-30T12:01:00.000Z', all_known: true, all_pass: true,
    items: [{ item: 'eps_scope', status: 'pass', api: '(declared) 默认企业项目' }, { item: 'vpc_quota', status: 'pass', api: 'GET quota' }]
  }));
  const declaration = await readHostDeploymentEvidence({
    deploymentsRoot: root,
    session: { id: 'c-1', configVersion: 1 },
    release: { id: 'sol-1', version: '1.0.0', checksum: digest }
  });
  assert.equal(declaration.prechecks.epsDeclarationOnly, true);
  assert.equal(declaration.prechecks.epsVerified, false);
  assert.ok(declaration.warnings.some((w) => w.includes('未核验项目 ID')));
  fs.rmSync(root, { recursive: true, force: true });
});
