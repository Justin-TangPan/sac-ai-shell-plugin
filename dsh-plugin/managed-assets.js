import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import path from 'node:path';

const maxBytes = 8 * 1024 * 1024;
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const safeName = (name) => typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.tf(?:\.json)?|\.zip)$/.test(name)
  && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name);

export function parseManagedTemplateUrl(raw) {
  const match = /^catalog:\/\/sha256\/([a-f0-9]{64})\/([^/]+)$/.exec(String(raw));
  if (!match || !safeName(match[2])) throw new Error('受管模板地址无效。');
  return { checksum: match[1], name: match[2] };
}

async function checkedDirectory(dir, create) {
  if (create) await mkdir(dir, { recursive: true });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('受管资产目录不可为符号链接。');
  return realpath(dir);
}

async function assetPath(dir, checksum, name, create) {
  if (!dir) throw new Error('读取受管模板需要配置方案目录。');
  const root = await checkedDirectory(path.resolve(dir), create);
  const assets = await checkedDirectory(path.join(root, 'assets'), create);
  const version = await checkedDirectory(path.join(assets, checksum), create);
  if (path.dirname(assets) !== root || path.dirname(version) !== assets) throw new Error('受管资产目录越界。');
  return path.join(version, name);
}

async function readAsset(file, checksum) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) throw new Error('受管模板必须为 8 MB 内的普通文件。');
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size > maxBytes || opened.dev !== stat.dev || opened.ino !== stat.ino) throw new Error('受管模板读取期间已变化。');
    const bytes = await handle.readFile();
    if (bytes.length > maxBytes || digest(bytes) !== checksum) throw new Error('受管模板与发布摘要不一致。');
    return bytes;
  } finally { await handle.close(); }
}

/** Import bytes to immutable, digest-addressed storage; never accept a caller's path. */
export async function importManagedTemplate({ dir, name, bytes }) {
  if (!safeName(name)) throw new Error('受管模板文件名无效。');
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > maxBytes) throw new Error('受管模板须为 8 MB 内的字节内容。');
  const content = Buffer.from(bytes);
  const checksum = digest(content);
  const file = await assetPath(dir, checksum, name, true);
  let handle;
  try { handle = await open(file, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = await readAsset(file, checksum);
    if (!existing.equals(content)) throw new Error('受管资产已存在且不可覆盖。');
  }
  if (handle) {
    try { await handle.writeFile(content); await handle.sync(); }
    finally { await handle.close(); }
  }
  return { templateUrl: `catalog://sha256/${checksum}/${name}`, checksum };
}

/** Resolve only catalog-owned content. Remote OBS requests retain the original fetcher. */
export function createCatalogAssetFetcher({ dir, fetcher = fetch }) {
  return async (input, options) => {
    if (!String(input).startsWith('catalog:')) return fetcher(input, options);
    const { checksum, name } = parseManagedTemplateUrl(input);
    const bytes = await readAsset(await assetPath(dir, checksum, name, false), checksum);
    return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
  };
}
