import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDeveloperModeSession, validateDeveloperModeToken } from '../developer-mode.js';

test('developer mode tokens are hashed on disk, session scoped, expiring and non-forgeable', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sac-developer-mode-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'developer-mode.json');
  const now = Date.parse('2026-12-11T04:00:00.000Z');
  const session = await createDeveloperModeSession(file, { ttlMs:60_000, now });
  assert.match(session.token, /^[a-f0-9]{64}$/);
  assert.equal((await readFile(file, 'utf8')).includes(session.token), false);
  assert.deepEqual(await validateDeveloperModeToken(file, session.token, { now:now + 1000 }), {
    valid:true,
    expiresAt:'2026-12-11T04:01:00.000Z'
  });
  assert.equal((await validateDeveloperModeToken(file, 'f'.repeat(64), { now:now + 1000 })).valid, false);
  assert.equal((await validateDeveloperModeToken(file, session.token, { now:now + 60_001 })).reason, 'DEVELOPER_TOKEN_EXPIRED');
});
