#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zstdDecompressSync } from 'node:zlib';

const pluginDir = path.dirname(fileURLToPath(import.meta.url));
const stateArg = process.argv.indexOf('--state-dir');
const stateDir = path.resolve(
  stateArg >= 0 && process.argv[stateArg + 1]
    ? process.argv[stateArg + 1]
    : path.join(pluginDir, '..', '.sac-web')
);
const sessionsDir = path.join(stateDir, 'sessions');
const cacheDir = path.join(stateDir, 'storages', 'session_projcache', 'sessions');
const workspaceFile = path.join(stateDir, 'storages', 'workspace.json');

const isBlankSession = (sessionDir) => {
  const journal = path.join(sessionDir, 'session.v4.jsonl.zstd');
  if (!fs.existsSync(journal)) return false;
  try {
    const text = zstdDecompressSync(fs.readFileSync(journal)).toString('utf8');
    const events = text
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    return events.length > 0 && events.every((event) => event?.type === 'session');
  } catch {
    // Unknown or corrupt history is not treated as disposable.
    return false;
  }
};

const removed = new Set();
let nativeSessionDirsRemoved = 0;
if (fs.existsSync(sessionsDir)) {
  for (const workspaceEntry of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
    if (!workspaceEntry.isDirectory()) continue;
    const workspaceSessions = path.join(sessionsDir, workspaceEntry.name);
    for (const sessionEntry of fs.readdirSync(workspaceSessions, { withFileTypes: true })) {
      if (!sessionEntry.isDirectory() || !sessionEntry.name.startsWith('session-')) continue;
      const sessionDir = path.join(workspaceSessions, sessionEntry.name);
      if (!isBlankSession(sessionDir)) continue;
      fs.rmSync(sessionDir, { recursive: true, force: true });
      removed.add(sessionEntry.name);
      nativeSessionDirsRemoved++;
    }
  }
}

let sessionCacheFilesRemoved = 0;
if (removed.size && fs.existsSync(cacheDir)) {
  for (const id of removed) {
    const cacheFile = path.join(cacheDir, `${id}.json`);
    if (!fs.existsSync(cacheFile)) continue;
    fs.rmSync(cacheFile, { force: true });
    sessionCacheFilesRemoved++;
  }
}

if (removed.size && fs.existsSync(workspaceFile)) {
  const workspace = JSON.parse(fs.readFileSync(workspaceFile, 'utf8'));
  workspace.global.archivedSessionIds = (workspace.global.archivedSessionIds || [])
    .filter((id) => !removed.has(id));
  workspace.global.pinnedSessionIds = (workspace.global.pinnedSessionIds || [])
    .filter((id) => !removed.has(id));
  for (const item of Object.values(workspace.tables?.workspaces || {})) {
    item.sessionIds = (item.sessionIds || []).filter((id) => !removed.has(id));
  }
  fs.writeFileSync(workspaceFile, `${JSON.stringify(workspace, null, 2)}\n`, 'utf8');
}

let nativeIndexFilesRemoved = 0;
if (removed.size) {
  for (const name of ['index.json', 'index.json.etag']) {
    const indexFile = path.join(sessionsDir, name);
    if (!fs.existsSync(indexFile)) continue;
    fs.rmSync(indexFile, { force: true });
    nativeIndexFilesRemoved++;
  }
}

console.log(JSON.stringify({
  stateDir,
  nativeSessionDirsRemoved,
  sessionCacheFilesRemoved,
  nativeIndexFilesRemoved
}));
