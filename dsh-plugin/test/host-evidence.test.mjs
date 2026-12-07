import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { readHostDeploymentEvidence } from '../host-evidence.js';

const digest = (content) => crypto.createHash('sha256').update(content).digest('hex');

async function fixture(t, { systemDisk = true } = {}) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'aiwb-host-evidence-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'deployments');
  const workspace = path.join(root, 'conv-1', 'config-3');
  await fs.mkdir(workspace, { recursive: true });
  const template = Buffer.from(systemDisk
    ? 'resource "huaweicloud_compute_instance" "vm" {\n  system_disk_type = "SAS"\n  system_disk_size = 100\n}\n'
    : 'resource "huaweicloud_compute_instance" "vm" {}\n');
  const variables = '{"size":1}';
  const workspaceHash = 'sha256:' + digest('fixed.tf' + digest(template));
  await fs.writeFile(path.join(workspace, 'fixed.tf'), template);
  await fs.writeFile(path.join(workspace, 'solution.auto.tfvars.json'), variables);
  await fs.writeFile(path.join(workspace, 'solution-manifest.json'), JSON.stringify({
    solutionId: 'hermes-preview', version: '1.0.0', checksum: digest(template),
    sessionId: 'conv-1', configVersion: 3, templateFiles: ['fixed.tf'], variablesChecksum: digest(variables)
  }));
  await fs.writeFile(path.join(workspace, '.deployment.json'), JSON.stringify({
    created_with: 'aishell-deploy',
    account: { account_id: 'must-not-leak' },
    status: {
      design_check: { ok: false, checked_at: '2026-11-30T11:16:42Z' },
      plan_check: { tf_hash: workspaceHash, planned_at: '2026-11-30T11:04:30Z', actions: { create: 7, change: 0, destroy: 0 } }
    }
  }));
  await fs.writeFile(path.join(workspace, 'plan.tfplan'), 'binary-plan');
  await fs.writeFile(path.join(workspace, 'cost.json'), JSON.stringify({
    currency: 'CNY', period: 'month', total_monthly: 178.85, tf_hash: workspaceHash, priced_at: '2026-11-30T11:15:00Z',
    items: [
      { address: 'huaweicloud_compute_instance.vm', type: 'huaweicloud_compute_instance', monthly: 164.25 },
      { address: 'huaweicloud_vpc_eip.ip', type: 'huaweicloud_vpc_eip', monthly: 14.6 }
    ],
    unpriced: []
  }));
  return { deploymentsRoot: root, workspace, session: { id: 'conv-1', configVersion: 3 }, release: { id: 'hermes-preview', version: '1.0.0', checksum: digest(template) } };
}

test('Host evidence verifies immutable workspace and downgrades inline disk quote to subtotal', async (t) => {
  const input = await fixture(t);
  const result = await readHostDeploymentEvidence(input);
  assert.equal(result.available, true);
  assert.equal(result.templateDigestVerified, true);
  assert.equal(result.plan.current, true);
  assert.deepEqual(result.plan.actions, { create: 7, change: 0, destroy: 0 });
  assert.equal(result.designCheck.ok, false);
  assert.equal(result.quote.totalMonthly, 178.85);
  assert.equal(result.quote.diskCoverage, 'unverified');
  assert.equal(result.quote.complete, false);
  assert.ok(result.warnings.some((warning) => warning.includes('内嵌系统盘')));
  assert.equal(JSON.stringify(result).includes('must-not-leak'), false);
});

test('Host evidence refuses a workspace whose immutable solution identity differs', async (t) => {
  const input = await fixture(t);
  const result = await readHostDeploymentEvidence({
    ...input,
    release: { ...input.release, id: 'other-solution' }
  });
  assert.equal(result.available, false);
  assert.equal(result.status, 'identity-mismatch');
});

test('extra root files and modified variables invalidate the matching plan and quote', async (t) => {
  for (const [name, contents] of [
    ['other.tf', 'resource "huaweicloud_vpc" "extra" {}'],
    ['overrides.auto.tfvars', 'size = 3'],
    ['solution.auto.tfvars.json', '{"size":3}']
  ]) {
    const input = await fixture(t, { systemDisk: false });
    const before = await readHostDeploymentEvidence(input);
    assert.equal(before.quote.complete, true);
    await fs.writeFile(path.join(input.workspace, name), contents);
    const after = await readHostDeploymentEvidence(input);
    assert.equal(after.plan.current, false, name);
    assert.equal(after.quote.complete, false, name);
    assert.equal(after.quote.costMatchesPlan, true, name);
  }
});

test('an independently priced EVS volume does not verify an embedded system disk', async (t) => {
  const input = await fixture(t);
  const file = path.join(input.workspace, 'cost.json');
  const cost = JSON.parse(await fs.readFile(file));
  cost.items.push({ address: 'huaweicloud_evs_volume.data', type: 'huaweicloud_evs_volume', monthly: 30 });
  await fs.writeFile(file, JSON.stringify(cost));
  const result = await readHostDeploymentEvidence(input);
  assert.equal(result.plan.current, true);
  assert.equal(result.quote.diskCoverage, 'unverified');
  assert.equal(result.quote.complete, false);
});

test('a quote from before the current plan or with a null amount cannot be a complete quote', async (t) => {
  const input = await fixture(t, { systemDisk: false });
  const file = path.join(input.workspace, 'cost.json');
  const cost = JSON.parse(await fs.readFile(file));
  await fs.writeFile(file, JSON.stringify({ ...cost, priced_at: '2026-11-30T10:00:00Z' }));
  assert.equal((await readHostDeploymentEvidence(input)).quote.complete, false);
  await fs.writeFile(file, JSON.stringify({ ...cost, total_monthly: null }));
  assert.equal((await readHostDeploymentEvidence(input)).quote, null);
});

test('native apply and state inventory are required together, sensitive state stays private', async (t) => {
  const input = await fixture(t, { systemDisk: false });
  const snapshotFile = path.join(input.workspace, '.deployment.json');
  const snapshot = JSON.parse(await fs.readFile(snapshotFile));
  snapshot.status.applied = true;
  await fs.writeFile(snapshotFile, JSON.stringify(snapshot));
  assert.equal((await readHostDeploymentEvidence(input)).deployment.applied, false);
  await fs.writeFile(path.join(input.workspace, 'terraform.tfstate'), JSON.stringify({
    resources: [{ mode: 'managed', type: 'huaweicloud_compute_instance', name: 'vm', instances: [{ attributes: { id: 'vm-1', admin_pass: 'secret-state-value' } }] }],
    outputs: { password: { sensitive: true, value: 'secret-output' } }
  }));
  const evidence = await readHostDeploymentEvidence(input);
  assert.equal(evidence.deployment.applied, true);
  assert.equal(evidence.deployment.resources[0].id, 'vm-1');
  assert.equal(evidence.deployment.health, 'unknown');
  assert.doesNotMatch(JSON.stringify(evidence), /secret-state-value|secret-output/);
});
