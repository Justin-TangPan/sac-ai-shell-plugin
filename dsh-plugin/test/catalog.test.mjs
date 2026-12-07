import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCatalog as productionCatalog, parseTemplate } from '../catalog.js';
import { createCatalog, testAttestation } from './catalog-test-harness.mjs';
import { createEngine } from '../engine.js';

const template = Buffer.from(`
variable "enterprise_project_id" {
  type = string
  default = null
  description = "为空时按账号默认企业项目处理。"
}
variable "vpc_name" {
  default = "lab"
}
resource "huaweicloud_vpc" "base" {
  name = var.vpc_name
  cidr = "10.0.0.0/16"
  enterprise_project_id = var.enterprise_project_id
}
resource "huaweicloud_vpc_subnet" "subnet" {
  vpc_id = huaweicloud_vpc.base.id
}
output "vpc_id" {
  value = huaweicloud_vpc.base.id
}`);
const draft = {
  id: 'fixed-vpc', version: '1.0.0', name: 'Fixed VPC', app: 'VPC', description: 'Published VPC', prompt: 'Describe the registered VPC.',
  epsVar: 'enterprise_project_id', output: 'vpc_id',
  templateUrl: 'https://unit-test.obs.cn-north-4.myhuaweicloud.com/main.tf',
  checksum: createHash('sha256').update(template).digest('hex'),
  parameterOptions: { vpc_name: ['lab', 'production'] }
};
const deliveryDefaults = {
  nodeMapping: [], stateMapping: {}, healthCheck: { enabled: false, type: '', urlTemplate: '' },
  exceptionPolicy: {}, capability: { monitor: false, logs: false, resize: false, uninstall: false }, supportTicket: ''
};

test('publishes and pins immutable versions, verifies bytes again on every entry, and supports offlining', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-catalog-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let bytes = template;
  const catalog = createCatalog({ dir, fetcher: async () => new Response(bytes) });
  const saved = await catalog.save(draft);
  assert.equal(await catalog.resolve(draft.id), null);
  await catalog.submitReview(draft.id, 'publisher');
  await catalog.review(draft.id, 'approve', 'publisher');
  await catalog.recordTest(draft.id, { revision: saved.revision, attestation: testAttestation(saved.revision, draft.checksum) }, 'publisher');
  await catalog.publish(draft.id, 'publisher');
  await assert.rejects(catalog.publish(draft.id, 'publisher'), /版本已存在/);
  const updated = await catalog.save({ ...draft, version: '2.0.0', name: 'Updated' });
  await catalog.submitReview(draft.id, 'publisher');
  await catalog.review(draft.id, 'approve', 'publisher');
  await catalog.recordTest(draft.id, { revision: updated.revision, attestation: testAttestation(updated.revision, draft.checksum) }, 'publisher');
  await catalog.publish(draft.id, 'publisher');
  assert.equal((await catalog.resolve(draft.id)).version, '2.0.0');
  const earlier = await catalog.resolve(draft.id, '1.0.0');
  assert.equal(earlier.name, 'Fixed VPC');
  assert.deepEqual(earlier.plan.resources[1].dependsOn, ['huaweicloud_vpc.base']);
  assert.deepEqual(earlier.plan.enterpriseProject, {
    variable: 'enterprise_project_id', declared: true, sensitive: false, hasDefault: true,
    defaultValue: null, description: '为空时按账号默认企业项目处理。'
  });
  assert.equal(earlier.schema.vpc_name.type, 'text');
  assert.equal(earlier.schema.vpc_name.default, 'lab');
  assert.equal(await catalog.resolve(draft.id, '9.0.0'), null);
  bytes = Buffer.from('mutated');
  await assert.rejects(catalog.resolve(draft.id), /摘要不一致/);
  await assert.rejects(catalog.validate({ ...draft, templateUrl: 'https://127.0.0.1/main.tf' }), /华为云 OBS/);
  await catalog.offline(draft.id, 'publisher');
  assert.equal(await catalog.resolve(draft.id, '1.0.0'), null);
});

test('published template configuration is isolated by DSH session and never enters mock cloud paths', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-catalog-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const catalog = createCatalog({ dir, fetcher: async () => new Response(template) });
  const saved = await catalog.save(draft);
  await catalog.submitReview(draft.id, 'publisher');
  await catalog.review(draft.id, 'approve', 'publisher');
  await catalog.recordTest(draft.id, { revision: saved.revision, attestation: testAttestation(saved.revision, draft.checksum) }, 'publisher');
  await catalog.publish(draft.id, 'publisher');
  const release = await catalog.resolve(draft.id);
  const engine = createEngine();
  assert.equal(engine.boundSession('ordinary-chat'), null);
  const one = engine.openRelease(release, 'dsh-one').payload.sessionId;
  const two = engine.openRelease(release, 'dsh-two').payload.sessionId;
  assert.notEqual(one, two);
  assert.equal(engine.openRelease(release, 'dsh-one').payload.sessionId, one);
  assert.equal(engine.openRelease({ ...release, version: '2.0.0' }, 'dsh-one').error.code, 'SESSION_IN_USE');
  assert.equal(engine.updateConfig({ sessionId: one, key: 'vpc_name', value: 'production' }).ok, true);
  assert.equal(engine.overview({ sessionId: two }).payload.view.config.vpc_name, 'lab');
  assert.equal((await engine.quote({ sessionId: one })).error.code, 'QUOTE_ADAPTER_REQUIRED');
  assert.equal(engine.deploy({ sessionId: one, confirm: true }).error.code, 'REAL_DEPLOY_CHANNEL');
});


test('required non-secret text parameters accept account resource names and block missing or unsafe deployment inputs', () => {
  const bytes = Buffer.from(template.toString() + `
variable "resource_name" {
  type = string
  validation {
    condition = length(regexall("^[A-Za-z0-9_-]+$", var.resource_name)) > 0
    error_message = "invalid resource name"
  }
}`);
  const asset = { ...draft, parameterOptions: {} };
  const parsed = parseTemplate(new URL(draft.templateUrl), bytes, asset);
  assert.equal(parsed.schema.resource_name.type, 'text');
  const engine = createEngine();
  const id = engine.openRelease({ ...asset, ...parsed }, 'text-input-session').payload.sessionId;
  assert.equal(engine.updateConfig({ sessionId: id, key: 'resource_name', value: '' }).ok, false);
  assert.equal(engine.updateConfig({ sessionId: id, key: 'resource_name', value: '../secret' }).ok, false);
  assert.equal(engine.updateConfig({ sessionId: id, key: 'resource_name', value: 'my-prod-name_1' }).ok, true);
  assert.equal(engine.overview({ sessionId: id }).payload.view.config.resource_name, 'my-prod-name_1');
});

test('Terraform validation enums drive selectable resource configuration', () => {
  const bytes = Buffer.from(template.toString() + `
variable "charging_mode" {
  type = string
  default = "postPaid"
  validation {
    condition = contains(["postPaid", "prePaid"], var.charging_mode)
    error_message = "invalid charging mode"
  }
}`);
  const parsed = parseTemplate(new URL(draft.templateUrl), bytes, { ...draft, parameterOptions: {} });
  assert.deepEqual(parsed.schema.charging_mode.options, ['postPaid', 'prePaid']);
  assert.equal(parsed.schema.charging_mode.default, 'postPaid');
});

test('region artifacts select the correct regional template', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-catalog-region-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const north = Buffer.from(template.toString() + '\n# cn-north-4');
  const east = Buffer.from(template.toString() + '\n# cn-east-4');
  const hashOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const catalog = createCatalog({ dir, fetcher: async (url) => new RegExp('north').test(url) ? new Response(north) : new Response(east) });
  const regionDraft = {
    ...draft,
    templateUrl: 'https://unit-test.obs.cn-north-4.myhuaweicloud.com/base.tf',
    checksum: hashOf(north),
    regions: [
      { region: 'cn-north-4', templateUrl: 'https://unit-test.obs.cn-north-4.myhuaweicloud.com/north.tf', checksum: hashOf(north) },
      { region: 'cn-east-4', templateUrl: 'https://unit-test.obs.cn-east-4.myhuaweicloud.com/east.tf', checksum: hashOf(east) }
    ]
  };
  const saved = await catalog.save(regionDraft);
  await catalog.submitReview(regionDraft.id, 'publisher');
  await catalog.review(regionDraft.id, 'approve', 'publisher');
  await catalog.recordTest(regionDraft.id, { revision: saved.revision, attestation: testAttestation(saved.revision, regionDraft.checksum) }, 'publisher');
  await catalog.publish(regionDraft.id, 'publisher');
  const northRelease = await catalog.resolve(regionDraft.id, null, 'cn-north-4');
  const eastRelease = await catalog.resolve(regionDraft.id, null, 'cn-east-4');
  assert.equal(northRelease.templateUrl, regionDraft.regions[0].templateUrl);
  assert.equal(eastRelease.templateUrl, regionDraft.regions[1].templateUrl);
  assert.equal(await catalog.resolve(regionDraft.id, null, 'cn-south-1'), null);
});

test('sensitive password parameter becomes a secret schema without echoing its value', () => {
  const bytes = Buffer.from(template.toString() + `
variable "admin_password" {
  type = string
  sensitive = true
}
resource "huaweicloud_compute_instance" "instance" {
  admin_pass = var.admin_password
}`);
  const asset = { ...draft, parameterOptions: { ...draft.parameterOptions, admin_password: { type: 'secret', required: true, minLength: 8, maxLength: 26 } } };
  const parsed = parseTemplate(new URL(draft.templateUrl), bytes, asset);
  assert.equal(parsed.schema.admin_password.type, 'secret');
  assert.equal(parsed.schema.admin_password.default, '');
  assert.equal(parsed.schema.admin_password.required, true);
  assert.equal(parsed.schema.admin_password.minLength, 8);
  assert.equal(parsed.schema.admin_password.maxLength, 26);
  assert.equal(parsed.schema.admin_password.label, '实例登录密码');
  assert.equal(parsed.plan.requiredVariables.includes('admin_password'), true);
});

test('secret parameter rejects a non-sensitive Terraform variable', () => {
  const bytes = Buffer.from(template.toString() + '\nvariable "admin_password" {\n type = string\n }');
  const asset = { ...draft, parameterOptions: { admin_password: { type: 'secret', required: true, minLength: 8, maxLength: 26 } } };
  assert.throws(() => parseTemplate(new URL(draft.templateUrl), bytes, asset), /敏感密码参数/);
});

test('catalog read migrates stale Hermes keypair draft to admin_password and preserves clean drafts', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-catalog-migrate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'catalog.json');
  const baseDraft = {
    id: 'hermes-agent', version: '1.0.4', name: 'Hermes Agent', app: 'ECS',
    description: 'Hermes Agent 单机部署', prompt: 'Describe deployment.', epsVar: 'enterprise_project_id',
    output: 'instance_id', templateUrl: 'https://unit-test.obs.cn-north-4.myhuaweicloud.com/main.tf',
    checksum: createHash('sha256').update(template).digest('hex')
  };
  const staleDraft = {
    ...baseDraft,
    parameterOptions: { keypair_name: { type: 'text', required: true, maxLength: 64 } },
    skill: '### 登录方式（密钥对，不是口令）\n- keypair_name 是部署前必填文本参数。\n- 使用账号内已有的 SSH 密钥或密钥对完成 SSH 登录。'
  };
  const staleRow = { id: 'hermes-agent', revision: 4, draftStatus: 'draft', testRecords: [], releases: {}, audit: [], activeVersion: null, draft: staleDraft };
  await writeFile(file, JSON.stringify({ 'hermes-agent': staleRow }, null, 2), 'utf8');
  const catalog = productionCatalog({ dir, fetcher: async () => new Response(template) });
  const migrated = (await catalog.list()).find((row) => row.id === 'hermes-agent');
  assert.deepEqual(migrated.draft.parameterOptions, { admin_password: { type: 'secret', required: true, minLength: 8, maxLength: 26 } });
  assert.equal(Object.hasOwn(migrated.draft.parameterOptions, 'keypair_name'), false);
  assert.doesNotMatch(migrated.draft.skill, /keypair_name|key_pair|keypair|SSH 密钥|密钥对/);
  assert.match(migrated.draft.skill, /admin_password/);
  assert.match(migrated.draft.skill, /实例密码/);

  const cleanDraft = {
    ...baseDraft,
    parameterOptions: { admin_password: { type: 'secret', required: true, minLength: 8, maxLength: 26 } },
    skill: '### 登录方式（实例密码）\n- 实例登录使用 `admin_password` 敏感参数。'
  };
  const cleanRow = { id: 'hermes-agent', revision: 5, draftStatus: 'draft', testRecords: [], releases: {}, audit: [], activeVersion: null, draft: cleanDraft };
  await writeFile(file, JSON.stringify({ 'hermes-agent': cleanRow }, null, 2), 'utf8');
  const preserved = (await catalog.list()).find((row) => row.id === 'hermes-agent');
  assert.deepEqual(preserved.draft.parameterOptions, cleanDraft.parameterOptions);
  assert.equal(preserved.draft.skill, cleanDraft.skill);
});

async function withCatalog(t, fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-catalog-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const catalog = createCatalog({ dir, fetcher: async () => new Response(template) });
  return fn(catalog);
}

test('SR-07 draft optimistic lock rejects stale revisions and saves without an expected revision', async (t) => {
  await withCatalog(t, async (catalog) => {
    assert.equal((await catalog.save(draft)).revision, 1);
    await assert.rejects(catalog.save(draft, 0), /并发冲突：草稿已被他人更新，请刷新后重试/);
    assert.equal((await catalog.save(draft, 1)).revision, 2);
    assert.equal((await catalog.save(draft)).revision, 3);
  });
});

test('SR-01 review state machine requires approved before publish and resets to draft on save', async (t) => {
  await withCatalog(t, async (catalog) => {
    const saved = await catalog.save(draft);
    assert.equal(saved.draftStatus, 'draft');
    await assert.rejects(catalog.publish(draft.id, 'publisher'), /未通过审核/);
    const pending = await catalog.submitReview(draft.id, 'publisher');
    assert.equal(pending.draftStatus, 'pending');
    const resaved = await catalog.save(draft, saved.revision);
    assert.equal(resaved.draftStatus, 'draft');
    await catalog.submitReview(draft.id, 'publisher');
    const rejected = await catalog.review(draft.id, 'reject', 'publisher');
    assert.equal(rejected.draftStatus, 'draft');
    await catalog.submitReview(draft.id, 'publisher');
    await assert.rejects(catalog.review(draft.id, 'banana', 'publisher'), /approve 或 reject/);
    const approved = await catalog.review(draft.id, 'approve', 'publisher');
    assert.equal(approved.draftStatus, 'approved');
    await catalog.recordTest(draft.id, { revision: resaved.revision, attestation: testAttestation(resaved.revision, draft.checksum) }, 'publisher');
    const published = await catalog.publish(draft.id, 'publisher');
    assert.equal(published.draftStatus, 'published');
  });
});

test('SR-02 rollback switches the active pointer without rewriting immutable releases', async (t) => {
  await withCatalog(t, async (catalog) => {
    let saved = await catalog.save(draft);
    await catalog.submitReview(draft.id, 'publisher');
    await catalog.review(draft.id, 'approve', 'publisher');
    await catalog.recordTest(draft.id, { revision: saved.revision, attestation: testAttestation(saved.revision, draft.checksum) }, 'publisher');
    await catalog.publish(draft.id, 'publisher');
    saved = await catalog.save({ ...draft, version: '2.0.0' });
    await catalog.submitReview(draft.id, 'publisher');
    await catalog.review(draft.id, 'approve', 'publisher');
    await catalog.recordTest(draft.id, { revision: saved.revision, attestation: testAttestation(saved.revision, draft.checksum) }, 'publisher');
    await catalog.publish(draft.id, 'publisher');
    assert.equal((await catalog.resolve(draft.id)).version, '2.0.0');
    const rolled = await catalog.rollback(draft.id, '1.0.0', 'publisher');
    assert.equal(rolled.activeVersion, '1.0.0');
    assert.equal((await catalog.resolve(draft.id, '1.0.0')).name, 'Fixed VPC');
    const audit = rolled.audit.find((item) => item.action === 'rollback');
    assert.deepEqual({ from: audit.from, to: audit.to }, { from: '2.0.0', to: '1.0.0' });
    const row = (await catalog.list()).find((item) => item.id === draft.id);
    assert.deepEqual(Object.keys(row.releases).sort(), ['1.0.0', '2.0.0']);
    await assert.rejects(catalog.rollback(draft.id, '9.0.0', 'publisher'), /回退版本不存在/);
  });
});

test('SR-03 publish requires a current passing test record and exposes a read-only draft snapshot', async (t) => {
  await withCatalog(t, async (catalog) => {
    const saved = await catalog.save(draft);
    await catalog.submitReview(draft.id, 'publisher');
    await catalog.review(draft.id, 'approve', 'publisher');
    await assert.rejects(catalog.publish(draft.id, 'publisher'), /隔离客户预览测试未通过或已过期/);
    await assert.rejects(catalog.recordTest(draft.id, { revision: 0, attestation: testAttestation(0, draft.checksum) }, 'publisher'), /revision 不一致/);
    await assert.rejects(catalog.publish(draft.id, 'publisher'), /隔离客户预览测试未通过或已过期/);
    await catalog.recordTest(draft.id, { revision: saved.revision, attestation: testAttestation(saved.revision, draft.checksum, 'fail') }, 'publisher');
    await assert.rejects(catalog.publish(draft.id, 'publisher'), /隔离客户预览测试未通过或已过期/);
    const snapshot = await catalog.previewDraft(draft.id);
    assert.equal(snapshot.id, draft.id);
    assert.equal(snapshot.revision, saved.revision);
    assert.equal(snapshot.checksum, draft.checksum);
    assert.equal(snapshot.draft.version, draft.version);
    await assert.rejects(catalog.publish(draft.id, 'publisher', { skipTest: true }), /隔离客户预览测试未通过或已过期/);
    await catalog.recordTest(draft.id, { revision: saved.revision, attestation: testAttestation(saved.revision, draft.checksum) }, 'publisher');
    const published = await catalog.publish(draft.id, 'publisher');
    assert.equal(published.draftStatus, 'published');
  });
});

test('SR-03 no test verifier means no caller can record pass or publish', async (t) => {
  await withCatalog(t, async (catalog) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-catalog-unverified-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const unverifiedCatalog = productionCatalog({ dir, fetcher: async () => new Response(template) });
    const saved = await unverifiedCatalog.save(draft);
    await unverifiedCatalog.submitReview(draft.id, 'publisher');
    await unverifiedCatalog.review(draft.id, 'approve', 'publisher');
    await assert.rejects(unverifiedCatalog.recordTest(draft.id, {
      revision: saved.revision, attestation: testAttestation(saved.revision, draft.checksum)
    }, 'admin'), /隔离测试执行器未接入/);
    await assert.rejects(unverifiedCatalog.publish(draft.id, 'admin', { skipTest: true }), /隔离客户预览测试未通过或已过期/);
    await assert.rejects(catalog.publish('missing-id', 'admin'), /保存草稿/);
  });
});

test('SR-04 optional configuration fields default, validate, and reach immutable releases', async (t) => {
  await withCatalog(t, async (catalog) => {
    const minimal = await catalog.save(draft);
    assert.equal(minimal.draft.visibility, 'internal_test');
    assert.equal(minimal.draft.owner, '');
    assert.deepEqual(minimal.draft.bom, []);
    assert.deepEqual(minimal.draft.delivery, deliveryDefaults);
    const enriched = {
      ...draft,
      owner: 'Alice', detailUrl: 'https://example.com/detail', docs: '部署文档', visibility: 'public',
      changelog: '首个发布', entryParams: '--name vpc',
      bom: [{ name: 'VPC', type: 'network', count: 1, note: '主网络' }],
      delivery: {
        ...deliveryDefaults,
        nodeMapping: [{ node: 'vpc-node', resource: 'huaweicloud_vpc.base' }],
        stateMapping: { phase: 'ready' },
        healthCheck: { enabled: true, type: 'https', urlTemplate: 'https://example.com/health' },
        exceptionPolicy: { retry: 3 },
        capability: { monitor: true, logs: true, resize: false, uninstall: false },
        supportTicket: 'ticket-1'
      }
    };
    const saved = await catalog.save(enriched);
    assert.equal(saved.draft.owner, 'Alice');
    assert.equal(saved.draft.visibility, 'public');
    assert.equal(saved.draft.detailUrl, 'https://example.com/detail');
    assert.equal(saved.draft.delivery.nodeMapping[0].resource, 'huaweicloud_vpc.base');
    await catalog.submitReview(draft.id, 'publisher');
    await catalog.review(draft.id, 'approve', 'publisher');
    await catalog.recordTest(draft.id, { revision: saved.revision, attestation: testAttestation(saved.revision, draft.checksum) }, 'publisher');
    await catalog.publish(draft.id, 'publisher');
    const release = await catalog.resolve(draft.id);
    assert.equal(release.owner, 'Alice');
    assert.equal(release.visibility, 'public');
    assert.equal(release.detailUrl, 'https://example.com/detail');
    assert.deepEqual(release.bom, [{ name: 'VPC', type: 'network', count: 1, note: '主网络' }]);
    assert.equal(release.delivery.nodeMapping[0].resource, 'huaweicloud_vpc.base');
    assert.equal(release.delivery.healthCheck.enabled, true);
    assert.equal(release.delivery.capability.monitor, true);
    assert.deepEqual(release.delivery.exceptionPolicy, { retry: 3 });
  });
});

test('SR-04 rejects invalid optional configuration fields with field-scoped errors', async (t) => {
  await withCatalog(t, async (catalog) => {
    await assert.rejects(catalog.save({ ...draft, owner: 42 }), /owner/);
    await assert.rejects(catalog.save({ ...draft, owner: 'x'.repeat(129) }), /owner.*128/);
    await assert.rejects(catalog.save({ ...draft, detailUrl: 'http://example.com' }), /detailUrl/);
    await assert.rejects(catalog.save({ ...draft, detailUrl: 42 }), /detailUrl/);
    await assert.rejects(catalog.save({ ...draft, visibility: 'public-beta' }), /visibility/);
    await assert.rejects(catalog.save({ ...draft, docs: 100 }), /docs/);
    await assert.rejects(catalog.save({ ...draft, docs: 'x'.repeat(2501) }), /docs.*2500/);
    await assert.rejects(catalog.save({ ...draft, changelog: 'x'.repeat(2501) }), /changelog/);
    await assert.rejects(catalog.save({ ...draft, entryParams: 'x'.repeat(257) }), /entryParams/);
    await assert.rejects(catalog.save({ ...draft, bom: 'no' }), /bom.*数组/);
    await assert.rejects(catalog.save({ ...draft, bom: Array.from({ length: 201 }, (_, i) => ({ name: 'n' + i, type: 't', count: 1 })) }), /bom.*200/);
    await assert.rejects(catalog.save({ ...draft, bom: [{ type: 't', count: 1 }] }), /bom\[0\]\.name/);
    await assert.rejects(catalog.save({ ...draft, bom: [{ name: 'n', type: 't', count: -1 }] }), /bom\[0\]\.count/);
    await assert.rejects(catalog.save({ ...draft, bom: [{ name: 'n', type: 't', count: Infinity }] }), /bom\[0\]\.count/);
    await assert.rejects(catalog.save({ ...draft, delivery: 'no' }), /delivery.*对象/);
    await assert.rejects(catalog.save({ ...draft, delivery: { ...deliveryDefaults, nodeMapping: 'no' } }), /delivery\.nodeMapping/);
    await assert.rejects(catalog.save({ ...draft, delivery: { ...deliveryDefaults, nodeMapping: [{ resource: 'huaweicloud_vpc.base' }] } }), /delivery\.nodeMapping\[0\]\.node/);
    await assert.rejects(catalog.save({ ...draft, delivery: { ...deliveryDefaults, stateMapping: [] } }), /delivery\.stateMapping/);
    await assert.rejects(catalog.save({ ...draft, delivery: { ...deliveryDefaults, capability: { monitor: 'yes' } } }), /delivery\.capability\.monitor/);
    await assert.rejects(catalog.save({ ...draft, delivery: { ...deliveryDefaults, healthCheck: { enabled: 'yes' } } }), /delivery\.healthCheck\.enabled/);
  });
});

test('SR-05 delivery.nodeMapping cross-checks resource addresses against the verified template', async (t) => {
  await withCatalog(t, async (catalog) => {
    const good = { ...draft, delivery: { nodeMapping: [{ node: 'vpc', resource: 'huaweicloud_vpc.base' }] } };
    const validated = await catalog.validate(good);
    assert.equal(validated.asset.delivery.nodeMapping[0].resource, 'huaweicloud_vpc.base');
    const bad = { ...draft, delivery: { nodeMapping: [{ node: 'vpc', resource: 'huaweicloud_unknown.missing' }] } };
    await assert.rejects(catalog.validate(bad), /交付节点映射引用未知资源：huaweicloud_unknown\.missing/);
  });
});
