import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  buildPublishedPlanModel,
  formatPublishedOptionDisplay,
  formatPublishedOptionLabel,
  buildDeploymentCheckSummary
} from '../published-plan-model.js';

test('deployment check card: deployment secrets do not block precheck or quote', () => {
  const result = buildDeploymentCheckSummary({ schema: { admin_password: { type: 'secret', required: true, label: '实例登录密码' } }, config: { admin_password: '' } });
  assert.equal(result.status, '未开始');
  assert.deepEqual(result.missing, []);
  assert.equal(result.canContinue, false);
});

test('deployment check card: EPS acknowledgment is not an EPS verification or a pass', () => {
  const result = buildDeploymentCheckSummary({ schema: {}, config: {}, epsAcknowledged: true, validation: { ok: false, errors: [{ code: 'PRECHECKS_UNKNOWN' }] }, evidence: {
    prechecks: { allKnown: true, allPass: true, unknownItems: [], failItems: [], epsDeclarationOnly: true, epsVerified: false },
    plan: { current: true }, quote: { complete: true }
  } });
  assert.equal(result.status, '待确认');
  assert.match(result.epsText, /未核验/);
  assert.equal(result.canContinue, false);
});

test('deployment check card: displays checking, failed, pass and stale evidence states distinctly', () => {
  const base = { schema: {}, config: {}, epsAcknowledged: true, validation: { ok: true, errors: [] }, evidence: {
    prechecks: { allKnown: true, allPass: true, unknownItems: [], failItems: [], epsDeclarationOnly: false, epsVerified: true },
    plan: { current: true }, quote: { complete: true }
  } };
  assert.equal(buildDeploymentCheckSummary({ ...base, checking: true }).status, '检查中');
  assert.equal(buildDeploymentCheckSummary({ ...base, evidence: { ...base.evidence, prechecks: { ...base.evidence.prechecks, allPass: false, failItems: ['vpc_quota'] } } }).status, '未通过');
  assert.equal(buildDeploymentCheckSummary(base).status, '通过');
  assert.equal(buildDeploymentCheckSummary({ ...base, evidence: { ...base.evidence, prechecks: null, plan: { current: false }, quote: null } }).status, '未开始');
  const stale = buildDeploymentCheckSummary({ ...base, evidence: { ...base.evidence, prechecks: null, prechecksStale: true, plan: { saved: true, current: false }, quote: null } });
  assert.equal(stale.status, '待确认');
  assert.match(stale.capacityText, /配置或证据已变化/);
});

test('deployment check card: unknown EPS stays pending and quote is never fabricated', () => {
  const result = buildDeploymentCheckSummary({ schema: {}, config: {}, validation: { ok: true, errors: [] }, evidence: {
    prechecks: { allKnown: false, allPass: false, unknownItems: ['eps_scope'], failItems: [], epsDeclarationOnly: false, epsVerified: false },
    plan: { current: false }, quote: null
  } });
  assert.equal(result.status, '待确认');
  assert.match(result.quoteText, /尚未获取真实报价/);
  assert.equal(result.canContinue, false);
});

const releaseView = () => ({
  solution: {
    id: 'hermes-agent', name: 'Hermes Agent 单机部署', assetVersion: '1.0.3', published: true,
    description: '华为云北京四单机部署。',
    usage: '通过受控 Cloud Shell SSH 隧道访问应用。',
    plan: {
      resources: [
        { address: 'huaweicloud_compute_instance.compute_instance', type: 'huaweicloud_compute_instance', dependsOn: ['huaweicloud_networking_secgroup.secgroup', 'huaweicloud_vpc_eip.vpc_eip', 'huaweicloud_vpc_subnet.subnet'] },
        { address: 'huaweicloud_networking_secgroup.secgroup', type: 'huaweicloud_networking_secgroup', dependsOn: [] },
        { address: 'huaweicloud_networking_secgroup_rule.allow_ping', type: 'huaweicloud_networking_secgroup_rule', dependsOn: ['huaweicloud_networking_secgroup.secgroup'] },
        { address: 'huaweicloud_networking_secgroup_rule.cloud_shell', type: 'huaweicloud_networking_secgroup_rule', dependsOn: ['huaweicloud_networking_secgroup.secgroup'] },
        { address: 'huaweicloud_vpc.vpc', type: 'huaweicloud_vpc', dependsOn: [] },
        { address: 'huaweicloud_vpc_eip.vpc_eip', type: 'huaweicloud_vpc_eip', dependsOn: [] },
        { address: 'huaweicloud_vpc_subnet.subnet', type: 'huaweicloud_vpc_subnet', dependsOn: ['huaweicloud_vpc.vpc'] }
      ],
      requiredVariables: [], outputs: ['eip_address', 'ecs_id'],
      enterpriseProject: { variable: 'enterprise_project_id', declared: true, sensitive: false, hasDefault: true, defaultValue: null,
        description: '为空时不指定企业项目（资源归属账号默认企业项目）。' }
    }
  },
  schema: {
    ecs_flavor: { default: 'x1.2u.4g', options: ['x1.2u.4g', 'x1.4u.8g', 'x1.8u.16g'] },
    system_disk_size: { default: '100', options: ['100', '200', '300'] },
    bandwidth_size: { default: '300', options: ['5', '10', '20', '100', '300'] },
    charging_mode: { default: 'postPaid', options: ['postPaid', 'prePaid'] },
    charging_unit: { default: 'month', options: ['month', 'year'] },
    charging_period: { default: '1', options: ['1', '3'] },
    admin_password: { default: '', required: true, type: 'secret', minLength: 8, maxLength: 26, label: '实例登录密码' }
  },
  defaults: { ecs_flavor: 'x1.2u.4g', system_disk_size: '100', bandwidth_size: '300', charging_mode: 'postPaid', charging_unit: 'month', charging_period: '1', admin_password: '' },
  config: { ecs_flavor: 'x1.2u.4g', system_disk_size: '100', bandwidth_size: '300', charging_mode: 'postPaid', charging_unit: 'month', charging_period: '1', admin_password: '' }
});

test('published plan model preserves the released Terraform graph and localizes customer-facing resources', () => {
  const model = buildPublishedPlanModel(releaseView());
  assert.equal(model.version, '1.0.3');
  assert.equal(model.resources.length, 7);
  assert.equal(model.graphEdges.length, 6);
  assert.ok(model.graphEdges.some((edge) => edge.from === 'huaweicloud_vpc.vpc' && edge.to === 'huaweicloud_vpc_subnet.subnet'));
  assert.ok(model.graphEdges.some((edge) => edge.from === 'huaweicloud_vpc_eip.vpc_eip' && edge.to === 'huaweicloud_compute_instance.compute_instance'));
  assert.ok(model.inventory.some((item) => item.label === '虚拟私有云 VPC'));
  assert.ok(model.inventory.some((item) => item.label === '安全组规则：Cloud Shell SSH'));
});

test('system disk is shown as ECS configuration and admin password is the required sensitive login', () => {
  const model = buildPublishedPlanModel(releaseView());
  assert.equal(model.resources.some((item) => item.type === 'huaweicloud_blockstorage_volume'), false);
  assert.equal(model.inventory.find((item) => item.label === '云服务器系统盘').quantity, 'ECS 内嵌配置，不是独立 Terraform 资源');
  const adminPassword = model.configuration.find((item) => item.key === 'admin_password');
  assert.equal(adminPassword.required, true);
  assert.equal(adminPassword.missing, true);
  assert.match(adminPassword.value, /实例登录密码|必填/);
  assert.match(adminPassword.help, /不回显/);
  assert.doesNotMatch(JSON.stringify(model), /Password-1234-Acceptance/);
  assert.doesNotMatch(JSON.stringify(model), /keypair_name/);
});

test('sensitive password is masked in the published plan model and never echoed', () => {
  const view = releaseView();
  view.config.admin_password = 'Password-1234-Acceptance';
  const model = buildPublishedPlanModel(view);
  const row = model.configuration.find((item) => item.key === 'admin_password');
  assert.equal(row.required, true);
  assert.equal(row.missing, false);
  assert.match(row.value, /已设置/);
  assert.doesNotMatch(JSON.stringify(model), /Password-1234-Acceptance/);
});

test('published plan distinguishes a Terraform EPS variable from a catalog parameter', () => {
  const model = buildPublishedPlanModel(releaseView());
  const row = model.configuration.find((item) => item.key === 'enterprise_project_id');
  assert.ok(row);
  assert.equal(row.unavailable, true);
  assert.match(row.value, /模板变量 enterprise_project_id 已声明/);
  assert.match(row.value, /Terraform 默认值：null/);
  assert.match(row.help, /未开放该变量/);
  assert.match(row.help, /不代表实际 EPS ID、权限或资源归属已核验/);
});

test('display values are localized and units are explicit without adding prices', () => {
  const model = buildPublishedPlanModel(releaseView());
  const valueOf = (key) => model.configuration.find((item) => item.key === key).value;
  assert.equal(valueOf('system_disk_size'), '默认：100 GB');
  assert.equal(valueOf('bandwidth_size'), '默认：300 Mbit/s');
  assert.equal(valueOf('charging_mode'), '默认：按需计费');
  assert.equal(valueOf('charging_period'), '默认：1 个月');
  assert.equal('price' in model, false);
  assert.equal(model.accessFlow.at(-1).managed, false);
});

test('resource selectors localize labels without rewriting submitted Terraform option values', async () => {
  const cases = [
    ['charging_mode', 'postPaid', '按需计费'], ['charging_mode', 'prePaid', '包年包月'],
    ['charging_unit', 'month', '月'], ['charging_unit', 'year', '年'],
    ['system_disk_size', '100', '100 GB'], ['bandwidth_size', '300', '300 Mbit/s'],
    ['charging_period', '1', '1 年', { charging_unit: 'year' }],
    ['ecs_flavor', 'x1.2u.4g', 'x1.2u.4g（Flexus X）']
  ];
  for (const [key, value, label, config = {}] of cases) {
    assert.equal(formatPublishedOptionLabel(key, value, config), label);
  }
  assert.equal(
    formatPublishedOptionDisplay('charging_unit', 'month', { default: 'month' }, { charging_mode: 'postPaid' }),
    '月（默认，按需计费时不生效）'
  );
  assert.equal(
    formatPublishedOptionDisplay('charging_unit', 'year', { default: 'month' }, { charging_mode: 'postPaid' }),
    '年（按需计费时不生效）'
  );
  assert.equal(
    formatPublishedOptionDisplay('charging_unit', 'month', { default: 'month' }, { charging_mode: 'prePaid' }),
    '月（默认）'
  );
  assert.equal(formatPublishedOptionLabel('unknown_field', 'raw-value'), 'raw-value');
  const entry = await readFile(new URL('../client-entry.js', import.meta.url), 'utf8');
  assert.match(entry, /formatPublishedOptionDisplay\(k, o, f, cfg, v\.defaults \|\| \{\}\)/,
    'the displayed label is separate from the raw option value submitted through the form');
});
