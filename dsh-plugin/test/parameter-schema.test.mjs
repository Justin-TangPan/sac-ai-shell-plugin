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
