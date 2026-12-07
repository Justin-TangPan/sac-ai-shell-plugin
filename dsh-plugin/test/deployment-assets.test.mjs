import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareFixedDeployment } from '../deployment-assets.js';

const template = Buffer.from(`variable "vpc_name" {
  default = "lab"
}
variable "enterprise_project_id" { type = string }
resource "huaweicloud_vpc" "base" {
  name = var.vpc_name
  cidr = "10.0.0.0/16"
  enterprise_project_id = var.enterprise_project_id
}
output "vpc_id" {
  value = huaweicloud_vpc.base.id
}
`);
const release = {
  id: 'fixed-vpc', version: '1.0.0', assetVersion: '1.0.0', checksum: createHash('sha256').update(template).digest('hex'),
  templateUrl: 'https://unit-test.obs.cn-north-4.myhuaweicloud.com/main.tf',
  epsVar: 'enterprise_project_id',
  output: 'vpc_id',
  schema: { vpc_name: { options: ['lab', 'production'] } },
  parameterOptions: { vpc_name: ['lab', 'production'] },
  plan: { requiredVariables: [], outputs: ['vpc_id'] }
};

test('fixed templates require a native deployment workspace and are written from verified bytes', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sac-fixed-assets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(template);
  t.after(() => { globalThis.fetch = previousFetch; });

  await assert.rejects(prepareFixedDeployment({ release, config: { vpc_name: 'production' }, configVersion: 2, sessionId: 'c-test', root }), /原生 create_deployment/);
  const directory = path.join(root, 'c-test', 'config-2');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, '.deployment.json'), JSON.stringify({
    created_with: 'aishell-deploy', status: { last_operation: 'create_deployment', applied: false }
  }));
  const prepared = await prepareFixedDeployment({ release, config: { vpc_name: 'production' }, configVersion: 2, sessionId: 'c-test', root });
  assert.equal(prepared.directory, directory);
  assert.match(await readFile(path.join(directory, 'main.tf'), 'utf8'), /huaweicloud_vpc/);
  assert.deepEqual(JSON.parse(await readFile(path.join(directory, 'solution.auto.tfvars.json'), 'utf8')), { vpc_name: 'production' });
  await assert.rejects(prepareFixedDeployment({
    release, config: { vpc_name: 'production', enterprise_project_id: 'eps-target' },
    configVersion: 2, sessionId: 'c-test', root
  }), /配置包含未注册参数/);
  const manifest = JSON.parse(await readFile(path.join(directory, 'solution-manifest.json'), 'utf8'));
  assert.equal(manifest.checksum, release.checksum);
  assert.equal(manifest.configVersion, 2);
  const variablesPath = path.join(directory, 'solution.auto.tfvars.json');
  assert.equal(manifest.variablesChecksum, createHash('sha256').update(await readFile(variablesPath)).digest('hex'));
  const identical = await prepareFixedDeployment({ release, config: { vpc_name: 'production' }, configVersion: 2, sessionId: 'c-test', root });
  assert.deepEqual(identical.manifest, prepared.manifest);
  await writeFile(variablesPath, '{"vpc_name":"lab"}');
  await assert.rejects(prepareFixedDeployment({ release, config: { vpc_name: 'production' }, configVersion: 2, sessionId: 'c-test', root }), /参数文件被改动/);
});

test('secret parameters are written to tfvars and reject unsafe values', async (t) => {
  const secretTemplate = Buffer.from(`variable "admin_password" {
  type = string
  sensitive = true
}
variable "enterprise_project_id" { type = string }
resource "huaweicloud_compute_instance" "instance" {
  admin_pass = var.admin_password
}
output "ecs_id" {
  value = huaweicloud_compute_instance.instance.id
}`);
  const secretRelease = {
    id: 'fixed-secret', version: '1.0.0', assetVersion: '1.0.0', checksum: createHash('sha256').update(secretTemplate).digest('hex'),
    templateUrl: 'https://unit-test.obs.cn-north-4.myhuaweicloud.com/secret.tf',
    epsVar: 'enterprise_project_id', output: 'ecs_id',
    schema: { admin_password: { type: 'secret', required: true, minLength: 8, maxLength: 26 } },
    parameterOptions: { admin_password: { type: 'secret', required: true, minLength: 8, maxLength: 26 } },
    plan: { requiredVariables: ['admin_password'], outputs: ['ecs_id'] }
  };
  const root = await mkdtemp(path.join(os.tmpdir(), 'sac-secret-assets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(secretTemplate);
  t.after(() => { globalThis.fetch = previousFetch; });

  const directory = path.join(root, 'c-secret', 'config-1');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, '.deployment.json'), JSON.stringify({ created_with: 'aishell-deploy', status: { last_operation: 'create_deployment', applied: false } }));

  await assert.rejects(prepareFixedDeployment({ release: secretRelease, config: { admin_password: 'short' }, configVersion: 1, sessionId: 'c-secret', root }), /配置缺失或超出固定模板白名单/);
  const prepared = await prepareFixedDeployment({ release: secretRelease, config: { admin_password: 'Password-1234-Acceptance' }, configVersion: 1, sessionId: 'c-secret', root });
  const tfvars = JSON.parse(await readFile(path.join(directory, 'solution.auto.tfvars.json'), 'utf8'));
  assert.equal(tfvars.admin_password, 'Password-1234-Acceptance');
  assert.doesNotMatch(JSON.stringify(prepared.manifest), /Password-1234-Acceptance/);
  assert.equal(typeof prepared.directory, 'string');
});
