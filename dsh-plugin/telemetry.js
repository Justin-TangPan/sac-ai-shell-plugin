// telemetry.js — V2.6 埋点方案（DSH 插件版，2026-11-28）业务事件采集器。
// 事件字典：33 类（25 P0 + 8 P1），见 docs/V2.6_埋点方案_fulltext（analysis 目录）。
// 职责（AN-02/AN-03/AN-05）：
//   1) 信封组装：公共字段（事件标识/访问身份/方案上下文/业务关联/结果）按字典填充；
//   2) 去重：event_id 天然唯一；业务状态键（dedupe_key）实现"同一任务同一状态只计一次"；
//   3) 持久化：本地原子写 + 滚动上限（真实上报网关为外部依赖，AN-03 待对齐项②，接口预留）。
// 红线：不采集原始对话、Prompt/Skills 正文、密钥、完整 URL、应用地址、未脱敏日志（AN-05）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** 允许由前端上报的点击/展示类事件（业务结果类事件只由 Host 引擎产生）。 */
export const CLIENT_EVENTS = new Set([
  'workspace_enter', 'auth_result', 'workspace_ready', 'session_restore_result',
  'stage_view', 'deploy_confirm_view', 'deploy_authorization_result', 'quote_detail_view',
  'suggestion_click', 'chat_request', 'chat_result', 'tool_result',
  'app_open_click', 'app_link_copy', 'ticket_entry_click',
  'workspace_leave_observed', 'runtime_lifecycle'
]);

export function createTelemetry({ file = null, limit = 2000 } = {}) {
  const visitId = `VIS-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const events = [];
  const seen = new Set();
  let seq = 0;

  if (file) {
    try {
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const e of doc.events || []) { events.push(e); seen.add(e.event_id); }
      seq = doc.seq || events.length;
    } catch { /* 历史文件缺失/损坏：从零开始 */ }
  }

  function flush() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, visitId, seq, events: events.slice(-limit) }));
      fs.renameSync(tmp, file);
    } catch { /* 采集失败不阻断业务（AN-03） */ }
  }
  let scheduled = false;
  function soon() {
    if (scheduled || !file) return;
    scheduled = true;
    setTimeout(() => { scheduled = false; flush(); }, 100).unref?.();
  }

  function record({ name, extra = {} } = {}) {
    try {
      if (!name || typeof name !== 'string') return null;
      const x = { ...extra };
      const dedupeKey = x.dedupe_key || null;
      delete x.dedupe_key;
      const ev = {
        event_id: `${visitId}-${String(++seq)}`,
        event_name: name,
        schema_version: '2.6',
        producer: 'dsh-plugin',
        occurred_at: new Date().toISOString(),   // UTC 入库（V2.6 §7.4.4）
        received_at: new Date().toISOString(),
        visit_id: x.visit_id || visitId,
        runtime_route: 'A',
        ...x
      };
      const key = dedupeKey || ev.event_id;
      if (seen.has(key)) return null;
      seen.add(key);
      if (seen.size > 6000) { const keep = [...seen].slice(-3000); seen.clear(); for (const k of keep) seen.add(k); }
      events.push(ev);
      if (events.length > limit) events.splice(0, events.length - limit);
      soon();
      return ev;
    } catch { return null; }
  }

  return {
    record,
    visitId,
    list: () => events.slice(),
    export: () => ({ visit_id: visitId, count: events.length, events: events.slice() })
  };
}
