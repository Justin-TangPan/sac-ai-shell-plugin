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
