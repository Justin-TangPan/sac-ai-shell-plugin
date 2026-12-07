import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCatalog, readVerifiedTemplateFiles } from './catalog-test-harness.mjs';
import { testAttestation } from './catalog-test-harness.mjs';
import { createCatalogAssetFetcher, importManagedTemplate, parseManagedTemplateUrl } from '../managed-assets.js';

const bytes = Buffer.from('variable "eps" { type = string }\nresource "huaweicloud_vpc" "main" { name = "managed" }\noutput "id" { value = huaweicloud_vpc.main.id }');
const draft = { id: 'managed-vpc', version: '1.0.0', name: 'Managed VPC', app: 'VPC', description: 'Managed', prompt: 'Review resources.', epsVar: 'eps', output: 'id' };

test('managed publication retains parsing, immutable versioning, and deployment-time digest validation', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-managed-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const imported = await importManagedTemplate({ dir, name: 'main.tf', bytes });
  assert.deepEqual(await importManagedTemplate({ dir, name: 'main.tf', bytes }), imported);
  const catalog = createCatalog({ dir, fetcher() { throw new Error('managed content must never use network'); } });
  const saved = await catalog.save({ ...draft, ...imported });
  await catalog.submitReview(draft.id, 'publisher');
  await catalog.review(draft.id, 'approve', 'publisher');
  await catalog.recordTest(draft.id, { revision: saved.revision, attestation: testAttestation(saved.revision, imported.checksum) }, 'publisher');
  await catalog.publish(draft.id, 'publisher');
  const release = await catalog.resolve(draft.id);
  assert.equal(release.plan.resources[0].address, 'huaweicloud_vpc.main');
  assert.deepEqual((await readVerifiedTemplateFiles(release, createCatalogAssetFetcher({ dir })))[0].contents, bytes);
  await assert.rejects(catalog.publish(draft.id, 'publisher'), /版本已存在/);
  const file = path.join(dir, 'assets', imported.checksum, 'main.tf');
  await writeFile(file, 'changed');
  await assert.rejects(catalog.resolve(draft.id), /摘要不一致/);
  await assert.rejects(importManagedTemplate({ dir, name: 'main.tf', bytes }), /摘要不一致/);
});

test('managed URLs reject traversal, encoded separators, arbitrary hosts and mismatched checksums', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-managed-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const imported = await importManagedTemplate({ dir, name: 'main.tf', bytes });
  for (const name of ['../main.tf', '%2e%2e%2fmain.tf', 'sub%5cmain.tf', 'main.tf?x=1', 'main.tf#x', 'main.tf/other.tf']) {
    assert.throws(() => parseManagedTemplateUrl(`catalog://sha256/${imported.checksum}/${name}`), /地址无效/);
  }
  assert.throws(() => parseManagedTemplateUrl(imported.templateUrl.replace('sha256', 'elsewhere')), /地址无效/);
  await assert.rejects(createCatalog({ dir }).validate({ ...draft, ...imported, checksum: '0'.repeat(64) }), /地址与发布摘要/);
  await assert.rejects(importManagedTemplate({ dir, name: 'CON.tf', bytes }), /文件名无效/);
});

test('managed resolver rejects symbolic-link directories', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-managed-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const imported = await importManagedTemplate({ dir, name: 'main.tf', bytes });
  const assets = path.join(dir, 'assets');
  const target = path.join(dir, 'elsewhere');
  await mkdir(target);
  await rm(assets, { recursive: true });
  await symlink(target, assets, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(createCatalogAssetFetcher({ dir })(imported.templateUrl), /符号链接/);
  await assert.rejects(importManagedTemplate({ dir, name: 'main.tf', bytes }), /符号链接/);
});
