// test/cloudapi.test.mjs — 签名层测试（注入 fetchImpl/固定时间；不触真实网络）
import test from 'node:test';
import assert from 'node:assert/strict';
import { huaweiSign, createCloudApi } from '../cloudapi.js';

const FIXED_DATE = new Date('2026-11-28T08:00:00Z');

test('huaweiSign：确定性签名 + 规范串组装顺序（RFC3986/排序/头小写）', () => {
  const r = huaweiSign({
    method: 'GET',
    url: 'https://ecs.cn-north-4.myhuaweicloud.com/v1.1/pid-123/cloudservers/quotas?a=1&b=中文&c=*',
    headers: { 'X-Custom': 'V' },
    body: '',
    ak: 'AKTEST', sk: 'SKTEST',
    date: FIXED_DATE
  });
  // 日期格式
  assert.equal(r.xSdkDate, '20261128T080000Z');
  // 规范串组装：方法行 / 查询串 / 头块 / 签名头列表 / 体哈希（头块内部自含 \n）
  const cr = r.canonicalRequest;
  assert.ok(cr.startsWith('GET\n'), '首行方法');
  assert.ok(cr.split('\n')[1].startsWith('/v1.1/'), '第二行是 URI');
  assert.ok(cr.split('\n')[2].startsWith('a=1&'), 'URI 后是查询串（排序后 a 在前）');
  assert.ok(cr.includes('host:ecs.cn-north-4.myhuaweicloud.com\nx-custom:V\nx-sdk-date:20261128T080000Z\n'), '头块：名小写排序、值保留原样');
  assert.ok(cr.includes('c=%2A') && cr.includes(encodeURIComponent('中文')), 'RFC3986：* 与中文');
  assert.ok(cr.endsWith('host;x-custom;x-sdk-date\n' + 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'), '签名头+空体哈希');
  // 确定性：同输入同签名
  const r2 = huaweiSign({ method: 'GET', url: 'https://ecs.cn-north-4.myhuaweicloud.com/v1.1/pid-123/cloudservers/quotas?a=1&b=中文&c=*', headers: { 'X-Custom': 'V' }, body: '', ak: 'AKTEST', sk: 'SKTEST', date: FIXED_DATE });
  assert.equal(r.authorization, r2.authorization);
  assert.ok(r.authorization.startsWith('SDK-HMAC-SHA256 Access=AKTEST, SignedHeaders=host;x-custom;x-sdk-date, Signature='));
});

test('无凭据：所有方法 CREDENTIALS_UNAVAILABLE', async () => {
  const api = createCloudApi({ getCredentials: async () => null, region: 'cn-north-4' });
  const r = await api.discoverProject('cn-north-4');
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'CREDENTIALS_UNAVAILABLE');
  const r2 = await api.obsHeadBucket('bucket-x');
  assert.equal(r2.error.code, 'CREDENTIALS_UNAVAILABLE');
  const ping = await api.ping();
  assert.ok(ping.ok && ping.hasCredentials === false);
});

test('AI Shell 原生预检桥：使用原生认证项目与 GET 响应，不读取插件内 AK/SK', async () => {
  const urls = [];
  const api = createCloudApi({
    region: 'cn-north-4',
    nativeProjects: async () => [{ id: 'native-project', name: 'cn-north-4' }],
    nativeRequest: async ({ method, url }) => {
      urls.push({ method, url });
      return { status: 200, body: { absolute: { maxTotalInstances: 8, totalInstancesUsed: 2 } } };
    }
  });
  const project = await api.discoverProject('cn-north-4');
  assert.equal(project.ok, true);
  assert.equal(project.projectId, 'native-project');
  const quota = await api.ecsQuotas({ region: 'cn-north-4' });
  assert.equal(quota.ok, true);
  assert.equal(quota.quotas.instances.max, 8);
  assert.equal(urls.length, 1);
  assert.equal(urls[0].method, 'GET');
  assert.match(urls[0].url, /native-project/);
});

test('AI Shell 原生预检桥：HTTP 错误保留为 unknown 所需的失败状态且不会回退到直签', async () => {
  let directFetchCalls = 0;
  const api = createCloudApi({
    getCredentials: async () => ({ ak: 'A', sk: 'S' }), region: 'cn-north-4', projectId: 'native-project',
    fetchImpl: async () => { directFetchCalls++; return new Response('{}', { status: 200 }); },
    nativeRequest: async () => ({ status: 401, body: { error_code: 'unauthorized' } })
  });
  const quota = await api.ecsQuotas({ region: 'cn-north-4' });
  assert.equal(quota.ok, false);
  assert.equal(quota.status, 401);
  assert.equal(directFetchCalls, 0, '原生桥失败时不静默改用插件自签名');
});

test('EPS：可解析 domainId 时注入 X-Domain-Id 且透传自定义头', async () => {
  const calls = [];
  const api = createCloudApi({
    region: 'cn-north-4',
    nativeDomainId: async () => 'domain-test-0001',
    nativeRequest: async (args) => {
      calls.push(args);
      return { status: 200, headers: { 'x-request-id': 'r-eps' }, body: { enterprise_projects: [{ id: 'eps-1', name: '实验室', status: '1' }] } };
    }
  });
  const r = await api.epsList();
  assert.equal(r.ok, true);
  assert.deepEqual(r.projects, [{ id: 'eps-1', name: '实验室', status: '1' }]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].headers['X-Domain-Id'], 'domain-test-0001');
});

test('EPS：未解析 domainId 时 401 仍为 EPS_DOMAIN_CONTEXT_REQUIRED，不把 unknown 当 pass', async () => {
  const api = createCloudApi({
    region: 'cn-north-4',
    nativeDomainId: async () => null,
    nativeRequest: async () => ({ status: 401, body: { error_code: 'EPS.0003' } })
  });
  const r = await api.epsList();
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'EPS_DOMAIN_CONTEXT_REQUIRED');
  assert.equal(r.status, 401);
});

test('原生预检桥保持只读：非 GET 不发起原生调用', async () => {
  let called = false;
  const api = createCloudApi({
    region: 'cn-north-4',
    nativeRequest: async () => { called = true; return { status: 200, body: {} }; }
  });
  const r = await api.bssPriceEstimate([{ amount: 1 }]);
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'NATIVE_READ_ONLY');
  assert.equal(called, false);
});

test('obsPutObject 412 → CONFLICT；发现项目从 IAM 响应提取', async () => {
  let lastOpts = null;
  const fetchImpl = async (url, opts) => {
    lastOpts = { url, opts };
    if (opts.method === 'PUT') return new Response('conflict', { status: 412 });
    if (url.includes('iam.myhuaweicloud.com')) {
      return new Response(JSON.stringify({ projects: [{ id: 'pid-999', name: 'cn-north-4' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 200 });
  };
  const api = createCloudApi({ getCredentials: async () => ({ ak: 'A', sk: 'S' }), fetchImpl, now: () => FIXED_DATE });
  // 412 冲突
  const put = await api.obsPutObject('bucket-x', 'k/v.json', '{}');
  assert.equal(put.ok, false);
  assert.equal(put.error.code, 'CONFLICT');
  // 签名头已注入
  assert.ok(lastOpts.opts.headers['Authorization'].startsWith('SDK-HMAC-SHA256'));
  // IAM 提取
  const proj = await api.discoverProject('cn-north-4');
  assert.ok(proj.ok && proj.projectId === 'pid-999');
  // 后续 ecsQuotas 复用缓存 projectId：请求 URL 携带
  await api.ecsQuotas({});
  assert.ok(lastOpts.url.includes('pid-999'));
});

test('OBS LIST：XML 解析（Key/ETag/LastModified）', async () => {
  const xml = '<ListObjectsResult><Contents><Key>solution-workbench/solutions/INS-0001/manifest.json</Key><ETag>"etag1"</ETag><LastModified>2026-11-28T00:00:00Z</LastModified></Contents><Contents><Key>a/b</Key><ETag>"e2"</ETag><LastModified>x</LastModified></Contents></ListObjectsResult>';
  const fetchImpl = async () => new Response(xml, { status: 200 });
  const api = createCloudApi({ getCredentials: async () => ({ ak: 'A', sk: 'S' }), fetchImpl, now: () => FIXED_DATE });
  const r = await api.obsListObjects('bucket-x', 'solution-workbench/');
  assert.ok(r.ok);
  assert.equal(r.objects.length, 2);
  assert.equal(r.objects[0].key, 'solution-workbench/solutions/INS-0001/manifest.json');
  assert.equal(r.objects[0].etag, '"etag1"');
});
