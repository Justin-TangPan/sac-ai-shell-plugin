import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngine } from '../engine.js';

test('only confirmed uninstalled records can be cleared and stay absent after restart and OBS recovery', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwb-clear-instance-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  const engine = createEngine({ dataFile: file, mode: 'real' });
  engine.hydrateInstances([
    { id: 'INS-0001', name: '已卸载方案', state: 'uninstalled', updatedAt: '2026-12-01T00:00:00Z' },
    { id: 'INS-0002', name: '仍在运行', state: 'running', updatedAt: '2026-12-01T00:00:00Z' }
  ]);
  assert.equal(engine.removeInstance({ id: 'INS-0002', confirm: true }).error.code, 'INSTANCE_NOT_UNINSTALLED');
  assert.equal(engine.removeInstance({ id: 'INS-0001' }).error.code, 'CONFIRM_REQUIRED');
  assert.equal(engine.removeInstance({ id: 'INS-0001', confirm: true }).ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).removedInstanceIds, ['INS-0001']);
  assert.equal(engine.instance({ id: 'INS-0001' }).error.code, 'INSTANCE_NOT_FOUND');
  assert.equal(engine.mine({}).payload.instances.length, 1);
  engine.dispose();

  const restored = createEngine({ dataFile: file, mode: 'real' });
  assert.equal(restored.load(), true);
  assert.equal(restored.mine({}).payload.instances.length, 1);
  assert.equal(restored.hydrateInstances([{ id: 'INS-0001', state: 'uninstalled' }]), 0);
  restored.dispose();
});

test('an OBS-only removed record is excluded even when no other local instance exists', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwb-clear-last-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  const engine = createEngine({ dataFile: file, mode: 'real' });
  engine.hydrateInstances([{ id: 'INS-0007', state: 'uninstalled' }]);
  engine.removeInstance({ id: 'INS-0007', confirm: true });
  engine.dispose();
  const restored = createEngine({ dataFile: file, mode: 'real' });
  assert.equal(restored.load(), true);
  assert.equal(restored.hydrateInstances([{ id: 'INS-0007', state: 'uninstalled' }]), 0);
  assert.equal(restored.mine({}).payload.instances.length, 0);
  restored.dispose();
});

test('a running cleanup is visible as deleting and can finish without blocking the instance index', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwb-cleanup-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const engine = createEngine({ dataFile: path.join(dir, 'state.json'), mode: 'real' });
  engine.hydrateInstances([{ id: 'INS-0009', name: '待卸载方案', state: 'running', stackId: 'stack-9', stackName: 'stack-9' }]);
  assert.equal(engine.recordRfsCleanup({ instanceId: 'INS-0009', status: 'running', message: '正在删除' }), true);
  assert.equal(engine.mine({}).payload.instances[0].state, 'deleting');
  assert.equal(engine.recordRfsCleanup({ instanceId: 'INS-0009', status: 'failed', message: '删除失败' }), true);
  assert.equal(engine.mine({}).payload.instances[0].state, 'running');
  engine.dispose();
});
