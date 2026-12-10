import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCatalog } from '../catalog.js';

const template = Buffer.from(`
provider "huaweicloud" {
  region = "ap-southeast-3"
}
variable "enterprise_project_id" {
  type = string
  default = null
}
variable "ecs_name" {
  default = "light"
}
variable "ecs_flavor_id" {
  default = "c7.large"
}
variable "ecs_password" {
  type = string
  sensitive = true
}
variable "password" {
  type = string
  sensitive = true
}
variable "system_disk_size" {
  default = 40
}
variable "eip_size" {
  default = 5
}
variable "charging_mode" {
  default = "postPaid"
}
variable "charging_period" {
  default = 1
}
variable "bandwidth_size" {
  default = 100
}
variable "charging_unit" {
  default = "month"
}
variable "hidden_extra" {
  default = "hidden"
}
resource "huaweicloud_vpc" "base" {
  name = var.ecs_name
  enterprise_project_id = var.enterprise_project_id
}
resource "huaweicloud_compute_instance" "node" {
  admin_pass = var.ecs_password
}
output "web_url" {
  value = huaweicloud_compute_instance.node.access_ip
}`);

async function withCatalog(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-light-register-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return createCatalog({ dir, fetcher() { throw new Error('managed light registration must not use network'); } });
}

test('light registration derives fields, stores managed bytes, and publishes once', async (t) => {
  const catalog = await withCatalog(t);
  const row = await catalog.registerLight({
    name: '轻量注册方案',
    prompt: '介绍方案并引导用户完成配置与部署。',
    templateName: 'main.tf',
    templateBytes: template,
  });
  const release = row.releases[row.activeVersion];
  const checksum = createHash('sha256').update(template).digest('hex');

  assert.match(row.id, /^solution-[a-f0-9]{8}$/);
  assert.equal(row.activeVersion, '1.0.0');
  assert.equal(row.draftStatus, 'published');
  assert.equal(release.app, '轻量注册方案');
  assert.equal(release.templateUrl, `catalog://sha256/${checksum}/main.tf`);
  assert.equal(release.checksum, checksum);
  assert.deepEqual(release.regions, [{ region: 'ap-southeast-3', templateUrl: release.templateUrl, checksum }]);
  assert.match(release.skill, /ap-southeast-3/);
  assert.equal(release.output, 'web_url');
  assert.equal(release.schema.ecs_password.type, 'secret');
  assert.equal(release.schema.password.type, 'secret');
  assert.equal(release.schema.ecs_name.default, 'light');
  assert.equal(release.userVariables.includes('enterprise_project_id'), false);
  assert.equal(release.userVariables.includes('hidden_extra'), false);
  assert.equal(release.userVariables.includes('ecs_password'), true);
  assert.equal(release.userVariables.includes('password'), true);
  assert.equal(release.userVariables.includes('bandwidth_size'), true);
  assert.equal(release.userVariables.includes('charging_unit'), true);
  assert.equal(release.delivery.capability.uninstall, true);
  assert.equal((await catalog.resolve(row.id)).checksum, checksum);

  const unchanged = await catalog.registerLight({
    name: '轻量注册方案',
    prompt: '介绍方案并引导用户完成配置与部署。',
    templateName: 'main.tf',
    templateBytes: template,
  });
  assert.equal(unchanged.activeVersion, '1.0.0');

  const changed = await catalog.registerLight({
    name: '轻量注册方案',
    prompt: '介绍方案并引导用户完成配置与部署。',
    templateName: 'main.tf',
    templateBytes: Buffer.concat([template, Buffer.from('\n# changed\n')]),
  });
  assert.equal(changed.activeVersion, '1.0.1');
  assert.equal(changed.releases['1.0.1'].name, '轻量注册方案');
});

test('light registration requires name, prompt, and template bytes', async (t) => {
  const catalog = await withCatalog(t);
  await assert.rejects(catalog.registerLight({ prompt: 'x', templateName: 'main.tf', templateBytes: template }), /方案名称/);
  await assert.rejects(catalog.registerLight({ name: 'No prompt', templateName: 'main.tf', templateBytes: template }), /预置提示词/);
  await assert.rejects(catalog.registerLight({ name: 'No bytes', prompt: 'x', templateName: 'main.tf' }), /Terraform 模板文件/);
});
