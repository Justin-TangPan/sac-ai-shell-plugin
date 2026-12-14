import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { zstdCompressSync } from 'node:zlib';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const writeSession = (root, workspace, id, events) => {
  const dir = path.join(root, 'sessions', workspace, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'session.v4.jsonl.zstd'),
    zstdCompressSync(Buffer.from(events.map((event) => JSON.stringify(event)).join('\n') + '\n'))
  );
};

test('prunes only native blank sessions and leaves real or unknown history intact', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sac-prune-sessions-'));
  try {
    const workspace = '--workspace--';
    const blankId = 'session-blank';
    const realId = 'session-real';
    const unknownId = 'session-unknown';
    writeSession(stateDir, workspace, blankId, [{ type: 'session', id: blankId }]);
    writeSession(stateDir, workspace, realId, [
      { type: 'session', id: realId },
      { type: 'message', role: 'user', content: '保留我' }
    ]);
    const unknownDir = path.join(stateDir, 'sessions', workspace, unknownId);
    fs.mkdirSync(unknownDir, { recursive: true });
    fs.writeFileSync(path.join(unknownDir, 'session.v4.jsonl.zstd'), Buffer.from('not-zstd'));

    const cacheDir = path.join(stateDir, 'storages', 'session_projcache', 'sessions');
    fs.mkdirSync(cacheDir, { recursive: true });
    for (const id of [blankId, realId, unknownId]) {
      fs.writeFileSync(path.join(cacheDir, `${id}.json`), '{}');
    }
    fs.mkdirSync(path.join(stateDir, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'sessions', 'index.json'), '{"stale":true}');
    fs.writeFileSync(path.join(stateDir, 'sessions', 'index.json.etag'), 'stale');

    const workspaceFile = path.join(stateDir, 'storages', 'workspace.json');
    fs.mkdirSync(path.dirname(workspaceFile), { recursive: true });
    fs.writeFileSync(workspaceFile, JSON.stringify({
      global: { archivedSessionIds: [blankId], pinnedSessionIds: [realId] },
      tables: { workspaces: { workspace: { sessionIds: [blankId, realId, unknownId] } } }
    }));

    const result = spawnSync(
      process.execPath,
      [path.join(pluginDir, 'prune-blank-sessions.mjs'), '--state-dir', stateDir],
      { encoding: 'utf8' }
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.existsSync(path.join(stateDir, 'sessions', workspace, blankId)), false);
    assert.equal(fs.existsSync(path.join(stateDir, 'sessions', workspace, realId)), true);
    assert.equal(fs.existsSync(path.join(stateDir, 'sessions', workspace, unknownId)), true);
    assert.equal(fs.existsSync(path.join(cacheDir, `${blankId}.json`)), false);
    assert.equal(fs.existsSync(path.join(cacheDir, `${realId}.json`)), true);
    assert.equal(fs.existsSync(path.join(cacheDir, `${unknownId}.json`)), true);
    assert.equal(fs.existsSync(path.join(stateDir, 'sessions', 'index.json')), false);

    const saved = JSON.parse(fs.readFileSync(workspaceFile, 'utf8'));
    assert.deepEqual(saved.global.archivedSessionIds, []);
    assert.deepEqual(saved.global.pinnedSessionIds, [realId]);
    assert.deepEqual(saved.tables.workspaces.workspace.sessionIds, [realId, unknownId]);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
