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
  assert.match(quote.payload.workflow.prompt, /绝不读取、打印或向对话传递 solution.auto.tfvars.json/);
  const deploy = fixedWorkflow(bound, 'deploy', 'chat-1');
  assert.match(deploy.payload.workflow.prompt, /不能替代/);
  assert.match(deploy.payload.workflow.prompt, /precheck\/validate/);
  assert.match(deploy.payload.workflow.prompt, /solution_deploy action=rfs/);
  assert.match(deploy.payload.workflow.prompt, /不要改用 Terraform CLI/);
  const rfs = fixedWorkflow(bound, 'rfs', 'chat-1');
  assert.match(rfs.payload.workflow.prompt, /solution_deploy action=rfs/);
  assert.match(rfs.payload.workflow.prompt, /创建资源栈/);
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
  const opsSnapshot = engine.ops({ sessionId: session.id });
  assert.equal(opsSnapshot.ok, true);
  assert.equal(opsSnapshot.payload.instanceId, view.instance.id);
  engine.syncHostDeployment({ sessionId: session.id, evidence: { ...evidence, deployment: { applied: false, destroyed: true, resources: [], accessUrl: null } } });
  assert.equal(engine.overview({ sessionId: session.id }).payload.view.conversation.status, '已卸载');
  engine.dispose();
});

test('native instance stores its release and non-secret deployment configuration only', () => {
  const engine = createEngine({ solutions: {} });
  engine.openRelease({ ...release, schema: {
    ecs_password: { type: 'secret', required: true, minLength: 8, maxLength: 26 },
    ecs_flavor: { type: 'text', label: '云服务器规格', required: true, pattern: '^[A-Za-z0-9.]+$' }
  }, defaults: { ecs_flavor: 'x1.2u.4g' } }, 'chat-2');
  const session = engine.boundSession('chat-2');
  assert.equal(engine.updateConfig({ sessionId: session.id, key: 'ecs_password', value: 'Password-1234' }).ok, true);
  assert.equal(engine.updateConfig({ sessionId: session.id, key: 'ecs_flavor', value: 'x1.4u.8g' }).ok, true);
  assert.equal(engine.syncHostDeployment({ sessionId: session.id, evidence: {
    status: 'verified', solutionId: release.id, version: release.version, configVersion: session.configVersion,
    deployment: { applied: true, destroyed: false, resources: [{ type: 'huaweicloud_vpc', address: 'vpc.main', id: 'vpc-2' }] }
  } }), true);
  const row = engine.mine({}).payload.instances[0];
  const detail = engine.instance({ id: row.instanceId }).payload.instance;
  assert.equal(detail.solutionVersion, release.version);
  assert.equal(detail.deployedConfig.ecs_flavor, 'x1.4u.8g');
  assert.equal(JSON.stringify(detail).includes('Password-1234'), false);
  assert.equal(JSON.stringify(row).includes('Password-1234'), false);
  engine.dispose();
});
