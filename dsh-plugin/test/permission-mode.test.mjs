import assert from 'node:assert/strict';
import test from 'node:test';
import { permissionText, readPermissionMode } from '../permission-mode.js';

test('permission mode reads the official session route', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return new Response(JSON.stringify({ ok: true, mode: 'read_write', session: 'session-1' }), { status: 200 });
  };
  assert.equal(await readPermissionMode('session-1', fetchImpl), 'read_write');
  assert.deepEqual(calls, ['api/aishell/permission?session=session-1']);
});

test('permission mode stays unknown for unavailable or invalid responses', async () => {
  assert.equal(await readPermissionMode('session-1', async () => new Response('{}', { status: 500 })), null);
  assert.equal(await readPermissionMode('session-1', async () => new Response(JSON.stringify({ mode: 'unknown' }))), null);
  assert.equal(await readPermissionMode(null, async () => { throw new Error('should not call'); }), null);
});

test('permission labels are explicit and never infer access from unknown', () => {
  assert.equal(permissionText('read_only'), '当前会话：只读');
  assert.equal(permissionText('read_write'), '当前会话：读写');
  assert.equal(permissionText(null), '当前会话：权限未知');
});
