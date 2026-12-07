// test/engine.test.mjs — PRD §9.2 验收用例的引擎级自动化验证（node --test）。
// 运行：node --test test/  （在 dsh-plugin 目录下）
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createEngine, RFS_STEPS, renderHclSnapshot } from '../engine.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwb-'));
const dataFile = path.join(tmpDir, 'state.json');

function fresh(stepMs = 15) {
  return createEngine({ dataFile: path.join(tmpDir, `s-${Math.random().toString(36).slice(2)}.json`), stepMs, quoteTtlMin: 30, sessionLimit: 100 });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function untilTaskStops(engine, sessionId) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const status = engine.session({ sessionId }).payload.view.task?.status;
    if (status && status !== 'running') return;
    await sleep(15);
  }
  assert.fail(`task did not stop within 5s: ${sessionId}`);
}

test('固定资产加载与初始会话：schema 白名单、默认配置、方案信息', async () => {
  const e = fresh();
  const r = e.overview({});
  assert.ok(r.ok);
  assert.equal(r.payload.view.solution.name, 'DeepSeek Harness');
  assert.deepEqual(Object.keys(r.payload.view.config).sort(), ['band', 'billing', 'disk', 'region', 'spec', 'term']);
  assert.equal(r.payload.view.conversation.stage, 'plan');
});

test('模板外参数与架构修改被拦截，原配置不被破坏（PRD §3.1/§9.2-1）', async () => {
  const e = fresh();
  const sid = e.overview({}).payload.sessionId;
  // 白名单外的值
  let r = e.updateConfig({ sessionId: sid, key: 'spec', value: '32核64GB' });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'PARAM_OUT_OF_SCHEMA');
  // 未知参数（试图加资源/改拓扑等）
  r = e.updateConfig({ sessionId: sid, key: 'add_rds', value: 'true' });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'PARAM_OUT_OF_SCHEMA');
  // 原配置保持不变
  const v = e.session({ sessionId: sid }).payload.view;
  assert.equal(v.config.spec, '2核4GB');
  assert.deepEqual(Object.keys(v.config).length, 6);
});

test('对话⇄表单同一份配置；参数变化后原报价失效，必须重新询价（PRD §3.2/§9.2-2）', async () => {
  const e = fresh();
  const sid = e.overview({}).payload.sessionId;
  let r = await e.quote({ sessionId: sid });
  assert.ok(r.ok && r.payload.view.quote.status === 'valid');
  const oldQuoteId = r.payload.view.quote.id;
  r = e.updateConfig({ sessionId: sid, key: 'spec', value: '4核8GB', source: 'form' });
  assert.ok(r.ok);
  const v = e.session({ sessionId: sid }).payload.view;
  assert.equal(v.config.spec, '4核8GB');
  assert.equal(v.quote.status, 'stale', '参数变化后原报价必须失效');
  // 失效报价不可部署
  r = e.deploy({ sessionId: sid, confirm: true });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'QUOTE_STALE');
  void oldQuoteId;
  // 重新询价后恢复
  r = await e.quote({ sessionId: sid });
  assert.ok(r.ok && r.payload.view.quote.status === 'valid');
});

test('校验失败不能提交部署：配额不足（16核32GB）与不可售组合（新加坡+按需）', async () => {
  const e = fresh();
  const sid = e.overview({}).payload.sessionId;
  e.updateConfig({ sessionId: sid, key: 'spec', value: '16核32GB' });
  await e.quote({ sessionId: sid });
  let r = e.deploy({ sessionId: sid, confirm: true });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'VALIDATION_FAILED');

  const e2 = fresh();
  const sid2 = e2.overview({}).payload.sessionId;
  e2.updateConfig({ sessionId: sid2, key: 'region', value: '亚太-新加坡' });
  e2.updateConfig({ sessionId: sid2, key: 'billing', value: '按需计费' });
  await e2.quote({ sessionId: sid2 });
  r = e2.deploy({ sessionId: sid2, confirm: true });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'VALIDATION_FAILED');
  // 修正后可通过
  e2.updateConfig({ sessionId: sid2, key: 'billing', value: '包年包月' });
  await e2.quote({ sessionId: sid2 });
  r = e2.validate({ sessionId: sid2 });
  assert.ok(r.payload.validation.ok);
});

test('未确认不能部署；确认后任务创建成功并推进到交付（PRD §3.4）', async () => {
  const e = fresh(10);
  const sid = e.overview({}).payload.sessionId;
  await e.quote({ sessionId: sid });
  let r = e.deploy({ sessionId: sid });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'CONFIRM_REQUIRED');
  r = e.deploy({ sessionId: sid, confirm: true });
  assert.ok(r.ok);
  assert.equal(r.payload.view.task.status, 'running');
  assert.equal(r.payload.view.conversation.stage, 'deliver');
  // 重复提交被拦截（幂等）
  r = e.deploy({ sessionId: sid, confirm: true });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'DUPLICATE_TASK');
  // 等待推进完成（5 步 × 10ms + 余量）
  await untilTaskStops(e, sid);
  const v = e.session({ sessionId: sid }).payload.view;
  assert.equal(v.task.status, 'succeeded');
  assert.equal(v.task.currentStep, RFS_STEPS.length);
  assert.ok(v.instance, '成功后必须生成实例');
  assert.ok(v.instance.accessUrl.startsWith('https://'));
});

test('超时故障：自动诊断 → 授权重试成功；期间不可重复提交（PRD §6.2）', async () => {
  const e = fresh(12);
  const sid = e.overview({}).payload.sessionId;
  await e.quote({ sessionId: sid });
  e.deploy({ sessionId: sid, confirm: true });
  const arm = e.armFault({ sessionId: sid, kind: 'timeout' });
  assert.ok(arm.ok);
  await untilTaskStops(e, sid);
  let v = e.session({ sessionId: sid }).payload.view;
  assert.equal(v.task.status, 'failed');
  assert.equal(v.task.failCode, 'REQUEST_TIMEOUT');
  assert.equal(v.task.repair.state, 'pending');
  // 错误 repairKey 被拒
  let r = e.retry({ sessionId: sid, repairKey: 'r-wrong' });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'REPAIR_KEY_MISMATCH');
  // 诊断（非 pending 时重新生成；此处 pending 保持原 key）
  const d = e.diagnose({ sessionId: sid });
  assert.ok(d.ok && d.payload.diagnosis.retriable === true);
  v = e.session({ sessionId: sid }).payload.view;
  const key = v.task.repair.key;
  r = e.retry({ sessionId: sid, repairKey: key });
  assert.ok(r.ok);
  await untilTaskStops(e, sid);
  v = e.session({ sessionId: sid }).payload.view;
  assert.equal(v.task.status, 'succeeded');
});

test('VPC 冲突故障：不可自动重试，引导工单（PRD §6.2）', async () => {
  const e = fresh(12);
  const sid = e.overview({}).payload.sessionId;
  await e.quote({ sessionId: sid });
  e.deploy({ sessionId: sid, confirm: true });
  e.armFault({ sessionId: sid, kind: 'vpc' });
  await untilTaskStops(e, sid);
  const v = e.session({ sessionId: sid }).payload.view;
  assert.equal(v.task.status, 'failed');
  assert.equal(v.task.failCode, 'DEMO_VPC_CONFLICT');
  const r = e.retry({ sessionId: sid, repairKey: v.task.repair?.key || 'none' });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'NOT_RETRIABLE');
  const d = e.diagnose({ sessionId: sid });
  assert.equal(d.payload.diagnosis.retriable, false);
  assert.ok(d.payload.diagnosis.advice.includes('ticket') || d.payload.diagnosis.advice.includes('工单'));
});

test('删除会话不删除实例；实例独立查询与卸载（PRD §3.3/§7/§9.2-8）', async () => {
  const e = fresh(10);
  const sid = e.overview({}).payload.sessionId;
  e.renameSession({ sessionId: sid, name: '演示会话A' });
  await e.quote({ sessionId: sid });
  e.deploy({ sessionId: sid, confirm: true });
  await untilTaskStops(e, sid);
  const v = e.session({ sessionId: sid }).payload.view;
  const iid = v.instance.id;
  // 已部署会话须保留管理入口
  const protectedDelete = e.deleteSession({ sessionId: sid });
  assert.equal(protectedDelete.ok, false);
  assert.equal(protectedDelete.error.code, 'SESSION_PROTECTED');
  // 实例仍可查询
  const g = e.instance({ id: iid });
  assert.ok(g.ok && g.payload.instance.state === 'running');
  assert.ok(g.payload.instance.accessUrl);
  // 卸载：未确认被拒
  let r = e.uninstall({ id: iid });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'CONFIRM_REQUIRED');
  r = e.uninstall({ id: iid, agree: true });
  assert.equal(r.ok, false);
  // 双重确认后卸载成功
  r = e.uninstall({ id: iid, agree: true, confirm: true });
  assert.ok(r.ok);
  const g2 = e.instance({ id: iid });
  assert.equal(g2.payload.instance.state, 'uninstalled');
  assert.equal(g2.payload.instance.accessUrl, null, '已卸载不再提供访问地址');
  assert.equal(g2.payload.instance.resources.every((x) => x.state === '已释放'), true);
  const del = e.deleteSession({ sessionId: sid });
  assert.ok(del.ok, '已卸载后允许删除对话');
  assert.ok(del.payload.instancePreserved, '删除返回必须说明实例保留');
  assert.equal(e.instance({ id: iid }).payload.instance.state, 'uninstalled');
  // 重复卸载被拒
  r = e.uninstall({ id: iid, agree: true, confirm: true });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'ALREADY_UNINSTALLED');
});

test('V3 C-04：部署中与失败会话不可删除，未部署会话可删除', async () => {
  const e = fresh(12);
  const empty = e.overview({}).payload.sessionId;
  assert.ok(e.deleteSession({ sessionId: empty }).ok);
  const sid = e.newSession({}).payload.sessionId;
  await e.quote({ sessionId: sid });
  assert.ok(e.deploy({ sessionId: sid, confirm: true }).ok);
  assert.equal(e.deleteSession({ sessionId: sid }).error.code, 'SESSION_PROTECTED');
  assert.ok(e.armFault({ sessionId: sid, kind: 'vpc' }).ok);
  await untilTaskStops(e, sid);
  assert.equal(e.session({ sessionId: sid }).payload.view.task.status, 'failed');
  assert.equal(e.deleteSession({ sessionId: sid }).error.code, 'SESSION_PROTECTED');
  assert.ok(e.archiveSession({ sessionId: sid, archived: true }).ok);
});

test('再次部署：复用配置但报价/任务不继承（PRD §3.1）', async () => {
  const e = fresh(10);
  const sid = e.overview({}).payload.sessionId;
  e.updateConfig({ sessionId: sid, key: 'spec', value: '4核8GB' });
  await e.quote({ sessionId: sid });
  e.deploy({ sessionId: sid, confirm: true });
  await untilTaskStops(e, sid);
  const r = e.newSession({ redeployFrom: sid });
  assert.ok(r.ok);
  const v = r.payload.view;
  assert.equal(v.config.spec, '4核8GB', '配置复用');
  assert.equal(v.quote, null, '报价不继承');
  assert.equal(v.task, null, '任务不继承');
  assert.equal(v.conversation.status, '未部署');
});

test('会话切换不串数据：各会话配置独立（PRD §9.2-7）', async () => {
  const e = fresh();
  const a = e.overview({}).payload.sessionId;
  e.updateConfig({ sessionId: a, key: 'spec', value: '8核16GB' }); // 将会话 A 标记为已使用，避免 newSession 复用草稿
  const b = e.newSession({}).payload.sessionId;
  assert.notEqual(a, b);
  e.updateConfig({ sessionId: b, key: 'region', value: '华南-广州' });
  const va = e.session({ sessionId: a }).payload.view;
  const vb = e.session({ sessionId: b }).payload.view;
  assert.equal(va.config.spec, '8核16GB');
  assert.equal(va.config.region, '华北-北京四');
  assert.equal(vb.config.spec, '2核4GB');
  assert.equal(vb.config.region, '华南-广州');
});

test('状态持久化与 Host 重启恢复：running 任务续跑（PRD §3.5）', async () => {
  const file = path.join(tmpDir, 'restart.json');
  const e1 = createEngine({ dataFile: file, stepMs: 12 });
  e1.load();
  const sid = e1.overview({}).payload.sessionId;
  e1.quote({ sessionId: sid });
  e1.deploy({ sessionId: sid, confirm: true });
  e1.persist(); // 模拟进程退出（dispose 也持久化）
  // 新引擎实例 = 服务重启
  const e2 = createEngine({ dataFile: file, stepMs: 12 });
  assert.ok(e2.load());
  const n = e2.resumeRunning();
  assert.ok(n >= 1, '重启后恢复 running 任务');
  await untilTaskStops(e2, sid);
  const v = e2.session({ sessionId: sid }).payload.view;
  assert.equal(v.task.status, 'succeeded');
  assert.ok(v.instance);
});

test('报价有效期：过期后失效（PRD §3.2）', async () => {
  const e = createEngine({ dataFile: null, stepMs: 10, quoteTtlMin: -1 }); // 立即过期
  const sid = e.overview({}).payload.sessionId;
  await e.quote({ sessionId: sid });
  const r = e.deploy({ sessionId: sid, confirm: true });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'QUOTE_STALE');
});

test('会话上限与会话管理（归档/搜索/重命名）（PRD §3.1）', async () => {
  const e = createEngine({ dataFile: null, stepMs: 10, sessionLimit: 3 });
  // 三条“已使用”会话占满上限（草稿不计入上限、会被复用）
  const used = [];
  for (let i = 0; i < 3; i++) {
    const r = e.newSession({});
    assert.ok(r.ok);
    used.push(r.payload.sessionId);
    assert.ok(e.renameSession({ sessionId: r.payload.sessionId, name: `会话${i}` }).ok);
  }
  assert.equal(e.newSession({}).error.code, 'SESSION_LIMIT');
  // 归档一条后可再建；新会话是草稿、不计入上限，且可被复用
  const archived = used[0];
  assert.ok(e.archiveSession({ sessionId: archived, archived: true }).ok);
  const freshSession = e.newSession({});
  assert.ok(freshSession.ok);
  const draftId = freshSession.payload.sessionId;
  assert.equal(e.session({ sessionId: draftId }).payload.view.conversation.draft, true);
  const reused = e.newSession({});
  assert.equal(reused.payload.reused, true);
  assert.equal(reused.payload.sessionId, draftId);
  // 草稿被标记使用后再建即触发上限
  e.updateConfig({ sessionId: draftId, key: 'region', value: '华南-广州' });
  assert.equal(e.newSession({}).error.code, 'SESSION_LIMIT');
  // 归档会话的搜索与重命名
  assert.ok(e.renameSession({ sessionId: archived, name: '我的归档会话' }).ok);
  assert.equal(e.sessions({ q: '归档' }).payload.sessions.filter((s) => !s.archived).length, 0);
  assert.ok(e.sessions({ archived: true, q: '归档' }).payload.sessions.length >= 1);
  assert.ok(e.renameSession({ sessionId: archived, name: '会'.repeat(60) }).ok);
  assert.equal(e.renameSession({ sessionId: archived, name: '会'.repeat(61) }).error.code, 'NAME_TOO_LONG');
});

test('实例列表初始为空（不预置示例实例）', async () => {
  const e = fresh();
  assert.equal(e.instances({}).payload.instances.length, 0);
});

// ================= V0.2 新增：多方案 / 五阶段 / 入口 / 埋点 =================

test('多方案资产：entry 按 solutionId 初始化；非法标识拒绝（UI-02/AI-01）', async () => {
  const e = fresh();
  // 非法方案标识
  let r = e.entry({ solutionId: 'invalid-demo' });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'BAD_SOLUTION');
  // Hermes 入口
  r = e.entry({ solutionId: 'sol-hermes' });
  assert.ok(r.ok);
  assert.equal(r.payload.view.solution.name, 'Hermes Agent');
  assert.equal(r.payload.view.solution.templateId, 'rfs-hermes-single');
  // Hermes schema 生效（无 16核32GB / 新加坡）
  const schema = r.payload.view.solution;
  void schema;
  let bad = e.updateConfig({ sessionId: r.payload.sessionId, key: 'spec', value: '16核32GB' });
  assert.equal(bad.ok, false);
  bad = e.updateConfig({ sessionId: r.payload.sessionId, key: 'region', value: '亚太-新加坡' });
  assert.equal(bad.ok, false);
  // 再次 entry 同方案恢复既有会话（不新建）
  const again = e.entry({ solutionId: 'sol-hermes' });
  assert.ok(again.ok);
  assert.equal(again.payload.created, false);
  assert.equal(again.payload.sessionId, r.payload.sessionId);
});

test('五阶段：部署成功自动进入 use；ops/use 有守卫（DP-03/PRD §8.2）', async () => {
  const e = fresh(10);
  const sid = e.entry({ solutionId: 'sol-dsh' }).payload.sessionId;
  await e.quote({ sessionId: sid });
  e.deploy({ sessionId: sid, confirm: true });
  await untilTaskStops(e, sid);
  let v = e.session({ sessionId: sid }).payload.view;
  assert.equal(v.conversation.stage, 'use', '部署成功后自动进入应用使用');
  assert.equal(v.task.status, 'succeeded');
  // ops 可进入
  let r = e.setStage({ sessionId: sid, stage: 'ops' });
  assert.ok(r.ok);
  // 未部署会话进 use 被拒
  const other = e.newSession({});
  r = e.setStage({ sessionId: other.payload.sessionId, stage: 'use' });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'NOT_DEPLOYED');
  // 旧命名 manage 兼容映射为 ops
  r = e.setStage({ sessionId: sid, stage: 'manage' });
  assert.ok(r.ok);
  assert.equal(e.session({ sessionId: sid }).payload.view.conversation.stage, 'ops');
  // 运维快照（mock 指标 + 日志）
  const ops = e.ops({ sessionId: sid });
  assert.ok(ops.ok);
  assert.equal(ops.payload.metrics.mock, true);
  assert.ok(ops.payload.logs.length >= 1);
});

test('双方案会话配置互不串用（C6/SE-03）', async () => {
  const e = fresh();
  const dsh = e.entry({ solutionId: 'sol-dsh' }).payload.sessionId;
  const hermes = e.entry({ solutionId: 'sol-hermes' }).payload.sessionId;
  assert.notEqual(dsh, hermes);
  e.updateConfig({ sessionId: dsh, key: 'spec', value: '8核16GB' });
  e.updateConfig({ sessionId: hermes, key: 'band', value: '5' });
  const vd = e.session({ sessionId: dsh }).payload.view;
  const vh = e.session({ sessionId: hermes }).payload.view;
  assert.equal(vd.config.spec, '8核16GB');
  assert.equal(vd.config.band, '3');
  assert.equal(vh.config.spec, '2核4GB');
  assert.equal(vh.config.band, '5');
  assert.equal(vd.solution.name, 'DeepSeek Harness');
  assert.equal(vh.solution.name, 'Hermes Agent');
  // 会话列表带方案标识
  const rows = e.sessions({}).payload.sessions;
  assert.ok(rows.every((s) => s.solutionId && s.solutionName));
});

test('V2.6 埋点：全流程事件挂钩 + config_version + 业务状态去重（AN-02/AN-03）', async () => {
  const seen = [];
  const e = createEngine({
    dataFile: null, stepMs: 10, quoteTtlMin: 30, sessionLimit: 100,
    onEvent: ({ name, extra }) => seen.push({ name, extra })
  });
  e.load();
  const sid = e.entry({ solutionId: 'sol-dsh' }).payload.sessionId;
  e.updateConfig({ sessionId: sid, key: 'spec', value: '4核8GB' });
  await e.quote({ sessionId: sid });
  e.validate({ sessionId: sid });
  e.deploy({ sessionId: sid, confirm: true });
  await untilTaskStops(e, sid);
  const names = new Set(seen.map((x) => x.name));
  for (const expected of ['session_created', 'workspace_enter', 'session_restore_result', 'config_update_result', 'quote_result', 'quota_result', 'deploy_authorization_result', 'deploy_submit_result', 'deploy_task_status', 'delivery_ready_result']) {
    assert.ok(names.has(expected), `缺少事件 ${expected}`);
  }
  // config_version 递增透出
  const cfgEv = seen.filter((x) => x.name === 'config_update_result').pop();
  assert.equal(cfgEv.extra.result, 'success');
  assert.equal(cfgEv.extra.change_source, 'AI');
  assert.ok(cfgEv.extra.config_version >= 2);
  // 方案上下文字段
  assert.equal(cfgEv.extra.solution_id, 'sol-dsh');
  // 去重：同一任务 running 只记一次
  const running = seen.filter((x) => x.name === 'deploy_task_status' && x.extra.status === 'running');
  assert.equal(running.length, 1, '同一任务 running 状态只计一次');
  const success = seen.filter((x) => x.name === 'deploy_task_status' && x.extra.status === 'success');
  assert.equal(success.length, 1);
});

test('V0.4：动态方案 HCL 快照（R2）+ 模板哈希（TF-08）+ SP-01 字段', async () => {
  const e = fresh();
  const r = e.submitDesign({ ...DESIGN_OK, scenario: '企业知识库', value: '低成本可扩展', deliveryNotes: '浏览器访问' });
  assert.ok(r.ok);
  const d = r.payload.design;
  assert.ok(d.templateHash && d.templateHash.length === 16, '模板哈希');
  assert.equal(d.scenario, '企业知识库');
  assert.equal(d.value, '低成本可扩展');
  // HCL 内容：完整 provider/资源/输出结构（R2）
  const hcl = renderHclSnapshot({
    name: DESIGN_OK.name, region: '华北-北京四', resources: [
      { type: 'ecs', name: 'Web 节点', spec: '4核8G', count: 2 },
      { type: 'eip', name: '公网IP', spec: '5M', count: 1 }
    ]
  });
  assert.ok(hcl.includes('provider "huaweicloud"'), '含 provider 块');
  assert.ok(hcl.includes('huaweicloud_compute_instance'), 'ECS 映射真实 resource 类型');
  assert.ok(hcl.includes('count             = 2'), '数量展开');
  assert.ok(hcl.includes('bandwidth = 5'), 'EIP 带宽');
  assert.ok(hcl.includes('output "app_url"'), '输出定义');
});

test('V0.4：启停/重启（OP-05）：守卫 + 状态流转 + 恢复访问地址', async () => {
  const e = fresh(10);
  const sid = e.overview({}).payload.sessionId;
  await e.quote({ sessionId: sid });
  e.deploy({ sessionId: sid, confirm: true });
  await untilTaskStops(e, sid);
  const v = e.session({ sessionId: sid }).payload.view;
  const iid = v.instance.id;
  // 未确认被拒
  let r = e.power({ instanceId: iid, action: 'stop' });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'CONFIRM_REQUIRED');
  // 非法 action
  r = e.power({ instanceId: iid, action: 'pause', confirm: true });
  assert.equal(r.error.code, 'BAD_ACTION');
  // 停止
  r = e.power({ instanceId: iid, action: 'stop', confirm: true });
  assert.ok(r.ok);
  assert.equal(e.instance({ id: iid }).payload.instance.state, 'stopped');
  assert.equal(e.instance({ id: iid }).payload.instance.accessUrl, null, '停止后无访问地址');
  // 再次停止被拒
  r = e.power({ instanceId: iid, action: 'stop', confirm: true });
  assert.equal(r.error.code, 'NOT_RUNNING');
  // 启动恢复
  r = e.power({ instanceId: iid, action: 'start', confirm: true });
  assert.ok(r.ok);
  assert.ok(e.instance({ id: iid }).payload.instance.accessUrl, '启动后恢复访问地址');
});

test('V0.4：费用查询（OP-06）与我的解决方案筛选（IN-03）', async () => {
  const e = fresh(10);
  const sid = e.overview({}).payload.sessionId;
  await e.quote({ sessionId: sid });
  e.deploy({ sessionId: sid, confirm: true, enterpriseProjectId: 'eps-test-001' });
  await untilTaskStops(e, sid);
  const v = e.session({ sessionId: sid }).payload.view;
  const iid = v.instance.id;
  // 费用口径
  const cost = e.cost({ instanceId: iid });
  assert.ok(cost.ok);
  assert.ok(cost.payload.caliber.includes('报价'), '区分报价与账单');
  // 企业项目归属
  assert.equal(e.instance({ id: iid }).payload.instance.enterpriseProjectId, 'eps-test-001');
  // mine 筛选
  const all = e.mine({}).payload.instances;
  assert.equal(all.length, 1);
  assert.equal(all[0].enterpriseProjectId, 'eps-test-001');
  assert.equal(e.mine({ status: 'running' }).payload.instances.length, 1);
  assert.equal(e.mine({ status: 'stopped' }).payload.instances.length, 0);
  assert.equal(e.mine({ q: '不存在' }).payload.instances.length, 0);
  assert.equal(e.mine({ solutionType: 'fixed' }).payload.instances.length, 1, '未选 design 的部署归 fixed');
});

test('V0.4：真实模式守卫：询价走适配器、失败不冒充、部署等待 RFS 通道', async () => {
  // mock 适配器：返回真实形态的结果
  const e = createEngine({
    dataFile: null, mode: 'real',
    adapters: {
      bssQuote: async () => ({ ok: true, total: 99.5, currency: 'CNY', items: [{ name: 'Flexus 2核4GB', amount: 50 }] }),
      validate: (c) => ({ errors: [] })
    }
  });
  e.load();
  const sid = e.overview({}).payload.sessionId;
  const r = await e.quote({ sessionId: sid });
  assert.ok(r.ok);
  assert.ok(r.payload.view.quote.real === true, '报价标记 real');
  assert.equal(r.payload.view.quote.total, '99.5');
  // 部署守卫：真实模式引擎不做模拟部署
  const d = await e.deploy({ sessionId: sid, confirm: true });
  assert.equal(d.ok, false);
  assert.equal(d.error.code, 'REAL_DEPLOY_CHANNEL');
  assert.match(d.error.message, /Terraform/);

  // 适配器缺失 → 明确报错
  const e2 = createEngine({ dataFile: null, mode: 'real', adapters: {} });
  e2.load();
  const sid2 = e2.overview({}).payload.sessionId;
  const q2 = await e2.quote({ sessionId: sid2 });
  assert.equal(q2.ok, false);
  assert.equal(q2.error.code, 'REAL_ADAPTER_MISSING');
  const v2 = e2.validate({ sessionId: sid2 });
  assert.ok(v2.ok); // validate 同步签名 + REAL_ADAPTER_MISSING 在 errors 里
  assert.ok(v2.payload.validation.errors.some((x) => x.code === 'REAL_ADAPTER_MISSING'));

  // 适配器调用失败 → QUOTE_FAILED 不冒充
  const e3 = createEngine({
    dataFile: null, mode: 'real',
    adapters: { bssQuote: async () => ({ ok: false, error: { code: 'HTTP_403', message: 'BSS 403' } }) }
  });
  e3.load();
  const sid3 = e3.overview({}).payload.sessionId;
  const q3 = await e3.quote({ sessionId: sid3 });
  assert.equal(q3.ok, false);
  assert.equal(q3.error.code, 'QUOTE_FAILED');
  assert.ok(q3.error.message.includes('BSS 403'), '透传真实错误');
});

test('telemetry 采集器：信封字段/去重/导出（V2.6 §7.4.4）', async () => {
  const { createTelemetry } = await import('../telemetry.js');
  const t = createTelemetry({ file: null, limit: 100 });
  const a = t.record({ name: 'stage_view', extra: { stage: 'plan', dedupe_key: 'stage:plan:1' } });
  assert.ok(a.event_id && a.event_name === 'stage_view');
  assert.equal(a.schema_version, '2.6');
  assert.equal(a.producer, 'dsh-plugin');
  assert.ok(a.occurred_at.endsWith('Z'), 'UTC 入库');
  const dup = t.record({ name: 'stage_view', extra: { stage: 'plan', dedupe_key: 'stage:plan:1' } });
  assert.equal(dup, null, '业务状态键去重');
  assert.equal(t.list().length, 1);
  const doc = t.export();
  assert.equal(doc.count, 1);
  assert.ok(doc.visit_id.startsWith('VIS-'));
});

test('资源扩容：仅升配 + 双确认 + 白名单 + 实例规格更新（OP-04）', async () => {
  const e = fresh(10);
  const sid = e.overview({}).payload.sessionId;
  await e.quote({ sessionId: sid });
  e.deploy({ sessionId: sid, confirm: true });
  await untilTaskStops(e, sid);
  // 同规格/降配被拒
  let r = e.resize({ sessionId: sid, spec: '2核4GB', agree: true, confirm: true });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'DOWNGRADE_NOT_SUPPORTED');
  // 白名单外
  r = e.resize({ sessionId: sid, spec: '32核64GB', agree: true, confirm: true });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'PARAM_OUT_OF_SCHEMA');
  // 未确认被拒
  r = e.resize({ sessionId: sid, spec: '4核8GB' });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'CONFIRM_REQUIRED');
  // 授权升配成功
  r = e.resize({ sessionId: sid, spec: '4核8GB', agree: true, confirm: true });
  assert.ok(r.ok);
  assert.ok(r.payload.costNote.includes('¥'), '返回新增费用提示');
  const v = e.session({ sessionId: sid }).payload.view;
  assert.equal(v.instance.spec, '4核8GB');
  assert.ok(v.instance.resources.find((x) => x.type === 'ecs').detail === '4核8GB');
});

// ============ V0.3：AI 动态设计方案主场景 ============

const DESIGN_OK = {
  name: '高可用 Web 集群（AI 设计）',
  description: '双可用区负载均衡 + 双 ECS + 云数据库主备',
  region: '华北-北京四',
  resources: [
    { type: 'elb', name: '公网负载均衡', spec: '小型 I', count: 1 },
    { type: 'ecs', name: 'Web 节点', spec: '4核8G', count: 2 },
    { type: 'rds', name: '业务数据库', spec: '主备 4核8G', count: 1 },
    { type: 'vpc', name: '生产网络', spec: '192.168.0.0/16', count: 1 }
  ]
};

test('AI 方案提交：结构校验 + 引擎定价（AI 不得自带价格）', async () => {
  const e = fresh();
  // 资源清单为空被拒
  let r = e.submitDesign({ name: '空方案', resources: [] });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'DESIGN_RESOURCES_REQUIRED');
  // 非法产品类型被拒
  r = e.submitDesign({ name: '坏方案', resources: [{ type: 'gpu', name: 'x' }] });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'PRODUCT_NOT_ALLOWED');
  // 正常提交：价格由引擎计算
  r = e.submitDesign(DESIGN_OK);
  assert.ok(r.ok);
  const d = r.payload.design;
  assert.equal(d.price.mock, true);
  assert.ok(Number(d.price.total) > 0, '引擎必须给出总价');
  assert.equal(d.price.items.length, DESIGN_OK.resources.length);
  assert.ok(d.architecture.length >= 2, '架构分组（网络/计算/数据库）');
  // AI 带的 price 字段被忽略（即使传了也以引擎定价为准）
  const r2 = e.submitDesign({ ...DESIGN_OK, name: '带私价的方案', price: { total: '0.01' } });
  assert.ok(Number(r2.payload.design.price.total) > 0.01, 'AI 自带价格不生效');
});

test('客户选定方案 → 报价（design 指纹）→ 部署 → 实例资源映射方案清单', async () => {
  const e = fresh(10);
  const sid = e.overview({}).payload.sessionId;
  const d1 = e.submitDesign(DESIGN_OK).payload.design;
  const d2 = e.submitDesign({ ...DESIGN_OK, name: '精简版', resources: DESIGN_OK.resources.slice(0, 3) }).payload.design;
  assert.equal(e.listDesigns({}).payload.designs.length, 2, '多方案供选');
  // 未选方案直接部署：走预制模板路径不冲突
  // 选定方案二
  let r = e.selectDesign({ sessionId: sid, designId: d2.id });
  assert.ok(r.ok);
  assert.equal(r.payload.view.design.id, d2.id, '视图透出选定方案');
  // 询价：指纹=design:<id>
  r = await e.quote({ sessionId: sid });
  assert.ok(r.ok);
  assert.equal(r.payload.view.quote.total, d2.price.total, '报价=方案引擎定价');
  // 方案切换 → 旧报价失效
  e.selectDesign({ sessionId: sid, designId: d1.id });
  r = e.deploy({ sessionId: sid, confirm: true });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'QUOTE_STALE', '换方案后必须重新询价');
  // 重新询价 + 部署成功
  await e.quote({ sessionId: sid });
  r = e.deploy({ sessionId: sid, confirm: true });
  assert.ok(r.ok);
  await untilTaskStops(e, sid);
  const v = e.session({ sessionId: sid }).payload.view;
  assert.equal(v.task.status, 'succeeded');
  assert.equal(v.instance.region, DESIGN_OK.region, '实例区域=方案区域');
  const names = v.instance.resources.map((x) => x.name);
  assert.ok(names.includes('Web 节点'), '实例资源映射方案清单');
  assert.ok(v.instance.resources.every((x) => x.state === '运行中' || x.state === '已配置'));
  assert.equal(v.design.id, d1.id);
});

test('OBS 恢复：hydrateInstances 灌回索引行，本地已有时不覆盖', () => {
  const e = createEngine({ dataFile: null });
  const n = e.hydrateInstances([
    { id: 'INS-0001', name: 'Hermes · 生产', solutionId: 'sol-hermes', region: 'cn-north-4', state: 'running', stackId: 'stack-1', enterpriseProjectId: 'eps-1', accessUrl: 'https://app.example', updatedAt: '2026-12-01T00:00:00Z' },
    { id: 'INS-0002', solutionName: '仅方案名', state: 'uninstalled', updatedAt: '2026-12-01T00:00:00Z' }
  ]);
  assert.equal(n, 2);
  const inst = e.instance({ id: 'INS-0001' }).payload.instance;
  assert.equal(inst.label, 'Hermes · 生产');
  assert.equal(inst.state, 'running');
  assert.equal(inst.simulated, false, '从 OBS 恢复的记录标记为非模拟');
  assert.equal(inst.accessUrl, 'https://app.example');
  assert.equal(inst.enterpriseProjectId, 'eps-1');
  assert.equal(inst.stackId, 'stack-1');
  assert.equal(e.instance({ id: 'INS-0002' }).payload.instance.label, '仅方案名');
  // 本地已有实例：不再灌回
  assert.equal(e.hydrateInstances([{ id: 'INS-0003', name: 'x' }]), 0);
  const rows = e.mine({}).payload.instances;
  assert.equal(rows.length, 2);
  assert.equal(rows.find((x) => x.instanceId === 'INS-0001').name, 'Hermes · 生产');
  assert.equal(rows.find((x) => x.instanceId === 'INS-0002').simulated, false, '恢复实例在 mine 中为真实性质');
});

// ============ SR-13 / SR-12 / SR-15 冲刺闭环回归 ============

test('SR-13 C-02：新会话为草稿，未使用草稿被复用且不重置配置', () => {
  const e = fresh();
  const a = e.overview({}).payload.sessionId;
  const v = e.session({ sessionId: a }).payload.view;
  assert.equal(v.conversation.draft, true, '新会话默认草稿');
  const r = e.newSession({});
  assert.ok(r.ok);
  assert.equal(r.payload.reused, true, '同方案未使用草稿被复用');
  assert.equal(r.payload.sessionId, a);
  assert.equal(r.payload.view.conversation.draft, true);
  assert.deepEqual(r.payload.view.config, v.config, '复用草稿不重置配置');
  // 标记使用后不再被复用，新建一条草稿
  e.updateConfig({ sessionId: a, key: 'spec', value: '4核8GB' });
  const r2 = e.newSession({});
  assert.ok(r2.ok);
  assert.equal(r2.payload.reused, undefined);
  assert.notEqual(r2.payload.sessionId, a);
  assert.equal(e.session({ sessionId: r2.payload.sessionId }).payload.view.conversation.draft, true);
});

test('SR-13 C-05：markUsed 仅在真实变化/重命名/询价后置为非草稿', async () => {
  const e = fresh();
  const sid = e.overview({}).payload.sessionId;
  // 相同值不触发
  e.updateConfig({ sessionId: sid, key: 'spec', value: '2核4GB' });
  assert.equal(e.session({ sessionId: sid }).payload.view.conversation.draft, true, '未变化的配置不标记使用');
  // 真正变化触发
  e.updateConfig({ sessionId: sid, key: 'spec', value: '4核8GB' });
  assert.equal(e.session({ sessionId: sid }).payload.view.conversation.draft, false, '配置变化后非草稿');
  // 重命名触发
  const sid2 = e.newSession({}).payload.sessionId;
  assert.equal(e.session({ sessionId: sid2 }).payload.view.conversation.draft, true);
  assert.ok(e.renameSession({ sessionId: sid2, name: '重命名会话' }).ok);
  assert.equal(e.session({ sessionId: sid2 }).payload.view.conversation.draft, false, '重命名后非草稿');
  // 询价写入报价触发
  const sid3 = e.newSession({}).payload.sessionId;
  assert.equal(e.session({ sessionId: sid3 }).payload.view.conversation.draft, true);
  await e.quote({ sessionId: sid3 });
  assert.equal(e.session({ sessionId: sid3 }).payload.view.conversation.draft, false, '询价写入报价后非草稿');
});

test('SR-13 C-05：sessions 计数口径——active 为非草稿未归档', () => {
  const e = fresh();
  e.overview({});
  const again = e.newSession({});
  assert.equal(again.payload.reused, true);
  assert.equal(e.sessions({}).payload.counts.sessions, 1);
  assert.equal(e.sessions({}).payload.counts.active, 0, '草稿不计入 active');
  const sid = again.payload.sessionId;
  e.updateConfig({ sessionId: sid, key: 'region', value: '华南-广州' });
  assert.equal(e.sessions({}).payload.counts.active, 1);
  assert.ok(e.archiveSession({ sessionId: sid, archived: true }).ok);
  assert.equal(e.sessions({}).payload.counts.active, 0, '归档后不计入 active');
});

test('SR-13：load 回填历史会话 draft=false（历史会话视为已使用）', () => {
  const file = path.join(tmpDir, 'draft-backfill.json');
  const e1 = createEngine({ dataFile: file, stepMs: 10 });
  e1.load();
  const sid = e1.overview({}).payload.sessionId;
  assert.equal(e1.session({ sessionId: sid }).payload.view.conversation.draft, true);
  e1.persist();
  // 模拟历史版本数据：移除 draft 字段
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const c of doc.conversations) delete c.draft;
  fs.writeFileSync(file, JSON.stringify(doc));
  const e2 = createEngine({ dataFile: file, stepMs: 10 });
  assert.ok(e2.load());
  assert.equal(e2.session({ sessionId: sid }).payload.view.conversation.draft, false, '历史会话回填为非草稿');
});

test('SR-12 C-11：consent 授权绑定——失效拒部署、合法写入任务与事件', async () => {
  const file = path.join(tmpDir, 'consent.json');
  const seen = [];
  const e = createEngine({
    dataFile: file, stepMs: 12, quoteTtlMin: 30, sessionLimit: 100,
    onEvent: ({ name, extra }) => seen.push({ name, extra })
  });
  e.load();
  const ov = e.overview({});
  const sid = ov.payload.sessionId;
  const schema = ov.payload.schema;
  await e.quote({ sessionId: sid });
  const v = e.session({ sessionId: sid }).payload.view;
  const quoteId = v.quote.id;
  const version = v.conversation.configVersion;
  const paramsHash = Object.keys(schema).sort().map((k) => `${k}=${v.config[k]}`).join('|');

  // confirm 前置仍先生效
  let r = e.deploy({ sessionId: sid, confirm: false, consent: { quoteId, paramsHash, version } });
  assert.equal(r.error.code, 'CONFIRM_REQUIRED');
  // 任何一项不一致 → CONSENT_MISMATCH
  r = e.deploy({ sessionId: sid, confirm: true, consent: { quoteId: 'q-wrong', paramsHash, version } });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'CONSENT_MISMATCH');
  assert.match(r.error.message, /确认已失效/);
  r = e.deploy({ sessionId: sid, confirm: true, consent: { quoteId, paramsHash: 'bad-hash', version } });
  assert.equal(r.error.code, 'CONSENT_MISMATCH');
  r = e.deploy({ sessionId: sid, confirm: true, consent: { quoteId, paramsHash, version: version + 1 } });
  assert.equal(r.error.code, 'CONSENT_MISMATCH');

  // 合法 consent → 部署成功，事件与任务带摘要
  r = e.deploy({ sessionId: sid, confirm: true, consent: { quoteId, paramsHash, version } });
  assert.ok(r.ok);
  assert.equal(r.payload.view.task.status, 'running');
  const auth = seen.find((x) => x.name === 'deploy_authorization_result');
  assert.equal(auth.extra.consent_quote_id, quoteId);
  assert.equal(auth.extra.consent_params_hash, paramsHash);
  assert.equal(auth.extra.consent_version, version);
  e.persist();
  await untilTaskStops(e, sid);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  const task = doc.tasks.find((t) => t.conversationId === sid);
  assert.deepEqual(task.consent, { quoteId, paramsHash, version });
});

test('SR-15 C-09：迟到报价回归——询价在途改配置后报价失效', async () => {
  let releaseGate;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  const e = createEngine({
    dataFile: null, mode: 'real',
    adapters: {
      bssQuote: async () => { await gate; return { ok: true, total: 99.5, currency: 'CNY', items: [{ name: 'Flexus 2核4GB', amount: 50 }] }; },
      validate: () => ({ errors: [] })
    }
  });
  e.load();
  const sid = e.overview({}).payload.sessionId;
  const pending = e.quote({ sessionId: sid }); // 不 await：报价在途
  const up = e.updateConfig({ sessionId: sid, key: 'spec', value: '4核8GB' });
  assert.ok(up.ok);
  releaseGate();
  const r = await pending;
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'QUOTE_STALE');
  const v = e.session({ sessionId: sid }).payload.view;
  assert.equal(v.quote, null, '迟到报价不得写入为当前报价');
  assert.equal(v.config.spec, '4核8GB');
  // 配置稳定后重新询价成功
  const again = await e.quote({ sessionId: sid });
  assert.ok(again.ok);
  assert.equal(again.payload.view.quote.real, true);
  assert.equal(again.payload.view.quote.total, '99.5');
});

// ============ SR-09 / SR-10 / SR-11：配置驱动交付 ============

test('SR-09：发布方案带 delivery.nodeMapping 时，交付节点由配置驱动（stepsOf）', () => {
  const delivery = {
    nodeMapping: [
      { node: '创建VPC', resource: '网络 / 安全组' },
      { node: '创建ECS', resource: '弹性云服务器 x2' },
      { node: '配置EIP', resource: '公网访问入口' }
    ],
    healthCheck: { enabled: true, type: 'http', urlTemplate: 'https://app.example/health' },
    capability: { monitor: false, logs: true, resize: false, uninstall: true },
    stateMapping: { running: '运行中' },
    exceptionPolicy: { timeout: 'retry' },
    supportTicket: { url: 'https://example.example/ticket' }
  };
  const release = {
    id: 'sol-cfg', version: '1.0.0', name: '配置驱动方案', checksum: 'ck', previewOnly: false,
    templateId: 'tpl-cfg', templateName: '配置驱动模板', assetVersion: '1.0.0',
    plan: {}, schema: {}, defaults: {}, summary: 's', topology: 't', description: 'd', usage: 'u', presetPrompts: [],
    delivery
  };
  const file = path.join(tmpDir, `cfg-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(file, JSON.stringify({
    v: 1, mode: 'mock',
    conversations: [{
      id: 'c-cfg', name: '配置驱动方案 · 01', solutionId: 'sol-cfg',
      release, stage: 'deliver', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      archived: false, deleted: false, draft: false, redeployedFrom: null, dshSessionId: 'cfg-dsh',
      configVersion: 1, config: {}, validation: { ok: false, errors: [], checkedAt: null },
      activeQuoteId: null, activeTaskId: 't-cfg', instanceId: null, messages: [], trace: []
    }],
    quotes: [],
    tasks: [{
      id: 't-cfg', conversationId: 'c-cfg', status: 'running', currentStep: 0, events: [],
      failCode: null, failMessage: null, externalTaskId: 'mock-rfs-1', stackId: 'mock-stack-1', orderId: 'mock-order-1',
      repairKey: null, repairState: null, submittedAt: new Date().toISOString(), finishedAt: null
    }],
    instances: [], designs: [], nextInstance: 1, sessionSeq: 1
  }));
  const e = createEngine({ dataFile: file, stepMs: 3600000 });
  assert.ok(e.load());
  const v = e.session({ sessionId: 'c-cfg' }).payload.view;
  assert.deepEqual(v.task.steps.map((s) => ({ name: s.name, detail: s.detail })), delivery.nodeMapping.map((m) => ({ name: m.node, detail: m.resource || '' })));
  assert.deepEqual(v.solution.delivery, delivery, 'SR-11：发布方案 delivery 完整透出');
});

test('SR-10/11：部署成功后 mock 实例健康默认 unknown（不伪装通过），无 delivery 的内置方案透出 null', async () => {
  const e = fresh(10);
  const sid = e.overview({}).payload.sessionId;
  // 内置 mock 方案无 delivery → solution.delivery 为 null
  assert.equal(e.session({ sessionId: sid }).payload.view.solution.delivery, null);
  await e.quote({ sessionId: sid });
  assert.ok(e.deploy({ sessionId: sid, confirm: true }).ok);
  await untilTaskStops(e, sid);
  const v = e.session({ sessionId: sid }).payload.view;
  assert.equal(v.task.status, 'succeeded');
  assert.equal(v.instance.health, 'unknown', 'mock 实例健康不得伪装 pass');
  // 末步完成消息由 stepsOf 末步驱动（内置方案即 RFS_STEPS 末步），不得硬编码其它节点名
  const lastNode = v.task.steps[v.task.steps.length - 1].name;
  assert.ok(v.task.events.some((x) => x.message === `${lastNode}：完成`), '成功消息须为 stepsOf 末步：完成');
});
