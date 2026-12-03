import test from 'node:test';
import assert from 'node:assert/strict';
import { fixedWorkflow } from '../fixed-workflow.js';
import { createEngine } from '../engine.js';

const release = { id: 'hermes-commercial', version: '1.0.0', assetVersion: '1.0.0', name: 'Hermes',
  checksum: 'a'.repeat(64), schema: {}, defaults: {}, plan: {}, previewOnly: false };
const bound = { id: 'business-1', dshSessionId: 'chat-1', configVersion: 1, release };

test('panel workflows stay in the bound chat and preserve price and approval gates', () => {
  assert.equal(fixedWorkflow(bound, 'quote', 'other-chat').ok, false);
  assert.equal(fixedWorkflow(bound, 'shell', 'chat-1').ok, false);
  const quote = fixedWorkflow(bound, 'quote', 'chat-1');
  assert.equal(quote.payload.workflow.dshSessionId, 'chat-1');
  assert.match(quote.payload.workflow.prompt, /price_resources/);
  assert.match(quote.payload.workflow.prompt, /不执行任何云写入/);
  const deploy = fixedWorkflow(bound, 'deploy', 'chat-1');
  assert.match(deploy.payload.workflow.prompt, /不能替代/);
  assert.match(deploy.payload.workflow.prompt, /precheck\/validate/);
  assert.match(deploy.payload.workflow.prompt, /RFS 受控通道/);
  assert.match(deploy.payload.workflow.prompt, /RFS_CHANNEL_UNCONFIGURED/);
  assert.doesNotMatch(deploy.payload.workflow.prompt, /使用原生 aishell__terraform_apply/);
  const rfs = fixedWorkflow(bound, 'rfs', 'chat-1');
  assert.match(rfs.payload.workflow.prompt, /solution_deploy action=rfs/);
  assert.match(rfs.payload.workflow.prompt, /创建空栈/);
  const cleanup = fixedWorkflow(bound, 'cleanup', 'chat-1');
  assert.match(cleanup.payload.workflow.prompt, /solution_deploy action=cleanup/);
  assert.match(cleanup.payload.workflow.prompt, /一键清理/);
  assert.equal(fixedWorkflow({ ...bound, release: { ...release, previewOnly: true } }, 'deploy', 'chat-1').error.code, 'PREVIEW_ONLY');
  assert.equal(fixedWorkflow({ ...bound, release: { ...release, previewOnly: true } }, 'rfs', 'chat-1').error.code, 'PREVIEW_ONLY');
  assert.equal(fixedWorkflow({ ...bound, release: { ...release, previewOnly: true } }, 'cleanup', 'chat-1').error.code, 'PREVIEW_ONLY');
});

test('verified native inventory creates a real instance, unlocks use/ops, and never enables mock operations', () => {
  const engine = createEngine({ solutions: {} });
  engine.openRelease(release, 'chat-1');
  const session = engine.boundSession('chat-1');
  const evidence = { status: 'verified', solutionId: release.id, version: release.version,
    configVersion: session.configVersion, deployment: { applied: true, destroyed: false,
      resources: [{ type: 'huaweicloud_vpc', address: 'huaweicloud_vpc.main', id: 'vpc-1' }], accessUrl: null } };
  assert.equal(engine.syncHostDeployment({ sessionId: session.id, evidence: { ...evidence, configVersion: 9 } }), false);
  assert.equal(engine.mine({}).payload.instances.length, 0);
  engine.syncHostDeployment({ sessionId: session.id, evidence });
  const view = engine.overview({ sessionId: session.id }).payload.view;
  assert.equal(view.conversation.stage, 'use');
  assert.equal(view.conversation.status, '部署成功');
  assert.equal(engine.setStage({ sessionId: session.id, stage: 'ops' }).ok, true);
  assert.equal(engine.mine({}).payload.instances[0].simulated, false);
  assert.equal(engine.power({ instanceId: view.instance.id, action: 'stop', confirm: true }).ok, false);
  assert.equal(engine.uninstall({ id: view.instance.id, agree: true, confirm: true }).ok, false);
  assert.equal(engine.ops({ sessionId: session.id }).error.code, 'REAL_OPS_CHANNEL');
  engine.syncHostDeployment({ sessionId: session.id, evidence: { ...evidence, deployment: { applied: false, destroyed: true, resources: [], accessUrl: null } } });
  assert.equal(engine.overview({ sessionId: session.id }).payload.view.conversation.status, '已卸载');
  engine.dispose();
});
