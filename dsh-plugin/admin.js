import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createCatalog, defaultCatalogDir } from './catalog.js';
import { runIsolatedDraftTest, verifyIsolatedTestAttestation } from './isolated-test.js';
import { readExperience, saveExperience } from './experience-config.js';
import { createDeveloperModeSession } from './developer-mode.js';
import path from 'node:path';
import os from 'node:os';

const port = Number(process.env.SAC_ADMIN_PORT || 6001);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('SAC_ADMIN_PORT 须为 0–65535 的整数。');
const workbenchWebOrigin = parseWorkbenchWebOrigin(process.env.SAC_WORKBENCH_WEB_URL || 'http://127.0.0.1:5000');
const adminUsername = process.env.SAC_ADMIN_USERNAME || 'admin';
const adminPassword = process.env.SAC_ADMIN_PASSWORD || '1234';
const adminPasswordDigest = createHash('sha256').update(`${adminUsername}:${adminPassword}`).digest();
const experienceFile = process.env.SAC_EXPERIENCE_CONFIG || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.aishell'), 'experience.json');
const catalogDir = process.env.SAC_CATALOG_DIR || defaultCatalogDir();
const developerModeFile = process.env.SAC_DEVELOPER_MODE_FILE ||
  path.join(catalogDir, 'developer-mode.json');
const catalog = createCatalog({
  dir: catalogDir,
  verifyTestAttestation: verifyIsolatedTestAttestation((draft) => catalog.validate(draft))
});
const page = await readFile(new URL('./admin.html', import.meta.url));
const digest = (value) => createHash('sha256').update(value).digest();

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
  const regions = row.draft?.regions || [];
  const query = new URLSearchParams({ solution_id: row.id, version: row.activeVersion, ...(regions.length === 1 ? { region: regions[0].region } : {}) });
  const regionLinks = regions.length
    ? regions.map((region) => {
      const regionQuery = new URLSearchParams({ solution_id: row.id, version: row.activeVersion, region: region.region });
      return {
        region: region.region,
        web: (workbenchWebOrigin || '') + '/deploy?' + regionQuery,
        desktop: 'aishell://workbench?' + regionQuery
      };
    })
    : null;
  return {
    ...row,
    entryLinks: {
      web: (workbenchWebOrigin || '') + '/deploy?' + query,
      desktop: 'aishell://workbench?' + query,
      canPreviewWeb: workbenchWebOrigin !== null,
      regionLinks
    }
  };
}

function isAdminAuthenticated(request) {
  const input = request.headers.authorization;
  if (!input?.startsWith('Basic ')) return null;
  const decoded = Buffer.from(input.slice(6), 'base64').toString('utf8');
  const [username, password] = decoded.split(':');
  if (username !== adminUsername || !password) return null;
  const candidate = digest(`${username}:${password}`);
  return timingSafeEqual(candidate, adminPasswordDigest);
}

async function jsonBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16 * 1024 * 1024) throw new Error('配置超过 16 MB。');
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error('配置格式无效。');
  return body;
}

function requireId(body) {
  if (typeof body.id !== 'string' || body.id.length > 64) throw new Error('方案 ID 无效。');
}

function templateBytesFromBody(template) {
  if (!template || typeof template !== 'object' || Array.isArray(template)) {
    throw new Error('请上传 Terraform 模板文件。');
  }
  const content = String(template.contentBase64 || '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(content)) throw new Error('模板文件编码无效。');
  return Buffer.from(content, 'base64');
}

function lightRegionInput(region) {
  if (!region || typeof region !== 'object' || Array.isArray(region)) throw new Error('部署区域配置无效。');
  const input = {
    region: region.region,
    templateUrl: region.templateUrl,
    expectedChecksum: region.expectedChecksum
  };
  if (region.template?.contentBase64) {
    input.templateName = region.template.name;
    input.templateBytes = templateBytesFromBody(region.template);
  }
  return input;
}

function lightSaveInput(body) {
  if (!Array.isArray(body.regions)) throw new Error('请至少添加一个部署区域。');
  return {
    id: body.id,
    revision: body.revision,
    name: body.name,
    category: body.category,
    description: body.description,
    detailUrl: body.detailUrl,
    prompt: body.prompt,
    recommended: body.recommended,
    displayOrder: body.displayOrder,
    regions: body.regions.map(lightRegionInput)
  };
}

const htmlScript = page.toString('utf8').split('<script>')[1].split('</script>')[0];
const scriptHash = createHash('sha256').update(htmlScript.replace(/\r\n?/g, '\n')).digest('base64');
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
    if (!isAdminAuthenticated(request)) return json(401, { error: '请使用管理员密码登录。' });
    const actor = { operatorId: 'admin' };
    if (request.method === 'GET' && request.url === '/api/catalog') {
      const rows = await catalog.list();
      return json(200, { rows: rows.map(withEntryLinks) });
    }
    if (request.method === 'GET' && request.url === '/api/experience') return json(200, readExperience(experienceFile));
    if (request.method !== 'POST' || !request.headers['content-type']?.startsWith('application/json')) {
      return json(404, { error: '操作不存在。' });
    }
    switch (request.url) {
      case '/api/experience': {
        const body = await jsonBody(request);
        return json(200, saveExperience(experienceFile, body));
      }
      case '/api/developer-mode': {
        await jsonBody(request);
        const session = await createDeveloperModeSession(developerModeFile);
        const origin = workbenchWebOrigin || 'http://127.0.0.1:5000';
        return json(200, {
          url: origin + '/#developer-mode=' + session.token,
          expiresAt: session.expiresAt
        });
      }
      case '/api/register': {
        const body = await jsonBody(request);
        const result = await catalog.registerLight({
          name: body.name,
          prompt: body.prompt,
          templateName: body.template?.name,
          templateBytes: templateBytesFromBody(body.template)
        });
        return json(200, withEntryLinks(result));
      }
      case '/api/read-template': {
        const body = await jsonBody(request);
        const region = lightRegionInput(body);
        const result = await catalog.inspectTemplate(region);
        return json(200, result);
      }
      case '/api/light/save': {
        const body = await jsonBody(request);
        const result = await catalog.saveLight(lightSaveInput(body));
        return json(200, withEntryLinks(result));
      }
      case '/api/light/publish': {
        const body = await jsonBody(request);
        const saved = await catalog.saveLight(lightSaveInput(body));
        const result = await catalog.publish(saved.id, actor.operatorId);
        return json(200, withEntryLinks(result));
      }
      case '/api/save': {
        const body = await jsonBody(request);
        const { revision, ...input } = body;
        return json(200, await catalog.save(input, revision));
      }
      case '/api/validate': {
        const body = await jsonBody(request);
        return json(200, await catalog.validate(body));
      }
      case '/api/submit-review': {
        const body = await jsonBody(request);
        requireId(body);
        return json(200, await catalog.submitReview(body.id, actor.operatorId));
      }
      case '/api/review': {
        const body = await jsonBody(request);
        requireId(body);
        return json(200, await catalog.review(body.id, body.decision, actor.operatorId));
      }
      case '/api/publish': {
        const body = await jsonBody(request);
        requireId(body);
        const result = await catalog.publish(body.id, actor.operatorId);
        return json(200, withEntryLinks(result));
      }
      case '/api/offline': {
        const body = await jsonBody(request);
        requireId(body);
        return json(200, withEntryLinks(await catalog.offline(body.id, actor.operatorId)));
      }
      case '/api/rollback': {
        const body = await jsonBody(request);
        requireId(body);
        return json(200, withEntryLinks(await catalog.rollback(body.id, body.version, actor.operatorId)));
      }
      case '/api/preview-draft': {
        const body = await jsonBody(request);
        requireId(body);
        return json(200, await catalog.previewDraft(body.id));
      }
      case '/api/record-test': {
        const body = await jsonBody(request);
        requireId(body);
        const snapshot = await catalog.previewDraft(body.id);
        if (Number.isInteger(body.revision) && body.revision !== snapshot.revision) {
          return json(400, { error: '测试执行与当前草稿 revision 不一致。' });
        }
        const attestation = await runIsolatedDraftTest({ preview: snapshot, validate: catalog.validate });
        const row = await catalog.recordTest(body.id, {
          revision: snapshot.revision,
          attestation
        }, actor.operatorId);
        return json(200, { ...row, isolatedTest: attestation });
      }
      default: return json(404, { error: '操作不存在。' });
    }
  } catch (error) {
    return json(400, { error: error.message });
  }
});
server.listen(port, '127.0.0.1', () => console.log('方案运营后台已启动 http://127.0.0.1:' + server.address().port));
