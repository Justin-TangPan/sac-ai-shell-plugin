// test/obs-store.test.mjs — obs-store 单元测试（node --test，mock cloud = 内存 Map + etag）。
// 运行：node --test test/obs-store.test.mjs（在 dsh-plugin 目录下）。
// 覆盖：① 本地兜底（cloud 全挂）② 乐观锁并发冲突 ③ If-None-Match 新建语义（含跨通道 412 回滚）
//       ④ snapshotState/recover 往返一致 ⑤ putInstance 后 solutions/index.json 收录
//       外加：专用桶 404、本地清空回源恢复、lastError 记录与收敛。
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createCloudApi } from '../cloudapi.js';
import { createObsStore } from '../obs-store.js';

const md5hex = (s) => crypto.createHash('md5').update(String(s), 'utf8').digest('hex');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'obsstore-'));
const newDir = () => fs.mkdtempSync(path.join(tmpRoot, 'case-'));
const BUCKET = 'demo-bucket';

/** 内存 mock cloud：实现 obs-store 头注释的适配器契约（含 If-Match / If-None-Match / 404 / 412）。 */
function createMockCloud({ fail = null } = {}) {
  const store = new Map(); // 全键 → { body, etag, lastModified }
  const calls = [];
  let broken = fail;
  const mk = (op, fn) => async (params) => {
    calls.push({ op, ...params });
    if (broken === 'all') return { ok: false, status: 500, error: { code: 'SERVICE_UNAVAILABLE', message: '模拟 OBS 故障' } };
    if (broken === 'throw') throw new Error('模拟网络异常');
    return fn(params);
  };
  return {
    store, calls,
    setFail(f) { broken = f; },
    obsHeadBucket: mk('head', async ({ bucket }) => (broken === 'bucket404'
      ? { ok: false, status: 404, error: { code: 'NoSuchBucket', message: 'The specified bucket does not exist' } }
      : { ok: true, bucket })),
    obsGetObject: mk('get', async ({ key }) => {
      const o = store.get(key);
      if (!o) return { ok: false, status: 404, error: { code: 'NoSuchKey', message: '对象不存在' } };
      return { ok: true, body: o.body, etag: o.etag };
    }),
    obsPutObject: mk('put', async ({ key, body, ifMatch, ifNoneMatch }) => {
      const cur = store.get(key);
      if (ifNoneMatch === '*' && cur) return { ok: false, status: 412, error: { code: 'PreconditionFailed', message: '对象已存在（If-None-Match）' } };
      if (ifMatch != null && (!cur || cur.etag !== ifMatch)) return { ok: false, status: 412, error: { code: 'PreconditionFailed', message: 'etag 不匹配（If-Match）' } };
      const etag = md5hex(body);
      store.set(key, { body, etag, lastModified: new Date().toISOString() });
      return { ok: true, etag };
    }),
    obsListObjects: mk('list', async ({ prefix }) => {
      const objects = [...store.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, v]) => ({ key, etag: v.etag, lastModified: v.lastModified }));
      return { ok: true, objects };
    })
  };
}

const newStore = (cloud, localDir) => createObsStore({ cloud, bucket: BUCKET, localDir });

test('1 本地兜底：cloud 全挂 → mode=local，save/load/索引可用', async () => {
  const dir = newDir();
  const cloud = createMockCloud({ fail: 'all' });
  const st = newStore(cloud, dir);
  assert.equal(st.mode(), 'local', '探测前默认 local');
  const head = await st.ensureBucket();
  assert.ok(head.ok);
  assert.equal(head.mode, 'local');
  assert.equal(st.mode(), 'local');
  // save/load 往返
  const s = await st.saveText('metadata/version.json', '{"version":1}');
  assert.ok(s.ok && s.pushed === false);
  assert.equal(s.key, 'solution-workbench/metadata/version.json');
  const l = await st.loadText('metadata/version.json');
  assert.ok(l.ok);
  assert.equal(l.text, '{"version":1}');
  assert.equal(l.source, 'local');
  const miss = await st.loadText('nope/missing.json');
  assert.equal(miss.ok, false);
  assert.equal(miss.error.code, 'NOT_FOUND');
  // 索引读写可用（本地 .etag 版本语义；用非集合键避免与后续 putSession 混淆）
  const idx0 = await st.getIndex('metadata/test-index.json');
  assert.ok(idx0.ok);
  assert.equal(idx0.data, null);
  assert.equal(idx0.etag, null);
  const p = await st.putIndex('metadata/test-index.json', [{ id: 's1', name: '演示' }], { expectedEtag: null });
  assert.ok(p.ok && p.pushed === false);
  const g = await st.getIndex('metadata/test-index.json');
  assert.deepEqual(g.data, [{ id: 's1', name: '演示' }]);
  // putSession / putDesign / putInstance 在本地模式同样可用
  assert.ok((await st.putSession({ id: 'sess-1', name: 'n', stage: 'plan' })).ok);
  assert.ok((await st.putDesign({ id: 'des-1', name: 'd', terraformText: 'x' })).ok);
  assert.ok((await st.putInstance({ id: 'ins-1', state: 'running' }, { stackId: 'stk' })).ok);
  const rec = await st.recover();
  assert.ok(rec.ok);
  assert.equal(rec.sessions.length, 1);
  assert.equal(rec.designs.length, 1);
  assert.equal(rec.solutions.length, 1);
  // 本地列表可用
  const lp = await st.listPrefix('sessions');
  assert.ok(lp.ok);
  assert.equal(lp.source, 'local');
  assert.ok(lp.objects.some((o) => o.key === 'sessions/index.json'));
  // 探测失败已记录 lastError
  const le = st.lastError();
  assert.ok(le.ok && le.lastError);
  assert.equal(le.lastError.op, 'obsHeadBucket');
});

test('2 专用桶缺失：ensureBucket 报 BUCKET_NOT_FOUND，本地兜底仍可用', async () => {
  const dir = newDir();
  const cloud = createMockCloud({ fail: 'bucket404' });
  const st = newStore(cloud, dir);
  const head = await st.ensureBucket();
  assert.equal(head.ok, false);
  assert.equal(head.error.code, 'BUCKET_NOT_FOUND');
  assert.ok(head.error.message.includes('专用桶不存在'));
  assert.equal(head.error.message.includes('自动创建'), true);
  assert.equal(st.mode(), 'local');
  assert.ok((await st.saveText('metadata/version.json', '{}')).ok);
});

test('3 乐观锁与 If-None-Match 新建语义：并发 putIndex 同名 → 后者 VERSION_CONFLICT', async () => {
  const dir = newDir();
  const cloud = createMockCloud();
  const st = newStore(cloud, dir);
  const head = await st.ensureBucket();
  assert.ok(head.ok && head.mode === 'obs');
  // —— 新建竞争：双方都持 expectedEtag=null ——
  const a = await st.putIndex('designs/index.json', [{ id: 'd1' }], { expectedEtag: null });
  assert.ok(a.ok);
  assert.ok(cloud.calls.some((c) => c.op === 'put' && c.ifNoneMatch === '*' && c.key === 'solution-workbench/designs/index.json'),
    '新建推送必须带 If-None-Match:*');
  const b = await st.putIndex('designs/index.json', [{ id: 'd2' }], { expectedEtag: null });
  assert.equal(b.ok, false);
  assert.equal(b.error.code, 'VERSION_CONFLICT');
  // OBS 与本地都保持先到者内容（未被 d2 覆盖）
  assert.equal(JSON.parse(cloud.store.get('solution-workbench/designs/index.json').body)[0].id, 'd1');
  // 已存在后再以 null 新建 → 本地守卫直接拒绝
  const b2 = await st.putIndex('designs/index.json', [{ id: 'd3' }], { expectedEtag: null });
  assert.equal(b2.error.code, 'VERSION_CONFLICT');
  // —— 两个并发写持同一真实 etag → 恰好一个成功 ——
  const g1 = await st.getIndex('designs/index.json');
  assert.ok(g1.ok && typeof g1.etag === 'string');
  const [r1, r2] = await Promise.all([
    st.putIndex('designs/index.json', [{ id: 'd1', v: 2 }], { expectedEtag: g1.etag }),
    st.putIndex('designs/index.json', [{ id: 'd1', v: 3 }], { expectedEtag: g1.etag })
  ]);
  assert.equal([r1, r2].filter((x) => x.ok).length, 1, '并发双写必须恰好一个成功');
  const loser = [r1, r2].find((x) => !x.ok);
  assert.equal(loser.error.code, 'VERSION_CONFLICT');
  const winner = [r1, r2].find((x) => x.ok);
  const expectV = winner === r1 ? 2 : 3;
  const fin = await st.getIndex('designs/index.json');
  assert.equal(fin.data[0].v, expectV, '胜者内容落地');
  assert.equal(JSON.parse(cloud.store.get('solution-workbench/designs/index.json').body)[0].v, expectV, 'OBS 与本地一致');
  // —— 跨通道：OBS 已被他人更新 → If-Match 412 → 本地回滚并如实报冲突 ——
  const g2 = await st.getIndex('designs/index.json');
  cloud.store.set('solution-workbench/designs/index.json', { body: '[{"id":"other-channel"}]', etag: 'etag-by-other', lastModified: new Date().toISOString() });
  const c = await st.putIndex('designs/index.json', [{ id: 'mine' }], { expectedEtag: g2.etag });
  assert.equal(c.ok, false);
  assert.equal(c.error.code, 'VERSION_CONFLICT');
  const after = await st.getIndex('designs/index.json');
  assert.equal(after.data.some((x) => x.id === 'mine'), false, '本地必须回滚，未被冲突方覆盖');
  assert.equal(after.etag, g2.etag, '回滚后本地 etag 不变');
  assert.equal(JSON.parse(cloud.store.get('solution-workbench/designs/index.json').body)[0].id, 'other-channel', 'OBS 未被覆盖');
  // lastError 记录了这次失败的推送
  const le = st.lastError();
  assert.ok(le.ok && le.lastError && le.lastError.op === 'obsPutObject');
});

test('4 snapshotState/recover 往返一致（本地 + OBS 双写）', async () => {
  const dir = newDir();
  const cloud = createMockCloud();
  const st = newStore(cloud, dir);
  await st.ensureBucket();
  const stateDoc = {
    conversations: [
      { id: 'sess-1', name: '演示会话', solutionId: 'sol-dsh', stage: 'plan', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z' }
    ],
    designs: [
      { id: 'des-1', name: '高可用 Web 集群', region: '华北-北京四', price: { total: '368.00' }, terraformText: 'resource "huaweicloud_compute_instance" "web" {\n  name = "web-1"\n}\n', templateHash: 'abc123', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }
    ],
    instances: [
      { id: 'ins-1', name: 'DeepSeek 实例', solutionId: 'sol-dsh', spec: '4核8GB', region: '华北-北京四', state: 'running', accessUrl: 'https://demo.example.com', resources: [{ type: 'ecs', state: '运行中' }] }
    ]
  };
  const snap = await st.snapshotState(stateDoc);
  assert.ok(snap.ok);
  assert.equal(snap.counts.sessions, 1);
  assert.equal(snap.counts.designs, 1);
  assert.equal(snap.counts.solutions, 1);
  for (const k of [
    'metadata/version.json', 'sessions/index.json', 'sessions/sess-1/session.json',
    'designs/index.json', 'designs/des-1/design.json', 'designs/des-1/terraform.tf',
    'solutions/index.json', 'solutions/ins-1/manifest.json'
  ]) {
    assert.ok(snap.keys.includes(`solution-workbench/${k}`), `快照应写入 ${k}`);
  }
  const rec = await st.recover();
  assert.ok(rec.ok);
  assert.equal(rec.sessions.length, 1);
  assert.equal(rec.sessions[0].id, 'sess-1');
  assert.equal(rec.sessions[0].name, '演示会话');
  assert.equal(rec.sessions[0].stage, 'plan');
  assert.equal(rec.designs[0].id, 'des-1');
  assert.equal(rec.designs[0].priceTotal, '368.00');
  assert.equal(rec.solutions[0].id, 'ins-1');
  assert.equal(rec.solutions[0].state, 'running');
  assert.equal(rec.solutions[0].spec, '4核8GB');
  // terraform 模板快照往返一致
  const tf = await st.loadText('designs/des-1/terraform.tf');
  assert.ok(tf.ok);
  assert.equal(tf.text, stateDoc.designs[0].terraformText);
  // OBS 侧同样落齐（双写）
  for (const k of snap.keys) assert.ok(cloud.store.has(k), `OBS 应有 ${k}`);
  // 新 store（同目录，模拟进程重启）恢复结果一致
  const st2 = newStore(createMockCloud(), dir);
  await st2.ensureBucket();
  const rec2 = await st2.recover();
  assert.deepEqual(rec2.sessions, rec.sessions);
  assert.deepEqual(rec2.designs, rec.designs);
  assert.deepEqual(rec2.solutions, rec.solutions);
});

test('5 putInstance：manifest 含企业项目/stack/资源ID，solutions/index.json 收录该实例', async () => {
  const dir = newDir();
  const cloud = createMockCloud();
  const st = newStore(cloud, dir);
  await st.ensureBucket();
  const r = await st.putInstance(
    { id: 'ins-9', name: '扩容实例', solutionId: 'sol-dsh', state: 'running', spec: '8核16GB' },
    { enterpriseProjectId: 'eps-77fb', stackId: 'stack-a1b2', resourceIds: ['ecs-111', 'eip-222'] }
  );
  assert.ok(r.ok);
  assert.ok(r.keys.includes('solution-workbench/solutions/ins-9/manifest.json'));
  assert.ok(r.keys.includes('solution-workbench/solutions/index.json'));
  const idx = await st.getIndex('solutions/index.json');
  assert.ok(idx.ok);
  const row = idx.data.find((x) => x.id === 'ins-9');
  assert.ok(row, 'solutions/index.json 必须包含该实例');
  assert.equal(row.enterpriseProjectId, 'eps-77fb');
  assert.equal(row.state, 'running');
  const man = await st.loadText('solutions/ins-9/manifest.json');
  const doc = JSON.parse(man.text);
  assert.equal(doc.enterpriseProjectId, 'eps-77fb');
  assert.equal(doc.stackId, 'stack-a1b2');
  assert.deepEqual(doc.resourceIds, ['ecs-111', 'eip-222']);
  assert.equal(doc.state, 'running');
  // OBS 侧 manifest 同样带 extra 字段
  assert.equal(JSON.parse(cloud.store.get('solution-workbench/solutions/ins-9/manifest.json').body).stackId, 'stack-a1b2');
  // upsert：再写一个 + 更新第一个 → 索引不重复
  assert.ok((await st.putInstance({ id: 'ins-10', state: 'running' }, {})).ok);
  assert.ok((await st.putInstance({ id: 'ins-9', state: 'uninstalled', spec: '8核16GB' }, { enterpriseProjectId: 'eps-77fb', stackId: 'stack-a1b2', resourceIds: [] })).ok);
  const idx2 = await st.getIndex('solutions/index.json');
  assert.equal(idx2.data.length, 2);
  assert.equal(idx2.data.find((x) => x.id === 'ins-9').state, 'uninstalled');
});

test('6 恢复回源：本地清空且 mode=obs 时按目录回源（索引缺失走 list）', async () => {
  // 场景 A：本地全清，OBS 上有索引 → 回源索引
  const dir = newDir();
  const cloud = createMockCloud();
  const st = newStore(cloud, dir);
  await st.ensureBucket();
  await st.putSession({ id: 'sess-1', name: '会话一', solutionId: 'sol-dsh', stage: 'use', updatedAt: '2026-02-01T00:00:00Z' });
  fs.rmSync(dir, { recursive: true, force: true });
  const st2 = newStore(cloud, dir);
  await st2.ensureBucket();
  let rec = await st2.recover();
  assert.ok(rec.ok);
  assert.equal(rec.sessions.length, 1);
  assert.equal(rec.sessions[0].id, 'sess-1');
  assert.equal(rec.sessions[0].name, '会话一');
  // 场景 B：索引也不存在 → 按目录 list 加载 session.json 全文
  const dir2 = newDir();
  const cloud2 = createMockCloud();
  cloud2.store.set('solution-workbench/sessions/s-77/session.json', {
    body: JSON.stringify({ id: 's-77', name: '仅目录存在' }), etag: 'e-77', lastModified: new Date().toISOString()
  });
  const st3 = newStore(cloud2, dir2);
  await st3.ensureBucket();
  rec = await st3.recover();
  assert.ok(rec.ok);
  assert.equal(rec.sessions.length, 1);
  assert.equal(rec.sessions[0].id, 's-77');
  assert.equal(rec.sessions[0].name, '仅目录存在');
  assert.deepEqual(rec.designs, []);
  assert.deepEqual(rec.solutions, []);
});

test('7 lastError：OBS 推送失败不阻断本地写入，云恢复后重新收敛', async () => {
  const dir = newDir();
  const cloud = createMockCloud();
  const st = newStore(cloud, dir);
  await st.ensureBucket();
  assert.equal(st.mode(), 'obs');
  assert.equal(st.lastError().lastError, null, '初始无错误');
  cloud.setFail('all');
  const s = await st.saveText('metadata/version.json', '{"v":1}');
  assert.ok(s.ok, '推送失败不得让 put 失败');
  assert.equal(s.pushed, false);
  const le = st.lastError();
  assert.ok(le.ok && le.lastError);
  assert.equal(le.lastError.op, 'obsPutObject');
  assert.equal(le.lastError.key, 'solution-workbench/metadata/version.json');
  assert.ok(le.lastError.message.includes('模拟'), '失败原因可读');
  const l = await st.loadText('metadata/version.json');
  assert.ok(l.ok && l.text === '{"v":1}');
  // 云恢复后：再写 → 推送成功，本地与 OBS 收敛
  cloud.setFail(null);
  const s2 = await st.saveText('metadata/version.json', '{"v":2}');
  assert.ok(s2.ok && s2.pushed === true);
  assert.equal(cloud.store.get('solution-workbench/metadata/version.json').body, '{"v":2}');
  assert.equal((await st.loadText('metadata/version.json')).etag, s2.etag);
});

test('8 安全与参数校验：非法键/缺 id 被拒，不越出本地目录', async () => {
  const dir = newDir();
  const st = newStore(createMockCloud(), dir);
  await st.ensureBucket();
  for (const bad of ['../escape', '/abs', 'a/../../b', 'a\\b', '']) {
    const r = await st.saveText(bad, 'x');
    assert.equal(r.ok, false, `键 ${JSON.stringify(bad)} 必须被拒绝`);
    assert.equal(r.error.code, 'BAD_ARG');
  }
  assert.equal((await st.putSession({ name: 'no-id' })).error.code, 'BAD_ARG');
  assert.equal((await st.putDesign({ name: 'no-id' })).error.code, 'BAD_ARG');
  assert.equal((await st.putInstance({ state: 'running' }, {})).error.code, 'BAD_ARG');
  // 未配置 localDir 的 store：写操作明确报错而不是抛异常
  const st2 = createObsStore({ cloud: createMockCloud(), bucket: BUCKET });
  assert.equal((await st2.saveText('a.json', 'x')).error.code, 'BAD_ARG');
});

test('实际 Cloud API 适配器接受 OBS 存储的对象参数并完整分页恢复', async () => {
  const calls = [];
  const prefix = 'solution-workbench/solutions/';
  const one = `${prefix}ins-1/manifest.json`;
  const two = `${prefix}ins-2/manifest.json`;
  const list = (key, truncated) => `<ListBucketResult><IsTruncated>${truncated}</IsTruncated><Contents><Key>${key}</Key><ETag>&quot;v1&quot;</ETag></Contents></ListBucketResult>`;
  const cloud = createCloudApi({ getCredentials: async () => ({ ak: 'TEST-AK', sk: 'TEST-SK' }), fetchImpl: async (url, request) => {
    const target = new URL(url);
    calls.push({ target, request });
    assert.equal(target.hostname, `${BUCKET}.obs.cn-north-4.myhuaweicloud.com`);
    if (request.method === 'HEAD') return new Response(null, { status: 200 });
    if (request.method === 'PUT') {
      assert.equal(target.pathname, '/solution-workbench/metadata/test-index.json');
      assert.equal(request.headers['if-none-match'], '*');
      assert.equal(JSON.parse(request.body).id, 'new');
      return new Response(null, { status: 200, headers: { etag: '"written"' } });
    }
    if (target.pathname.endsWith('/index.json')) return new Response(null, { status: 404 });
    if (target.pathname === `/${one}`) return new Response('{"id":"ins-1"}');
    if (target.pathname === `/${two}`) return new Response('{"id":"ins-2"}');
    if (target.searchParams.get('prefix') !== prefix) return new Response('<ListBucketResult></ListBucketResult>');
    return new Response(target.searchParams.has('marker') ? list(two, false) : list(one, true));
  } });
  const store = newStore(cloud, newDir());
  assert.equal((await store.ensureBucket()).mode, 'obs');
  const put = await store.putIndex('metadata/test-index.json', { id: 'new' }, { expectedEtag: null });
  assert.equal(put.pushed, true);
  assert.equal(put.etag, '"written"');
  const recovered = await store.recover();
  assert.equal(recovered.complete, true);
  assert.equal(recovered.sources.solutions, 'obs');
  assert.deepEqual(recovered.solutions.map(({ id }) => id), ['ins-1', 'ins-2']);
  assert.ok(calls.some(({ target }) => target.searchParams.get('marker') === one));
});

test('OBS 不可访问或分页停滞时，恢复报告范围不完整而非空账号', async () => {
  const cloud = createMockCloud();
  const store = newStore(cloud, newDir());
  await store.ensureBucket();
  cloud.setFail('all');
  assert.equal((await store.getIndex('solutions/index.json')).error.code, 'OBS_READ_FAILED');
  let recovered = await store.recover();
  assert.equal(recovered.complete, false);
  assert.equal(recovered.sources.solutions, 'local');
  assert.ok(recovered.warnings.some(({ code, collection }) => code === 'OBS_READ_FAILED' && collection === 'solutions'));

  cloud.setFail(null);
  cloud.obsListObjects = async () => ({ ok: true, objects: [], truncated: true, nextMarker: 'repeated' });
  recovered = await store.recover();
  assert.equal(recovered.complete, false);
  assert.ok(recovered.warnings.some(({ code }) => code === 'OBS_LIST_INCOMPLETE'));
});

test('不存在索引时，恢复只接受目录与对象身份相符的实例记录', async () => {
  const cloud = createMockCloud();
  const store = newStore(cloud, newDir());
  cloud.store.set('solution-workbench/solutions/wrong/manifest.json', { body: '{"id":"other-instance"}' });
  cloud.store.set('solution-workbench/solutions/valid/manifest.json', { body: '{"id":"valid"}' });
  await store.ensureBucket();
  const recovered = await store.recover();
  assert.deepEqual(recovered.solutions, [{ id: 'valid' }]);
  assert.equal(recovered.complete, false);
  assert.ok(recovered.warnings.some(({ code, collection }) => code === 'CORRUPT_DOCUMENT' && collection === 'solutions'));
});
