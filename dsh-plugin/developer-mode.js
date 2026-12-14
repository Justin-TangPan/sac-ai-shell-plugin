import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const TOKEN = /^[a-f0-9]{64}$/;
const digest = (token) => createHash('sha256').update(token).digest();

export async function createDeveloperModeSession(file, { ttlMs = 8 * 60 * 60 * 1000, now = Date.now() } = {}) {
  if (!file) throw new Error('开发模式令牌文件未配置。');
  if (!Number.isFinite(ttlMs) || ttlMs < 60_000 || ttlMs > 24 * 60 * 60 * 1000) {
    throw new Error('开发模式有效期须为 1 分钟到 24 小时。');
  }
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(now + ttlMs).toISOString();
  const target = path.resolve(file);
  const directory = path.dirname(target);
  await mkdir(directory, { recursive: true });
  const temporary = target + '.' + process.pid + '.tmp';
  await writeFile(temporary, JSON.stringify({
    version: 1,
    tokenDigest: digest(token).toString('hex'),
    createdAt: new Date(now).toISOString(),
    expiresAt
  }, null, 2), { mode: 0o600 });
  await rename(temporary, target);
  return { token, expiresAt };
}

export async function validateDeveloperModeToken(file, token, { now = Date.now() } = {}) {
  if (!file) return { valid: false, reason: 'DEVELOPER_MODE_NOT_CONFIGURED' };
  if (typeof token !== 'string' || !TOKEN.test(token)) return { valid: false, reason: 'DEVELOPER_TOKEN_INVALID' };
  try {
    const record = JSON.parse(await readFile(file, 'utf8'));
    if (record?.version !== 1 || typeof record.tokenDigest !== 'string' || !TOKEN.test(record.tokenDigest)) {
      return { valid: false, reason: 'DEVELOPER_TOKEN_INVALID' };
    }
    const expected = Buffer.from(record.tokenDigest, 'hex');
    const actual = digest(token);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      return { valid: false, reason: 'DEVELOPER_TOKEN_INVALID' };
    }
    const expiresAt = new Date(record.expiresAt);
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= now) {
      return { valid: false, reason: 'DEVELOPER_TOKEN_EXPIRED', expiresAt: record.expiresAt };
    }
    return { valid: true, expiresAt: expiresAt.toISOString() };
  } catch {
    return { valid: false, reason: 'DEVELOPER_TOKEN_INVALID' };
  }
}
