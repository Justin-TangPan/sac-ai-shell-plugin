import assert from 'node:assert/strict';
import test from 'node:test';
import { createEngine } from '../engine.js';
import { previewOnlyExecutionGuard } from '../execution-policy.js';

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
