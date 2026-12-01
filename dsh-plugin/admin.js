import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createCatalog, defaultCatalogDir } from './catalog.js';

const editor = process.env.SAC_EDITOR_TOKEN;
const publisher = process.env.SAC_PUBLISHER_TOKEN;
if (!editor || !publisher || editor.length < 24 || publisher.length < 24 || editor === publisher) {
  throw new Error('请设置不同的 SAC_EDITOR_TOKEN 与 SAC_PUBLISHER_TOKEN，每个至少 24 个字符。');
}
const port = Number(process.env.SAC_ADMIN_PORT || 8587);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('SAC_ADMIN_PORT 须为 0–65535 的整数。');
const workbenchWebOrigin = parseWorkbenchWebOrigin(process.env.SAC_WORKBENCH_WEB_URL);
const catalog = createCatalog({ dir: process.env.SAC_CATALOG_DIR || defaultCatalogDir() });
const page = await readFile(new URL('./admin.html', import.meta.url));
const digest = (token) => createHash('sha256').update(token).digest();
const editorDigest = digest(editor);
const publisherDigest = digest(publisher);

function parseWorkbenchWebOrigin(value) {
  if (!value) return null;
  const invalid = 'SAC_WORKBENCH_WEB_URL 须为 HTTPS 源地址或本机 HTTP 源地址，仅填写协议、主机和端口。';
  let url;
  try { url = new URL(value); } catch { throw new Error(invalid); }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.href !== url.origin + '/' || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) {
    throw new Error(invalid);
  }
  return url.origin;
}

function withEntryLinks(row) {
  if (!row.activeVersion) return { ...row, entryLinks: null };
  const query = new URLSearchParams({ solution_id: row.id, version: row.activeVersion });
  return {
    ...row,
    entryLinks: {
      web: (workbenchWebOrigin || '') + '/deploy?' + query,
      desktop: 'aishell://workbench?' + query,
      canPreviewWeb: workbenchWebOrigin !== null
    }
  };
}

function roleOf(request) {
  const input = request.headers.authorization;
  if (!input?.startsWith('Bearer ')) return null;
  const candidate = digest(input.slice(7));
  if (timingSafeEqual(candidate, publisherDigest)) return 'publisher';
  if (timingSafeEqual(candidate, editorDigest)) return 'editor';
  return null;
}

async function jsonBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('配置超过 64 KB。');
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error('配置格式无效。');
  return body;
}

const htmlScript = page.toString('utf8').split('<script>')[1].split('</script>')[0];
const scriptHash = createHash('sha256').update(htmlScript).digest('base64');
const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; script-src 'sha256-" + scriptHash + "'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'");
  const json = (status, value) => {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(value));
  };
  try {
    const host = '127.0.0.1:' + server.address().port;
    if (request.headers.host !== host || (request.headers.origin && request.headers.origin !== 'http://' + host)) {
      return json(403, { error: '请求来源不受信任。' });
    }
    if (request.method === 'GET' && request.url === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return response.end(page);
    }
    const role = roleOf(request);
    if (!role) return json(401, { error: '请使用运营凭证登录。' });
    if (request.method === 'GET' && request.url === '/api/catalog') {
      return json(200, { role, rows: (await catalog.list()).map(withEntryLinks) });
    }
    if (request.method !== 'POST' || !request.headers['content-type']?.startsWith('application/json')) {
      return json(404, { error: '操作不存在。' });
    }
    switch (request.url) {
      case '/api/save': return json(200, await catalog.save(await jsonBody(request)));
      case '/api/validate': return json(200, await catalog.validate(await jsonBody(request)));
      case '/api/publish':
      case '/api/offline': {
        if (role !== 'publisher') return json(403, { error: '当前角色没有发布或下线权限。' });
        const { id } = await jsonBody(request);
        if (typeof id !== 'string' || id.length > 64) return json(400, { error: '方案 ID 无效。' });
        const result = request.url === '/api/publish' ? await catalog.publish(id, role) : await catalog.offline(id, role);
        return json(200, withEntryLinks(result));
      }
      default: return json(404, { error: '操作不存在。' });
    }
  } catch (error) {
    return json(400, { error: error.message });
  }
});
server.listen(port, '127.0.0.1', () => console.log('方案运营后台已启动 http://127.0.0.1:' + server.address().port));
