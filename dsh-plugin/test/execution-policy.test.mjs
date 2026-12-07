import assert from 'node:assert/strict';
import test from 'node:test';
import { createEngine } from '../engine.js';
import { previewOnlyExecutionGuard, sensitiveFileReadGuard } from '../execution-policy.js';

test('preview-only sessions block native cloud writes while keeping read-only planning available', () => {
  const engine = createEngine();
  const release = {
    id: 'hermes-preview', version: '1.0.0', name: 'Hermes preview', previewOnly: true,
    schema: {}, defaults: {}, plan: { resources: [], requiredVariables: [] }
  };
  const sessionId = engine.openRelease(release, 'dsh-preview').payload.view.conversation.id;
  const guard = previewOnlyExecutionGuard(engine);
  const exec = (name, args = {}) => ({ name, arguments: args, agent: { id: 'dsh-preview' } });

  assert.match(guard(exec('aishell__terraform_apply')), /仅预览/);
  assert.match(guard(exec('terraform_destroy')), /仅预览/);
  assert.match(guard(exec('aishell__openapi_request', { method: 'DELETE' })), /DELETE/);
  assert.equal(guard(exec('aishell__terraform_plan')), undefined);
  assert.equal(guard(exec('aishell__openapi_request', { method: 'GET' })), undefined);
  assert.equal(engine.boundSession('dsh-preview').id, sessionId);
  assert.equal(guard({ ...exec('terraform_apply'), agent: { id: 'ordinary-chat' } }), undefined);
});

test('bound published sessions block Agent reads of secret Terraform files', () => {
  const engine = createEngine({ solutions: {} });
  engine.openRelease({ id: 'fixed', version: '1.0.0', name: 'Fixed', schema: {}, defaults: {} }, 'dsh-fixed');
  const guard = sensitiveFileReadGuard(engine);
  const exec = (name, args = {}, id = 'dsh-fixed') => ({ name, arguments: args, agent: { id } });
  assert.match(guard(exec('read_file', { path: 'C:\\work\\solution.auto.tfvars.json' })), /禁止/);
  assert.match(guard(exec('shell', { command: 'type terraform.tfstate' })), /禁止/);
  assert.equal(guard(exec('read_file', { path: 'C:\\work\\main.tf' })), undefined);
  assert.equal(guard(exec('aishell__terraform_plan', { deployment: 'C:\\work' })), undefined);
  assert.equal(guard(exec('read_file', { path: 'C:\\work\\solution.auto.tfvars.json' }, 'other-chat')), undefined);
  engine.dispose();
});
