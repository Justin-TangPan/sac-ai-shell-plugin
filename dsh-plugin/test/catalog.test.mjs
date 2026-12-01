import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCatalog, parseTemplate } from '../catalog.js';
import { createEngine } from '../engine.js';

const template = Buffer.from(`
variable "enterprise_project_id" {
  type = string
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

test('publishes and pins immutable versions, verifies bytes again on every entry, and supports offlining', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-catalog-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let bytes = template;
  const catalog = createCatalog({ dir, fetcher: async () => new Response(bytes) });
  await catalog.save(draft);
  assert.equal(await catalog.resolve(draft.id), null);
  await catalog.publish(draft.id, 'publisher');
  await assert.rejects(catalog.publish(draft.id, 'publisher'), /版本已存在/);
  await catalog.save({ ...draft, version: '2.0.0', name: 'Updated' });
  await catalog.publish(draft.id, 'publisher');
  assert.equal((await catalog.resolve(draft.id)).version, '2.0.0');
  const earlier = await catalog.resolve(draft.id, '1.0.0');
  assert.equal(earlier.name, 'Fixed VPC');
  assert.deepEqual(earlier.plan.resources[1].dependsOn, ['huaweicloud_vpc.base']);
  assert.deepEqual(earlier.schema.vpc_name.options, ['lab', 'production']);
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
  await catalog.save(draft);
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
  const bytes = Buffer.from(template.toString() + '\nvariable "keypair_name" {\n type = string\n default = ""\n }');
  const asset = { ...draft, parameterOptions: { ...draft.parameterOptions,
    keypair_name: { type: 'text', required: true, maxLength: 64 } } };
  const parsed = parseTemplate(new URL(draft.templateUrl), bytes, asset);
  assert.equal(parsed.schema.keypair_name.type, 'text');
  const engine = createEngine();
  const id = engine.openRelease({ ...asset, ...parsed }, 'text-input-session').payload.sessionId;
  assert.equal(engine.updateConfig({ sessionId: id, key: 'keypair_name', value: '' }).ok, false);
  assert.equal(engine.updateConfig({ sessionId: id, key: 'keypair_name', value: '../secret' }).ok, false);
  assert.equal(engine.updateConfig({ sessionId: id, key: 'keypair_name', value: 'my-prod-key_1' }).ok, true);
  assert.equal(engine.overview({ sessionId: id }).payload.view.config.keypair_name, 'my-prod-key_1');
  assert.throws(() => parseTemplate(new URL(draft.templateUrl), Buffer.from(bytes.toString().replace('type = string\n default = ""', 'type = string\n sensitive = true\n default = ""')), asset), /文本参数/);
});
