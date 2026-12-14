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

test('lite operator saves and publishes multiple regional templates with generated versions', async (t) => {
  const catalog = await withCatalog(t);
  const north = Buffer.from(template.toString().replace('ap-southeast-3', 'cn-north-4'));
  const south = Buffer.from(template.toString().replace('ap-southeast-3', 'cn-south-1').replace('web_url', 'south_url'));
  const saved = await catalog.saveLight({
    name: '多区域轻量方案',
    category: 'AI 基础设施',
    description: '使用真实区域模板完成部署。',
    prompt: '请引导我完成多区域方案部署。',
    recommended: true,
    displayOrder: 2,
    regions: [
      { region: 'cn-north-4', templateName: 'north.tf', templateBytes: north },
      { region: 'cn-south-1', templateName: 'south.tf', templateBytes: south }
    ]
  });

  assert.equal(saved.activeVersion, null);
  assert.equal(saved.draftStatus, 'draft');
  assert.equal(saved.draft.version, '1.0.0');
  assert.equal(saved.draft.regions.length, 2);
  assert.deepEqual(saved.draft.regions.map(({ region }) => region), ['cn-north-4', 'cn-south-1']);
  assert.equal(saved.draft.category, 'AI 基础设施');
  assert.equal(saved.draft.recommended, true);
  assert.equal(saved.draft.displayOrder, 2);
  assert.equal(saved.draft.regions[0].output, 'web_url');
  assert.equal(saved.draft.regions[1].output, 'south_url');
  assert.equal((await catalog.listPublished()).length, 0);

  const published = await catalog.publish(saved.id, 'admin');
  assert.equal(published.activeVersion, '1.0.0');
  assert.equal((await catalog.listPublished())[0].regions.length, 2);

  const nextDraft = await catalog.saveLight({
    id: saved.id,
    revision: published.revision,
    name: saved.draft.name,
    category: saved.draft.category,
    description: saved.draft.description,
    prompt: saved.draft.prompt,
    recommended: saved.draft.recommended,
    displayOrder: saved.draft.displayOrder,
    regions: saved.draft.regions.map((region) => ({
      region: region.region,
      templateUrl: region.templateUrl,
      expectedChecksum: region.checksum
    }))
  });
  assert.equal(nextDraft.draft.version, '1.0.1');
  assert.equal(nextDraft.activeVersion, '1.0.0');
});

test('published catalog uses recent update time as the stable tie breaker for duplicate display order', async (t) => {
  const catalog = await withCatalog(t);
  const base = {
    category: 'AI 基础设施',
    description: '推荐顺序并列回归。',
    prompt: '请引导我部署当前方案。',
    recommended: true,
    displayOrder: 1,
    regions: [{ region: 'ap-southeast-3', templateName: 'main.tf', templateBytes: template }]
  };
  const first = await catalog.saveLight({ ...base, name: '排序方案 A' });
  await catalog.publish(first.id, 'admin');
  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = await catalog.saveLight({ ...base, name: '排序方案 B' });
  await catalog.publish(second.id, 'admin');
  assert.deepEqual((await catalog.listPublished()).map(({ name }) => name), ['排序方案 B', '排序方案 A']);

  await new Promise((resolve) => setTimeout(resolve, 5));
  const edited = await catalog.saveLight({
    ...base,
    id: first.id,
    revision: (await catalog.previewDraft(first.id)).revision,
    name: first.draft.name,
    description: '排序方案 A 最近更新。',
    regions: first.draft.regions.map((region) => ({
      region: region.region,
      templateUrl: region.templateUrl,
      expectedChecksum: region.checksum
    }))
  });
  await catalog.publish(edited.id, 'admin');
  assert.deepEqual((await catalog.listPublished()).map(({ name }) => name), ['排序方案 A', '排序方案 B']);
});
