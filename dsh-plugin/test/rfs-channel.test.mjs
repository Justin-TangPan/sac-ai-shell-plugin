import assert from 'node:assert/strict';
import test from 'node:test';
import { createRfsDeploymentChannel } from '../rfs-channel.js';
import { validateRfsPrepareIntent, validateRfsApplyApproval, validateRfsDestroyRequest } from '../rfs-contract.js';

test('RFS channel fails closed until a platform bridge is configured', async () => {
  const channel = createRfsDeploymentChannel(null);
  assert.equal(channel.available, false);
  assert.equal((await channel.prepare({})).error.code, 'RFS_CHANNEL_UNCONFIGURED');
  assert.equal((await channel.apply({})).error.code, 'RFS_CHANNEL_UNCONFIGURED');
  assert.equal((await channel.destroy({})).error.code, 'RFS_CHANNEL_UNCONFIGURED');
});

test('RFS channel delegates only to a complete platform bridge', async () => {
  const calls = [];
  const bridge = {
    prepare: async (intent) => { calls.push(['prepare', intent]); return { ok: true, planId: 'plan-1' }; },
    apply: async (approval) => { calls.push(['apply', approval]); return { ok: true, operationId: 'op-1' }; },
    destroy: async (request) => { calls.push(['destroy', request]); return { ok: true, operationId: 'del-1' }; }
  };
  const channel = createRfsDeploymentChannel(bridge);
  assert.equal(channel.available, true);
  assert.equal((await channel.prepare({ sessionId: 's1', solutionId: 'sol-1', version: '1.0.0', configVersion: 1, config: {} })).planId, 'plan-1');
  assert.equal((await channel.apply({
    sessionId: 's1', planId: 'plan-1', stackId: 'stack-1', approvalId: 'app-1',
    quoteId: 'quote-1', quotaId: 'quota-1', secretVersion: 'secret-1', configVersion: 1
  })).operationId, 'op-1');
  assert.equal((await channel.destroy({ sessionId: 's1', instanceId: 'inst-1', stackId: 'stack-1', approvalId: 'app-1' })).operationId, 'del-1');
  assert.deepEqual(calls.map(([name]) => name), ['prepare', 'apply', 'destroy']);
});

test('RFS contracts reject incomplete operation payloads before bridge dispatch', async () => {
  const bridge = {
    prepare: async () => { throw new Error('prepare should not be called'); },
    apply: async () => { throw new Error('apply should not be called'); },
    destroy: async () => { throw new Error('destroy should not be called'); }
  };
  const channel = createRfsDeploymentChannel(bridge);
  assert.equal((await channel.prepare({})).error.code, 'RFS_CONTRACT_INVALID');
  assert.equal((await channel.apply({})).error.code, 'RFS_CONTRACT_INVALID');
  assert.equal((await channel.destroy({})).error.code, 'RFS_CONTRACT_INVALID');
  assert.equal(validateRfsPrepareIntent({}).ok, false);
  assert.equal(validateRfsApplyApproval({}).ok, false);
  assert.equal(validateRfsDestroyRequest({}).ok, false);
});
