import test from 'node:test';
import assert from 'node:assert/strict';
import { parameterValueAllowed } from '../parameter-schema.js';
import { createEngine } from '../engine.js';

test('required nonsecret text rejects missing, control, oversized and malformed values', () => {
  const field = { type: 'text', required: true, pattern: '^[A-Za-z0-9_-]+$', maxLength: 64 };
  for (const value of ['', undefined, null, 'key\n', '<script>', 'a'.repeat(65), 123]) {
    assert.equal(parameterValueAllowed(field, value), false);
  }
  assert.equal(parameterValueAllowed(field, 'team-key_01'), true);
  assert.equal(parameterValueAllowed({ ...field, required: false }, ''), true);
});

test('secret parameters reject missing, control, short, long and non-string values', () => {
  const field = { type: 'secret', required: true, minLength: 8, maxLength: 26 };
  for (const value of ['', undefined, null, 'short', 'a'.repeat(27), 'pass\nword', 'pass\tword', 'pass\x7fword', 12345678, {}]) {
    assert.equal(parameterValueAllowed(field, value), false);
  }
  assert.equal(parameterValueAllowed(field, 'Password-1234-Acceptance'), true);
});

test('published text changes config version and invalid values never mutate the config', () => {
  const engine = createEngine({ solutions: {}, publishedValidate: () => ({ errors: [] }) });
  const field = { type: 'text', required: true, label: '密钥对名', pattern: '^[A-Za-z0-9_-]+$', maxLength: 64 };
  engine.openRelease({ id: 'fixed', version: '1.0.0', name: 'Fixed', schema: { keypair_name: field }, defaults: { keypair_name: '' } }, 'chat');
  const session = engine.boundSession('chat');
  assert.equal(engine.validate({ sessionId: session.id }).ok, true);
  assert.equal(session.validation.ok, false);
  assert.equal(engine.updateConfig({ sessionId: session.id, key: 'keypair_name', value: 'team-key_01' }).ok, true);
  assert.equal(session.configVersion, 2);
  assert.equal(session.validation.ok, true);
  assert.equal(engine.updateConfig({ sessionId: session.id, key: 'keypair_name', value: 'invalid value' }).ok, false);
  assert.equal(session.config.keypair_name, 'team-key_01');
  engine.dispose();
});

test('published secret changes config version and masks the value in rendered views', () => {
  const engine = createEngine({ solutions: {}, publishedValidate: () => ({ errors: [] }) });
  const field = { type: 'secret', required: true, label: '实例登录密码', minLength: 8, maxLength: 26 };
  engine.openRelease({ id: 'fixed', version: '1.0.0', name: 'Fixed', schema: { admin_password: field }, defaults: { admin_password: '' } }, 'chat');
  const session = engine.boundSession('chat');
  assert.equal(engine.updateConfig({ sessionId: session.id, key: 'admin_password', value: 'short' }).ok, false);
  assert.equal(engine.updateConfig({ sessionId: session.id, key: 'admin_password', value: 'Password-1234-Acceptance' }).ok, true);
  assert.equal(session.config.admin_password, 'Password-1234-Acceptance');
  const view = engine.overview({ sessionId: session.id }).payload.view;
  assert.equal(view.config.admin_password, '********');
  assert.doesNotMatch(JSON.stringify(view), /Password-1234-Acceptance/);
  engine.dispose();
});
