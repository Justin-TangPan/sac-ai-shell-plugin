// client.js — Client 半（V0.4）：解决方案实践工作台（品牌：解决方案实践）。
// 三个挂载面（同一根组件复用）：
//   1) 右栏 Tab（ctx.sidebarRightTabs.register + sidebar.right.pane.tab 槽体）——PRD 三栏原生形态；
//   2) main 槽 key='ai-workbench' 全局面板 —— 确定可行的兜底；
//   3) sidebar.panellist 方案实例入口；交付工作台始终绑定当前对话右栏。
// 数据通道（双保险）：ctx.remote.commands.execute('/wb …') → fetch('/api/aiwb?…')。
// 与 Agent 工具共用同一 Host 引擎（单一事实源）；业务结果事件由引擎产生，前端仅上报点击/展示类。
window.__ModuleLoader__.load({
  id: '@local/ai-deploy-workbench',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // A quote can contain a monthly estimate even when the selected ECS is
// postpaid. Never turn that estimate into an hourly tariff by dividing by a
// nominal number of hours: actual usage and discounts are not linear.
const money = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
};

const priceText = (value) => {
  const number = money(value);
  if (number === null) return null;
  const digits = Math.abs(number * 100 - Math.round(number * 100)) < 1e-7 ? 2
    : Math.abs(number * 1000 - Math.round(number * 1000)) < 1e-7 ? 3 : 4;
  return `¥${number.toFixed(digits)}`;
};

function billingPeriod(mode) {
  if (['postPaid', 'ondemand', 'onDemand', '按需计费', '按需'].includes(mode)) return 'hour';
  if (['prePaid', 'monthly', '包年包月', '包月计费', '包月'].includes(mode)) return 'month';
  return null;
}

const explicitResourcePrice = (quote, period) => {
  if (!quote) return null;
  if (period === 'hour') {
    const direct = money(quote.totalHourly ?? quote.hourly);
    if (direct !== null) return direct;
    if (['hour', 'hourly', '小时'].includes(quote.period) || /(?:元\s*\/\s*小时|元\/h)/.test(quote.unit || '')) return money(quote.total);
  }
  if (period === 'month') {
    const direct = money(quote.totalMonthly ?? quote.monthly);
    if (direct !== null) return direct;
    if (['month', 'monthly', '月'].includes(quote.period) || /(?:元\s*\/\s*月|元\s*\/\s*1个月)/.test(quote.unit || '')) return money(quote.total);
  }
  return null;
};

const explicitTrafficPrice = (traffic, quote) => {
  const source = traffic || quote?.traffic;
  if (!source) return null;
  const direct = money(source.perGb ?? source.pricePerGB);
  if (direct !== null) return direct;
  if (['GB', 'gb', '元/GB', 'CNY/GB'].includes(source.unit)) return money(source.unitPrice ?? source.amount);
  return null;
};

/** Display prices only when their original billing units are known. */
function presentQuote({ billingMode, quote, traffic } = {}) {
  const period = billingPeriod(billingMode);
  const amount = explicitResourcePrice(quote, period);
  const perGb = explicitTrafficPrice(traffic, quote);
  const monthlyReference = period === 'hour' ? money(quote?.totalMonthly ?? quote?.monthly) : null;
  const resource = amount === null ? null : `${priceText(amount)} /${period === 'hour' ? '小时' : '月'}`;
  const trafficText = perGb === null ? null : `${priceText(perGb)} /GB`;
  return {
    period,
    resource,
    traffic: trafficText,
    summary: `${resource || (period === 'hour' ? '小时资源单价待查询' : '月度资源价格待查询')} + ${trafficText || '流量单价待查询'}`,
    monthlyReference: monthlyReference === null ? null : `${priceText(monthlyReference)} /月（参考估算，非小时单价）`,
    complete: !!period && amount !== null && perGb !== null,
    missing: [...(amount === null ? ['resource-unit-price'] : []), ...(perGb === null ? ['traffic-unit-price'] : [])]
  };
}

    const STAGES = [
      ['plan', '方案规划'],
      ['select', '资源选购'],
      ['deliver', '部署交付'],
      ['use', '应用使用'],
      ['ops', '运维管理']
    ];
    const { MySolutionsPanel } = (() => {
/**
 * my-solutions.js — 「我的解决方案」统管控制台（产品需求 §5 MG-01~MG-08）
 *
 * 独立可拆的纯组件库：本文件不 import React，由主 client.js 在
 * window.__ModuleLoader__.load 的 factory(require) 中取得 React / h 后注入：
 *
 *   const { MySolutionsPanel, InstanceDetail } = createMySolutionsPanel(React, h);
 *   // 列表页：h(MySolutionsPanel, { api, type })          —— MG-01 统计卡 / MG-02 搜索筛选
 *   //                                                       MG-03 实例表格 / MG-04 空状态
 *   // 详情页：h(InstanceDetail, { api, id, onBack })      —— MG-05 实例详情
 *   // 行内操作：详情 / AI 运维 / 再次部署 / 卸载          —— MG-06~08（按状态启用/禁用）
 *
 * 数据通道（api.call(action, params)，约定返回 { ok, payload } 或 { ok:false, error:{code,message} }）：
 *   mine      { q, status, type }  → { ok, payload: { instances: [...] } }   列表（q 搜名称/ID/项目）
 *   instance  { id }               → { ok, payload: <实例详情> }              详情（或由列表直接传入实例）
 *   openops   { id }               → 唤起 AI 运维                             MG-07
 *   redeploy  { id }               → 再次部署（宿主通道）                     MG-06
 *   uninstall { id }               → 卸载（对齐 index.js 既有 uninstall 路由） MG-08
 *
 * 样式：aiwb2- 前缀类（aiwb2-ms-* 命名空间，避免与主面板 .aiwb2-* 冲突）+ 内联 style；
 * 样式常量自包含，<style> 以 React 元素渲染在组件根内（卸载即随组件移除，不污染宿主 :root）。
 * 设计令牌（--red/--ink/--mut/--line/--soft/--blue/--green）挂在 .aiwb2-ms 根容器上。
 */

/* ============================== 自包含样式常量 ============================== */

const MY_CSS = `
/* 根容器：设计令牌挂载点（组件局部） */
.aiwb2-ms{--red:#c7000b;--ink:#20242c;--mut:#687381;--line:#e3e6eb;--soft:#f5f6f8;--blue:#3d63d8;--green:#16834d;
  background:var(--soft);color:var(--ink);font:14px/1.55 'Microsoft YaHei','PingFang SC',Arial,sans-serif;
  display:flex;flex-direction:column;gap:14px;padding:16px}
.aiwb2-ms *{box-sizing:border-box}

/* 标题（总数写在标题旁） */
.aiwb2-ms-title{margin:0;font-size:18px;font-weight:700;color:var(--ink);display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.aiwb2-ms-title .cnt{font-size:12px;font-weight:400;color:var(--mut)}
.aiwb2-ms-sub{margin:2px 0 0;font-size:12px;color:var(--mut)}

/* 统计卡（原型 .cards：#edf0f6 底、min-height 82px） */
.aiwb2-ms-cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.aiwb2-ms-stat{background:#edf0f6;border:1px solid #e7eaf1;border-radius:10px;padding:17px;min-height:82px;
  display:flex;flex-direction:column;justify-content:center;gap:4px}
.aiwb2-ms-stat i{font-style:normal;font-size:13px;color:var(--mut)}
.aiwb2-ms-stat b{font-size:26px;line-height:1.15;font-weight:700;font-variant-numeric:tabular-nums}

/* 搜索栏 */
.aiwb2-ms-bar{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.aiwb2-ms-input{height:34px;flex:1 1 240px;max-width:380px;padding:0 12px;border:1px solid #c9cdd5;border-radius:6px;
  background:#fff;color:var(--ink);font:inherit;font-size:13px;outline:none}
.aiwb2-ms-sel{height:34px;padding:0 10px;border:1px solid #c9cdd5;border-radius:6px;background:#fff;color:var(--ink);
  font:inherit;font-size:13px;outline:none}
.aiwb2-ms-input:focus,.aiwb2-ms-sel:focus{border-color:var(--red);box-shadow:0 0 0 2px rgba(199,0,11,.08)}

/* 按钮（主按钮：红底白字） */
.aiwb2-ms-btn{font:inherit;font-size:13px;padding:7px 16px;border-radius:6px;border:1px solid #c9cdd5;background:#fff;
  color:var(--ink);cursor:pointer;white-space:nowrap;transition:all .15s}
.aiwb2-ms-btn:hover:not(:disabled){border-color:var(--red);color:var(--red)}
.aiwb2-ms-btn.pri{background:var(--red);border-color:var(--red);color:#fff;font-weight:700}
.aiwb2-ms-btn.pri:hover:not(:disabled){background:#ad0009;color:#fff}
.aiwb2-ms-btn.danger{color:#b3412f;border-color:#eab5ad}
.aiwb2-ms-btn.danger:hover:not(:disabled){background:#b3412f;color:#fff;border-color:#b3412f}
.aiwb2-ms-btn:disabled{opacity:.4;cursor:not-allowed}
.aiwb2-ms-btn.sm{font-size:12px;padding:3px 10px;border-radius:5px}

/* 提示条 */
.aiwb2-ms-note{padding:8px 12px;border-radius:6px;font-size:12.5px}
.aiwb2-ms-note.ok{background:#e8f4ec;color:var(--green);border:1px solid #cfe6d9}
.aiwb2-ms-note.err{background:#fbebee;color:var(--red);border:1px solid #f0ccd0}

/* 表格（.tablewrap：白底圆角 9px） */
.aiwb2-ms-tablewrap{background:#fff;border:1px solid var(--line);border-radius:9px;overflow:auto}
.aiwb2-ms-table{width:100%;min-width:960px;border-collapse:collapse;font-size:13px}
.aiwb2-ms-table th{text-align:left;font-weight:600;font-size:12px;color:var(--mut);background:#f8f9fb;
  padding:10px 12px;border-bottom:1px solid var(--line);white-space:nowrap}
.aiwb2-ms-table td{padding:10px 12px;border-bottom:1px solid #eef0f4;vertical-align:middle}
.aiwb2-ms-table tbody tr:last-child td{border-bottom:none}
.aiwb2-ms-table tbody tr{cursor:pointer}
.aiwb2-ms-table tbody tr:hover{background:#f7f9fc}
.aiwb2-ms-sol b{display:block;font-weight:600;color:var(--ink)}
.aiwb2-ms-sol i{display:block;font-style:normal;font-size:12px;color:var(--mut);margin-top:1px}
.aiwb2-ms-ops{display:flex;gap:6px;flex-wrap:wrap}

/* 状态徽章（绿/橙/灰/红） */
.aiwb2-ms-badge{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;border-radius:999px;
  font-size:12px;font-weight:600;line-height:1.6;white-space:nowrap}
.aiwb2-ms-badge .dot{width:7px;height:7px;border-radius:50%;background:currentColor;flex:none}

/* 等宽字体（.mono） */
.aiwb2-ms-mono{font-family:ui-monospace,'SF Mono',Consolas,'Liberation Mono',Menlo,monospace;font-size:12px}

/* 空状态 / 加载 */
.aiwb2-ms-empty{padding:52px 20px;text-align:center;color:var(--mut)}
.aiwb2-ms-empty .t{margin-top:10px;font-size:15px;font-weight:600;color:var(--ink)}
.aiwb2-ms-empty .d{margin-top:4px;font-size:12.5px}
.aiwb2-ms-loading{padding:40px;text-align:center;color:var(--mut);font-size:13px}

/* 详情页卡片（白底 1px var(--line) 圆角 10px padding 17px） */
.aiwb2-ms-card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:17px}
.aiwb2-ms-cardh{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 12px}
.aiwb2-ms-cardh h2{margin:0;font-size:16px;font-weight:700;color:var(--ink)}
.aiwb2-ms-tag{font-size:12px;padding:2px 10px;border-radius:6px;border:1px solid var(--line);background:var(--soft);color:var(--mut)}
.aiwb2-ms-tabs{display:flex;gap:6px;border-bottom:1px solid var(--line);flex-wrap:wrap}
.aiwb2-ms-tabs button{border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;padding:9px 14px;color:var(--mut);cursor:pointer;font:inherit}
.aiwb2-ms-tabs button.on{border-bottom-color:var(--red);color:var(--red);font-weight:700}

/* KV 概览（两列网格 132px:1fr） */
.aiwb2-ms-kv{display:grid;grid-template-columns:132px 1fr;gap:8px 12px;margin:0;font-size:13px}
.aiwb2-ms-kv dt{color:var(--mut)}
.aiwb2-ms-kv dd{margin:0;color:var(--ink);word-break:break-all;min-width:0}

/* 资源标签卡 */
.aiwb2-ms-chips{display:flex;flex-wrap:wrap;gap:8px}
.aiwb2-ms-chip{display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border:1px solid var(--line);
  border-radius:6px;background:var(--soft);color:var(--ink);font-size:12px;max-width:100%;white-space:nowrap}

/* 折叠记录（details） */
.aiwb2-ms-details{background:#fff;border:1px solid var(--line);border-radius:10px;padding:0 17px}
.aiwb2-ms-details>summary{list-style:none;cursor:pointer;padding:13px 0;font-size:14px;font-weight:700;color:var(--ink);
  display:flex;align-items:center;gap:8px}
.aiwb2-ms-details>summary::-webkit-details-marker{display:none}
.aiwb2-ms-details>summary::before{content:'';width:0;height:0;border-left:5px solid var(--mut);
  border-top:4px solid transparent;border-bottom:4px solid transparent;transition:transform .15s}
.aiwb2-ms-details[open]>summary::before{transform:rotate(90deg)}
.aiwb2-ms-details[open]>summary{border-bottom:1px solid #eef0f4;margin-bottom:12px}
.aiwb2-ms-db{padding:0 0 14px;display:flex;flex-direction:column;gap:10px}
.aiwb2-ms-record{border:1px solid #eef0f4;border-radius:8px;background:#fafbfc;padding:12px 14px}
.aiwb2-ms-db .aiwb2-ms-record+.aiwb2-ms-record{margin-top:0}
.aiwb2-ms-empty-d{font-size:12.5px;color:var(--mut)}

/* 底部操作条 */
.aiwb2-ms-foot{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:2px}
.aiwb2-ms-foot .msg{font-size:12.5px;margin-right:auto}
.aiwb2-ms-foot .msg.ok{color:var(--green)}
.aiwb2-ms-foot .msg.err{color:var(--red)}

/* 响应式（窄面板单列） */
@media (max-width:640px){
  .aiwb2-ms{padding:12px;gap:10px}
  .aiwb2-ms-cards{grid-template-columns:1fr}
  .aiwb2-ms-kv{grid-template-columns:104px 1fr}
  .aiwb2-ms-table{min-width:860px}
}
`;

/* ============================== 纯工具（无 React 依赖） ============================== */

/** 实例状态元数据：徽章文案 + 状态色（绿=运行 / 橙=停止 / 红=异常 / 灰=卸载） */
const STATE_META = {
  unknown: { label: '待核验', color: '#9e5a10', bg: '#fff4e5' },
  running:     { label: '运行中',   color: '#16834d', bg: '#e8f4ec' },
  stopped:     { label: '已停止',   color: '#c96f1e', bg: '#fbf0e4' },
  failed:      { label: '部署异常', color: '#c7000b', bg: '#fbebee' },
  uninstalled: { label: '已卸载',   color: '#687381', bg: '#eef1f4' },
  deploying:   { label: '部署中',   color: '#3d63d8', bg: '#e9edfa' },
  deleting:    { label: '卸载中',   color: '#c96f1e', bg: '#fbf0e4' }
};

function stateInfo(state) {
  const s = state == null ? '' : String(state).toLowerCase();
  if (STATE_META[s]) return STATE_META[s];
  return { label: (state == null || state === '') ? '未知' : String(state), color: '#687381', bg: '#eef1f4' };
}

/** 状态下拉（MG-02）：全部/running/stopped/uninstalled/failed */
const STATUS_OPTIONS = [
  ['', '全部状态'],
  ['deploying', '部署中'],
  ['deleting', '卸载中'],
  ['running', '运行中'],
  ['stopped', '已停止'],
  ['uninstalled', '已卸载'],
  ['failed', '部署异常']
];

const TYPE_LABELS = { fixed: '固定模板', dynamic: 'AI 动态设计' };
function typeLabel(t) {
  const s = String(t == null ? '' : t).toLowerCase();
  if (TYPE_LABELS[s]) return TYPE_LABELS[s];
  return t == null || t === '' ? '—' : String(t);
}

function str(v) { return v == null ? '' : String(v).toLowerCase(); }
function asArray(v) { return Array.isArray(v) ? v : []; }

/** 取第一个非空值，否则 '—' */
function firstText() {
  for (let i = 0; i < arguments.length; i++) {
    const v = arguments[i];
    if (v != null && v !== '') return v;
  }
  return '—';
}

/** 时间：兼容 ISO 字符串 / 秒级或毫秒级数字串 */
function fmtTime(v) {
  if (v == null || v === '') return '—';
  let d = null;
  if (v instanceof Date) d = v;
  else if (typeof v === 'number') d = new Date(v < 1e12 ? v * 1000 : v);
  else if (typeof v === 'string') {
    if (/^\d{10}$/.test(v)) d = new Date(Number(v) * 1000);
    else if (/^\d{13}$/.test(v)) d = new Date(Number(v));
    else d = new Date(v);
  }
  if (!d || isNaN(d.getTime())) return String(v);
  const p = (n) => (n < 10 ? '0' + n : String(n));
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

/** 月费用：monthlyCost（CNY 数值）→ ¥1,234/月 */
function fmtCost(v) {
  const n = typeof v === 'number' ? v : Number(v);
  if (v == null || v === '' || isNaN(n)) return '—';
  const s = n % 1 === 0 ? n.toLocaleString('en-US') : n.toFixed(2);
  return '¥' + s + '/月';
}

/** 资源条目归一：{ id, type, state }（兼容 resourceId/resource_id/name、resourceType/detail 等键名） */
function normResource(r) {
  r = r || {};
  return {
    id: r.resourceId || r.resource_id || r.id || r.name || '—',
    type: r.type || r.resourceType || r.resource_type || r.detail || '—',
    state: r.state != null ? r.state : (r.status != null ? r.status : '—')
  };
}

/** 引擎错误格式 { code, message } → 可读文案 */
function errText(res, fallback) {
  const e = res && res.error;
  if (!e) return fallback;
  if (typeof e === 'string') return e;
  return e.message || e.code || fallback;
}

/** api.call 防御包装：异常与非标准返回统一成 { ok, payload|error } */
async function safeCall(api, action, params) {
  if (!api || typeof api.call !== 'function') {
    return { ok: false, error: { message: 'api.call 不可用（' + action + '）' } };
  }
  try {
    const res = await api.call(action, params || {});
    if (res && typeof res === 'object' && typeof res.ok === 'boolean') {
      return res.ok ? { ...res, payload: res.payload ?? res } : res;
    }
    return { ok: true, payload: res };
  } catch (err) {
    return { ok: false, error: { message: (err && err.message) || String(err) } };
  }
}

/* ============================== 组件工厂 ============================== */

function createMySolutionsPanel(React, h) {
  if (!React) throw new Error('createMySolutionsPanel(React, h)：缺少 React');
  const H = (typeof h === 'function' ? h : React.createElement);
  if (typeof H !== 'function') throw new Error('createMySolutionsPanel(React, h)：缺少 h / React.createElement');
  const useState = React.useState;
  const useEffect = React.useEffect;
  const useMemo = React.useMemo;
  if (typeof useState !== 'function' || typeof useEffect !== 'function' || typeof useMemo !== 'function') {
    throw new Error('createMySolutionsPanel：需要支持 hooks 的 React（≥16.8）');
  }

  /* ---- 渲染小件 ---- */

  const monoV = (v) => (v == null || v === '' ? '—' : H('span', { className: 'aiwb2-ms-mono' }, String(v)));

  const resultNode = (v) => {
    const s = str(v);
    let color = '#687381';
    if (/^(ok|true|success|succeeded|done)$/.test(s) || s.indexOf('成功') >= 0) color = '#16834d';
    else if (/^(fail|false|error|failed)$/.test(s) || s.indexOf('失败') >= 0 || s.indexOf('异常') >= 0) color = '#c7000b';
    const label = (v == null || v === '') ? '—' : (typeof v === 'boolean' ? (v ? '成功' : '失败') : String(v));
    return H('span', { style: { color: color, fontWeight: 600 } }, label);
  };

  /** 状态徽章（绿/橙/灰/红） */
  function StateBadge({ state }) {
    const m = stateInfo(state);
    return H('span', { className: 'aiwb2-ms-badge', style: { color: m.color, background: m.bg } },
      H('i', { className: 'dot' }), m.label);
  }

  /** 统计卡（原型 .cards） */
  function StatCard({ label, num, color }) {
    return H('div', { className: 'aiwb2-ms-stat' },
      H('i', null, label),
      H('b', { style: { color: color } }, String(num)));
  }

  /** KV 两列网格（132px:1fr） */
  function KVBlock({ rows }) {
    return H('dl', { className: 'aiwb2-ms-kv' },
      rows.flatMap((r) => [
        H('dt', { key: 'k:' + r[0] }, r[0]),
        H('dd', { key: 'v:' + r[0] }, r[1] == null ? '—' : r[1])
      ]));
  }

  /** 空状态（MG-04）：引导文案 + 图标 */
  function EmptyState() {
    return H('div', { className: 'aiwb2-ms-empty' },
      H('svg', { viewBox: '0 0 24 24', width: 46, height: 46, fill: 'none', stroke: '#b9c1cd',
        strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' },
        H('path', { d: 'M12 3 3 7.5 12 12l9-4.5L12 3' }),
        H('path', { d: 'M3 12l9 4.5 9-4.5' }),
        H('path', { d: 'M3 16.5 12 21l9-4.5' })),
      H('div', { className: 't' }, '还没有解决方案实例'),
      H('div', { className: 'd' }, '从「方案设计」选定方案并完成部署交付后，实例会汇总在这里，供统一查看、运维与再次部署。'));
  }

  /* ---- MySolutionsPanel：列表页（MG-01~04） ---- */

  function MySolutionsPanel({ api, type, onOpenDeliverySession }) {
    const [view, setView] = useState(null);        // null=列表；否则查看该实例详情
    const [instances, setInstances] = useState([]);
    const [loaded, setLoaded] = useState(false);
    const [loading, setLoading] = useState(true);
    const [err, setErr] = useState('');
    const [notice, setNotice] = useState(null);    // { ok, text }：行内操作反馈
    const [qInput, setQInput] = useState('');
    const [q, setQ] = useState('');
    const [status, setStatus] = useState('');
    const [tick, setTick] = useState(0);

    // 搜索输入 300ms 防抖后生效（回车立即生效）
    useEffect(() => {
      const t = setTimeout(() => setQ(qInput), 300);
      return () => clearTimeout(t);
    }, [qInput]);

    // 列表加载（MG-02 搜索/状态/类型筛选 + 刷新）
    useEffect(() => {
      let alive = true;
      setLoading(true);
      safeCall(api, 'mine', { q: q || undefined, status: status || undefined, type: type || undefined })
        .then((res) => {
          if (!alive) return;
          if (res.ok) {
            const p = (res.payload && typeof res.payload === 'object') ? res.payload : {};
            const list = Array.isArray(p.instances) ? p.instances : (Array.isArray(res.payload) ? res.payload : []);
            setInstances(list);
            setErr('');
          } else {
            setInstances([]);
            setErr(errText(res, '实例列表加载失败'));
          }
          setLoaded(true);
          setLoading(false);
        });
      return () => { alive = false; };
    }, [q, status, type, tick]);

    // 统计卡（MG-01）：运行中 / 部署异常 / 已卸载
    const stats = useMemo(() => {
      const n = (s) => instances.filter((x) => str(x.state) === s).length;
      return { total: instances.length, running: n('running'), failed: n('failed'), uninstalled: n('uninstalled') };
    }, [instances]);

    const refresh = () => { setNotice(null); setTick((t) => t + 1); };

    /* 行内操作（MG-06~08） */
    async function runOpenOps(inst) {
      const res = await safeCall(api, 'openops', { id: inst.instanceId });
      setNotice(res.ok
        ? { ok: true, text: '已为「' + (inst.name || inst.instanceId) + '」唤起 AI 运维' }
        : { ok: false, text: errText(res, 'AI 运维唤起失败') });
    }

    async function runRedeploy(inst) {
      const res = await safeCall(api, 'redeploy', { id: inst.instanceId });
      if (res.ok) {
        setNotice({ ok: true, text: '已发起再次部署：' + (inst.name || inst.instanceId) });
        setTick((t) => t + 1);
      } else {
        setNotice({ ok: false, text: errText(res, '再次部署发起失败') });
      }
    }

    function runUninstall(inst) {
      if (!inst.simulated) {
        if (inst.deliverySessionId && onOpenDeliverySession) {
          onOpenDeliverySession(inst.deliverySessionId);
          setNotice({ ok: true, text: '已打开原交付会话，请在交付面板使用 RFS 一键清理。' });
          return;
        }
        setNotice({ ok: false, text: '真实云资源卸载请通过当前交付面板 RFS 一键清理执行；没有执行任何 Terraform CLI 或后端隐式云写。' });
        return;
      }
      const msg = '该实例是本地模拟记录。确认将「' + (inst.name || inst.instanceId) + '」标记为已卸载？此操作只改本机模拟状态，不会释放华为云资源。';
      const confirm = (typeof window !== 'undefined' && typeof window.confirm === 'function') ? window.confirm : null;
      if (!confirm || !confirm(msg)) return;
      if (!confirm('二次确认：只更新本地模拟记录，不会删除真实云资源。继续吗？')) return;
      safeCall(api, 'uninstall', { id: inst.instanceId, agree: true, confirm: true }).then((res) => {
        if (res.ok) {
          setNotice({ ok: true, text: '卸载请求已提交：' + (inst.name || inst.instanceId) });
          setTick((t) => t + 1);
        } else {
          setNotice({ ok: false, text: errText(res, '卸载请求失败') });
        }
      });
    }

    async function runClearRecord(inst) {
      if (str(inst.state) !== 'uninstalled') return;
      const confirm = (typeof window !== 'undefined' && typeof window.confirm === 'function') ? window.confirm : null;
      if (!confirm || !confirm('确认从方案实例中清除「' + (inst.name || inst.instanceId) + '」的已卸载记录？此操作不会再次操作云资源；历史执行证据仍保留。')) return;
      const res = await safeCall(api, 'removeinstance', { id: inst.instanceId, confirm: true });
      if (res.ok) {
        setView(null);
        setNotice({ ok: true, text: '已清除实例记录：' + (inst.name || inst.instanceId) });
        setTick((t) => t + 1);
      } else setNotice({ ok: false, text: errText(res, '清除实例记录失败') });
    }

    const opBtn = (label, enabled, onClick, cls, title, key) =>
      H('button', {
        key: key,
        type: 'button',
        className: 'aiwb2-ms-btn sm ' + (cls || ''),
        disabled: !enabled,
        title: enabled ? null : (title || ''),
        onClick: (e) => {
          if (e && e.stopPropagation) e.stopPropagation();
          if (enabled) onClick();
        }
      }, label);

    /** 按状态启用/禁用：详情恒可用；AI运维=运行/停止；再次部署=非运行；卸载=未卸载 */
    const rowActions = (inst) => {
      const s = str(inst.state);
      return H('div', { className: 'aiwb2-ms-ops' },
        opBtn('详情', true, () => setView(inst), '', null, 'detail'),
        opBtn('AI 运维', s === 'running' || s === 'stopped', () => runOpenOps(inst), '',
          '仅运行中/已停止的实例可发起 AI 运维', 'ops'),
        opBtn('交付会话', !!inst.deliverySessionId, () => onOpenDeliverySession?.(inst.deliverySessionId), '', '原交付会话已归档或删除', 'session'),
        inst.accessUrl ? opBtn('访问应用', s === 'running', () => window.open(inst.accessUrl, '_blank', 'noreferrer'), '', null, 'access') : null,
        opBtn('再次部署', true, () => runRedeploy(inst), '', null, 'redeploy'),
        opBtn('卸载', s !== 'uninstalled', () => runUninstall(inst), 'danger',
          '实例已卸载', 'uninstall'),
        s === 'uninstalled' ? opBtn('清除记录', true, () => runClearRecord(inst), 'danger', null, 'clear') : null);
    };

    const tableRow = (inst, i) =>
      H('tr', { key: inst.instanceId || i, onClick: () => setView(inst) },
        H('td', { className: 'aiwb2-ms-sol' },
          H('b', null, inst.name || '未命名实例'),
          H('i', null, inst.solutionId || typeLabel(inst.solutionType))),
        H('td', null, monoV(inst.instanceId)),
        H('td', null, inst.solutionName || inst.solutionId || '—'),
        H('td', null, inst.solutionVersion || '—'),
        H('td', null, inst.enterpriseProjectId == null ? '—' : String(inst.enterpriseProjectId)),
        H('td', null, inst.region || '—'),
        H('td', null, H(StateBadge, { state: inst.state }), inst.cloudCheck?.status === 'stack_missing' ? H('div', { style: { marginTop: 5, maxWidth: 180, fontSize: 11, color: '#9e5a10' } }, inst.cloudCheck.reason) : null),
        H('td', null, inst.resourceCount == null ? '—' : String(inst.resourceCount)),
        H('td', null, fmtCost(inst.monthlyCost)),
        H('td', null, fmtTime(inst.createdAt)),
        H('td', null, rowActions(inst)));

    /* 详情视图（MG-05）：点行或「详情」切换 */
    if (view) {
      return H(InstanceDetail, { api: api, id: view.instanceId, instance: view, onBack: () => setView(null), onClear: () => runClearRecord(view), onOpenDeliverySession });
    }

    return H('div', { className: 'aiwb2-ms' },
      H('style', null, MY_CSS),

      // 标题（总数写在标题旁）
      H('div', null,
        H('h2', { className: 'aiwb2-ms-title' },
          '方案实例管理',
          H('span', { className: 'cnt' }, '共 ' + stats.total + ' 个实例')),
        H('p', { className: 'aiwb2-ms-sub' }, '跨对话查看已登记的方案实例并进入 AI 运维。当前实例索引保存在本机；云端资源实时对账和客户 OBS 恢复仍在接入。')),

      // 统计卡（3 张）
      H('div', { className: 'aiwb2-ms-cards' },
        H(StatCard, { label: '运行中', num: stats.running, color: '#16834d' }),
        H(StatCard, { label: '部署异常', num: stats.failed, color: '#c7000b' }),
        H(StatCard, { label: '已卸载', num: stats.uninstalled, color: '#687381' })),

      // 搜索栏：输入框（名称/ID/项目）+ 状态下拉 + 刷新
      H('div', { className: 'aiwb2-ms-bar' },
        H('input', {
          className: 'aiwb2-ms-input', type: 'text',
          placeholder: '搜索方案名称 / 实例 ID / 企业项目',
          value: qInput,
          onChange: (e) => setQInput(e.target ? e.target.value : ''),
          onKeyDown: (e) => { if (e && e.key === 'Enter') setQ(qInput); }
        }),
        H('select', {
          className: 'aiwb2-ms-sel', value: status,
          onChange: (e) => setStatus(e.target ? e.target.value : '')
        }, STATUS_OPTIONS.map((o) => H('option', { key: o[0] || 'all', value: o[0] }, o[1]))),
        H('button', { type: 'button', className: 'aiwb2-ms-btn', onClick: refresh }, '刷新')),

      // 操作反馈 / 错误
      notice ? H('div', { className: 'aiwb2-ms-note ' + (notice.ok ? 'ok' : 'err') }, notice.text) : null,
      err ? H('div', { className: 'aiwb2-ms-note err' }, err) : null,

      // 表格 / 空状态 / 加载
      loading && !loaded
        ? H('div', { className: 'aiwb2-ms-tablewrap' }, H('div', { className: 'aiwb2-ms-loading' }, '正在加载实例…'))
        : H('div', { className: 'aiwb2-ms-tablewrap' },
            instances.length === 0
              ? (err
                  ? H('div', { className: 'aiwb2-ms-empty' },
                      H('div', { className: 't' }, '实例列表加载失败'),
                      H('div', { className: 'd' }, err + '，可点击「刷新」重试。'))
                  : H(EmptyState, null))
              : H('table', { className: 'aiwb2-ms-table' },
                  H('thead', null,
                    H('tr', null, ['实例名称', '实例 ID', '方案名称', '方案版本', '企业项目', '区域', '状态', '资源数', '费用', '部署时间', '操作']
                      .map((c) => H('th', { key: c }, c)))),
                  H('tbody', null, instances.map(tableRow)))));
  }

  /* ---- InstanceDetail：实例详情页（MG-05） ---- */

  function InstanceDetail({ api, id, instance, onBack, onClear, onOpenDeliverySession }) {
    const instId = id || (instance && instance.instanceId) || '';
    const [tab, setTab] = useState('overview');
    const [data, setData] = useState(instance || null);
    const [loading, setLoading] = useState(!instance && !!instId);
    const [err, setErr] = useState('');
    const [opsBusy, setOpsBusy] = useState(false);
    const [opsMsg, setOpsMsg] = useState(null);    // { ok, text }

    // 详情加载：api.call('instance', { id })，payload.instance 或 payload 直取，与列表传入实例合并
    useEffect(() => {
      if (!instId || !api || typeof api.call !== 'function') return;
      let alive = true;
      if (!instance) setLoading(true);
      safeCall(api, 'instance', { id: instId }).then((res) => {
        if (!alive) return;
        if (res.ok) {
          const p = (res.payload && typeof res.payload === 'object')
            ? (res.payload.instance || res.payload) : {};
          setData(Object.assign({}, instance || {}, p));
          setErr('');
        } else if (!instance) {
          setErr(errText(res, '实例详情加载失败'));
        }
        setLoading(false);
      });
      return () => { alive = false; };
    }, [instId]);

    const inst = data || {};
    const design = inst.design || {};
    const accessUrl = inst.accessUrl || '';
    const resources = asArray(inst.resources).map(normResource);
    const deploys = asArray(inst.deployments || inst.deploys || inst.deployRecords);
    const ops = asArray(inst.operations || inst.opsRecords || inst.ops);
    const rc = inst.resourceCount != null ? Number(inst.resourceCount) : resources.length;

    // 交付摘要：显式字段优先，否则按资源数 + 访问入口合成
    const summaryText = firstText(inst.deliverySummary, inst.delivery_summary, inst.summary);
    const summaryNode = (summaryText !== '—' || rc > 0 || accessUrl)
      ? H('span', null,
          summaryText !== '—' ? String(summaryText) : null,
          summaryText !== '—' && (rc > 0 || accessUrl) ? '；' : null,
          rc > 0 ? '已交付 ' + rc + ' 个资源' : null,
          accessUrl ? '；访问入口 ' : null,
          accessUrl ? H('a', { href: accessUrl, target: '_blank', rel: 'noreferrer',
            style: { color: 'var(--blue)' } }, accessUrl) : null)
      : '—';

    // 概览卡 KV（MG-05 指定 8 项）
    const kvRows = [
      ['实例 ID', monoV(instId)],
      ['方案版本', firstText(inst.solutionVersion, inst.version, design.version,
        design.templateHash ? '模板 ' + String(design.templateHash).slice(0, 8) : null)],
      ['企业项目 ID', firstText(inst.enterpriseProjectId, inst.enterprise_project_id)],
      ['IAM 项目', firstText(inst.iamProjectName, inst.iamProject, inst.iamProjectId, inst.projectName)],
      ['区域', firstText(inst.region)],
      ['部署配置', inst.deployedConfig ? JSON.stringify(inst.deployedConfig) : '—'],
      ['Stack ID', monoV(firstText(inst.stackId, inst.stack_id))],
      ['交付摘要', summaryNode],
      ['状态', H(StateBadge, { state: inst.state })]
    ];

    // 部署记录条目：任务ID / 订单ID / 提交时间 / 完成时间 / 最终状态
    const deployRows = (d) => {
      d = d || {};
      return [
        ['任务 ID', monoV(d.taskId || d.task_id || d.id)],
        ['订单 ID', monoV(d.orderId || d.order_id || d.orderNo)],
        ['提交时间', fmtTime(d.submittedAt || d.submitted_at || d.createdAt || d.created_at)],
        ['完成时间', fmtTime(d.finishedAt || d.finished_at || d.updatedAt || d.updated_at)],
        ['最终状态', resultNode(d.finalState != null ? d.finalState : (d.state != null ? d.state : d.status))]
      ];
    };

    // 运维记录条目：操作类型 / 授权引用 / 时间 / 结果
    const opRows = (o) => {
      o = o || {};
      return [
        ['操作类型', firstText(o.opType, o.operationType, o.type, o.action)],
        ['授权引用', monoV(firstText(o.authRef, o.authorization, o.authRefId, o.grantId))],
        ['时间', fmtTime(o.time || o.at || o.createdAt || o.created_at)],
        ['结果', resultNode(o.result != null ? o.result : (o.status != null ? o.status : null))]
      ];
    };

    // AI 运维（主按钮）：api.call('openops', { id })
    async function openOps() {
      if (opsBusy || !['running', 'stopped'].includes(inst.state)) return;
      setOpsBusy(true);
      setOpsMsg(null);
      const res = await safeCall(api, 'openops', { id: instId });
      setOpsBusy(false);
      setOpsMsg(res.ok
        ? { ok: true, text: '已唤起 AI 运维（实例 ' + instId + '）' }
        : { ok: false, text: errText(res, 'AI 运维唤起失败') });
    }

    return H('div', { className: 'aiwb2-ms' },
      H('style', null, MY_CSS),
      H('div', { className: 'aiwb2-ms-tabs', role: 'tablist' },
        [['overview','概览'],['resources','关联云资源'],['deployments','部署记录'],['operations','运维记录']]
          .map(([key,label]) => H('button', { key, type: 'button', role: 'tab', 'aria-selected': tab === key,
            className: tab === key ? 'on' : '', onClick: () => setTab(key) }, label))),

      // 概览卡
      tab === 'overview' ? H('div', { className: 'aiwb2-ms-card' },
        H('div', { className: 'aiwb2-ms-cardh' },
          H('h2', null, inst.name || instId || '实例详情'),
          inst.solutionType ? H('span', { className: 'aiwb2-ms-tag' }, typeLabel(inst.solutionType)) : null,
          H(StateBadge, { state: inst.state })),
        loading
          ? H('div', { className: 'aiwb2-ms-loading' }, '正在加载详情…')
          : H(KVBlock, { rows: kvRows }),
        err ? H('div', { className: 'aiwb2-ms-note err', style: { marginTop: '10px' } }, err) : null) : null,

      // 资源标签卡：资源ID · 类型 · 状态（等宽）
      tab === 'resources' ? H('div', { className: 'aiwb2-ms-card' },
        H('div', { className: 'aiwb2-ms-cardh', style: { marginBottom: '10px' } },
          H('h2', { style: { fontSize: '14px' } }, '资源'),
          H('span', { className: 'aiwb2-ms-tag' }, rc + ' 个')),
        resources.length
          ? H('div', { className: 'aiwb2-ms-chips' }, resources.map((r, i) =>
              H('span', { key: r.id + '#' + i, className: 'aiwb2-ms-chip', title: String(r.id) },
                H('span', { className: 'aiwb2-ms-mono' }, String(r.id)), ' · ', String(r.type), ' · ',
                H('span', { style: { color: stateInfo(r.state).color, fontWeight: 600 } }, stateInfo(r.state).label))))
          : H('div', { className: 'aiwb2-ms-empty-d' }, '暂无资源清单')) : null,

      // 部署记录（折叠）
      tab === 'deployments' ? H('div', { className: 'aiwb2-ms-card' },
        H('h3', null, '部署记录',
          H('span', { className: 'aiwb2-ms-tag' }, String(deploys.length))),
        H('div', { className: 'aiwb2-ms-db' },
          deploys.length
            ? deploys.map((d, i) =>
                H('div', { key: (d && (d.taskId || d.task_id || d.id)) || i, className: 'aiwb2-ms-record' },
                  H(KVBlock, { rows: deployRows(d) })))
            : H('div', { className: 'aiwb2-ms-empty-d' }, '暂无部署记录'))) : null,

      // 运维记录（折叠）
      tab === 'operations' ? H('div', { className: 'aiwb2-ms-card' },
        H('h3', null, '运维记录',
          H('span', { className: 'aiwb2-ms-tag' }, String(ops.length))),
        H('div', { className: 'aiwb2-ms-db' },
          ops.length
            ? ops.map((o, i) =>
                H('div', { key: i, className: 'aiwb2-ms-record' },
                  H(KVBlock, { rows: opRows(o) })))
            : H('div', { className: 'aiwb2-ms-empty-d' }, '暂无运维记录'))) : null,

      // 底部操作条：AI 运维（主按钮）+ 返回列表
      H('div', { className: 'aiwb2-ms-foot' },
        opsMsg ? H('span', { className: 'msg ' + (opsMsg.ok ? 'ok' : 'err') }, opsMsg.text) : null,
        H('button', { type: 'button', className: 'aiwb2-ms-btn pri', disabled: opsBusy || !['running', 'stopped'].includes(inst.state), onClick: openOps },
          opsBusy ? '唤起中…' : 'AI 运维'),
        inst.state === 'uninstalled' && typeof onClear === 'function'
          ? H('button', { type: 'button', className: 'aiwb2-ms-btn danger', onClick: onClear }, '清除记录') : null,
        inst.deliverySessionId ? H('button', { type: 'button', className: 'aiwb2-ms-btn', onClick: () => onOpenDeliverySession?.(inst.deliverySessionId) }, '查看交付会话') : null,
        typeof onBack === 'function'
          ? H('button', { type: 'button', className: 'aiwb2-ms-btn', onClick: onBack }, '返回列表')
          : null));
  }

  return { MySolutionsPanel: MySolutionsPanel, InstanceDetail: InstanceDetail };
}

return createMySolutionsPanel(React, h);
})();
    const RESOURCE_META = {
  huaweicloud_vpc: { label: '虚拟私有云 VPC', purpose: '隔离本方案的云网络' },
  huaweicloud_vpc_subnet: { label: 'VPC 子网', purpose: '为云服务器提供私有网络地址' },
  huaweicloud_networking_secgroup: { label: '云服务器安全组', purpose: '控制云服务器网络访问' },
  huaweicloud_networking_secgroup_rule: { label: '安全组规则', purpose: '按固定模板设置允许的网络流量' },
  huaweicloud_vpc_eip: { label: '弹性公网 IP（EIP）', purpose: '供受控 Cloud Shell SSH 隧道连接' },
  huaweicloud_compute_instance: { label: '云服务器（Flexus X）', purpose: '运行 Hermes Agent 应用' }
};

const FIELD_META = {
  ecs_flavor: ['云服务器规格', (value) => value ? `${value}（Flexus X）` : '未设置'],
  ecs_flavor_id: ['云服务器规格', (value) => value ? `${value}（Flexus X）` : '未设置'],
  system_disk_size: ['系统盘容量', (value) => value == null || value === '' ? '未设置' : `${value} GB`],
  bandwidth_size: ['EIP 带宽上限', (value) => value == null || value === '' ? '未设置' : `${value} Mbit/s`],
  charging_mode: ['计费模式', (value) => ({ postPaid: '按需计费', prePaid: '包年包月' }[value] || String(value ?? '未设置'))],
  charging_unit: ['订购周期单位', (value) => ({ month: '月', year: '年' }[value] || String(value ?? '未设置'))],
  charging_period: ['订购周期', (value, config, defaults) => {
    if (value == null || value === '') return '未设置';
    const unit = config.charging_unit ?? defaults.charging_unit ?? 'month';
    return `${value}${unit === 'year' ? ' 年' : ' 个月'}`;
  }],
  admin_password: ['实例登录密码', (value) => value ? '已设置（敏感值不展示）' : '必填，尚未设置']
};

function formatPublishedOptionLabel(key, value, config = {}, defaults = {}) {
  const raw = String(value ?? '');
  if (key === 'charging_mode') return ({ postPaid: '按需计费', prePaid: '包年包月' }[raw] || raw);
  if (key === 'charging_unit') return ({ month: '月', year: '年' }[raw] || raw);
  if (key === 'system_disk_size') return raw ? `${raw} GB` : '未设置';
  if (key === 'bandwidth_size') return raw ? `${raw} Mbit/s` : '未设置';
  if (key === 'charging_period') {
    const unit = (key === 'charging_unit' ? raw : null) || config.charging_unit || defaults.charging_unit || 'month';
    return raw ? `${raw}${unit === 'year' ? ' 年' : ' 个月'}` : '未设置';
  }
  if (key === 'ecs_flavor' || key === 'ecs_flavor_id' || key === 'flavor_id') return raw ? `${raw}（Flexus X）` : '未设置';
  return raw;
}

function formatPublishedOptionDisplay(key, value, field = {}, config = {}, defaults = {}) {
  const label = formatPublishedOptionLabel(key, value, config, defaults);
  const isDefault = String(field.default) === String(value);
  const inactiveByBilling = key === 'charging_unit' && config.charging_mode === 'postPaid';
  if (isDefault && inactiveByBilling) return `${label}（默认，按需计费时不生效）`;
  if (isDefault) return `${label}（默认）`;
  if (inactiveByBilling) return `${label}（按需计费时不生效）`;
  return label;
}

function buildDeploymentCheckSummary({ schema = {}, config = {}, validation = null, evidence = null, epsAcknowledged = false, checking = false } = {}) {
  const missing = Object.entries(schema).filter(([key, field]) => field?.required === true
    && field?.type !== 'secret'
    && (config[key] == null || String(config[key]).trim() === '')).map(([key, field]) => field?.label || (key === 'admin_password' ? '实例登录密码' : key));
  const checks = evidence?.prechecks || null;
  const quotaOnly = checks?.scope === 'quota';
  const epsDeclaredOnly = checks?.epsDeclarationOnly === true;
  const evidenceStale = evidence?.prechecksStale === true || (evidence?.plan?.saved === true && evidence?.plan?.current !== true);
  const hasFailedChecks = !!checks?.failItems?.length;
  const failed = hasFailedChecks || (!quotaOnly && !!checks && !epsDeclaredOnly && !validation?.ok && Array.isArray(validation?.errors) && validation.errors.length > 0);
  const hasUnknownChecks = !!checks && (!checks.allKnown || !!checks.unknownItems?.length);
  let status = '未开始';
  if (checking) status = '检查中';
  else if (failed || hasFailedChecks) status = '未通过';
  else if (evidenceStale || (checks && (quotaOnly ? hasUnknownChecks : (epsDeclaredOnly || hasUnknownChecks || !epsAcknowledged || checks.epsVerified !== true)))) status = '待确认';
  else if (quotaOnly ? (checks?.allKnown === true && checks?.allPass === true && !hasUnknownChecks) : (checks?.allKnown && checks?.allPass && checks?.epsVerified === true && validation?.ok === true && !missing.length)) status = '通过';

  const requiredText = missing.length ? `待填写：${missing.join('、')}` : '必填参数已填写';
  const capacityText = evidenceStale ? '配置或证据已变化，需重新检查' : !checks ? '尚未检查配额与规格' : hasFailedChecks ? `未通过：${checks.failItems.join('、')}` : hasUnknownChecks ? `待确认：${checks.unknownItems.join('、')}` : '已完成只读检查';
  const epsText = epsDeclaredOnly ? '已选择账号默认企业项目作为交付方式；EPS 权限与资源归属尚未核验' : checks?.unknownItems?.includes('eps_scope') ? 'EPS 权限与归属待确认' : !epsAcknowledged ? '请选择交付方式：接受账号默认企业项目，或选择已有/新建项目（后者需产品裁决并接通 EPS 域级通道）' : '账号默认企业项目已确认；EPS 真实 ID、权限与归属待只读预检核验';
  const planText = evidence?.plan?.current ? '部署清单已与当前配置匹配' : '部署清单待生成或配置已变化';
  const quoteText = evidence?.quote?.complete ? '真实报价已获取' : '尚未获取真实报价';
  const canContinue = status === '通过' && validation?.ok === true && missing.length === 0 && evidence?.plan?.current === true && evidence?.quote?.complete === true
    && (quotaOnly || (checks?.epsDeclarationOnly !== true && checks?.epsVerified === true));
  const nextAction = quotaOnly && status === '通过'
    ? (missing.length ? `配额检查已通过。仍需填写：${missing.join('、')}；再生成部署清单和报价后才能部署。` : '配额检查已通过。请继续生成部署清单和报价。')
    : missing.length ? requiredText : evidenceStale ? '配置已变化，重新运行只读预检并生成当前部署清单。' : !epsAcknowledged ? '请先确认 EPS 交付方式：接受账号默认企业项目，或按产品裁决选择已有/新建项目并接通 EPS 域级通道。' : epsDeclaredOnly ? '已选择账号默认企业项目；EPS 真实 ID、权限与资源归属尚未核验，实际部署门槛待产品裁决或只读 EPS 通道接通。' : status === '通过' ? '检查已通过，可查看部署清单与费用。' : status === '未通过' ? '修正未通过项后重新运行只读预检。' : '运行只读预检；此操作不会创建云资源。';
  return { status, missing, requiredText, capacityText, epsText, planText, quoteText, nextAction, canContinue, epsAcknowledged };
}

const RESOURCE_DETAILS = {
  huaweicloud_vpc: '独立 VPC 网络',
  huaweicloud_vpc_subnet: 'VPC 内子网',
  huaweicloud_networking_secgroup: '绑定到云服务器的安全组',
  huaweicloud_networking_secgroup_rule: '固定模板中的一条安全组规则',
  huaweicloud_vpc_eip: '固定模板中的一个 EIP',
  huaweicloud_compute_instance: 'Flexus X 云服务器；系统盘按下方模板配置内嵌创建'
};

function addressLabel(resource, index) {
  const meta = RESOURCE_META[resource.type];
  if (resource.type === 'huaweicloud_networking_secgroup_rule') {
    return resource.address.endsWith('.allow_ping') ? '安全组规则：ICMP' : resource.address.endsWith('.cloud_shell') ? '安全组规则：Cloud Shell SSH' : `安全组规则 ${index + 1}`;
  }
  return meta?.label || resource.type || `模板资源 ${index + 1}`;
}

function buildPublishedPlanModel(view) {
  const solution = view?.solution || {};
  const plan = solution.plan || { resources: [], requiredVariables: [], outputs: [] };
  const resources = Array.isArray(plan.resources) ? plan.resources : [];
  const schema = view?.schema || {};
  const defaults = view?.defaults || {};
  const config = view?.config || {};
  const addressById = new Map(resources.map((resource) => [resource.address, resource]));
  const graphNodes = resources.map((resource, index) => ({
    address: resource.address,
    type: resource.type,
    label: addressLabel(resource, index),
    purpose: RESOURCE_META[resource.type]?.purpose || '固定 Terraform 模板资源',
    dependencies: Array.isArray(resource.dependsOn) ? resource.dependsOn.filter((address) => addressById.has(address)) : [],
    technicalDependencies: Array.isArray(resource.dependsOn) ? resource.dependsOn : [],
    index
  }));
  const graphEdges = graphNodes.flatMap((node) => node.dependencies.map((address) => ({ from: address, to: node.address })));

  const layers = [];
  const placed = new Set();
  let pending = [...graphNodes];
  let guard = 0;
  while (pending.length && guard++ <= graphNodes.length) {
    const eligible = pending.filter((node) => node.dependencies.every((address) => placed.has(address)));
    const layer = eligible.length ? eligible : pending;
    layers.push(layer);
    for (const node of layer) placed.add(node.address);
    pending = pending.filter((node) => !placed.has(node.address));
  }
  const positionedNodes = layers.flatMap((layer, column) => layer.map((node, row) => ({
    ...node, x: 30 + column * 250, y: 30 + row * 100
  })));

  const inventory = graphNodes.map((node) => ({
    label: node.label,
    purpose: node.purpose,
    quantity: '1 项（固定模板）',
    address: node.address,
    dependencies: node.technicalDependencies
  }));
  if (schema.system_disk_size) inventory.push({
    label: '云服务器系统盘',
    purpose: '为 ECS 提供系统存储；随云服务器创建和删除',
    quantity: 'ECS 内嵌配置，不是独立 Terraform 资源',
    address: null,
    dependencies: []
  });

  const configuration = Object.entries(schema).map(([key, field]) => {
    const [label, format] = FIELD_META[key] || [key, (value) => value == null || value === '' ? '未设置' : String(value)];
    const defaultValue = Object.hasOwn(defaults, key) ? defaults[key] : field.default;
    const currentValue = Object.hasOwn(config, key) ? config[key] : defaultValue;
    const isRequired = field.required === true;
    const isMissing = isRequired && (currentValue == null || currentValue === '');
    const currentText = isMissing ? '必填，尚未设置' : format(currentValue, config, defaults);
    const defaultText = defaultValue == null || defaultValue === ''
      ? (isRequired ? '无默认值' : '未设置')
      : format(defaultValue, defaults, defaults);
    const changed = !isMissing && currentValue !== defaultValue;
    const options = Array.isArray(field.options) ? field.options : [];
    return {
      key, label,
      value: changed ? `当前：${currentText}；模板默认：${defaultText}` : (isMissing ? currentText : `默认：${defaultText}`),
      required: isRequired,
      missing: isMissing,
      help: key === 'admin_password' ? '实例登录密码只用于创建或重置服务器密码，不回显、不记录到日志或输出。' : (field.label || ''),
      options: options.length ? options.map((option) => format(option, defaults, defaults)).join('、') : '',
      address: key === 'system_disk_size' ? 'huaweicloud_compute_instance.compute_instance' : null
    };
  });
  const enterpriseProject = plan.enterpriseProject;
  if (enterpriseProject?.declared && !Object.hasOwn(schema, enterpriseProject.variable)) {
    const defaultText = enterpriseProject.sensitive
      ? '敏感默认值不展示'
      : enterpriseProject.hasDefault
        ? (enterpriseProject.defaultValue === null ? 'null' : String(enterpriseProject.defaultValue))
        : '未设置';
    configuration.push({
      key: enterpriseProject.variable,
      label: '企业项目归属',
      value: `模板变量 ${enterpriseProject.variable} 已声明；Terraform 默认值：${defaultText}。`,
      required: false,
      missing: false,
      help: [
        '当前发布参数白名单未开放该变量，工作台暂不能选择或注入目标企业项目。',
        enterpriseProject.description || '',
        'EPS 查询不可用时，默认项目声明不代表实际 EPS ID、权限或资源归属已核验。'
      ].filter(Boolean).join(' '),
      options: '',
      address: null,
      unavailable: true
    });
  }

  const accessFlow = [
    { label: '用户 / Cloud Shell', detail: '从受控 Cloud Shell 发起 SSH 隧道', managed: false },
    { label: '弹性公网 IP（EIP）', detail: 'SSH 来源受模板安全组限制', managed: true, type: 'huaweicloud_vpc_eip' },
    { label: '云服务器（Flexus X）', detail: '模板创建的 ECS 与系统盘', managed: true, type: 'huaweicloud_compute_instance' },
    { label: 'Hermes Agent', detail: '运行在 ECS 内的应用，不是独立云资源', managed: false },
    { label: '应用侧模型服务', detail: '用户在应用内配置；Terraform 模板不创建', managed: false }
  ];

  return {
    name: solution.name || '已发布方案',
    description: solution.description || solution.summary || '',
    version: solution.assetVersion || '未知',
    previewOnly: !!solution.previewOnly,
    usage: solution.usage || '',
    resources: graphNodes,
    positionedNodes,
    graphEdges,
    inventory,
    configuration,
    accessFlow,
    outputs: Array.isArray(plan.outputs) ? plan.outputs : [],
    requiredVariables: Array.isArray(plan.requiredVariables) ? plan.requiredVariables : []
  };
}

    const PERMISSION_ROUTE = 'api/aishell/permission';

async function readPermissionMode(sessionId, fetchImpl = fetch) {
  if (!sessionId) return null;
  const response = await fetchImpl(`${PERMISSION_ROUTE}?session=${encodeURIComponent(sessionId)}`);
  if (!response.ok) return null;
  const value = await response.json();
  return value?.mode === 'read_only' || value?.mode === 'read_write' ? value.mode : null;
}

const PERMISSION_TEXT = {
  read_only: '当前会话：只读',
  read_write: '当前会话：读写'
};

function permissionText(mode) {
  return PERMISSION_TEXT[mode] || '当前会话：权限未知';
}

    // ===== 内联 design-tokens.js（ModuleLoader 不支持本地 require） =====
/**
 * design-tokens.js — AI 商用部署工作台（新原型）设计令牌 + 样式表导出
 *
 * 令牌从新原型 CSS 精确提取：
 *   red  #c7000b 主操作（华为红）    ink   #20242c 主文字
 *   mut  #687381 次文字             line  #e3e6eb 分割线/边框
 *   soft #f5f6f8 辅助背景           blue  #3d63d8 导航/链接选中
 *   green #16834d 成功状态
 * 字体：14px/1.55 'Microsoft YaHei','PingFang SC',Arial,sans-serif
 *
 * buildCSS() 返回完整样式表字符串（类名前缀 aiwb2-）。设计令牌以 CSS 自定义属性
 * 挂在 .aiwb2 根容器上，面板内全部元素——含 position:fixed 的 modal/toast——
 * 经 DOM 继承均可取到，不污染宿主页面 :root。
 */

const TOKENS = {
  red: '#c7000b',   // 主操作（华为红）
  ink: '#20242c',   // 主文字
  mut: '#687381',   // 次文字
  line: '#e3e6eb',  // 分割线/边框
  soft: '#f5f6f8',  // 辅助背景
  blue: '#3d63d8',  // 导航/链接选中
  green: '#16834d'  // 成功状态
};

const FONT = "14px/1.55 'Microsoft YaHei','PingFang SC',Arial,sans-serif";

function buildCSS() {
  return `
/* ===== 根容器（令牌挂载点） ===== */
.aiwb2{--red:${TOKENS.red};--ink:${TOKENS.ink};--mut:${TOKENS.mut};--line:${TOKENS.line};--soft:${TOKENS.soft};--blue:${TOKENS.blue};--green:${TOKENS.green};
  display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden;margin:0;
  background:#f6f7f9;color:var(--ink);font:${FONT};}
.aiwb2 *{box-sizing:border-box}
.aiwb2::before{display:none}

/* ===== L1 面板标题栏 ===== */
.aiwb2-head{padding:15px 20px;border-bottom:1px solid var(--line);display:flex;align-items:center;gap:10px;font-weight:700;font-size:15px;flex:none;background:#fff}
.aiwb2-title{font-weight:700;font-size:15px;color:var(--ink)}
.aiwb2-badge{font-size:11px;font-weight:400;padding:2px 10px;border-radius:20px;border:1px solid var(--line);color:var(--mut);background:#fff}
.aiwb2-badge.mock{border-color:#e5c07b;color:#9e7a1e;background:#fdf8ec}
.aiwb2-st{margin-left:auto;font-size:11px;font-weight:400;color:var(--mut)}

/* ===== L2 阶段导航 ===== */
.aiwb2-steps{display:flex;background:#fff;border:1px solid var(--line);border-radius:7px;margin:10px 20px;flex:none;overflow-x:auto}
.aiwb2-step{flex:1;background:none;border:0;color:#666c78;padding:14px 4px 12px;display:flex;align-items:center;justify-content:center;gap:9px;border-bottom:3px solid transparent;white-space:nowrap;font:inherit;font-size:13px;cursor:pointer;transition:color .15s,border-color .15s}
.aiwb2-step .num{border:1px solid #c9cdd5;width:23px;height:23px;display:grid;place-items:center;border-radius:50%;font:inherit;font-size:12px;font-weight:500;color:#666c78;flex:none;background:#fff;transition:all .15s}
.aiwb2-step.on{color:var(--blue);font-weight:700;border-bottom-color:var(--blue)}
.aiwb2-step.on .num{border-color:var(--blue);color:var(--blue);background:#eef2ff}
.aiwb2-step.done{color:var(--green)}
.aiwb2-step.done .num{border-color:var(--green);color:var(--green);background:#e9f7ef}
.aiwb2-step.dis{opacity:.4;cursor:not-allowed}

/* ===== L3 动态内容区 ===== */
.aiwb2-body{flex:1;overflow:auto;min-height:0;padding:19px 22px;background:var(--soft)}
.aiwb2-h1{font-size:18px;font-weight:700;color:var(--ink);margin:0 0 4px}
.aiwb2-h1sub{font-size:11px;color:var(--mut);margin:0 0 14px}

/* ===== 卡片与信息 ===== */
.aiwb2-card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:17px;margin-bottom:12px}
.aiwb2-callout{border:1px solid #e4e7ed;background:#f8f9fb;padding:13px 15px;border-radius:5px;margin-bottom:15px;font-size:13px;color:var(--ink)}
.aiwb2-kv{display:grid;grid-template-columns:132px 1fr;gap:10px 12px;font-size:13px}
.aiwb2-kv span:nth-child(odd){color:#79818c}
.aiwb2-statusline{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 12px;background:#f1f9f4;border:1px solid #d9ece0;border-radius:4px;font-size:12px;color:#227c4c;margin:8px 0}
.aiwb2-statusline.warn{background:#fff5e9;color:#9e5a10;border-color:#f4d5ae}
.aiwb2-price{font-size:21px;line-height:1.1;color:var(--red);font-weight:700}
.aiwb2-price small{font-size:12px;font-weight:400;letter-spacing:0;color:var(--mut)}

/* ===== 表单 ===== */
.aiwb2-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px 18px}
.aiwb2-field{display:flex;flex-direction:column;gap:6px;margin:0;font-size:12px;color:#4e5967}
.aiwb2-field label{font-weight:600;font-size:12px;color:#4e5967;margin:0}
.aiwb2-sel,.aiwb2 input,.aiwb2 textarea,.aiwb2 select{width:100%;font:inherit;font-size:13px;padding:9px 12px;border-radius:5px;border:1px solid #c9cdd5;background:#fff;color:var(--ink)}
.aiwb2-sel:focus,.aiwb2 input:focus,.aiwb2 textarea:focus,.aiwb2 select:focus{outline:none;border-color:var(--red);box-shadow:0 0 0 2px rgba(199,0,11,.08)}
.aiwb2-def{font-size:11px;color:var(--mut);margin-top:3px}

/* ===== 按钮 ===== */
.aiwb2-btn{font:inherit;font-size:13px;padding:8px 18px;border-radius:5px;border:1px solid #c9cdd5;background:#fff;color:var(--ink);cursor:pointer;transition:all .15s}
.aiwb2-btn:hover:not(:disabled){border-color:var(--red);color:var(--red)}
.aiwb2-btn.pri{background:var(--red);border-color:var(--red);color:#fff;font-weight:700;padding:12px 22px}
.aiwb2-btn.pri:hover:not(:disabled){background:#ad0009;border-color:#ad0009;color:#fff}
.aiwb2-btn.danger{color:#b3412f;border-color:#eab5ad}
.aiwb2-btn.danger:hover:not(:disabled){background:#b3412f;border-color:#b3412f;color:#fff}
.aiwb2-btn:disabled{opacity:.4;cursor:not-allowed}

/* ===== 表格 ===== */
.aiwb2-tablewrap{border:1px solid var(--line);border-radius:9px;overflow:auto;background:#fff}
.aiwb2-table{width:100%;border-collapse:collapse;font-size:13px;margin:10px 0}
.aiwb2-tablewrap .aiwb2-table{margin:0}
.aiwb2-table td{border-bottom:1px solid var(--soft);padding:7px 12px}
.aiwb2-table tr:last-child td{background:#fafbfc;font-weight:700}

/* ===== 弹窗 ===== */
.aiwb2-modal{position:fixed;inset:0;background:rgba(16,24,40,.4);display:grid;place-items:center;z-index:9999}
.aiwb2-mcard{background:#fff;border-radius:13px;padding:22px;max-width:min(650px,92vw);max-height:90%;overflow:auto;box-shadow:0 20px 70px rgba(0,0,0,.2)}
.aiwb2-mcard h4{margin:0 0 14px;font-size:16px;color:var(--ink)}
.aiwb2-mrow{display:flex;justify-content:space-between;gap:14px;font-size:13px;padding:6px 0;border-bottom:1px dashed #eee}

/* ===== 浮层提示 ===== */
.aiwb2-toast{position:fixed;bottom:24px;left:50%;transform:translateX(-50%);padding:10px 18px;background:#282e39;color:#fff;border-radius:8px;font-size:13px;z-index:99;box-shadow:0 8px 24px rgba(0,0,0,.18)}

/* ===== chips ===== */
.aiwb2-chips{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}
.aiwb2-chip{font:inherit;font-size:12px;padding:5px 14px;border-radius:16px;border:1px solid #c9cdd5;background:#fff;color:#47505e;cursor:pointer;transition:all .15s}
.aiwb2-chip:hover{border-color:var(--red);color:var(--red)}
.aiwb2-chip:disabled{opacity:.45;cursor:not-allowed}

/* ===== L4 底栏 ===== */
.aiwb2-foot{border-top:1px solid var(--line);padding:14px 22px;background:#fff;display:flex;align-items:center;gap:16px;flex-wrap:wrap;flex:none}
.aiwb2-foot > .aiwb2-btn{margin-left:auto;flex:none}
.aiwb2-footcost{display:flex;flex-direction:column;line-height:1.2}
.aiwb2-footcost .lbl{font-size:11px;color:var(--mut)}
.aiwb2-footcost .row{display:flex;align-items:baseline;gap:6px}

/* ===== 杂项（令牌换新） ===== */
.aiwb2-note{font-size:11px;color:var(--mut);margin-top:10px}
.aiwb2-code{font-family:ui-monospace,monospace;font-size:12px;background:var(--soft);border-radius:3px;padding:3px 8px;color:#47505e}
.aiwb2-ok{color:var(--green);font-weight:600}
.aiwb2-warn{color:#9e5a10;background:#fff5e9;border:1px solid #f4d5ae;border-radius:4px;padding:10px 12px;display:block;margin:8px 0;font-size:12px}
.aiwb2-precheck-card{padding:15px;min-width:0}
.aiwb2-check-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;min-width:0;margin-bottom:12px}
.aiwb2-check-title{font-size:14px;font-weight:700;color:var(--ink)}
.aiwb2-check-sub{font-size:11px;color:var(--mut);margin-top:3px;overflow-wrap:anywhere}
.aiwb2-check-badge{flex:none;border-radius:14px;padding:3px 10px;font-size:11px;font-weight:700;background:#f1f3f5;color:#596273}
.aiwb2-check-badge.ok{background:#e9f7ef;color:#16834d}.aiwb2-check-badge.bad{background:#fff0ed;color:#b3412f}.aiwb2-check-badge.run{background:#eef2ff;color:#3d63d8}.aiwb2-check-badge.pending{background:#fff6e8;color:#9e5a10}
.aiwb2-check-rows{display:grid;grid-template-columns:1fr 1fr;gap:1px;background:var(--line);border:1px solid var(--line);border-radius:7px;overflow:hidden}
.aiwb2-check-row{display:flex;flex-direction:column;gap:3px;min-width:0;padding:9px 10px;background:#fff;font-size:11px;color:var(--ink);overflow-wrap:anywhere}
.aiwb2-check-label{font-size:10px;color:var(--mut)}
.aiwb2-eps-block{margin-top:11px;padding:10px;border:1px solid var(--line);border-radius:7px;background:#fafbfc;min-width:0}
.aiwb2-eps-check{display:flex;align-items:center;gap:9px;min-height:28px;font-size:12px;font-weight:600;cursor:pointer;overflow-wrap:anywhere}
.aiwb2-eps-check input{width:18px;height:18px;flex:none;margin:0;accent-color:#3d63d8;cursor:pointer}
.aiwb2-eps-block p{font-size:10px;line-height:1.45;color:var(--mut);margin:4px 0 0 27px;overflow-wrap:anywhere}
.aiwb2-check-empty{margin-top:10px;padding:9px 10px;border-radius:6px;background:#f5f6f8;color:#596273;font-size:11px;overflow-wrap:anywhere}
.aiwb2-check-empty.fail{background:#fff5e9;color:#9e5a10}
.aiwb2-check-actions{display:flex;align-items:center;flex-wrap:wrap;gap:9px;margin-top:11px;min-width:0}
.aiwb2-check-hint{font-size:10px;color:#9e5a10;overflow-wrap:anywhere}
.aiwb2-check-details{margin-top:9px;font-size:10px;color:var(--mut);min-width:0;overflow-wrap:anywhere}
.aiwb2-check-details summary{cursor:pointer;padding:3px 0}
.aiwb2-check-details .aiwb2-warn{overflow-wrap:anywhere;word-break:break-word}
.aiwb2-quota-summary{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:12px;padding:10px 12px;border:1px solid #d9e2ec;border-radius:7px;background:#f8fafc;font-size:12px}
.aiwb2-quota-list{display:grid;gap:8px;margin-top:10px}
.aiwb2-quota-item{padding:10px 12px;border:1px solid var(--line);border-radius:7px;background:#fff;min-width:0}
.aiwb2-quota-item-head{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px;font-weight:700}
.aiwb2-quota-detail{margin-top:5px;color:#526072;font-size:11px;line-height:1.6;overflow-wrap:anywhere}
.aiwb2-quota-advice{margin-top:6px;padding:7px 9px;border-radius:5px;background:#fff5e9;color:#874d0a;font-size:11px;line-height:1.55}
.aiwb2-quota-status{flex:none;padding:2px 8px;border-radius:12px;font-size:10px}
.aiwb2-quota-status.pass{background:#e9f7ef;color:#16834d}
.aiwb2-quota-status.fail{background:#fff0ed;color:#b3412f}
.aiwb2-quota-status.unknown{background:#fff6e8;color:#9e5a10}
.aiwb2-err{color:#b3412f;font-weight:600}
.aiwb2-hint{display:flex;align-items:center;gap:6px;background:#eef6ff;border:1px solid #c9ddff;border-radius:4px;padding:10px 12px;font-size:12px;color:var(--blue);margin:8px 0}
.aiwb2-line{margin:8px 0;color:var(--ink);font-size:13px}
.aiwb2-line b{color:var(--ink)}
.aiwb2-datalink{font-size:11px;color:var(--blue);background:none;border:0;cursor:pointer;padding:0;text-decoration:underline}
.aiwb2-datalink:hover{color:#3251b1}
.aiwb2-bar{height:10px;border-radius:5px;background:#f0f1f4;overflow:hidden;margin:12px 0 6px}
.aiwb2-barin{height:100%;background:linear-gradient(90deg,var(--red),#e6400f);transition:width .35s}
.aiwb2-stepitem{display:flex;align-items:center;gap:10px;padding:7px 0;font-size:13px}
.aiwb2-dot{width:22px;height:22px;border-radius:50%;display:grid;place-items:center;font-size:11px;flex:none;border:1.5px solid #c9cdd5;color:#666c78;background:#fff}
.aiwb2-dot.done{background:#e9f7ef;border-color:#b5d8c5;color:var(--green)}
.aiwb2-dot.run{background:#fdf2f2;border-color:var(--red);color:var(--red);animation:aiwb2pulse 1.2s ease-in-out infinite}
.aiwb2-dot.err{background:#fff0e5;border-color:#f0c9a0;color:#b55c12}
@keyframes aiwb2pulse{0%,100%{box-shadow:0 0 0 0 rgba(199,0,11,.3)}50%{box-shadow:0 0 0 6px rgba(199,0,11,0)}}

/* ===== 会话条（结构沿用，令牌换新） ===== */
.aiwb2-sbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:4px 0 12px;margin-bottom:10px;position:relative;flex:none}
.aiwb2-sbarname{font-size:12px;color:var(--mut)}
.aiwb2-slist{position:absolute;top:100%;left:0;z-index:60;background:#fff;border:1px solid var(--line);border-radius:10px;box-shadow:0 8px 32px rgba(16,24,40,.14);min-width:300px;max-height:280px;overflow:auto;padding:4px}
.aiwb2-sitem{display:flex;justify-content:space-between;gap:12px;width:100%;text-align:left;font:inherit;font-size:13px;padding:9px 14px;border:0;background:none;border-radius:6px;cursor:pointer;color:inherit;transition:background .12s}
.aiwb2-sitem:hover{background:var(--soft)}
.aiwb2-sitem.on{background:#fdf2f2;font-weight:600}
.aiwb2-sname{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.aiwb2-smeta{flex:none;color:var(--mut);font-size:11px}

/* ===== 架构图容器 ===== */
.aiwb2-arch{background:linear-gradient(180deg,#f8f9fb,#fff 70%);border:1px solid #e4e7ed;border-radius:5px;padding:12px;margin:0 0 15px}
.aiwb2-arch svg text{font-size:12px;fill:#47505e}

/* 原生 AI Shell 对话输入框上方的当前方案快捷问题 */
.aiwb2-composer-prompts{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:5px 12px 8px;margin:0 auto;max-width:980px;color:#47505e}
.aiwb2-composer-title{font-size:12px;white-space:nowrap;color:#687381}
.aiwb2-composer-chips{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.aiwb2-composer-chip{font:inherit;font-size:12px;line-height:1.35;padding:6px 11px;border-radius:16px;border:1px solid #d3d9e3;background:#fff;color:#344054;cursor:pointer;max-width:100%;white-space:normal;text-align:left}
.aiwb2-composer-chip:hover{border-color:#c7000b;color:#c7000b;background:#fffafa}
.aiwb2-composer-chip:disabled{opacity:.5;cursor:wait}
@media(max-width:600px){.aiwb2-composer-prompts{padding:4px 8px 7px;gap:6px}.aiwb2-composer-chips{gap:5px}.aiwb2-composer-chip{font-size:11px;padding:5px 9px}}

/* 已发布固定模板的可读架构与配置 */
.aiwb2-pub-flow{display:flex;align-items:stretch;gap:8px;overflow-x:auto;padding:8px 2px 12px}
.aiwb2-pub-flow-node{display:flex;flex-direction:column;justify-content:center;gap:5px;min-width:140px;max-width:190px;padding:11px 12px;border:1px solid #cbd7ea;border-radius:10px;background:#f4f8ff;flex:1}
.aiwb2-pub-flow-node.contextual{border-style:dashed;background:#fbfcfe}
.aiwb2-pub-flow-node b{font-size:12px;color:#20242c}
.aiwb2-pub-flow-node span{font-size:11px;line-height:1.45;color:#687381}
.aiwb2-pub-flow-arrow{align-self:center;color:#687381;font-size:20px;flex:none}
.aiwb2-pub-graph-scroll{overflow:auto;border:1px solid #e3e6eb;border-radius:10px;background:#f8fafc;padding:8px;margin:8px 0}
.aiwb2-pub-graph{display:block;width:100%;min-width:700px;height:auto}
.aiwb2-pub-edge{fill:none;stroke:#8190a5;stroke-width:2}
.aiwb2-pub-node{fill:#fff;stroke:#b9c7da;stroke-width:1.5}
.aiwb2-pub-node-title{font-size:13px;font-weight:700;fill:#20242c}
.aiwb2-pub-node-sub{font-size:10px;fill:#687381}
.aiwb2-pub-details{margin:8px 0;color:#47505e;font-size:12px;overflow-wrap:anywhere}
.aiwb2-pub-details summary{cursor:pointer;color:#3d63d8}
.aiwb2-pub-details code{font-size:11px;overflow-wrap:anywhere}
.aiwb2-pub-required{display:inline-block;margin-left:6px;padding:1px 5px;border-radius:9px;background:#fff0ed;color:#b42318;font-size:10px;white-space:nowrap}
.aiwb2-pub-missing{font-weight:700;color:#b42318}
.aiwb2-pub-next{margin-top:12px;padding:11px 13px;border:1px solid #bdd5fa;border-radius:8px;background:#f2f7ff;color:#344054;font-size:12px;line-height:1.55}
.aiwb2-pub-config td:first-child{width:32%;min-width:120px}
@media(max-width:600px){.aiwb2-pub-flow-node{min-width:130px}.aiwb2-pub-config td:first-child{width:38%;min-width:105px}}

/* ===== 运维指标卡 ===== */
.aiwb2-ops{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:10px 0}
.aiwb2-opscard{border:1px solid var(--line);border-radius:8px;padding:12px;text-align:center;background:#fff}
.aiwb2-opscard b{display:block;font-size:22px;color:var(--ink);font-variant-numeric:tabular-nums}
.aiwb2-opscard i{font-style:normal;font-size:11px;color:var(--mut)}

/* ===== 响应式（<600px 单列） ===== */
@media (max-width:600px){
  .aiwb2-head{padding:10px 12px;font-size:13px}
  .aiwb2-steps{margin:8px 12px}
  .aiwb2-step{padding:10px 2px 8px;font-size:11px;gap:5px}
  .aiwb2-step .num{width:19px;height:19px;font-size:10px}
  .aiwb2-body{padding:12px 13px}
  .aiwb2-grid{grid-template-columns:1fr;gap:8px 0}
  .aiwb2-price{font-size:23px}
  .aiwb2-foot{padding:10px 12px}
  .aiwb2-foot > .aiwb2-btn{margin-left:0;width:100%}
  .aiwb2-btn{padding:7px 14px;font-size:12px}
  .aiwb2-btn.pri{padding:9px 16px}
  .aiwb2-check-rows{grid-template-columns:1fr}
  .aiwb2-check-head{gap:6px}
  .aiwb2-check-actions>.aiwb2-btn{width:100%}
}
@media (max-width:360px){.aiwb2-check-head{flex-direction:column}.aiwb2-check-badge{align-self:flex-start}}
`;
}

    const css = buildCSS();

    // ============ 通用小组件 ============
    const StepDot = (status, i) => {
      const cls = status === 'done' ? 'done' : status === 'run' ? 'run' : status === 'err' ? 'err' : '';
      const glyph = status === 'done' ? '✓' : status === 'err' ? '!' : String(i + 1);
      return h('span', { className: `aiwb2-dot ${cls}` }, glyph);
    };

    function Modal({ title, onClose, children, actions }) {
      return h('div', { className: 'aiwb2-modal', onClick: onClose },
        h('div', { className: 'aiwb2-mcard', onClick: (e) => e.stopPropagation() },
          h('h4', null, title), children,
          h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14 } }, actions)));
    }

    // ============ SR-10 / SR-11 渲染助手：应用健康三态 + 运维能力开关 ============
    const HEALTH_TEXT = { pass: '健康检查通过', fail: '应用异常', unknown: '应用健康待核验' };
    const HEALTH_COLOR = { pass: 'var(--green)', fail: '#b3412f', unknown: '#9e5a10' };
    const healthText = (health) => HEALTH_TEXT[health] || HEALTH_TEXT.unknown;
    const healthColor = (health) => HEALTH_COLOR[health] || HEALTH_COLOR.unknown;
    const healthState = (v) => {
      const h = v?.instance?.health;
      return h === 'pass' || h === 'fail' ? h : 'unknown';
    };
    function HealthBadge({ health, act, viewFaultStage = 'ops' }) {
      return h('span', { style: { marginLeft: 'auto', fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
        h('span', { style: { color: healthColor(health), fontWeight: 600 } }, `${health === 'unknown' ? '○' : '●'} ${healthText(health)}`),
        health === 'unknown' ? h('span', { style: { color: '#9e5a10', fontWeight: 400 } }, '仅资源创建成功，不代表应用已就绪。') : null,
        health === 'fail' && act ? h('button', { className: 'aiwb2-btn', style: { fontSize: 11, padding: '2px 8px' }, onClick: () => act('stage', { stage: viewFaultStage }) }, '查看故障') : null);
    }
    function opCapabilities(v) {
      if (v?.solution?.published !== true) return null;
      const cap = v?.solution?.delivery?.capability;
      const on = (key) => !!(cap && typeof cap === 'object' && cap[key] === true);
      const inst = v?.instance;
      const hasEcs = (inst?.resources || []).some((resource) => resource.type === 'huaweicloud_compute_instance');
      return {
        monitor: on('monitor') || !!(hasEcs && inst?.accessUrl),
        logs: on('logs') || !!inst?.stackName,
        resize: on('resize'),
        uninstall: on('uninstall')
      };
    }
    function capabilityNotes(cap) {
      if (!cap) return null;
      const notes = [];
      if (!cap.monitor) notes.push('该方案未接入监控');
      if (!cap.logs) notes.push('未接入日志');
      if (!cap.resize) notes.push('未接入升配');
      if (!cap.uninstall) notes.push('未接入卸载');
      return notes.join(' · ');
    }

    // ============ API 通道（fetch /api/aiwb；Host 侧 connection.fetch 注册路由） ============
    function makeApi() {
      let mutationToken = null;
      const readActions = new Set(['get', 'credstatus', 'instance', 'dshsessions', 'mine', 'designs', 'events', 'cost', 'ops', 'sessions', 'resolveentry', 'catalog', 'experience', 'flavors', 'tariffs']);
      const asQuery = (action, args) => {
        const params = new URLSearchParams();
        params.set('action', String(action));
        for (const [k, v] of Object.entries(args || {})) {
          if (v !== undefined && v !== null && typeof v !== 'object') params.set(k, String(v));
        }
        return params;
      };
      const call = async (action, args = {}) => {
        try {
          if (readActions.has(action)) {
            const res = await fetch(`/api/aiwb?${asQuery(action, args).toString()}`);
            if (!res.ok) return { ok: false, error: { code: `HTTP_${res.status}`, message: `面板通道 ${res.status}` } };
            const result = await res.json();
            mutationToken = result.panelToken || mutationToken;
            return result;
          }
          if (!mutationToken) {
            const scope = action === 'entry' ? { dsh: args.dsh } : {};
            const tokenRes = await fetch(`/api/aiwb?${asQuery('get', scope)}`);
            if (!tokenRes.ok) return { ok: false, error: { code: `HTTP_${tokenRes.status}`, message: `面板授权 ${tokenRes.status}` } };
            mutationToken = (await tokenRes.json()).panelToken || null;
          }
          if (!mutationToken) return { ok: false, error: { code: 'PANEL_AUTH_REQUIRED', message: '面板授权未建立，请刷新后重试。' } };
          const res = await fetch('/api/aiwb', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-aiwb-token': mutationToken },
            body: JSON.stringify({ action, ...args })
          });
          if (!res.ok) return { ok: false, error: { code: `HTTP_${res.status}`, message: `面板通道 ${res.status}` } };
          return await res.json();
        } catch (e) {
          return { ok: false, error: { code: 'FETCH_FAILED', message: String(e?.message || e) } };
        }
      };
      return { call };
    }

    // 安全获取 Cordis 服务（避免硬性 inject 顺序问题）
    const svcOf = (ctx, name) => {
      try { return (typeof ctx.get === 'function' ? ctx.get(name) : null) || ctx[name] || null; }
      catch { return null; }
    };

    // 面板事件引用（apply 内赋值，fetch 数据处理器/组件消费）
    let openPanelRef = null;
    let closePanelRef = null;
    let panelEventRef = null;
    let srRef = null;
    let boundCtx = null;
    let entrySessionId = null;
    const UI_MODE_EVENT = 'aiwb:ui-mode';
    const DEVELOPER_MODE_STORAGE = 'aiwb.developer-mode-token';
    let uiMode = 'user';
    let developerModeExpiresAt = null;
    const updateListeners = new Set();
    const refreshPanels = () => { for (const refresh of updateListeners) refresh(); };
    const emptySubscribe = () => () => {};
    const emptyState = () => null;
    const snapshotOf = (source) => typeof source?.getSnapshot === 'function' ? source.getSnapshot() : source?.value;
    const COMPOSER_VIEW_EVENT = 'aiwb:composer-view';

    function publishComposerView(sessionId, view) {
      if (!sessionId || !view?.solution?.published) return;
      window.dispatchEvent(new CustomEvent(COMPOSER_VIEW_EVENT, { detail: { sessionId, view } }));
    }

    async function sendSessionPrompt(ctx, id, text) {
      const sessions = svcOf(ctx, 'sessions');
      const handle = sessions.retain(id, { source: 'controllerOperation' });
      try {
        const binding = await handle.ready;
        const result = await binding.session.prompt([{ type: 'text', text }], 'queue');
        if (result?.ok === false) throw new Error(result.error?.message || 'AI 对话未能启动，请在对话中重试。');
      } finally { handle.release(); }
    }

    function ComposerPromptDock({ ctx, sessionId }) {
      const api = React.useMemo(() => makeApi(), []);
      const [view, setView] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const current = svcOf(ctx, 'uiSession')?.adapter?.current;
      const activeChat = React.useSyncExternalStore(
        current ? (listen) => current.subscribe(listen) : emptySubscribe,
        current ? () => snapshotOf(current) : emptyState
      )?.key;
      const targetSessionId = activeChat || sessionId;
      React.useEffect(() => {
        if (!targetSessionId) { setView(null); return undefined; }
        let alive = true;
        setView(null);
        const accept = (snapshot) => {
          if (!alive) return;
          setView(snapshot?.solution?.published ? snapshot : null);
        };
        const onPublished = (event) => {
          if (event.detail?.sessionId === targetSessionId) accept(event.detail.view);
        };
        const refresh = async () => {
          try {
            const result = await api.call('get', { dsh: targetSessionId });
            if (!alive) return;
            if (result?.ok && result.view?.solution?.published) {
              accept({ ...result.view, schema: result.schema || {}, defaults: result.defaults || {}, presetPrompts: result.presetPrompts || [] });
            } else accept(null);
          } catch { accept(null); /* 普通会话或尚未绑定方案时不显示方案提示词。 */ }
        };
        window.addEventListener(COMPOSER_VIEW_EVENT, onPublished);
        refresh();
        const timer = setInterval(refresh, 5000);
        return () => { alive = false; clearInterval(timer); window.removeEventListener(COMPOSER_VIEW_EVENT, onPublished); };
      }, [api, targetSessionId]);

      const prompts = (view?.presetPrompts || view?.solution?.presetPrompts || []).filter((item) =>
        item && typeof item === 'object' && typeof item.prompt === 'string' &&
        (!item.stages?.length || item.stages.includes(view?.conversation?.stage)));
      if (!prompts.length) return null;
      return h('section', { className: 'aiwb2-composer-prompts', 'aria-label': '当前方案快捷问题' },
        h('span', { className: 'aiwb2-composer-title' }, '你可以继续：'),
        h('div', { className: 'aiwb2-composer-chips' }, prompts.map((item) => h('button', {
          key: item.id || item.label, type: 'button', className: 'aiwb2-composer-chip',
          disabled: busy || !targetSessionId, title: item.prompt,
          onClick: async () => {
            setBusy(true);
            try { await sendSessionPrompt(ctx, targetSessionId, item.prompt); }
            catch (error) { window.alert(String(error?.message || error)); }
            finally { setBusy(false); }
          }
        }, item.label))));
    }

    const HOME_RECOMMENDATION_PROMPTS = [
      {
        id: 'ai-gateway',
        label: '推荐 AI 网关方案',
        prompt: '请推荐适合统一接入多家大模型、并进行路由和配额管理的已发布方案。'
      },
      {
        id: 'developer-workbench',
        label: '推荐开发工作台',
        prompt: '请推荐适合 Web 端 AI 编码、云资源操作和受控执行的已发布方案。'
      },
      {
        id: 'autonomous-agent',
        label: '推荐智能体环境',
        prompt: '请推荐适合长期运行、持久记忆和任务编排的已发布智能体方案。'
      }
    ];

    function SolutionHomePrompts({ entry }) {
      const [busy, setBusy] = React.useState('');
      const recommend = async (item) => {
        if (busy) return;
        setBusy(item.id);
        try {
          await entry.guide(item.prompt);
        } finally {
          setBusy('');
        }
      };
      return h('section', { className: 'aiwb2-composer-prompts aiwb2-home-prompts', 'aria-label': '方案推荐快捷提示' },
        h('span', { className: 'aiwb2-composer-title' }, '不知道怎么选？试试：'),
        h('div', { className: 'aiwb2-composer-chips' }, HOME_RECOMMENDATION_PROMPTS.map((item) => h('button', {
          key: item.id,
          type: 'button',
          className: 'aiwb2-composer-chip',
          disabled: Boolean(busy),
          title: item.prompt,
          onClick: () => void recommend(item)
        }, busy === item.id ? '正在推荐…' : item.label))));
    }

    // ============ 五阶段视图（按原型：callout / configgrid / statusline / actiongrid） ============
    function PublishedPlan({ v }) {
      const model = buildPublishedPlanModel(v);
      const width = Math.max(760, (model.positionedNodes.length ? Math.max(...model.positionedNodes.map((node) => node.x)) : 0) + 250);
      const height = Math.max(140, ...model.positionedNodes.map((node) => node.y + 95));
      const nodeByAddress = new Map(model.positionedNodes.map((node) => [node.address, node]));
      const graph = h('div', { className: 'aiwb2-pub-graph-scroll', role: 'region', 'aria-label': 'Terraform 资源依赖图，可横向滚动查看' },
        h('svg', { className: 'aiwb2-pub-graph', viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': '根据正式 Terraform 资源依赖关系生成的架构图' },
          model.graphEdges.map((edge) => {
            const from = nodeByAddress.get(edge.from), to = nodeByAddress.get(edge.to);
            if (!from || !to) return null;
            const startX = from.x + 210, startY = from.y + 31, endX = to.x, endY = to.y + 31;
            return h('path', { key: `${edge.from}->${edge.to}`, d: `M ${startX} ${startY} C ${startX + 30} ${startY}, ${endX - 30} ${endY}, ${endX} ${endY}`, className: 'aiwb2-pub-edge', markerEnd: 'url(#aiwb2-arrow)' });
          }),
          h('defs', null, h('marker', { id: 'aiwb2-arrow', markerWidth: 8, markerHeight: 8, refX: 7, refY: 4, orient: 'auto', markerUnits: 'strokeWidth' },
            h('path', { d: 'M0,0 L8,4 L0,8 z', fill: '#8190a5' }))),
          model.positionedNodes.map((node) => h('g', { key: node.address, transform: `translate(${node.x},${node.y})` },
            h('rect', { width: 210, height: 62, rx: 9, className: 'aiwb2-pub-node' }),
            h('text', { x: 12, y: 25, className: 'aiwb2-pub-node-title' }, node.label),
            h('text', { x: 12, y: 45, className: 'aiwb2-pub-node-sub' }, node.purpose)))));
      const flow = h('div', { className: 'aiwb2-pub-flow', 'aria-label': '用户访问与应用关系' },
        model.accessFlow.map((item, index) => h(React.Fragment, { key: item.label },
          index ? h('span', { className: 'aiwb2-pub-flow-arrow', 'aria-hidden': 'true' }, '→') : null,
          h('div', { className: `aiwb2-pub-flow-node${item.managed ? ' managed' : ' contextual'}` },
            h('b', null, item.label), h('span', null, item.detail)))));
      return h('div', null,
        h('section', { className: 'aiwb2-card' },
          h('h3', null, model.name),
          h('p', null, model.description),
          h('p', { className: 'aiwb2-note' },
            '正式发布版本 ' + model.version + (model.previewOnly ? ' · 仅规划预览' : '') +
            (v.solution?.region ? ` · 当前区域 ${v.solution.region}` : '') +
            (v.solution?.regions?.length ? ` · 可选区域 ${v.solution.regions.map((item) => item.region).join('、')}` : ''))),
        h('section', { className: 'aiwb2-card' },
          h('h3', null, '用户访问与应用关系'), flow,
          h('p', { className: 'aiwb2-note' }, 'Cloud Shell SSH 隧道访问；Hermes 应用及应用侧模型服务不是本模板创建的独立云资源。'),
          h('h3', null, 'Terraform 资源依赖'), graph,
          h('p', { className: 'aiwb2-note' }, '箭头表示正式发布 Terraform 解析出的 dependsOn；窄屏可横向滚动，技术地址见下方详情。'),
          h('details', { className: 'aiwb2-pub-details' },
            h('summary', null, '展开 Terraform 地址与依赖明细'),
            h('ul', null, model.resources.map((resource) => h('li', { key: resource.address },
              h('code', null, resource.address), ' — ', resource.technicalDependencies.length ? resource.technicalDependencies.join('、') : '无前置依赖')))),
          h('h3', null, '资源清单'),
          h('table', { className: 'aiwb2-table' },
            h('thead', null, h('tr', null, h('th', null, '资源 / 数量'), h('th', null, '用途 / 说明'))),
            h('tbody', null, model.inventory.map((resource, index) => h('tr', { key: resource.address || `embedded-${index}` },
              h('td', null, h('b', null, resource.label), h('div', { className: 'aiwb2-note' }, resource.quantity)),
              h('td', null, resource.purpose)))))),
        h('section', { className: 'aiwb2-card' },
          h('div', { className: 'aiwb2-pub-next' }, '下一步：前往“资源选购”填写实例登录密码等必填项，再运行 Host 原生预检和真实报价。此方案规划页不展示演示价格，也未执行部署。'),
          model.outputs.length ? h('details', { className: 'aiwb2-pub-details' },
            h('summary', null, '部署后由 Host outputs / state 提供的信息'),
            h('ul', null, model.outputs.map((output) => h('li', { key: output }, output)))) : null,
          model.usage ? h('p', null, model.usage) : null));
    }

    function StagePlan({ v }) {
      const PARAM_LABELS = { region: '区域', billing: '计费模式', spec: '云服务器', disk: '系统盘', band: '公网带宽', term: '购买时长' };
      const fmtVal = (k, val) => (k === 'disk' ? `${val} GB` : k === 'band' ? `${val} Mbit/s` : k === 'term' ? `${val}个月` : String(val));
      return h('div', null,
        // 阅读式文档布局（原型：标题/段落/架构/表格/部署说明）
        h('div', { className: 'aiwb2-callout' },
          h('div', { style: { fontWeight: 700, fontSize: 14, marginBottom: 6 } }, `${v.solution.name} 方案规划`),
          h('div', { style: { fontSize: 12, color: '#696f7b' } }, v.design ? 'AI 动态设计方案 · 已选定' : '方案团队预置固定 Terraform 模板 · AI 不生成或修改资源拓扑'),
          h('h3', { style: { fontSize: 14, margin: '14px 0 6px', fontWeight: 700 } }, '一、方案概述'),
          h('div', { style: { fontSize: 13, color: '#47505e' } }, v.design?.description || v.solution.description || v.solution.summary || ''),
          v.design?.scenario ? h('div', { style: { fontSize: 13, color: '#47505e', marginTop: 6 } }, `应用场景：${v.design.scenario}`) : null,
          v.design?.value ? h('div', { style: { fontSize: 13, color: '#47505e' } }, `核心价值：${v.design.value}`) : null),
        h('div', { className: 'aiwb2-card' },
          h('h3', { style: { fontSize: 14, margin: '0 0 8px', fontWeight: 700 } }, '二、方案架构'),
          h(ArchSvg, {
            d: v.design || { resources: [
              { type: 'eip', name: '弹性公网IP', spec: `${v.config.band}M` },
              { type: 'ecs', name: v.solution.name || '云服务器', spec: v.config.spec },
              { type: 'evs', name: '系统盘', spec: `${v.config.disk}G` },
              { type: 'vpc', name: 'VPC/安全组', spec: '' }
            ] },
            cfg: v.config
          }),
          (v.design?.topology || v.solution.topology)
            ? h('div', { className: 'aiwb2-note' }, v.design?.topology || v.solution.topology) : null),
        h('div', { className: 'aiwb2-card' },
          h('h3', { style: { fontSize: 14, margin: '0 0 10px', fontWeight: 700 } }, v.design ? '三、资源清单（BOM）' : '三、默认配置'),
          v.design
            ? h('table', { className: 'aiwb2-table' },
                (v.design.architecture || []).flatMap((g) => g.items.map((it, i) => h('tr', { key: g.label + i },
                  h('td', null, g.label), h('td', null, it.name), h('td', null, it.spec || '—'),
                  h('td', { style: { textAlign: 'right' } }, it.count > 1 ? `×${it.count}` : '1')))))
            : h('table', { className: 'aiwb2-table' },
                Object.entries(v.config).map(([k, val]) => h('tr', { key: k },
                  h('td', null, PARAM_LABELS[k] || k), h('td', { style: { textAlign: 'right' } }, fmtVal(k, val)))))),
        h('div', { className: 'aiwb2-callout' },
          h('h3', { style: { fontSize: 14, margin: '0 0 6px', fontWeight: 700 } }, '四、部署说明'),
          h('div', { style: { fontSize: 13, color: '#47505e' } }, v.design
            ? '客户确认配置与费用后授权部署；动态方案在部署前锁定方案版本（模板哈希），参数修改将使报价与授权失效。'
            : '在固定模板允许范围内调整参数，模型服务在应用自身配置。'),
          v.design?.deliveryNotes ? h('div', { style: { fontSize: 13, color: '#47505e', marginTop: 6 } }, `交付方式：${v.design.deliveryNotes}`) : null),
        h('div', { className: 'aiwb2-note' }, '规划阶段用于阅读和理解方案；费用与购买在资源选购阶段进行。'));
    }

    function HostDeploymentEvidence({ evidence }) {
      const prechecks = evidence?.prechecks;
      if (!prechecks) {
        return h('div', { className: 'aiwb2-check-empty' }, '尚未运行当前配置的资源配额检查。');
      }
      const labels = {
        iam_project: '目标区域与项目', iam_auth_scope: '账号区域权限',
        ecs_quota: '云服务器配额', vpc_quota: '网络资源配额',
        vpc_quota_v3: '安全组规则配额', ims_image_quota: '系统镜像配额',
        eip_bandwidth_limit: '弹性公网带宽', template_plan: '部署资源清单'
      };
      const vpcLabels = {
        vpc: 'VPC', subnet: '子网', securityGroup: '安全组',
        securityGroupRule: '安全组规则', publicIp: '公网 IP',
        security_group_rule: '安全组规则', virsubnet: '子网'
      };
      const statusText = { pass: '满足', fail: '不满足', unknown: '待确认' };
      const numberText = (value) => value == null ? '未知' : String(value);
      const metricText = (label, quota, need, unit = '') => {
        const limit = quota?.max ?? quota?.quota;
        const suffix = unit ? ' ' + unit : '';
        return `${label}：已用 ${numberText(quota?.used)} / 上限 ${numberText(limit)}${suffix}${need == null ? '' : `，本次需 ${need}${suffix}`}`;
      };
      const detailFor = (item) => {
        const summary = item.summary || {};
        if (item.item === 'ecs_quota') {
          return [
            metricText('实例', summary.instances, summary.need?.instances, '台'),
            metricText('vCPU', summary.cores, summary.need?.cores, '核'),
            metricText('内存', summary.ramMB, summary.need?.ramMB, 'MB')
          ].join('；');
        }
        if (item.item === 'vpc_quota') {
          return Object.entries(summary).map(([key, quota]) => metricText(vpcLabels[key] || key, quota, quota?.need, '个')).join('；');
        }
        if (item.item === 'vpc_quota_v3') {
          return Object.entries(summary).map(([key, limit]) => `${vpcLabels[key] || key}上限 ${numberText(limit)}`).join('；');
        }
        if (item.item === 'iam_project') {
          return item.status === 'pass' ? '已确认当前账号可访问目标区域项目。' : (item.reason || '目标区域项目暂未确认。');
        }
        if (item.item === 'iam_auth_scope') {
          return item.status === 'pass' ? '当前账号具有目标区域访问权限。' : (item.reason || '账号区域权限暂未确认。');
        }
        if (item.item === 'template_plan') {
          const resources = summary.resourceTypes || [];
          return resources.length ? `已核对本次资源清单：${resources.join('、')}。` : '已核对本次部署资源清单。';
        }
        const entries = Object.entries(summary);
        return entries.length
          ? entries.map(([key, value]) => `${key}：${typeof value === 'object' ? JSON.stringify(value) : value}`).join('；')
          : (item.reason || '云端已返回该项检查结果。');
      };
      const resultText = prechecks.allKnown && prechecks.allPass
        ? '当前配置满足部署所需的资源配额要求。'
        : prechecks.failItems?.length
          ? '当前配置暂不满足资源配额要求，请按下方的处理建议调整后重新检查。'
          : '部分配额暂无法确认，请按提示处理后重新检查。';
      return h('section', { 'aria-label': '资源配额结果' },
        h('div', { className: 'aiwb2-quota-summary' },
          h('b', null, resultText),
          h('span', { className: prechecks.allKnown && prechecks.allPass ? 'aiwb2-ok' : 'aiwb2-err' },
            prechecks.checkedAt ? `检查时间 ${new Date(prechecks.checkedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}` : '刚刚完成')),
        h('div', { className: 'aiwb2-quota-list' },
          (prechecks.items || []).map((item, index) => h('div', { className: 'aiwb2-quota-item', key: item.item + index },
            h('div', { className: 'aiwb2-quota-item-head' },
              h('span', null, labels[item.item] || item.item),
              h('span', { className: 'aiwb2-quota-status ' + (item.status || 'unknown') }, statusText[item.status] || '待确认')),
            h('div', { className: 'aiwb2-quota-detail' }, detailFor(item)),
            item.status !== 'pass' && (item.reason || item.advice)
              ? h('div', { className: 'aiwb2-quota-advice' },
                  item.reason || '该项暂未满足部署要求。',
                  item.advice ? h('div', null, '处理建议：' + item.advice) : null)
              : null))));
    }

    // Passwords typed on this page remain only in this module's memory, scoped to the deployment session.
    const secretInputDrafts = new Map();
    function SecretParameterInput({ sessionId, name, field, configured, disabled, saveValue }) {
      const cacheKey = sessionId + ':' + name;
      const cached = secretInputDrafts.get(cacheKey);
      const [value, setValue] = React.useState(cached?.value || '');
      const [visible, setVisible] = React.useState(false);
      const [editing, setEditing] = React.useState(false);
      const [saving, setSaving] = React.useState(false);
      const [saveError, setSaveError] = React.useState(false);
      const saved = React.useRef(cached?.saved || '');
      const save = async () => {
        setEditing(false);
        if (!value || value === saved.current || saving) return;
        setSaving(true); setSaveError(false);
        try {
          const result = await saveValue(value);
          if (result?.ok) { saved.current = value; secretInputDrafts.set(cacheKey, { value, saved: value }); }
          else setSaveError(true);
        } catch { setSaveError(true); }
        finally { setSaving(false); }
      };
      const maskedSaved = !value && configured && !editing;
      return h('div', null,
        h('div', { style: { position: 'relative' } },
          h('input', { 'aria-label': field.label || '实例登录密码', 'data-secret-field': name,
            type: visible && value ? 'text' : 'password', value: maskedSaved ? '********' : value,
            maxLength: field.maxLength, minLength: field.minLength, required: field.required !== false,
            autoComplete: 'new-password', spellCheck: false, disabled: disabled || saving,
            placeholder: configured ? '输入新密码可替换' : '请输入实例登录密码',
            style: { paddingRight: 60 },
            onFocus: () => setEditing(true),
            onChange: (event) => { const next = event.target.value; setValue(next); setSaveError(false); secretInputDrafts.set(cacheKey, { value: next, saved: saved.current }); },
            onBlur: save }),
          h('button', { type: 'button', disabled: !value,
            'aria-label': visible ? '隐藏密码' : '显示密码', 'aria-pressed': visible,
            title: value ? (visible ? '隐藏密码' : '显示本页输入的密码') : '重新输入后可查看；已保存密码仅显示填写状态',
            onMouseDown: (event) => event.preventDefault(), onClick: () => setVisible(current => !current),
            style: { position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', border: 0, background: 'transparent', cursor: value ? 'pointer' : 'default', color: '#526480', padding: '4px 6px', fontSize: 12 } }, visible ? '隐藏' : '显示')),
        h('div', { role: 'status', style: { marginTop: 5, fontSize: 11, color: saveError ? '#b42318' : '#687381' } },
          saving ? '正在保存…' : saveError ? '保存未成功，请检查密码要求。输入内容已保留。' : value && value !== saved.current ? '已输入，离开输入框后保存' : value || configured ? '密码已填写；输入新密码可替换' : '密码仅用于实例登录'));
    }

    function StageSelect({ v, api, busy, act, dsh, saveSecret, tariffState }) {
      const qdvRef = React.useRef(null);
      const [epsAcknowledged, setEpsAcknowledged] = React.useState(false);
      const [precheckRunning, setPrecheckRunning] = React.useState(false);
      const cfg = v.config || {};
      const flavorKeys = new Set(['ecs_flavor_id', 'ecs_flavor', 'flavor_id']);
      // Offer a small, template-compatible set without a cloud read on form load.
      // Actual account/AZ availability is checked when the order is submitted.
      const visibleFlavors = [
        { id: 'x1.2u.4g', label: '2 核 / 4 GB · Flexus X' },
        { id: 'x1.4u.8g', label: '4 核 / 8 GB · Flexus X' },
        { id: 'x1.8u.16g', label: '8 核 / 16 GB · Flexus X' }
      ];
      const schema = v.schema || {};
      const locked = v.configLocked;
      const val = v.validation || { ok: true, errors: [] };
      const quote = v.quote;
      const billing = cfg.billing;
      // quote_detail_view：同一报价只记一次（V2.6 §9.3 P1）
      React.useEffect(() => {
        if (quote?.id && qdvRef.current !== quote.id) {
          qdvRef.current = quote.id;
          api.call('track', { name: 'quote_detail_view', extra: { quote_id: quote.id, view_id: 'panel' } }).catch(() => {});
        }
      }, [quote?.id]);
      const fields = Object.keys(schema).filter((k) => !(k === 'term' && billing === '按需计费'));
      return h('div', null,
        // 配置表单（原型 configgrid：双列卡片）
        h('div', { className: 'aiwb2-card' },
          h('div', { style: { fontWeight: 700, fontSize: 13, marginBottom: 12 } }, '资源配置'),
          h('div', { className: 'aiwb2-grid' },
            fields.map((k) => {
              const f = schema[k];
              return h('div', { className: 'aiwb2-field', key: k },
                h('label', flavorKeys.has(k) ? { htmlFor: 'aiwb-param-flavor-' + k } : null, f.label || k),
                f.type === 'secret' ? h(SecretParameterInput, { key: v.conversation.id + ':' + k, sessionId: v.conversation.id, name: k, field: f, configured: Boolean(cfg[k]), disabled: locked || busy, saveValue: value => saveSecret(k, value) }) : flavorKeys.has(k) && v.solution.published ? h(React.Fragment, null,
                  h('select', { id: 'aiwb-param-flavor-' + k, className: 'aiwb2-sel', style: { width: '100%' }, value: String(cfg[k] || ''),
                    disabled: locked || busy,
                    onChange: (e) => act('set', { key: k, value: e.target.value }) },
                    cfg[k] && !visibleFlavors.some((o) => o.id === cfg[k]) ? h('option', { value: String(cfg[k]) }, `当前配置 ${cfg[k]}`) : null,
                    visibleFlavors.map((o) => h('option', { key: o.id, value: o.id }, o.label))),
                  h('div', { role: 'status', style: { marginTop: 5, fontSize: 11, color: '#687381' } },
                    '已预置常用规格；实际库存和计费方式以部署时云端结果为准。'))
                  : f.type === 'text' ? h('input', {
                  type: 'text', defaultValue: String(cfg[k]), key: String(cfg[k]), maxLength: f.maxLength,
                  required: f.required, pattern: f.pattern, disabled: locked || busy,
                  placeholder: f.required ? '请输入当前账号已有的资源名称' : '可选',
                  onBlur: (e) => e.target.value !== String(cfg[k]) && act('set', { key: k, value: e.target.value })
                }) : h('select', {
                  className: 'aiwb2-sel',
                  style: { width: '100%' },
                  value: String(cfg[k]),
                  disabled: locked || busy || (k === 'charging_unit' && cfg.charging_mode === 'postPaid'),
                  onChange: (e) => act('set', { key: k, value: e.target.value })
                }, f.options.map((o) => h('option', { key: o, value: o },
                  formatPublishedOptionDisplay(k, o, f, cfg, v.defaults || {})))));
            }))),
        v.solution.published ? h('section', { className: 'aiwb2-card', 'aria-label': '公开价参考' },
          h('b', null, cfg.charging_mode === 'prePaid' ? '包月计费参考' : '按需计费参考'),
          h('div', { className: 'aiwb2-price', style: { marginTop: 8 } }, tariffState.loading ? '正在查询单位价格…'
            : tariffState.tariffs ? presentQuote({ billingMode: cfg.charging_mode,
              quote: cfg.charging_mode === 'prePaid' ? { totalMonthly: tariffState.tariffs.resource.total } : { totalHourly: tariffState.tariffs.resource.total },
              traffic: tariffState.tariffs.traffic }).summary : tariffState.error || '单位价格暂不可用'),
          h('p', { className: 'aiwb2-hint' }, tariffState.tariffs?.note || '公开价参考，实际成交价以华为云订单为准。')) : null,
        v.solution.published ? (() => {
          const summary = buildDeploymentCheckSummary({ schema, config: cfg, validation: val, evidence: v.hostDeployment, epsAcknowledged, checking: precheckRunning });
          const badge = summary.status === '通过' ? 'ok' : summary.status === '未通过' ? 'bad' : summary.status === '检查中' ? 'run' : 'pending';
          const runPrecheck = async () => {
            setPrecheckRunning(true);
            try { await act('precheck', { dsh, epsAcknowledged }); }
            finally { setPrecheckRunning(false); }
          };
          return h('section', { className: 'aiwb2-card aiwb2-precheck-card', 'aria-label': '部署前检查' },
            h('div', { className: 'aiwb2-check-head' },
              h('div', null, h('div', { className: 'aiwb2-check-title' }, '部署前检查'), h('div', { className: 'aiwb2-check-sub' }, '运行资源配额检查并获取报价；均为只读操作，不会创建云资源。'))),
            h('div', { className: 'aiwb2-check-actions' },
              h('button', { className: 'aiwb2-btn', disabled: busy || precheckRunning, onClick: runPrecheck }, precheckRunning ? '正在检查资源配额…' : '资源配额'),
              h('button', { className: 'aiwb2-btn', disabled: busy, onClick: () => act('quote', {}) }, v.hostDeployment?.quote?.complete ? '重新获取真实报价' : '获取真实报价'),
              h('span', { className: `aiwb2-check-badge ${badge}`, title: summary.nextAction }, summary.status)),
            summary.status !== '通过' ? h('p', { className: 'aiwb2-hint' }, summary.nextAction) : null,
            h(HostDeploymentEvidence, { evidence: v.hostDeployment }));
        })() : null,
        v.solution.published ? null : !val.ok ? h('div', { className: 'aiwb2-warn' }, (val.errors?.[0]?.advice || '通过真实配额预检后才能部署。')) : null,
        v.solution.published ? null : quote
          ? h('div', { className: 'aiwb2-statusline' },
              h('span', { className: quote.status === 'valid' ? 'aiwb2-ok' : 'aiwb2-err' }, quote.status === 'valid' ? '✓' : '✗'),
              h('span', null, quote.status === 'valid' ? '报价有效（费用见底部）' : '报价已失效：参数变化后自动重新询价'),
              h('button', { className: 'aiwb2-btn', style: { marginLeft: 'auto' }, disabled: busy, onClick: () => act('quote', {}) }, quote.status === 'valid' ? '重新询价' : '询价'))
          : v.solution.published ? null : h('div', { className: 'aiwb2-statusline warn' },
              h('span', null, '暂无报价：修改参数后自动询价，或'),
              h('button', { className: 'aiwb2-btn', style: { marginLeft: 'auto' }, disabled: busy, onClick: () => act('quote', {}) }, '立即询价')),
        h('div', { className: 'aiwb2-note' }, v.solution.published
          ? (v.hostDeployment?.quote?.complete ? '报价按当前部署清单生成；配置变化后需重新检查。' : '尚未获取真实报价。')
          : '演示方案使用模拟估算。'));
    }

    function RfsFailureDetails({ task, act, schema }) {
      const d = task.diagnostics;
      if (!d) return h('section', { className: 'aiwb2-warn', role: 'status' }, '正在读取 RFS 资源事件与失败原因…');
      return h('section', { className: 'aiwb2-card', 'aria-label': '部署失败原因与处理建议' },
        h('h3', { style: { margin: '0 0 12px', fontSize: 15, color: '#b42318' } }, '部署失败原因与处理建议'),
        (d.failures || []).map((failure, i) => h('div', { key: i, style: { marginBottom: 16 } },
          h('div', { style: { fontWeight: 700, marginBottom: 6 } }, failure.reason),
          h('div', { style: { fontSize: 12, overflowWrap: 'anywhere' } }, '失败资源：', failure.resource, failure.code ? ' · 错误码：' + failure.code : ''),
          failure.requestId ? h('div', { className: 'aiwb2-note' }, '请求 ID：', failure.requestId) : null,
          h('div', { style: { fontWeight: 700, marginTop: 12 } }, '处理建议'),
          h('ol', { style: { margin: '6px 0', paddingLeft: 22, fontSize: 12, lineHeight: 1.8 } }, (failure.suggestions || []).map((text, index) => h('li', { key: index }, failure.code === 'VPC.0115' && index === 0 && !schema?.vpc_name ? '当前发布版本未开放 VPC 名称配置。请运营侧在新版本中开放模板已有的 vpc_name 变量，再配置未使用的 VPC 名称。' : text))))),
        !(d.failures || []).length ? h('p', null, d.status === 'unavailable' ? '云端日志暂不可用，当前无法确认具体原因。系统将稍后重新查询。' : '云端尚未返回资源级失败原因，请查看原始事件；不要仅凭状态码重复提交。') : null,
        (d.errors || []).map((message, i) => h('p', { key: i, className: 'aiwb2-warn' }, message)),
        (d.resources || []).length ? h('div', { className: 'aiwb2-warn' }, '该失败栈仍记录 ' + d.resources.length + ' 项资源，部署失败不代表资源已清空。请先核对归属和实际状态，再确认清理。') : null,
        h('button', { type: 'button', className: 'aiwb2-btn', onClick: () => act('stage', { stage: 'select' }) }, '返回资源选购查看配置'),
        h('details', { style: { marginTop: 12 } },
          h('summary', { style: { cursor: 'pointer', fontWeight: 700 } }, '查看 RFS 原始事件与资源清单'),
          h('p', { className: 'aiwb2-note', style: { overflowWrap: 'anywhere' } }, '资源栈：' + (d.stackName || task.stackId) + ' · ' + task.stackId),
          (d.events || []).map((event, i) => h('div', { key: i, style: { padding: '8px 0', borderBottom: '1px solid #eee', fontSize: 12 } },
            h('div', { style: { color: '#667085' } }, event.at ? new Date(event.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) + ' 北京时间 · ' + event.type : event.type),
            h('pre', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', font: 'inherit', margin: '4px 0' } }, event.message))),
          (d.resources || []).map((resource, i) => h('div', { key: 'r' + i, style: { fontSize: 12, padding: '6px 0', overflowWrap: 'anywhere' } }, resource.type + '.' + resource.name + ' · ' + resource.status + ' · ' + resource.id))));
    }

    function PreviousDeploymentHistory({ items = [], act, schema }) {
      if (!items.length) return null;
      return h('details', { className: 'aiwb2-card', style: { marginTop: 12 }, 'data-testid': 'previous-deployments' },
        h('summary', { style: { cursor: 'pointer', fontWeight: 700, fontSize: 12 } }, '上次部署记录（保留资源归属与失败原因）'),
        items.slice().reverse().map(item => h('div', { key: item.id, style: { fontSize: 12, padding: '10px 0', overflowWrap: 'anywhere' } },
          h('b', null, '历史任务：' + item.id),
          h('p', null, '资源栈：' + (item.stackId || '尚未创建资源栈')),
          h('p', null, item.failMessage || item.status),
          item.diagnostics ? h(RfsFailureDetails, { task: item, act, schema }) : null,
          (item.diagnostics?.failures || []).map((failure, i) => h('p', { key: i }, failure.resource + ' · ' + (failure.code || '') + ' · ' + failure.reason)),
          item.stackId ? h('p', { style: { color: '#9e5a10' } }, '请核对该栈的资源状态与归属后再清理。') : null)));
    }

    function StageDeliver({ v, api, busy, act, openConfirm }) {
      const t = v.task;
      if (!t && ['submitting', 'rejected'].includes(v.rfsSubmission?.status)) {
        const pending = v.rfsSubmission.status === 'submitting';
        return h('div', null,
          h('section', { className: pending ? 'aiwb2-callout' : 'aiwb2-warn', role: pending ? 'status' : 'alert', 'aria-label': '本次部署提交状态' },
            h('b', null, pending ? '正在提交本次部署' : '本次部署提交未通过'),
            h('p', null, pending ? '正在校验并提交 RFS 请求，受理后将展示本次任务进度。' : v.rfsSubmission.error?.message || '提交未通过，请核对配置后重新确认。'),
            !pending ? h('button', { className: 'aiwb2-btn', onClick: () => act('stage', { stage: 'select' }) }, '返回资源选购查看配置') : null),
          h(PreviousDeploymentHistory, { items: v.previousDeployments, act, schema: v.schema }));
      }
      if (!t) {
        const inst = v.instance;
        if (inst?.state === 'running') {
          return h('div', null,
            h('div', { className: 'aiwb2-statusline' },
              h('span', { className: 'aiwb2-ok' }, '✓'),
              h('b', null, `部署成功 · ${healthText(healthState(v))}`),
              h('span', { style: { marginLeft: 'auto', fontFamily: 'ui-monospace,monospace', fontSize: 11 } }, inst.id)),
            h('div', { className: 'aiwb2-card' },
              h('div', { className: 'aiwb2-line' }, h('b', null, '实例'), ` ${inst.id} · ${inst.state}`),
              inst.stackId ? h('div', { className: 'aiwb2-line' }, h('b', null, 'RFS Stack'), ` ${inst.stackId}`) : null,
              inst.accessUrl ? h('div', { className: 'aiwb2-line' }, h('b', null, '访问入口'), ' ', h('a', { href: inst.accessUrl, target: '_blank', rel: 'noreferrer' }, inst.accessUrl)) : null,
              (inst.resources || []).length
                ? h('div', { className: 'aiwb2-line' }, h('b', null, '资源清单'), ` ${inst.resources.length} 项`)
                : null,
              (inst.resources || []).map((r, i) => h('div', { className: 'aiwb2-stepitem', key: i },
                h('span', null, r.name || r.address || r.type),
                h('span', { style: { color: '#696f7b', fontSize: 11 } }, r.state || r.detail || '—'))),
              (inst.deployments || []).map((d, i) => h('div', { className: 'aiwb2-stepitem', key: 'd' + i },
                h('span', null, d.action),
                h('span', { style: { color: '#696f7b', fontSize: 11 } }, `${d.state} · ${d.createdAt || ''}`)))),
            h('div', { className: 'aiwb2-note' }, '当前展示的是工作台已登记部署结果；云资源真实运行状态应以只读云 API/RFS 对账为准。'));
        }
        return h('div', { className: 'aiwb2-callout' }, busy ? '正在提交部署请求，请稍候；第三步将显示 RFS 执行进度。' : '当前尚无部署任务。', h('button', { className: 'aiwb2-btn pri', disabled: busy, onClick: openConfirm }, busy ? '正在提交…' : '确认部署'));
      }
      const pct = Math.round(((t.currentStep || 0) / (t.total || 5)) * 100);
      return h('div', null,
        h(PreviousDeploymentHistory, { items: v.previousDeployments }),
        t.status === 'failed' ? h('div', { className: 'aiwb2-note' }, '当前显示上一次部署结果。重新部署需返回资源选购，点击下一步并再次确认提交。') : null,
        h('div', { className: `aiwb2-statusline${t.status === 'failed' ? ' warn' : ''}` },
          h('b', null, t.status === 'succeeded' ? (v.instance?.cloudCheck?.status === 'stack_missing' ? '历史部署完成 · 当前云端状态待核验' : `部署成功 · ${healthText(healthState(v))}`) : t.status === 'running' ? '正在执行部署任务' : '部署失败 · 等待处理'),
          h('span', { style: { marginLeft: 'auto', fontFamily: 'ui-monospace,monospace', fontSize: 11 } }, `任务 #${t.externalTaskId || t.id}`)),
        t.status === 'failed' && t.source === 'rfs' && t.stackId ? h(RfsFailureDetails, { task: t, act, schema: v.schema }) : null,
        h('div', { className: 'aiwb2-card' },
          h('div', { className: 'aiwb2-bar' }, h('div', { className: 'aiwb2-barin', style: { width: `${pct}%` } })),
          h('div', { style: { fontSize: 12, color: '#696f7b', marginBottom: 8 } }, `${t.currentStep || 0}/${t.total || 5} 个任务完成 · ${pct}%`),
          (t.steps || []).map((s, i) => h('div', { className: 'aiwb2-stepitem', key: i },
            StepDot(s.status, i), h('span', null, s.name),
            h('span', { style: { color: '#696f7b', fontSize: 11 } }, s.detail))),
          (t.events || []).length
            ? h('details', { style: { marginTop: 12 } },
                h('summary', { style: { fontWeight: 700, fontSize: 12, cursor: 'pointer', color: '#666c78' } }, '部署事件与执行记录（默认收纳）'),
                t.events.slice(-8).map((e, i) => h('div', { key: i, className: 'aiwb2-stepitem', style: { fontSize: 12 } },
                  h('span', { className: 'aiwb2-code' }, String(e.at || '').slice(11, 19)),
                  h('span', null, e.message || ''))))
            : null,
          t.failMessage ? h('div', { className: 'aiwb2-warn' }, t.failMessage) : null,
          t.repair && t.repair.state === 'pending'
            ? h('div', { className: 'aiwb2-hint' },
                h('b', null, '修复授权'), '：等待您在对话中授权（回复"同意修复并重试"），或 ',
                h('button', { className: 'aiwb2-btn', disabled: busy, onClick: () => act('retry', { key: t.repair.key }) }, '授权并重试'),
                ' ', h('button', { className: 'aiwb2-btn', disabled: busy, onClick: () => act('decline', { key: t.repair.key }) }, '暂不修复'))
            : null,
          t.failCode && !['REQUEST_TIMEOUT'].includes(t.failCode)
            ? h('div', { className: 'aiwb2-warn' }, '此类冲突需华为云工单处理（附任务编号、区域、失败节点）。', ' ',
              h('a', { href: 'https://console.huaweicloud.com/ticket/', target: '_blank', rel: 'noreferrer' }, '提交工单 ↗'))
            : null,
          h('div', { className: 'aiwb2-note' }, '任务在后台执行；页面刷新/关闭不影响任务进度。')));
    }

    function StageUse({ v, act }) {
      const inst = v.instance;
      const instructions = v.hostDeployment?.deployment?.instructions || {};
      if (!inst) return h('div', { className: 'aiwb2-callout' }, '暂无已交付实例。');
      if (inst.cloudCheck?.status === 'stack_missing') return h('div', { className: 'aiwb2-warn', role: 'alert' }, inst.cloudCheck.reason);
      return h('div', null,
        h('div', { className: 'aiwb2-statusline' },
          h('span', { className: 'aiwb2-ok' }, '✓'),
          h('b', null, `应用已交付 · ${inst.label}（${inst.id}）`),
          h(HealthBadge, { health: healthState(v), act })),
        h('div', { className: 'aiwb2-card' },
          h('div', { style: { fontWeight: 700, fontSize: 13, marginBottom: 10 } }, '应用访问'),
          inst.accessUrl
            ? h('div', { className: 'aiwb2-line' }, h('span', { className: 'aiwb2-code', style: { fontSize: 13, padding: '8px 12px' } }, inst.accessUrl))
            : h('div', { className: 'aiwb2-note' }, '无访问地址'),
          h('div', { className: 'aiwb2-chips' },
            inst.accessUrl ? h('button', { className: 'aiwb2-btn pri', onClick: () => act('open-app', { url: inst.accessUrl }) }, '打开应用') : null,
            inst.accessUrl ? h('button', { className: 'aiwb2-btn', onClick: () => act('copy-link', { url: inst.accessUrl }) }, '复制访问地址') : null)),
        Object.keys({ access_instructions: '访问应用', initialization_instructions: '初始化模型', operations_instructions: '运维与备份' })
          .filter((key) => instructions[key])
          .map((key) => h('section', { key, className: 'aiwb2-card' },
            h('div', { style: { fontWeight: 700, fontSize: 13, marginBottom: 6 } }, ({ access_instructions: '访问应用', initialization_instructions: '初始化模型', operations_instructions: '运维与备份' })[key]),
            h('p', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 13, color: '#47505e' } }, instructions[key]),
            key === 'access_instructions' ? h('button', { className: 'aiwb2-btn', onClick: () => act('copy-link', { url: instructions[key] }) }, '复制访问方式') : null)),
        h('div', { className: 'aiwb2-callout' },
          h('div', { style: { fontWeight: 700, fontSize: 13, marginBottom: 6 } }, '使用说明'),
          h('div', { style: { fontSize: 13, color: '#47505e' } }, (v.solution.usage || '部署完成后进入应用自身界面完成初始化与模型服务配置。') + ' 工作台不收集模型密钥。')));
    }

    // —— 近 1 小时监控折线（模拟数据 SVG；原型 .chart） ——
    function MiniChart({ cpu, mem }) {
      const W = 300, H = 72, N = 24;
      const series = (base) => Array.from({ length: N }, (_, i) => {
        const t = i / (N - 1);
        return Math.max(4, Math.min(96, base + Math.sin(t * 6.3 + base) * 8 + Math.cos(i * 1.7) * 5));
      });
      const path = (arr) => arr.map((v, i) => `${i === 0 ? 'M' : 'L'}${(i / (N - 1)) * W},${H - (v / 100) * (H - 8) - 4}`).join(' ');
      const c = series(cpu), m = series(mem);
      return h('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', style: { display: 'block' } },
        h('line', { x1: 0, y1: H - 4, x2: W, y2: H - 4, stroke: '#eceef2', strokeWidth: 1 }),
        h('path', { d: path(c), stroke: '#537cf4', strokeWidth: 1.6, fill: 'none' }),
        h('path', { d: path(m), stroke: '#9266ff', strokeWidth: 1.6, fill: 'none', strokeDasharray: '0' }),
        h('g', null,
          h('rect', { x: 4, y: 2, width: 8, height: 8, rx: 2, fill: '#537cf4' }),
          h('text', { x: 16, y: 10, fontSize: 9, fill: '#696f7b' }, 'CPU'),
          h('rect', { x: 44, y: 2, width: 8, height: 8, rx: 2, fill: '#9266ff' }),
          h('text', { x: 56, y: 10, fontSize: 9, fill: '#696f7b' }, '内存')));
    }

    function MetricSparkline({ points }) {
      const W = 300;
      const H = 56;
      const values = points.map((point) => Number(point.value)).filter(Number.isFinite).slice(-24);
      if (!values.length) return null;
      const min = Math.min(...values);
      const max = Math.max(...values);
      const span = max - min || 1;
      const path = values.map((value, index) => {
        const x = values.length === 1 ? W / 2 : index / (values.length - 1) * W;
        const y = H - 5 - (value - min) / span * (H - 10);
        return `${index ? 'L' : 'M'}${x},${y}`;
      }).join(' ');
      return h('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', height: H, role: 'img', 'aria-label': '近一小时指标趋势' },
        h('line', { x1: 0, y1: H - 4, x2: W, y2: H - 4, stroke: '#eceef2', strokeWidth: 1 }),
        h('path', { d: path, stroke: '#537cf4', strokeWidth: 1.8, fill: 'none' }));
    }

    // —— 运维操作卡片组（原型实例管理卡片网格） ——
    function OpsCards({ act, busy, inst, openResize, openUninstall, setTick, cap }) {
      const gate = (key) => !!(cap && !cap[key]);
      const card = (title, desc, btn, disabled, onClick, gateNote) =>
        h('div', { className: 'aiwb2-card', style: { padding: '10px 12px' } },
          h('div', { style: { fontWeight: 700, fontSize: 13 } }, title),
          h('div', { style: { fontSize: 11, color: '#9aa0ab', margin: '2px 0 8px' } }, desc),
          gateNote ? h('div', { className: 'aiwb2-note', style: { margin: '0 0 8px', color: '#9e5a10' } }, gateNote) : null,
          h('button', { className: btn === 'danger' ? 'aiwb2-btn danger' : 'aiwb2-btn', disabled: disabled || !!gateNote, onClick: gateNote ? undefined : onClick }, title === 'AI 健康检查' ? '立即检查' : title === '资源扩容' ? '升配' : '执行'));
      return h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, margin: '10px 0' } },
        card('AI 健康检查', '检查资源与应用运行状态', null, inst.state !== 'running', () => act('ops', { refresh: true }).then(() => setTick?.((t) => t + 1)), gate('monitor') ? '缺少 ECS 或应用访问地址' : null),
        card('资源扩容', '仅支持升配（确认新增费用）', null, inst.state !== 'running', openResize, gate('resize') ? '未接入升配' : null),
        card('运行日志', '聚合部署、资源事件与诊断', null, inst.state !== 'running', () => act('ops', { refresh: true }).then(() => setTick?.((t) => t + 1)), gate('logs') ? '尚无 RFS 资源栈日志' : null),
        card('方案卸载', '确认释放范围与数据影响', 'danger', inst.state !== 'running', openUninstall, gate('uninstall') ? '未接入卸载' : null));
    }

    function customerResources(resources = []) {
      const rules = resources.filter((resource) => resource.type === 'huaweicloud_networking_secgroup_rule');
      const primary = resources.filter((resource) => resource.type !== 'huaweicloud_networking_secgroup_rule');
      return primary.map((resource) => resource.type === 'huaweicloud_networking_secgroup' && rules.length
        ? { ...resource, detail: `${resource.detail || '安全组'}；含 ${rules.length} 条入站规则` }
        : resource);
    }

    function StageOps({ v, api, busy, act, openUninstall, openResize }) {
      const [metrics, setMetrics] = React.useState(null);
      const [tick, setTick] = React.useState(0);
      const inst = v.instance;
      const cap = opCapabilities(v);
      React.useEffect(() => {
        if (!inst) return;
        let alive = true;
        api.call('ops', { sid: v.conversation.id })
          .then((r) => { if (alive && r?.ok) setMetrics(r.telemetry || inst.telemetry || null); })
          .catch(() => {});
        return () => { alive = false; };
      }, [v.conversation.id, v.task?.status, tick, !!inst]);
      if (!inst) return h('div', { className: 'aiwb2-callout' }, '暂无运行中实例（运维阶段需先完成部署）。');
      const monitoring = metrics?.monitoring || inst.telemetry?.monitoring || null;
      const health = metrics?.health || inst.telemetry?.health || null;
      const logs = metrics?.logs || inst.telemetry?.logs || null;
      const stateLabel = inst.state === 'deleting' ? '卸载中' : inst.state === 'uninstalled' ? '已卸载' : inst.state === 'running' ? '运行中' : inst.state;
      const metricCard = (label, metric) => h('div', { className: 'aiwb2-card', style: { minWidth: 0 } },
        h('div', { style: { fontSize: 11, color: '#69707a' } }, label),
        h('div', { style: { fontSize: 24, fontWeight: 700, margin: '4px 0' } }, metric?.latest == null ? '待确认' : `${metric.latest}${metric.unit || ''}`),
        metric?.points?.length ? h(MetricSparkline, { points: metric.points }) : h('div', { className: 'aiwb2-note' }, metric?.reason || 'CES 暂未返回指标'),
        metric?.average == null ? null : h('div', { className: 'aiwb2-note' }, `近 1 小时均值 ${metric.average}${metric.unit || ''}`));
      const monitorBlock = inst.state === 'deleting'
        ? h('div', { className: 'aiwb2-statusline' }, h('b', null, '卸载进行中'), h('span', null, '健康检查已暂停，等待云端完成资源释放。'))
        : inst.state === 'uninstalled'
          ? h('div', { className: 'aiwb2-statusline' }, h('b', null, '实例已卸载'), h('span', null, '健康检查与监控已停止。'))
          : cap && !cap.monitor
        ? h('div', { className: 'aiwb2-warn' }, '缺少 ECS 或应用访问地址，暂无法执行健康检查。')
        : h(React.Fragment, null,
            h('div', { className: 'aiwb2-statusline ' + (health?.status === 'pass' ? '' : 'warn') },
              h('b', null, health?.status === 'pass' ? '健康检查通过' : health?.status === 'fail' ? '健康检查未通过' : '健康状态待确认'),
              h('span', { style: { marginLeft: 'auto', fontSize: 11 } }, health?.checkedAt ? new Date(health.checkedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '尚未检查')),
            health?.checks ? h('div', { className: 'aiwb2-card' },
              h('div', { style: { fontWeight: 700, fontSize: 13, marginBottom: 8 } }, '检查结果'),
              h('div', { className: 'aiwb2-line' }, 'RFS 资源栈：', health.checks.rfs?.reason || '待确认'),
              h('div', { className: 'aiwb2-line' }, 'ECS：', health.checks.ecs?.reason || '待确认'),
              h('div', { className: 'aiwb2-line' }, '应用入口：', health.checks.application?.reason || '待确认'),
              (health.issues || []).length ? h('div', { className: 'aiwb2-warn' }, health.issues.join('；')) : null) : null,
            h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, margin: '10px 0' } },
              metricCard('CPU 使用率', monitoring?.cpu),
              metricCard('内存使用率', monitoring?.memory)),
            h('div', { className: 'aiwb2-card' },
              h('div', { style: { fontWeight: 700, fontSize: 13, marginBottom: 6 } }, '应用访问'),
              inst.accessUrl
                ? h('div', { className: 'aiwb2-line' }, h('span', { className: 'aiwb2-code', style: { fontSize: 13, padding: '8px 12px' } }, inst.accessUrl))
                : h('div', { className: 'aiwb2-note' }, '无访问地址')));
      const logsBlock = cap && !cap.logs
        ? h('div', { className: 'aiwb2-warn' }, '尚无 RFS 资源栈日志。')
        : h('details', { className: 'aiwb2-card' },
            h('summary', { style: { fontWeight: 700, fontSize: 13, cursor: 'pointer' } }, `运行日志与事件（${logs?.items?.length || 0}）`),
            h('div', { className: 'aiwb2-note' }, logs?.note || '当前接入 RFS 资源栈事件。'),
            (logs?.items || []).slice(-30).map((l, i) => h('div', { key: i, className: 'aiwb2-line', style: { fontSize: 12 } },
              h('span', { className: 'aiwb2-code' }, l.source || 'RFS'), ' ',
              l.at ? new Date(l.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) + ' ' : '',
              l.message || l.type || '')));
      return h('div', null,
        h('div', { className: 'aiwb2-statusline' },
          h('span', { className: inst.state === 'running' ? 'aiwb2-ok' : 'aiwb2-err', style: inst.state === 'deleting' ? { color: '#9e5a10' } : null }, inst.state === 'running' || inst.state === 'deleting' ? '●' : '○'),
          h('b', null, `${v.design?.name || v.solution.name} · ${inst.id}`),
          h('span', { style: { marginLeft: 'auto', fontSize: 11 } }, `${inst.region || ''} · ${inst.spec || ''} · ${stateLabel}`)),
        inst.cleanup
          ? h('div', { className: inst.cleanup.status === 'failed' ? 'aiwb2-warn' : 'aiwb2-statusline' },
              h('b', null, inst.cleanup.status === 'succeeded' ? '卸载完成' : inst.cleanup.status === 'failed' ? '卸载异常' : '正在卸载'),
              h('span', null, inst.cleanup.message || '正在等待云端返回删除结果。'),
              inst.cleanup.status === 'running' ? h('span', { style: { marginLeft: 'auto', fontSize: 11 } }, '页面将自动刷新') : null)
          : inst.state === 'uninstalled'
            ? h('div', { className: 'aiwb2-statusline' }, h('b', null, '卸载完成'), h('span', null, '关联云资源已释放，可返回方案实例清除本地记录。'))
            : null,
        Object.keys({ access_instructions: '访问应用', operations_instructions: '运维与备份' })
          .filter((key) => v.hostDeployment?.deployment?.instructions?.[key])
          .map((key) => h('section', { key, className: 'aiwb2-card' },
            h('div', { style: { fontWeight: 700, fontSize: 13, marginBottom: 6 } }, ({ access_instructions: '访问应用', operations_instructions: '运维与备份' })[key]),
            h('p', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 13, color: '#47505e' } }, v.hostDeployment.deployment.instructions[key]))),
        monitorBlock,
        // 实例管理卡片组（原型布局）
        h(OpsCards, { act, busy, inst, openResize, openUninstall, setTick, cap }),
        logsBlock,
        health?.status === 'fail'
          ? h('div', { className: 'aiwb2-warn' }, '应用异常：健康检查未通过。请通过「查看故障」进入诊断，未确认修复前不得宣称应用已就绪。')
          : health?.status !== 'pass'
            ? h('div', { className: 'aiwb2-statusline warn' }, '应用健康待核验：仅资源创建成功，不代表应用已就绪。')
            : null,
        h('details', { className: 'aiwb2-card' },
          h('summary', { style: { fontWeight: 700, fontSize: 13, cursor: 'pointer' } }, '关联资源'),
          h('table', { className: 'aiwb2-table' },
            h('tr', null, h('th', null, '资源'), h('th', null, '真实资源 ID'), h('th', null, '状态')),
            customerResources(inst.resources).map((r, i) => h('tr', { key: i },
              h('td', null, r.name), h('td', { className: 'aiwb2-code' }, r.id || '—'), h('td', null, r.state))))),
        h('div', { className: 'aiwb2-note' }, cap
          ? (capabilityNotes(cap) ? `按解决方案实例统一管理。${capabilityNotes(cap)}。` : '按解决方案实例统一管理；扩容仅升配、卸载需确认释放范围（以真实接口为准）。')
          : '按解决方案实例统一管理；扩容仅升配、卸载需确认释放范围。监控为模拟数据（真实接入见外部接口适配说明）。'));
    }

    // —— 扩容弹窗（OP-04：仅升配 + 变更范围/新增费用说明 + 双确认）——
    function ResizeModal({ api, v, onClose, onDone }) {
      const inst = v.instance;
      const flavorKey = ['ecs_flavor_id', 'ecs_flavor', 'flavor_id'].find((key) => Array.isArray(v.schema?.[key]?.options));
      const opts = (flavorKey && v.schema?.[flavorKey]?.options) || [];
      const currentFlavor = flavorKey ? inst?.deployedConfig?.[flavorKey] : inst?.spec;
      const cur = opts.indexOf(currentFlavor);
      const upgrades = cur >= 0 ? opts.filter((o, i) => i > cur) : opts;
      const [spec, setSpec] = React.useState(upgrades[0] || '');
      const [agree, setAgree] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const [err, setErr] = React.useState(null);
      return h(Modal, {
        title: '资源扩容 · 模拟',
        onClose,
        actions: upgrades.length
          ? [
              h('button', { className: 'aiwb2-btn', onClick: onClose }, '取消'),
              h('button', {
                className: 'aiwb2-btn pri', disabled: !agree || busy || !spec,
                onClick: async () => {
                  setBusy(true); setErr(null);
                  try {
                    const r = await api.call('resize', { sid: v.conversation.id, spec, agree: true, confirm: true });
                    if (r?.ok) { onClose(); onDone(); } else { setErr(r?.error?.message || '扩容失败'); }
                  } catch (e) { setErr(String(e?.message || e)); } finally { setBusy(false); }
                }
              }, '确认扩容')]
          : [h('button', { className: 'aiwb2-btn', onClick: onClose }, '关闭')]
      },
        h('div', { className: 'aiwb2-warn' }, '扩容为变更操作：仅支持升配、不可降配；变更范围仅云服务器规格，会产生新增费用（模拟报价，实际以账单为准）。'),
        h('div', { className: 'aiwb2-mrow' }, h('span', null, '当前规格'), h('b', null, currentFlavor || '—')),
        upgrades.length
          ? h('div', { className: 'aiwb2-field' },
              h('label', null, '目标规格'),
              h('select', { className: 'aiwb2-sel', value: spec, onChange: (e) => setSpec(e.target.value) },
                upgrades.map((o) => h('option', { key: o, value: o }, String(o)))))
          : h('div', { className: 'aiwb2-line' }, '当前已是固定模板内的最高规格，暂无可升配项。'),
        upgrades.length
          ? h('label', { style: { display: 'flex', gap: 6, marginTop: 10, fontSize: 12 } },
              h('input', { type: 'checkbox', checked: agree, onChange: (e) => setAgree(e.target.checked) }),
              '我已确认变更范围、业务影响及新增费用（模拟环境不产生真实费用）')
          : null,
        err ? h('div', { className: 'aiwb2-warn' }, err) : null);
    }

    // ============ 会话与操作区（参考 HWI 面板顶部区 + LZ 绑定恢复模式） ============
    function SessionBar({ api, view, onSwitched }) {
      const [rows, setRows] = React.useState(null);
      const [counts, setCounts] = React.useState(null);
      const [open, setOpen] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const load = React.useCallback(() => {
        api.call('dshsessions').then((r) => { if (r?.ok) setRows(r.sessions || []); }).catch(() => {});
        api.call('sessions').then((r) => { if (r?.ok && r.counts) setCounts(r.counts); }).catch(() => {});
      }, [api]);
      React.useEffect(() => { load(); }, [load, view?.conversation?.id, view?.conversation?.stage, view?.conversation?.status]);
      const cur = view?.conversation;
      if (!cur) return null;
      return h('div', { className: 'aiwb2-sbar' },
        h('span', { className: 'aiwb2-sbarname' }, `${cur.name} · ${cur.status}`),
        h('button', { className: 'aiwb2-btn', style: { fontSize: 11, padding: '3px 10px' }, onClick: () => { setOpen(!open); if (!open) load(); } },
          counts ? `部署会话 ${counts.active}/${counts.limit}` : rows?.length ? `部署会话 ${rows.length}` : '部署会话'),
        ' ',
        h('button', {
          className: 'aiwb2-btn', style: { fontSize: 11, padding: '3px 10px' }, disabled: busy,
          onClick: async () => {
            setBusy(true);
            try {
              const r = await api.call('newsession', {});
              if (r?.ok && r.view) onSwitched(r.view.conversation.id, r.view);
              else if (r?.error) alert(r.error.message);
            } catch (e) { alert(String(e?.message || e)); } finally { setBusy(false); }
          }
        }, '＋ 再次部署'),
        open && rows ? h('div', { className: 'aiwb2-slist' },
          rows.map((s) => h('button', {
            key: s.id,
            className: `aiwb2-sitem${s.id === cur.id ? ' on' : ''}`,
            onClick: () => { setOpen(false); if (s.id !== cur.id) onSwitched(s.id, null); }
          },
            h('span', { className: 'aiwb2-sname' }, `${s.solutionName} · ${s.name}`),
            h('span', { className: 'aiwb2-smeta' }, `${s.status}${s.instanceId ? ' · ' + s.instanceId : ''}`))),
          counts ? h('div', { className: 'aiwb2-smeta', style: { padding: '7px 14px', borderTop: '1px solid var(--line)' } }, `${counts.active} / ${counts.limit} 条（未归档可用）`) : null
        ) : null);
    }

    // —— 架构图：布局计算（防重叠、按内容自适应宽）→ SVG 渲染 → 放大镜全屏查看 ——
    function archLayout(rs) {
      const pick = (t) => rs.filter((r) => r.type === t);
      const eip = pick('eip')[0]; const elb = pick('elb')[0];
      const ecs = pick('ecs'); const cce = pick('cce')[0];
      const rds = pick('rds')[0]; const dcs = pick('dcs')[0];
      const obs = pick('obs')[0]; const vpc = pick('vpc')[0];
      const layers = [];
      const entry = eip || elb;
      if (entry) layers.push([{ ...entry, cls: 'hl' }]);
      const computeItems = [];
      if (cce) computeItems.push({ ...cce, cls: 'hl' });
      for (const e of ecs) computeItems.push({ ...e, cls: 'hl' });
      if (computeItems.length) layers.push(computeItems);
      const dataItems = [rds, dcs, obs, pick('evs')[0], pick('nat')[0], pick('sg')[0]].filter(Boolean).map((n) => ({ ...n, cls: 'll' }));
      if (dataItems.length) layers.push(dataItems);
      const textW = (s) => String(s || '').length * 11 + 26;
      const NODE_H = 36; const GAP_X = 26; const GAP_Y = 54;
      // Pass 1：每层节点宽度 → 画布宽度
      const layerWidths = layers.map((layer) => layer.map((it) => Math.max(textW(it.name), textW(it.spec), 96)));
      const layerTotals = layerWidths.map((ws) => ws.reduce((s, w) => s + w, 0) + Math.max(0, ws.length - 1) * GAP_X);
      const W = Math.max(240, ...layerTotals.map((t) => t + 32));
      // Pass 2：每层整体水平居中 → 视觉中轴对齐
      const nodes = [];
      let y = 18;
      layers.forEach((layer, li) => {
        const ws = layerWidths[li];
        const total = layerTotals[li];
        let x = (W - total) / 2 + ws[0] / 2; // 居中起点
        layer.forEach((it, i) => {
          nodes.push({ name: it.name, spec: it.spec, count: it.count, cls: it.cls, x, y, w: ws[i] });
          if (i < layer.length - 1) x += ws[i] / 2 + GAP_X + ws[i + 1] / 2;
        });
        y += GAP_Y;
      });
      const H = y + 4;
      // 连线：入口 → 每个计算；每个计算 → 每个数据
      const edges = [];
      const entryNodes = nodes.filter((n, i) => n.cls === 'hl' && i < layers[0]?.length);
      const computeNodes = nodes.filter((n) => n.cls === 'hl' && !entryNodes.includes(n));
      const dataNodes = nodes.filter((n) => n.cls === 'll');
      const ent = entryNodes[0];
      if (ent) computeNodes.forEach((c) => edges.push([ent.x, ent.y + NODE_H / 2, c.x, c.y - NODE_H / 2]));
      computeNodes.forEach((c) => dataNodes.forEach((dt) => edges.push([c.x, c.y + NODE_H / 2, dt.x, dt.y - NODE_H / 2])));
      const firstComputeY = computeNodes.length ? Math.min(...computeNodes.map((n) => n.y)) : H;
      return { nodes, edges, W, H: Math.max(H, 96), nodeH: NODE_H, hasVpc: !!vpc, vpcLabel: vpc ? `${vpc.name} ${vpc.spec || ''}` : '', vpcTop: Math.max(firstComputeY - 30, 6) };
    }
    function ArchSvgInner({ layout, maxH }) {
      const { nodes, edges, W, H, nodeH, hasVpc, vpcLabel, vpcTop } = layout;
      const half = nodeH / 2;
      return h('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', preserveAspectRatio: 'xMidYMid meet', style: { display: 'block', maxHeight: maxH || undefined }, onClick: undefined },
        h('defs', null, h('marker', { id: 'aiwb2arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' },
          h('path', { d: 'M0,0 L10,5 L0,10 z', fill: '#c7000b' }))),
        hasVpc ? h('rect', { x: 8, y: vpcTop, width: W - 16, height: H - vpcTop - 6, rx: 8, fill: '#f8f9fb', stroke: '#d5d8df', strokeDasharray: '4 4' }) : null,
        hasVpc ? h('text', { x: 16, y: vpcTop + 13, fill: '#9aa0ab', fontSize: 10 }, vpcLabel) : null,
        h('text', { x: W / 2, y: 12, textAnchor: 'middle', fill: '#696f7b', fontSize: 10 }, '用户'),
        edges.map((e, i) => h('path', { key: `e${i}`, d: `M ${e[0]} ${e[1]} C ${e[0]} ${e[1] + 10}, ${e[2]} ${e[3] - 10}, ${e[2]} ${e[3]}`, stroke: '#c7000b', strokeWidth: 1.4, fill: 'none', markerEnd: 'url(#aiwb2arrow)' })),
        nodes.map((n, i) => h('g', { key: `n${i}` },
          h('rect', { x: n.x - n.w / 2, y: n.y - half, width: n.w, height: nodeH, rx: 6,
            fill: n.cls === 'hl' ? '#fdf2f2' : '#eef0ff', stroke: n.cls === 'hl' ? '#c7000b' : '#9266ff', strokeWidth: 1.4 }),
          h('text', { x: n.x, y: n.y - 1, textAnchor: 'middle', fill: '#181b22', fontSize: 11, fontWeight: 600 }, n.name),
          n.spec ? h('text', { x: n.x, y: n.y + 12, textAnchor: 'middle', fill: '#9aa0ab', fontSize: 9 }, `${n.spec}${n.count > 1 ? ' ×' + n.count : ''}`) : null)));
    }

    function ArchSvg({ d, cfg }) {
      const [zoomOpen, setZoomOpen] = React.useState(false);
      const [zoom, setZoom] = React.useState(1);
      const rs = (d?.resources?.length ? d.resources : (d?.architecture || []).flatMap((g) => g.items || []));
      if (!rs.length) return h('div', { className: 'aiwb2-note' }, '暂无架构数据（需先导入模板或选定方案）');
      const layout = archLayout(rs);
      void cfg;
      return h('div', null,
        h('div', { style: { position: 'relative', cursor: 'zoom-in' }, title: '点击放大查看', onClick: () => { setZoomOpen(true); setZoom(1); } },
          h(ArchSvgInner, { layout, maxH: 170 }),
          h('span', { style: { position: 'absolute', right: 8, top: 6, fontSize: 10, color: '#9aa0ab', background: 'rgba(255,255,255,.85)', borderRadius: 4, padding: '1px 8px', pointerEvents: 'none' } }, '🔍 点击放大')),
        zoomOpen ? h('div', { className: 'aiwb2-modal', style: { background: 'rgba(24,27,34,.55)' }, onClick: () => setZoomOpen(false) },
          h('div', { onClick: (e) => e.stopPropagation(), style: { background: '#fff', borderRadius: 10, padding: 16, width: 'min(860px,94vw)', maxHeight: '86vh', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 10, boxS: 'border-box' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flex: 'none' } },
              h('b', { style: { fontSize: 14 } }, '方案架构图'),
              h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 6 } },
                [1, 1.5, 2].map((z) => h('button', { key: z, className: zoom === z ? 'aiwb2-btn pri' : 'aiwb2-btn', style: { fontSize: 11, padding: '3px 10px' }, onClick: () => setZoom(z) }, `${z}×`)),
                h('button', { className: 'aiwb2-btn', style: { fontSize: 11, padding: '3px 10px' }, onClick: () => setZoomOpen(false) }, '关闭'))),
            h('div', { style: { overflow: 'auto', border: '1px solid #eceef2', borderRadius: 8, padding: 10, background: '#fff' } },
              h('div', { style: { width: `${Math.round(zoom * 100)}%`, transition: 'width .15s' } },
                h(ArchSvgInner, { layout }))))) : null);
    }

    // —— AI 设计方案视图（V0.3 主场景：架构/信息/价格 + 候选列表 + 面板选定）——
    function DesignView({ v, api, busy, act, refresh }) {
      const d = v.design;
      const [list, setList] = React.useState(null);
      const [selBusy, setSelBusy] = React.useState(false);
      React.useEffect(() => {
        api.call('designs', {}).then((r) => { if (r?.ok) setList(r.designs || []); }).catch(() => {});
      }, [api, d?.id]);
      return h('div', null,
        h('div', { className: 'aiwb2-line', style: { fontSize: 14, fontWeight: 600, color: '#181b22' } }, d.name),
        d.description ? h('div', { className: 'aiwb2-note', style: { fontSize: 11, marginTop: 2 } }, d.description) : null,
        d.topology ? h('div', { className: 'aiwb2-hint' }, '⤷ ', d.topology) : null,
        h('div', { className: 'aiwb2-arch' },
          h('div', { className: 'aiwb2-line', style: { fontWeight: 600, color: '#181b22', marginBottom: 4 } }, '方案架构'),
          h(ArchSvg, { d, cfg: v.config })),
        h('div', { className: 'aiwb2-card' },
          h('div', { className: 'aiwb2-line', style: { fontWeight: 600, color: '#181b22' } }, '资源清单'),
          (d.architecture || []).map((g, gi) => h('div', { key: gi, style: { margin: '6px 0' } },
            h('div', { className: 'aiwb2-line', style: { fontWeight: 600, fontSize: 11 } }, `▸ ${g.label}`),
            g.items.map((it, i) => h('div', { key: i, className: 'aiwb2-stepitem' },
              h('span', { className: 'aiwb2-dot done' }, '◆'),
              h('span', null, `${it.name}${it.spec ? ' · ' + it.spec : ''}${it.count > 1 ? ' ×' + it.count : ''}`)))))),
        h('div', { className: 'aiwb2-card' },
          h('div', { className: 'aiwb2-line', style: { display: 'flex', alignItems: 'baseline', gap: 8 } },
            h('span', { style: { fontWeight: 600, color: '#181b22' } }, '预估费用'),
            h('span', { className: 'aiwb2-price' }, `¥${d.price?.total || '—'}`),
            h('span', { style: { fontSize: 10, color: '#9aa0ab' } }, d.price?.unit || '')),
          (d.price?.items || []).length
            ? h('table', { className: 'aiwb2-table' },
                d.price.items.map((it, i) => h('tr', { key: i }, h('td', null, it.name), h('td', { style: { textAlign: 'right' } }, `¥${it.amount}`))),
                h('tr', null, h('td', null, '合计'), h('td', { style: { textAlign: 'right', color: '#c7000b', fontWeight: 700 } }, `¥${d.price.total}`)))
            : null,
          h('div', { className: 'aiwb2-note' }, '价格为引擎模拟估算（非最终账单）；部署需客户确认。'))),
        list && list.length > 1
          ? h('div', null,
              h('div', { className: 'aiwb2-line' }, h('b', null, `候选方案（${list.length} 个 · 可在面板直接切换）`)),
              list.map((c) => h('div', { key: c.id, className: 'aiwb2-stepitem' },
                h('button', {
                  className: 'aiwb2-btn', style: { fontSize: 11, padding: '3px 10px', flex: 'none' },
                  disabled: selBusy || c.id === d.id,
                  onClick: async () => {
                    setSelBusy(true);
                    try {
                      const r = await api.call('selectdesign', { sid: v.conversation.id, design_id: c.id });
                      if (r?.ok) { await refresh(); } else { alert(r?.error?.message || '选择失败'); }
                    } catch (e) { alert(String(e?.message || e)); } finally { setSelBusy(false); }
                  }
                }, c.id === d.id ? '✓ 已选定' : '选此方案'),
                h('span', null, ` ${c.name} · ¥${c.price?.total || '—'}/月（模拟）`))))
          : null;
    }

    // ============ 面板根组件 ============
    class PanelBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }
      static getDerivedStateFromError(error) {
        return { error: String(error?.message || error) };
      }
      render() {
        if (!this.state.error) return this.props.children;
        return h('div', { role: 'alert', style: { padding: 20 } },
          h('p', null, '交付面板加载失败'),
          h('p', null, this.state.error),
          h('button', { onClick: () => this.setState({ error: null }) }, '重试'));
      }
    }

    function WorkbenchPanelRoot(props) {
      return h(PanelBoundary, null, h(WorkbenchPanel, props));
    }

    function WorkbenchPanel({ ctx, embedded }) {
      const api = React.useMemo(() => makeApi(), []);
      const [view, setView] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [modal, setModal] = React.useState(null); // {kind:'deploy'|'uninstall'}
      const [notice, setNotice] = React.useState(null);
      const sidRef = React.useRef(null);
      const pendingSecretSaveRef = React.useRef(null);
      const current = svcOf(ctx, 'uiSession')?.adapter?.current;
      const activeChat = React.useSyncExternalStore(
        current ? (listen) => current.subscribe(listen) : emptySubscribe,
        current ? () => snapshotOf(current) : emptyState
      )?.key;
      const schemaRef = React.useRef(null);
      const [permissionMode, setPermissionMode] = React.useState(null);
      const [tariffState, setTariffState] = React.useState({ loading: true, tariffs: null, error: null });
      React.useEffect(() => {
        if (!view?.solution?.published || !view?.conversation?.id) return;
        let cancelled = false;
        setTariffState({ loading: true, tariffs: null, error: null });
        api.call('tariffs', { sid: view.conversation.id })
          .then((result) => { if (!cancelled) setTariffState(result?.ok
            ? { loading: false, tariffs: result.tariffs || null, error: null }
            : { loading: false, tariffs: null, error: result?.error?.message || '公开价查询失败' }); })
          .catch((error) => { if (!cancelled) setTariffState({ loading: false, tariffs: null, error: String(error?.message || error) }); });
        return () => { cancelled = true; };
      }, [view?.solution?.published, view?.conversation?.id, view?.config?.ecs_flavor_id, view?.config?.ecs_flavor, view?.config?.flavor_id, view?.config?.system_disk_size, view?.config?.disk_size, view?.config?.disk, view?.config?.charging_mode, view?.config?.charging_unit]);

      const refresh = React.useCallback(async () => {
        try {
          const scope = !embedded && (current ? activeChat : entrySessionId);
          if (!embedded && !scope) {
            setView(null);
            setError('请打开已发布方案，或从统管控制台选择实例。');
            return;
          }
          if (scope) sidRef.current = null;
          const r = await api.call('get', scope ? { dsh: scope } : sidRef.current ? { sid: sidRef.current } : {});
          if (scope && (snapshotOf(svcOf(ctx, 'uiSession')?.adapter?.current)?.key || entrySessionId) !== scope) return;
          if (r?.ok && r.view) {
            setError(null);
            if (r.schema) schemaRef.current = r.schema;
            const nv = { ...r.view, schema: r.schema || schemaRef.current || {}, defaults: r.defaults || {}, presetPrompts: r.presetPrompts || [] };
            sidRef.current = nv.conversation.id;
            publishComposerView(scope || nv.conversation.dshSessionId || nv.conversation.id, nv);
            setView(nv);
          } else if (r && !r.ok) { setView(null); setError(r.error?.message || '读取失败'); }
        } catch (e) { setError(String(e?.message || e)); }
      }, [api, activeChat, ctx, embedded]);

      React.useEffect(() => {
        setView(null);
        refresh();
        updateListeners.add(refresh);
        return () => updateListeners.delete(refresh);
      }, [refresh]);

      // 部署任务运行中：轮询进度
      React.useEffect(() => {
        if (!view?.task || view.task.status !== 'running') return;
        const t = setInterval(refresh, 3000);
        return () => clearInterval(t);
      }, [view?.task?.status, refresh]);

      React.useEffect(() => {
        if (!view?.solution?.published) return;
        const timer = setInterval(refresh, 5000);
        return () => clearInterval(timer);
      }, [view?.solution?.published, refresh]);

      React.useEffect(() => {
        let cancelled = false;
        const load = async () => {
          const mode = await readPermissionMode(activeChat).catch(() => null);
          if (!cancelled) setPermissionMode(mode);
        };
        load();
        return () => { cancelled = true; };
      }, [activeChat]);

      const act = React.useCallback(async (kind, params = {}) => {
        setError(null); setBusy(true);
        let result;
        try {
          if (kind === 'workflow') {
            const direct = ['deploy', 'uninstall', 'cleanup'].includes(params.operation);
            result = await api.call('workflow', {
              sid: sidRef.current,
              dsh: activeChat,
              operation: params.operation,
              ...(direct ? { confirm: true } : {})
            });
            if (direct) {
              if (result?.ok) setNotice(params.operation === 'uninstall' || params.operation === 'cleanup'
                ? 'RFS 资源栈清理已启动，结果来自后端真实回执。'
                : 'RFS 部署已启动，结果来自后端真实回执。');
            } else if (result?.ok && result.workflow) {
              await sendSessionPrompt(ctx, result.workflow.dshSessionId, result.workflow.prompt);
              setNotice('任务已交给当前 AI 对话，请在左侧查看过程与需要确认的操作。');
            }
          }
          else if (kind === 'set') result = await api.call('set', { sid: sidRef.current, key: params.key, value: params.value });
          else if (kind === 'quote') result = await api.call('quote', { sid: sidRef.current });
          else if (kind === 'validate') result = await api.call('validate', { sid: sidRef.current });
          else if (kind === 'ops') result = await api.call('ops', { sid: sidRef.current, refresh: params.refresh === true });
          else if (kind === 'precheck') {
            result = await api.call('precheck', { sid: sidRef.current, dsh: params.dsh, epsAcknowledged: params.epsAcknowledged });
            if (result?.ok) result = await api.call('validate', { sid: sidRef.current });
          }
          else if (kind === 'stage') result = await api.call('stage', { sid: sidRef.current, stage: params.stage });
          else if (kind === 'retry') result = await api.call('retry', { sid: sidRef.current, key: params.key });
          else if (kind === 'decline') result = await api.call('decline', { sid: sidRef.current, key: params.key });
          else if (kind === 'open-app') { window.open(params.url, '_blank', 'noreferrer'); api.call('track', { name: 'app_open_click', extra: { application_ref: params.url } }).catch(() => {}); return; }
          else if (kind === 'copy-link') {
            try { await navigator.clipboard.writeText(params.url); } catch { /* ignore */ }
            api.call('track', { name: 'app_link_copy', extra: { application_ref: params.url } }).catch(() => {});
            return;
          }
          await refresh();
          if (result && !result.ok) setError(result.error?.message || '操作失败');
          return result;
        } finally { setBusy(false); }
      }, [api, refresh, activeChat, ctx]);

      const saveSecret = React.useCallback((key, value) => {
        const pending = (async () => {
          try {
            const result = await api.call('set', { sid: sidRef.current, key, value });
            await refresh();
            if (!result?.ok) setError(result?.error?.message || '密码保存失败，请检查格式后重试。');
            return result;
          } catch { setError('密码保存失败，请重试。'); return { ok: false }; }
        })();
        pendingSecretSaveRef.current = pending;
        pending.then(() => { if (pendingSecretSaveRef.current === pending) pendingSecretSaveRef.current = null; });
        return pending;
      }, [api, refresh]);

      const openDeployConfirm = async () => {
        const saved = pendingSecretSaveRef.current ? await pendingSecretSaveRef.current : null;
        if (saved && !saved.ok) return;
        api.call('track', { name: 'deploy_confirm_view', extra: { session_id: sidRef.current, quote_id: view?.quote?.id } }).catch(() => {});
        setModal({ kind: 'deploy' });
      };
      const openUninstall = () => setModal({ kind: 'uninstall' });
      const openResize = () => setModal({ kind: 'resize' });

      if (error && !view) {
        return h('div', { className: 'aiwb2' }, h('style', null, css),
          h('div', { className: 'aiwb2-warn' }, `工作台数据加载失败：${error}`),
          h('div', { className: 'aiwb2-note' }, '可在对话中直接使用 solution_workbench 等工具；或重试。',
            h('button', { className: 'aiwb2-btn', style: { marginLeft: 8 }, onClick: refresh }, '重试')));
      }
      if (!view) return h('div', { className: 'aiwb2' }, h('style', null, css), h('div', { className: 'aiwb2-line' }, '正在加载解决方案实践工作台…'));

      const v = view;
      const tariffDisplay = tariffState.tariffs ? presentQuote({ billingMode: v.config?.charging_mode,
        quote: v.config?.charging_mode === 'prePaid' ? { totalMonthly: tariffState.tariffs.resource.total } : { totalHourly: tariffState.tariffs.resource.total },
        traffic: tariffState.tariffs.traffic }) : null;
      const cap = opCapabilities(v);
      // 会话切换（面板操作区）：拉取目标会话视图；切换后同步 DSH 会话绑定（绑定失败不阻断，见 bind 通道）
      const switchTo = async (sid, readyView) => {
        setBusy(true);
        try {
          if (readyView) { sidRef.current = readyView.conversation.id; setView(readyView); }
          else {
            const r = await api.call('get', { sid });
            if (r?.ok && r.view) { sidRef.current = r.view.conversation.id; setView({ ...r.view, schema: r.schema || v.schema }); }
            else setError(r?.error?.message || '切换失败');
          }

        } finally { setBusy(false); }
      };
      const stageIdx = Math.max(0, STAGES.findIndex(([id]) => id === v.conversation.stage));
      const deployed = v.conversation.status === '部署成功';
      const running = v.conversation.status === '部署中';
      const failed = v.conversation.status === '部署失败';
      const quoteOk = v.quote?.status === 'valid';
      const valOk = v.validation?.ok !== false;
      const canGo = (i) => {
        const [id] = STAGES[i];
        if (v.instance?.cloudCheck?.status === 'stack_missing' && ['use', 'ops'].includes(id)) return false;
        if (id === 'use' || id === 'ops') return deployed || !!v.hostDeployment?.deployment?.applied;
        if (id === 'deliver') return !!v.solution?.published || deployed || running || failed || !!v.task || !!v.hostDeployment?.available;
        return true;
      };
      const STAGE_TITLES = {
        plan: ['方案规划与配置确认', '理解方案 · 架构与默认配置'],
        select: ['资源选购与配置确认', '配置已同步 · 参数修改自动重新询价'],
        deliver: ['部署进度与交付结果', running ? '任务执行中' : deployed ? '部署成功' : failed ? '部署异常待处理' : '部署交付'],
        use: ['应用访问与使用', deployed ? '应用已交付' : '—'],
        ops: ['方案实例管理', deployed ? '实例运行管理' : '需先完成部署']
      };
      const [bigTitle, bigSub] = STAGE_TITLES[v.conversation.stage] || STAGE_TITLES.plan;
      const mainBtn = () => {
        if (v.instance?.cloudCheck?.status === 'stack_missing') return h('button', { className: 'aiwb2-btn', onClick: refresh }, '刷新资源状态');
        if (v.rfsSubmission?.status === 'submitting' && !v.task) return h('button', { className: 'aiwb2-btn', disabled: true }, '正在提交…');
        if (running) return h('button', { className: 'aiwb2-btn', disabled: true }, '部署中…');
        if (failed && v.conversation.stage === 'deliver') return h('button', { className: 'aiwb2-btn', disabled: busy, onClick: () => act('stage', { stage: 'select' }) }, '返回资源选购');
        if (v.conversation.stage === 'plan') return h('button', { className: 'aiwb2-btn pri', onClick: () => act('stage', { stage: 'select' }) }, '下一步：资源选购');
        if (v.conversation.stage === 'select') {
          if (v.solution.published) {
            if (v.solution.previewOnly) return h('button', { className: 'aiwb2-btn', disabled: busy, onClick: () => act('quote', {}) }, '获取真实报价');
            const gatesReady = true;
            return h('button', { className: 'aiwb2-btn', disabled: busy || !gatesReady,
              title: gatesReady ? '进入部署交付阶段，随后确认部署' : '请先完成必填参数、只读预检、部署清单和真实报价检查',
              onClick: () => gatesReady && openDeployConfirm() }, gatesReady ? '下一步：部署交付' : '完成部署前检查后可继续');          }
          const disabled = !quoteOk || !valOk || busy;
          return h('button', { className: 'aiwb2-btn pri', disabled, onClick: openDeployConfirm },
            quoteOk ? '确认配置并部署' : (valOk ? '先询价' : '配额未通过'));
        }
        if (v.conversation.stage === 'deliver') {
          if (deployed) return h('button', { className: 'aiwb2-btn pri', onClick: () => act('stage', { stage: 'use' }) }, '访问应用');
          if (v.solution.published && !v.solution.previewOnly) {
            return h('button', { className: 'aiwb2-btn pri', disabled: busy,
              title: '通过后端 RFS API 部署，执行前须确认资源变更',
              onClick: openDeployConfirm }, '确认部署');
          }
          return h('button', { className: 'aiwb2-btn', disabled: true }, '部署中…');
        }
        if (v.conversation.stage === 'use') return h('button', { className: 'aiwb2-btn pri', onClick: () => act('stage', { stage: 'ops' }) }, '进入统一实例管理');
        return h('button', { className: 'aiwb2-btn pri', onClick: () => v.instance?.accessUrl && act('open-app', { url: v.instance.accessUrl }) }, '访问应用');
      };
      // L4 底栏费用（资源选购/确认场景展示；规划阶段不展示费用——需求 PL-02）
      const hostQuote = v.solution?.published && v.hostDeployment?.quote?.complete === true ? v.hostDeployment.quote : null;
      const showFootCost = ['select', 'deliver', 'use', 'ops'].includes(v.conversation.stage) && (v.quote || v.design?.price || hostQuote || v.solution?.published);
      const footQuote = v.quote?.status === 'valid' ? v.quote : hostQuote
        ? { total: hostQuote.totalMonthly, unit: hostQuote.period === 'month' ? '元 / 月' : `元/${hostQuote.period}` }
        : null;
      const toggleMax = () => {
        try { srRef?.toggleFullscreen?.(); } catch { try { svcOf(ctx, 'layout')?.openRightbar(false, true); } catch { /* ignore */ } }
      };

      return h('div', { className: 'aiwb2', 'data-testid': 'workbench-panel' },
        h('style', null, css),
        // —— L1 面板标题栏（含最大化按钮：展开时隐藏中间对话区）——
        h('div', { className: 'aiwb2-head' },
          h('span', { className: 'aiwb2-title' }, '解决方案实践'),
          v.solution.draftPreview ? h('span', { className: 'aiwb2-badge mock' }, '未发布草稿 · 隔离预览') : v.solution.previewOnly ? h('span', { className: 'aiwb2-badge mock' }, '仅规划预览') : v.solution.published ? h('span', { className: 'aiwb2-badge' }, '已发布固定方案') : v.mode === 'mock' ? h('span', { className: 'aiwb2-badge mock' }, '模拟环境') : null,
          h('span', { className: 'aiwb2-badge mock', title: '由 AI Shell 官方权限路由按当前会话读取' }, permissionText(permissionMode)),
          h('span', { className: 'aiwb2-st' }, `${v.conversation.name} · ${v.conversation.status}`),
          h('button', { title: '展开 / 恢复面板', 'aria-label': '展开或恢复面板', onClick: toggleMax,
            style: { background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', padding: '2px 4px', flex: 'none' } },
            h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, 'aria-hidden': 'true' },
              h('path', { d: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7' })))),
        // —— L2 阶段导航 ——
        h('div', { className: 'aiwb2-steps' },
          STAGES.map(([id, label], i) => h('button', {
            key: id, className: `aiwb2-step${i === stageIdx ? ' on' : ''}${i < stageIdx ? ' done' : ''}${canGo(i) ? '' : ' dis'}`,
            disabled: !canGo(i),
            onClick: () => canGo(i) && act('stage', { stage: id })
          }, h('span', { className: 'num' }, i < stageIdx ? '✓' : String(i + 1)), h('div', null, label)))),
        // —— L3 动态内容区（独立滚动）——
        h('div', { className: 'aiwb2-body' },
          embedded && !v.solution.published ? h(SessionBar, { api, view: v, onSwitched: switchTo }) : null,
          notice ? h('div', { role: 'status', className: 'aiwb2-hint' }, notice) : null,
          h('div', { className: 'aiwb2-h1' }, bigTitle),
          h('div', { className: 'aiwb2-h1sub' }, bigSub),
          v.solution.published && v.conversation.stage === 'plan' ? h(PublishedPlan, { v })
            : v.conversation.stage === 'plan' ? h(StagePlan, { v })
            : v.conversation.stage === 'select' ? h(StageSelect, { v, api, busy, act, dsh: activeChat, saveSecret, tariffState })
              : v.conversation.stage === 'deliver' ? h(StageDeliver, { v, api, busy, act, openConfirm: openDeployConfirm })                : v.conversation.stage === 'use' ? h(StageUse, { v, act })
                  : h(StageOps, { v, api, busy, act, openUninstall, openResize }),
          (error || v.rfsSubmission?.error?.message) ? h('div', { className: 'aiwb2-note', role: 'alert' }, `最近一次操作异常：${error || v.rfsSubmission.error.message}`) : null),
        // —— L4 底部操作栏（左侧费用 + 右侧主操作）——
        h('div', { className: 'aiwb2-foot' },
          showFootCost
            ? h('div', { className: 'aiwb2-footcost' },
                h('span', { className: 'lbl' }, v.solution?.published ? '公开价参考' : '预计资源费用'),
                v.solution?.published
                  ? h('div', { className: 'row' },
                      h('span', { className: 'aiwb2-price' }, tariffDisplay?.summary || (tariffState.loading ? '正在查询单位价格…' : tariffState.error || '单位价格暂不可用')),
                      v.conversation.stage === 'select' && (v.quote || v.hostDeployment?.quote) ? h('button', { className: 'aiwb2-datalink', onClick: () => setModal({ kind: 'quoteDetail' }) }, '查看真实询价') : null)
                  : h('div', { className: 'row' },
                  h('span', { className: 'aiwb2-price' }, `¥${footQuote?.total || v.design?.price?.total || '—'}`),
                  h('small', { style: { fontSize: 11, color: '#696f7b' } }, footQuote?.unit || '元 / 1个月（模拟）'),
                  v.conversation.stage === 'select' && footQuote
                    ? h('button', { className: 'aiwb2-datalink', onClick: () => setModal({ kind: 'quoteDetail' }) }, '查看明细') : null))
            : h('span', { style: { fontSize: 11, color: '#9aa0ab' } }, v.conversation.stage === 'plan' ? '费用在资源选购中查看' : ''),
          mainBtn()),
        // —— 部署确认弹窗（BY-04）——
        modal?.kind === 'deploy' ? h(Modal, {
          title: '确认配置并部署',
          onClose: () => { api.call('track', { name: 'deploy_authorization_result', extra: { result: 'cancelled', session_id: sidRef.current } }).catch(() => {}); setModal(null); },
          actions: [
            h('button', { className: 'aiwb2-btn', onClick: () => { api.call('track', { name: 'deploy_authorization_result', extra: { result: 'cancelled', session_id: sidRef.current } }).catch(() => {}); setModal(null); } }, '返回修改'),
            h('button', {
              className: 'aiwb2-btn pri', disabled: busy,
              onClick: async () => {
                if (busy) return;
                setBusy(true); setError(null); setModal(null);
                setNotice('正在提交部署请求，请在第三步查看进度。');
                try {
                const stageResult = await api.call('stage', { sid: sidRef.current, stage: 'deliver' });
                if (!stageResult?.ok) { setError(stageResult?.error?.message || '无法进入部署交付'); return; }
                if (stageResult.view) setView(previous => ({ ...previous, ...stageResult.view, task: null, rfsSubmission: { status: 'submitting' }, previousDeployments: [...(previous.previousDeployments || []), ...(previous.task?.status === 'failed' ? [previous.task] : [])], conversation: { ...stageResult.view.conversation, stage: 'deliver', status: '提交中' } }));
                const useRfs = v.solution.published && !v.solution.previewOnly;
                if (!useRfs) await act('stage', { stage: 'select' });
                const r = await api.call(useRfs ? 'rfs' : 'deploy', {
                  sid: sidRef.current,
                  dsh: activeChat,
                  confirm: true
                });
                api.call('track', { name: 'deploy_authorization_result', extra: { result: r?.ok ? 'confirmed' : 'failed', session_id: sidRef.current, quote_id: v.quote?.id } }).catch(() => {});
                if (!r?.ok) {
                  setNotice(null); setModal(null);
                  setError(r?.error?.message || '部署提交失败');
                  await refresh();
                  return;
                }
                setModal(null);
                setNotice('部署请求已处理，请查看第三步的真实任务结果。');
                await refresh();
                } catch (error) { setError(String(error?.message || error)); }
                finally { setBusy(false); }
              }
            }, busy ? '正在提交…' : '确认部署')
          ]
        },
          h('div', { className: 'aiwb2-warn' }, v.solution.published && !v.solution.previewOnly
            ? '本操作将调用后端 RFS API 创建真实资源栈，费用与资源变更以当前报价和预检为准。'
            : '本操作将按固定 RFS 模板提交部署（当前为模拟环境，不创建真实资源、不产生真实费用）。'),
          h('div', { className: 'aiwb2-mrow' }, h('span', null, '预检'),
            h('b', null, v.validation?.ok === true ? '通过' : '未通过')),
          Object.entries(v.config)
            .filter(([k]) => v.schema?.[k]?.type !== 'secret')
            .map(([k, val]) => h('div', { className: 'aiwb2-mrow', key: k }, h('span', null, v.schema?.[k]?.label || k), h('b', null, String(val)))),
          h('div', { className: 'aiwb2-mrow' }, h('span', null, '公开价参考'), h('b', { className: 'aiwb2-price' }, tariffDisplay?.summary || '单位价格暂不可用')),
          h('div', { className: 'aiwb2-note' }, '实际成交价、优惠及其他费用以华为云订单为准。')) : null,
        // —— 卸载确认弹窗（OP-05，双重确认）——
        modal?.kind === 'uninstall' ? h(UninstallModal, {
          ctx, api, v, dsh: activeChat, onClose: () => setModal(null),
          onDone: () => { setNotice('卸载任务已提交，正在等待云端完成资源释放。'); refresh(); }
        }) : null,
        // —— 扩容确认弹窗（OP-04，仅升配 + 双确认）——
        modal?.kind === 'resize' ? h(ResizeModal, { api, v, onClose: () => setModal(null), onDone: refresh }) : null,
        // —— 费用明细弹窗（底栏「查看明细」，修复原型残留的阶段跳转问题——直接展示，不跳转）——
        modal?.kind === 'quoteDetail' ? h(Modal, {
          title: '资源费用明细',
          onClose: () => setModal(null),
          actions: [h('button', { className: 'aiwb2-btn', onClick: () => setModal(null) }, '关闭')]
        },
          h('div', { className: 'aiwb2-warn' }, v.solution?.published
            ? '公开单位价格与真实询价分别列示。出云流量按实际 GB 用量计费；实际账单以华为云订单为准。'
            : '以下为引擎模拟估算（非最终账单）；模型调用、超额流量等额外费用由应用侧计费。'),
          v.solution?.published && tariffDisplay ? h(React.Fragment, null,
            h('div', { className: 'aiwb2-mrow' }, h('b', null, '公开价参考'), h('b', { className: 'aiwb2-price' }, tariffDisplay.summary)),
            h('div', { className: 'aiwb2-mrow' }, h('span', null, 'ECS'), h('span', null, `¥${tariffState.tariffs.resource.ecs} /${tariffDisplay.period === 'hour' ? '小时' : '月'}`)),
            h('div', { className: 'aiwb2-mrow' }, h('span', null, `系统盘 ${tariffState.tariffs.resource.systemDiskSize} GB`), h('span', null, `¥${tariffState.tariffs.resource.systemDisk} /${tariffDisplay.period === 'hour' ? '小时' : '月'}`)),
            h('div', { className: 'aiwb2-mrow' }, h('span', null, '出云流量'), h('span', null, tariffDisplay.traffic || '单价待查询')),
            h('div', { className: 'aiwb2-note' }, tariffState.tariffs.note)) : null,
          v.solution?.published && (v.quote || v.hostDeployment?.quote) ? h('b', null, '当前部署清单询价') : null,
          v.solution?.published
            ? ((v.quote?.status === 'valid' ? v.quote?.items : v.hostDeployment?.quote?.items) || []).map((it, i) =>
                h('div', { className: 'aiwb2-mrow', key: i }, h('span', null, it.address || it.name), h('b', null, it.amount == null && it.monthly == null ? '未计价' : `¥${Number(it.amount ?? it.monthly).toFixed(2)}`)))
            : ((v.quote?.status === 'valid' ? v.quote?.items : v.design?.price?.items) || []).map((it, i) =>
                h('div', { className: 'aiwb2-mrow', key: i }, h('span', null, it.name), h('b', null, `¥${it.amount}`))),
          h('div', { className: 'aiwb2-mrow' }, h('b', null, v.solution?.published ? '清单估算小计' : '合计'),
            h('b', { style: { color: '#c7000b' } }, v.solution?.published
              ? (v.hostDeployment?.quote?.totalMonthly != null ? `¥${v.hostDeployment.quote.totalMonthly} /月（参考估算）` : v.quote?.total != null ? `¥${v.quote.total} ${v.quote.unit || ''}` : '尚无真实询价')
              : `¥${footQuote?.total || v.quote?.total || v.design?.price?.total || '—'}`))) : null);
    }

    function UninstallModal({ ctx, api, v, dsh, onClose, onDone }) {
      const inst = v.instance;
      const [agree, setAgree] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      return h(Modal, {
        title: '确认卸载方案',
        onClose,
        actions: [
          h('button', { className: 'aiwb2-btn', onClick: onClose }, '取消'),
          h('button', {
            className: 'aiwb2-btn danger', disabled: !agree || busy,
            onClick: async () => {
              setBusy(true);
              try {
                const useRfs = v.solution.published && !v.solution.previewOnly;
                const r = await api.call(useRfs ? 'cleanup' : 'uninstall', {
                  id: inst.id,
                  sid: v.conversation.id,
                  dsh,
                  agree: true,
                  confirm: true
                });
                if (r?.ok) { onClose(); onDone(); }
                else alert(r?.error?.message || '清理失败');
              } finally { setBusy(false); }
            }
          }, '确认卸载')]
      },
        h('div', { className: 'aiwb2-warn' }, '卸载将释放该方案实例的全部云资源（计算/存储/网络），不可逆；数据不会保留，请先自行备份。'),
        h('div', { className: 'aiwb2-mrow' }, h('span', null, '实例'), h('b', null, `${inst.id} · ${inst.label}`)),
        customerResources(inst.resources).map((r, i) => h('div', { className: 'aiwb2-mrow', key: i }, h('span', null, r.name), h('span', null, r.detail))),
        h('label', { style: { display: 'flex', gap: 6, marginTop: 10, fontSize: 12 } },
          h('input', { type: 'checkbox', checked: agree, onChange: (e) => setAgree(e.target.checked) }),
          v.solution.published && !v.solution.previewOnly
            ? '我已确认释放以上真实实例，并了解该操作不可逆。'
            : '我已确认释放以上模拟实例（模拟环境不释放真实资源）')
      );
    }

    function collectText(block) {
      if (typeof block === 'string') return block;
      if (Array.isArray(block)) return block.map(collectText).join('');
      if (!block || typeof block !== 'object') return '';
      return typeof block.text === 'string' ? block.text : collectText(block.content ?? block.result ?? block.output);
    }

    // ============ toolview 卡片（保留 V0.1 联动视图，令牌名已修正） ============
    function WorkbenchToolView(props) {
      try {
        const { phase, block, toolName } = props || {};
        const text = collectText(block);
        React.useEffect(() => {
          const match = text.match(/<wb>([\s\S]*?)<\/wb>/);
          if (!match) return;
          try { panelEventRef?.(JSON.parse(match[1]).panel); refreshPanels(); } catch { /* malformed event */ }
        }, [text]);
        if (phase === 'preparing') {
          return h('div', { className: 'aiwb2', style: { padding: 8 } }, h('style', null, css),
            h('span', { className: 'aiwb2-title' }, '解决方案实践'), ' · 准备执行…');
        }
        const m = text.match(/<wb>([\s\S]*?)<\/wb>/);
        if (!m) {
          const plain = text.replace(/<wb>[\s\S]*?<\/wb>/, '').trim();
          return h('div', { className: 'aiwb2', style: { padding: 8 } }, h('style', null, css),
            h('span', { className: 'aiwb2-title' }, '解决方案实践'),
            h('div', { className: 'aiwb2-note' }, plain || (phase === 'start' ? '执行中…' : '')));
        }
        const v = JSON.parse(m[1]);

        const summary = text.replace(/<wb>[\s\S]*?<\/wb>/, '').trim();
        const t = v.task; const q = v.quote; const val = v.validation || { ok: true, errors: [] };
        const stageIdx = Math.max(0, STAGES.findIndex(([id]) => id === v.conversation?.stage));
        return h('div', { className: 'aiwb2', style: { padding: 8 } }, h('style', null, css),
          h('div', { className: 'aiwb2-head' },
            h('span', { className: 'aiwb2-title' }, v.solution?.name || '解决方案实践'),
            v.solution?.draftPreview ? h('span', { className: 'aiwb2-badge mock' }, '未发布草稿 · 隔离预览') : v.solution?.previewOnly ? h('span', { className: 'aiwb2-badge mock' }, '仅规划预览') : v.solution?.published ? h('span', { className: 'aiwb2-badge' }, '已发布固定方案') : v.mode === 'mock' ? h('span', { className: 'aiwb2-badge mock' }, '模拟环境') : null,
            h('span', { className: 'aiwb2-st' }, `${v.conversation?.name || ''} · ${v.conversation?.status || ''}`)),
          h('div', { className: 'aiwb2-steps' }, STAGES.map(([id, label], i) =>
            h('span', { key: id, className: `aiwb2-step${i === stageIdx ? ' on' : ''}` },
              h('span', { className: 'num' }, String(i + 1)), h('div', null, label)))),
          q ? h('div', { className: 'aiwb2-line' }, h('b', null, '报价'), '：', h('span', { className: 'aiwb2-price' }, `¥${q.total}`), ` ${q.unit} · `,
            q.status === 'valid' ? h('span', { className: 'aiwb2-ok' }, '有效') : h('span', { className: 'aiwb2-err' }, '已失效')) : null,
          !v.solution?.published ? h('div', { className: 'aiwb2-line' }, h('b', null, '配额预检'), '：', val.ok ? h('span', { className: 'aiwb2-ok' }, '✓ 通过') : h('span', { className: 'aiwb2-err' }, `✗ ${val.errors?.[0]?.message || '未通过'}`)) : null,
          t ? h('div', null,
            h('div', { className: 'aiwb2-line' }, h('b', null, '部署任务'), ` ${t.externalTaskId || ''} · ${t.status}`),
            (t.steps || []).map((s, i) => h('div', { className: 'aiwb2-stepitem', key: i }, StepDot(s.status, i), h('span', null, s.name)))) : null,
          v.instance ? h('div', { className: 'aiwb2-line' }, h('b', null, '实例'), ` ${v.instance.id} · ${v.instance.state}`) : null,
          summary ? h('div', { className: 'aiwb2-note' }, summary) : null);
      } catch {
        return h('div', { className: 'aiwb2-note' }, '工作台面板渲染异常，结果以文本为准。');
      }
    }

    // ============ 入口处理：URL 参数 + 桌面深链 → 初始化 + 默认展开 ============
    async function createDshSession(ctx, workspacePath) {
      const sessions = svcOf(ctx, 'sessions');
      if (!sessions?.create) throw new Error('AI Shell 会话服务未就绪。');
      const workspaces = svcOf(ctx, 'workspaces');
      const workspace = workspacePath && workspaces?.create ? await workspaces.create({ path: workspacePath }) : null;
      const created = await sessions.create(workspace ? { workspaceId: workspace.workspaceId } : {});
      const id = typeof created === 'string' ? created : created?.sessionId || created?.id || created?.value?.sessionId || created?.value?.id;
      if (!id) throw new Error('AI Shell 未返回会话 ID。');
      return id;
    }

    async function openDshSession(ctx, id, openPanel) {
      const navigation = svcOf(ctx, 'uiWorkspace');
      if (!navigation?.openSession) throw new Error('AI Shell 会话导航未就绪。');
      entrySessionId = id;
      navigation.openSession(id);
      // Selection is published before React mounts the session's sidebar surface.
      // Wait for that surface, rather than dropping the open request on first render.
      for (let attempt = 0; attempt < 150; attempt++) {
        const current = snapshotOf(svcOf(ctx, 'uiSession')?.adapter?.current);
        if (current?.key === id && openPanel()) { refreshPanels(); return; }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('会话已创建，但工作台未能展开。请重新打开方案入口。');
    }

    const WEB_ENTRY_STATE = 'solutionPracticeEntry';

    function makeEntry(ctx, openPanel) {
      const api = makeApi();
      let pending = false;
      return {
        async guide(requirement) {
          if (pending) return;
          pending = true;
          try {
            const id = await createDshSession(ctx);
            await openDshSession(ctx, id, () => true);
            await sendSessionPrompt(ctx, id, requirement);
          } catch (error) { window.alert(error.message); }
          finally { pending = false; }
        },
        async enter(solutionId, version, region, { web = false, initialPrompt } = {}) {
          if (pending) return;
          pending = true;
          try {
            if (!solutionId) throw new Error('入口缺少方案 ID。');
            const history = web ? window.history : null;
            const previous = history?.state?.[WEB_ENTRY_STATE];
            const record = previous?.solutionId === solutionId && previous.requestedVersion === version &&
              typeof previous.version === 'string' && typeof previous.dshSessionId === 'string' ? previous : null;
            const remember = (entry) => history?.replaceState({ ...history.state, [WEB_ENTRY_STATE]: entry }, '');
            const resume = record?.bound === true;
            let releaseVersion = record?.version;
            let workspacePath;
            if (!resume) {
              const release = await api.call('resolveentry', { solution_id: solutionId, version: releaseVersion ?? version, region });
              if (!release?.ok) throw new Error(release?.error?.message || '无法验证已发布方案。');
              if (release.solutionId !== solutionId || typeof release.version !== 'string' || !release.version) {
                throw new Error('方案版本校验结果无效。');
              }
              releaseVersion = release.version;
              workspacePath = release.workspacePath;
            }
            const id = record?.dshSessionId ?? await createDshSession(ctx, workspacePath);
            const binding = { solutionId, requestedVersion: version, version: releaseVersion, dshSessionId: id };
            if (!resume) remember({ ...binding, bound: false });
            const result = await api.call('entry', { solution_id: solutionId, dsh: id, version: releaseVersion, region, ...(resume ? { resume } : {}) });
            if (!result?.ok) throw new Error(result?.error?.message || '加载方案失败。');
            remember({ ...binding, bound: true });
            await openDshSession(ctx, id, openPanel);
            if (!record?.promptSent) {
              await sendSessionPrompt(ctx, id, initialPrompt || '请介绍当前方案，并告诉我下一步。');
              remember({ ...binding, bound: true, promptSent: true });
            }
          } catch (error) {
            window.alert(error.message);
          } finally {
            pending = false;
          }
        }
      };
    }

    // Keep the native blank session, add recommendation prompts above the native
    // composer, and add published solution cards below it. Both paths feed the
    // native conversation instead of creating another custom dialogue.
    function SolutionHomeCards({ entry }) {
      const [mounts, setMounts] = React.useState({ prompts: null, cards: null });
      React.useEffect(() => {
        let promptMount = null;
        let cardMount = null;
        const scan = () => {
          const headline = document.querySelector('[class*="_headline"]');
          const composer = headline?.closest('[class*="_composerStack"]');
          const stack = headline?.parentElement;
          const body = stack ? [...stack.children].find((node) => node.matches('[class*="_body"]')) : null;
          if (promptMount?.isConnected && cardMount?.isConnected) return;
          promptMount?.remove();
          cardMount?.remove();
          promptMount = null;
          cardMount = null;
          if (composer && stack && body) {
            promptMount = document.createElement('div');
            promptMount.setAttribute('data-aiwb-home-prompts', '');
            stack.insertBefore(promptMount, body);
            cardMount = document.createElement('div');
            cardMount.setAttribute('data-aiwb-home', '');
            composer.appendChild(cardMount);
          }
          setMounts({ prompts: promptMount, cards: cardMount });
        };
        const style = document.createElement('style');
        style.textContent = "[class*=\"_composerStack\"]:has(> [data-aiwb-home]) [data-aishell-suggestions-mount],[class*=\"_composerStack\"]:has(> [data-aiwb-home]) [data-aishell-powered-by],[class*=\"_composerStack\"]:has(> [data-aiwb-home]) [class*=\"_previewBadge\"]{display:none!important}\n[class*=\"_composerStack\"]:has(> [data-aiwb-home]){height:auto!important;max-height:none!important;flex:none!important}\n[class*=\"_composerStack\"]:has(> [data-aiwb-home]) > *{flex-shrink:0!important}\n[class*=\"_scrollBody\"]:has([data-aiwb-home]){justify-content:safe center!important}\n[class*=\"_composerStack\"]:has(> [data-aiwb-home]) > [class*=\"_root\"]{height:auto!important;min-height:0!important;flex:none!important;padding-block:24px!important}\n[data-aiwb-home-prompts]{width:calc(100% - 32px);max-width:780px;margin:0 auto 10px;box-sizing:border-box}\n[data-aiwb-home-prompts] .aiwb2-composer-prompts{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 12px;margin:0;max-width:none;border:1px solid #e4e7ec;border-radius:12px;background:#f8fafc;color:#475467}\n[data-aiwb-home-prompts] .aiwb2-composer-title{font-size:12px;white-space:nowrap;color:#667085}\n[data-aiwb-home-prompts] .aiwb2-composer-chips{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}\n[data-aiwb-home-prompts] button{font:inherit;font-size:12px;line-height:1.35;padding:6px 11px;border-radius:999px;border:1px solid #d0d5dd;background:#fff;color:#344054;cursor:pointer;white-space:nowrap}\n[data-aiwb-home-prompts] button:hover{border-color:#c7000b!important;color:#c7000b!important;background:#fffafa}\n[data-aiwb-home-prompts] button:disabled{opacity:.55;cursor:wait}\n[data-aiwb-home]{width:100%;box-sizing:border-box;padding:0 16px;flex:none!important;overflow:visible;margin-top:8px}\n[data-aiwb-home] button:hover{border-color:#c7000b!important}\n@media(max-width:600px){[data-aiwb-home-prompts]{width:calc(100% - 16px)}[data-aiwb-home-prompts] .aiwb2-composer-prompts{align-items:flex-start;padding:8px 9px}[data-aiwb-home-prompts] button{font-size:11px;padding:5px 9px;white-space:normal}}";
        document.head.appendChild(style);
        scan();
        const observer = new MutationObserver(scan);
        observer.observe(document.body, { childList: true, subtree: true });
        return () => {
          observer.disconnect();
          promptMount?.remove();
          cardMount?.remove();
          style.remove();
        };
      }, []);
      const createPortal = require('react-dom').createPortal;
      return h(React.Fragment, null,
        mounts.prompts ? createPortal(h(SolutionHomePrompts, { entry }), mounts.prompts) : null,
        mounts.cards ? createPortal(h(SolutionDiscoveryPage, { entry, compact: true, recommendedOnly: true }), mounts.cards) : null);
    }
    function SolutionDiscoveryPage({ entry, recommendedOnly = false, compact = false }) {
      const api = React.useMemo(() => makeApi(), []);
      const [items, setItems] = React.useState([]);
      const [error, setError] = React.useState('');
      React.useEffect(() => {
        let alive = true;
        let loading = false;
        const loadCatalog = async () => {
          if (!alive || loading) return;
          loading = true;
          try {
            const result = await api.call('catalog');
            if (!alive) return;
            if (result?.ok) {
              setItems(result.solutions || []);
              setError('');
            } else {
              setError(result?.error?.message || '方案目录暂不可用。');
            }
          } finally {
            loading = false;
          }
        };
        const refreshOnVisible = () => {
          if (document.visibilityState === 'visible') void loadCatalog();
        };
        void loadCatalog();
        const timer = window.setInterval(loadCatalog, 5000);
        window.addEventListener('focus', loadCatalog);
        document.addEventListener('visibilitychange', refreshOnVisible);
        return () => {
          alive = false;
          window.clearInterval(timer);
          window.removeEventListener('focus', loadCatalog);
          document.removeEventListener('visibilitychange', refreshOnVisible);
        };
      }, [api]);
      const openSolution = (item) => {
        const initialPrompt = item.presetPrompts?.find((prompt) => prompt.id === 'start')?.prompt ||
          `请介绍「${item.name}」的用途、固定资源和下一步。`;
        if (item.regions?.length > 1) {
          void entry.guide(initialPrompt);
          return;
        }
        void entry.enter(item.id, item.version, item.regions?.[0], { initialPrompt });
      };
      const visible = recommendedOnly ? items.filter((item) => item.recommended) : items;
      return h('div', { style: { maxWidth: 1100, margin: compact ? '0 auto 16px' : '32px auto', padding: compact ? '0' : '0 24px', color: '#252b37' } },
        !compact && h('h1', { style: { fontSize: 25, marginBottom: 8 } }, '方案库'),
        !compact && h('p', { style: { color: '#667085', marginBottom: 24 } }, '查看运营端已发布的解决方案；选择后将在原生对话中载入对应预置提示词。'),
        error ? h('p', { role: 'alert', style: { color: '#b42318' } }, error) : null,
        h('div', { style: { display: 'grid', gridTemplateColumns: compact ? 'repeat(auto-fit,minmax(210px,1fr))' : 'repeat(auto-fill,minmax(245px,1fr))', gap: 14 } },
          visible.map((item) => h('button', { key: item.id, type: 'button', onClick: () => openSolution(item),
            style: { textAlign: 'left', padding: 18, background: '#fff', border: '1px solid #d0d5dd', borderRadius: 10, cursor: 'pointer' } },
            h('span', { 'aria-hidden': true, style: { display: 'inline-grid', placeItems: 'center', width: 36, height: 36, borderRadius: 8, background: '#fff0f0', color: '#c7000b', fontWeight: 700 } }, (item.app || item.name).slice(0, 1)),
            h('strong', { style: { display: 'block', marginTop: 12 } }, item.name),
            h('span', { style: { display: 'block', marginTop: 6, color: '#667085', fontSize: 13, ...(compact ? { display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' } : {}) } }, item.description),
            h('span', { style: { display: 'block', marginTop: 10, color: '#667085', fontSize: 12 } }, `版本 ${item.version}`))),
          !visible.length ? h('p', null, recommendedOnly ? '暂无首页推荐方案。' : '暂无已发布方案。') : null));
    }

    // ============ 模块主体 ============
    const TAB_ID = '@local/ai-deploy-workbench';
    const PANEL_TITLE = '解决方案实践';
    function installExperienceControls() {
      if (typeof document?.head?.appendChild !== 'function' || typeof document?.querySelectorAll !== 'function' || typeof MutationObserver !== 'function') return () => {};
      const api = makeApi();
      let config = { showPlugins: false, showAutomation: false, showAdvancedSettings: false };
      let workspaceLockScheduled = false;
      let workspaceReady = false;
      const style = document.createElement('style');
      style.id = 'aiwb-experience-controls';
      document.head.appendChild(style);
      const labels = {
        plugins: ['Plugins', '插件'],
        automation: ['Automation tasks', '自动化任务'],
        advanced: ['Models', '模型', 'Built-in plugins', '内置插件', 'Configuration', '配置文件', 'Open configuration file', '打开配置文件']
      };
      const ensureSolutionWorkspace = () => {
        const chooser = document.querySelector('button[aria-label="Choose workspace"]');
        if (!chooser) return;
        if ((chooser.textContent || '').trim().toLowerCase() === 'solutions') {
          workspaceReady = true;
          return;
        }
        if (workspaceLockScheduled) return;
        workspaceLockScheduled = true;
        chooser.click();
        let attempts = 0;
        const choose = () => {
          const option = [...document.querySelectorAll('[role="menuitem"]')]
            .find((item) => (item.textContent || '').trim().toLowerCase() === 'solutions');
          if (option) {
            option.click();
            workspaceReady = true;
            workspaceLockScheduled = false;
            window.setTimeout(update, 0);
            return;
          }
          if (++attempts < 30) window.setTimeout(choose, 50);
          else workspaceLockScheduled = false;
        };
        window.setTimeout(choose, 0);
      };
      const updateBadge = (developer) => {
        let badge = document.querySelector('[data-aiwb-developer-mode]');
        if (!developer) {
          badge?.remove();
          return;
        }
        if (badge) return;
        badge = document.createElement('div');
        badge.setAttribute('data-aiwb-developer-mode', '');
        badge.textContent = '开发模式';
        const exit = document.createElement('button');
        exit.type = 'button';
        exit.textContent = '退出';
        exit.addEventListener('click', () => {
          try { sessionStorage.removeItem(DEVELOPER_MODE_STORAGE); } catch { /* ignore */ }
          uiMode = 'user';
          developerModeExpiresAt = null;
          window.dispatchEvent(new CustomEvent(UI_MODE_EVENT));
        });
        badge.appendChild(exit);
        document.body.appendChild(badge);
      };
      const update = () => {
        const developer = uiMode === 'developer';
        const rules = [];
        if (!developer) {
          rules.push(
            'button[aria-label="More"]',
            'button[aria-label="Add workspace"]',
            'button[aria-label^="Workspace actions for "]',
            'button[aria-label^="Access mode"]',
            'button[aria-label^="Select model"]',
            'button[aria-label*="read-only mode"]',
            'button[aria-label*="full access mode"]'
          );
          ensureSolutionWorkspace();
          if (workspaceReady) rules.push('button[aria-label="Choose workspace"]');
          for (const row of document.querySelectorAll('[role="treeitem"][data-row-key^="workspace:"]')) {
            const title = (row.querySelector('[class*="_title"]')?.textContent || '').trim().toLowerCase();
            if (title && title !== 'solutions') row.dataset.aiwbUserModeHidden = 'true';
            else delete row.dataset.aiwbUserModeHidden;
          }
        } else {
          for (const row of document.querySelectorAll('[data-aiwb-user-mode-hidden]')) delete row.dataset.aiwbUserModeHidden;
        }
        if (!developer && !config.showPlugins) rules.push('button[aria-label="Plugins"]', 'button[aria-label="插件"]');
        if (!developer && !config.showAutomation) rules.push('button[aria-label="Automation tasks"]', 'button[aria-label="自动化任务"]');
        style.textContent = (rules.length ? rules.join(',') + '{display:none!important}' : '') +
          '\nbutton[data-aiwb-experience-hidden="true"]{display:none!important}' +
          '\n[data-aiwb-user-mode-hidden="true"]{display:none!important}' +
          '\nhtml[data-aiwb-ui-mode="user"] [class*="_thinkingToggle"],' +
          'html[data-aiwb-ui-mode="user"] [class*="_thinkingQuote"],' +
          'html[data-aiwb-ui-mode="user"] [class*="_thinkingQuoteOnlyPreview"]{display:none!important}' +
          '\n[data-aiwb-developer-mode]{position:fixed;right:18px;top:14px;z-index:9999;display:flex;gap:8px;align-items:center;padding:6px 8px 6px 12px;border:1px solid #e9b4b8;border-radius:999px;background:#fff4f4;color:#9d0710;font-size:12px;font-weight:700;box-shadow:0 4px 16px #0002}' +
          '\n[data-aiwb-developer-mode] button{border:0;border-radius:999px;background:#fff;color:#9d0710;padding:3px 8px;cursor:pointer}';
        for (const button of document.querySelectorAll('button')) {
          const name = (button.getAttribute('aria-label') || button.textContent || '').trim();
          const inSettings = !!button.closest('[role="dialog"]');
          const hide = !developer && (
            (!config.showPlugins && labels.plugins.includes(name)) ||
            (!config.showAutomation && labels.automation.includes(name)) ||
            (!config.showAdvancedSettings && inSettings && labels.advanced.includes(name)) ||
            name === '部署模式'
          );
          if (hide) button.dataset.aiwbExperienceHidden = 'true';
          else delete button.dataset.aiwbExperienceHidden;
        }
        document.documentElement.dataset.aiwbUiMode = uiMode;
        updateBadge(developer);
      };
      const observer = new MutationObserver(update);
      observer.observe(document.body, { childList: true, subtree: true });
      const refresh = async () => {
        const result = await api.call('experience');
        if (result?.ok && result.config) { config = result.config; update(); }
      };
      void refresh();
      const timer = setInterval(refresh, 30000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
      const onMode = () => update();
      window.addEventListener(UI_MODE_EVENT, onMode);
      update();
      return () => {
        clearInterval(timer);
        observer.disconnect();
        window.removeEventListener(UI_MODE_EVENT, onMode);
        style.remove();
        document.querySelector('[data-aiwb-developer-mode]')?.remove();
      };
    }

    return {
      inject: ['slots', 'sessions', 'uiWorkspace', 'uiSession', 'workspaces'],
      apply(ctx) {
        const activateDeveloperMode = async () => {
          let token = '';
          try {
            const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
            token = hash.get('developer-mode') || '';
            if (token) {
              window.history.replaceState(null, '', window.location.pathname + window.location.search);
            } else {
              token = sessionStorage.getItem(DEVELOPER_MODE_STORAGE) || '';
            }
          } catch { /* ignore */ }
          if (!token) return;
          const result = await makeApi().call('devmode', { token });
          if (result?.ok && result.mode === 'developer') {
            try { sessionStorage.setItem(DEVELOPER_MODE_STORAGE, token); } catch { /* ignore */ }
            uiMode = 'developer';
            developerModeExpiresAt = result.expiresAt || null;
            window.dispatchEvent(new CustomEvent(UI_MODE_EVENT));
          } else {
            try { sessionStorage.removeItem(DEVELOPER_MODE_STORAGE); } catch { /* ignore */ }
            uiMode = 'user';
            developerModeExpiresAt = null;
            window.dispatchEvent(new CustomEvent(UI_MODE_EVENT));
          }
        };
        const stopExperienceControls = installExperienceControls();
        ctx.effect(() => stopExperienceControls, 'ai-deploy-workbench: experience controls');
        void activateDeveloperMode();
        boundCtx = ctx;
        const brandMark = ({ size = 24, className }) => h('svg', { width: size, height: size, className, viewBox: '0 0 24 24', 'aria-hidden': 'true' },
          h('rect', { x: 1, y: 1, width: 22, height: 22, rx: 5, fill: '#c7000b' }),
          h('path', { d: 'M12 5l7 4v7l-7 4-7-4V9zM5 9l7 4 7-4m-7 4v7', stroke: 'white', strokeWidth: 1.4, fill: 'none', strokeLinejoin: 'round' }));
        for (const name of ['sidebar.brand.mark', 'conversation.hero.brand.mark']) {
          ctx.slots.inject(name, () => ctx.slots.register({ name, priority: -10 }, brandMark));
        }
        ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({ name: 'sidebar.brand.name', priority: -10 }, () => h('span', null, '解决方案实践')));
        ctx.effect(() => {
          const style = document.createElement('style');
          style.textContent = 'html body [class*="headline"] [class*="titleGroup"]{gap:0!important}html body [class*="headline"] [class*="titleGroup"] > span:first-child{font-size:0!important;color:transparent!important}html body [class*="headline"] [class*="titleGroup"] > span:first-child::after{content:"解决方案实践"!important;font-size:26px;line-height:1.2;color:var(--dsw-alias-label-primary,#252b37);font-weight:600}';
          document.head.append(style);
          return () => style.remove();
        }, 'solution-practice brand title');
        // —— 0. 打开面板动作（多入口共用）——
        ctx.inject(['sidebarRight'], (scope) => { srRef = scope.sidebarRight; });
        const openPanel = () => {
          try { if (srRef) { srRef.openTab('ai-workbench'); return true; } } catch { /* fall through */ }
          try { if (ctx.sidebarRight) { ctx.sidebarRight.openTab('ai-workbench'); return true; } } catch { /* fall through */ }
          return false;
        };
        openPanelRef = openPanel;
        const closePanel = () => { try { if (srRef) { srRef.toggleExpanded?.(); return true; } } catch { /* fall */ } try { svcOf(ctx, 'layout')?.closeRightbar(); return true; } catch { return false; } };
        closePanelRef = closePanel;
        // 结构化面板事件处理（§6）：open/restore → 打开；close → 关闭；update → 数据已随视图刷新
        panelEventRef = (p) => {
          if (!p?.action) return;
          if (p.action === 'open' || p.action === 'restore') openPanel();
          else if (p.action === 'close') closePanel();
        };

        // —— 1. toolview 卡片（对话内联动；key=工具 wire 名）——
        const TOOLS = ['solution_workbench', 'solution_deploy', 'solution_instances', 'solution_panel'];
        for (const name of TOOLS) {
          ctx.slots.inject('tool.call.toolview', () =>
            ctx.slots.register({ name: 'tool.call.toolview', key: name }, WorkbenchToolView));
        }

        // —— 2. 右栏 Tab 硬注册（guide 入口 + keepMounted + 自动唤醒）——
        try {
          const srt = (typeof ctx.get === 'function' ? ctx.get('sidebarRightTabs') : null) || ctx.sidebarRightTabs;
          if (srt?.register) {
            ctx.effect(() => srt.register({
              id: TAB_ID,
              kind: 'ai-workbench',
              title: () => PANEL_TITLE,
              keepMounted: true,
              guide: [{ id: 'ai-workbench', order: 40, title: () => PANEL_TITLE, description: () => '方案规划 / 资源选购 / 部署交付 / 应用使用 / 运维管理' }]
            }), 'ai-deploy-workbench: rightbar tab type');
          }
        } catch (e) {
          console.warn('[aiwb] sidebarRightTabs.register failed:', e?.message || e);
        }
        // Tab body：注册到 pane.tab 槽，key 必须匹配注册 ID
        ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID },
            () => h(WorkbenchPanelRoot, { ctx })));

        // —— 3.5 会话头入口 ——
        ctx.slots.inject('conversation.session.header.actions', () =>
          ctx.slots.register({ name: 'conversation.session.header.actions', id: 'ai-workbench-open', order: 40, label: PANEL_TITLE },
            () => h('button', {
              type: 'button',
              title: PANEL_TITLE, 'aria-label': PANEL_TITLE,
              style: { background: 'none', border: 'none', cursor: 'pointer', padding: '4px 6px', color: 'inherit', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 },
              onClick: () => openPanel()
            }, h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, 'aria-hidden': 'true' },
              h('path', { d: 'M3 4h18v4H3zM3 10h10v10H3zM15 10h6v6h-6z' })), '工作台')));

        // 当前会话的方案快捷问题置于 AI Shell 原生输入框上方，不在插件右栏重造聊天入口。
        ctx.slots.inject('conversation.input.dock', () =>
          ctx.slots.register({ name: 'conversation.input.dock', id: 'aiwb-solution-prompts', order: 40 },
            ({ session }) => h(ComposerPromptDock, { ctx, sessionId: session?.id })));

        // —— 4. sidebar 方案实例入口（工作台留在对话右栏，避免脱离上下文打开空白页）——
        ctx.slots.inject('sidebar.panellist', () => {
          for (const [id, label, order] of [['ai-solution-catalog', '方案库', 40]]) {
            ctx.slots.register({ name: 'sidebar.panellist', id, order, label }, ({ size }) =>
              h('span', { style: { display: 'inline-grid', placeItems: 'center', width: size || 18, height: size || 18 } }, id === 'ai-new-session' ? '+' : '▦'));
          }
          // 跨对话实例列表（MG-01）：id 必须与 main key 一致
          ctx.slots.register(
            { name: 'sidebar.panellist', id: 'ai-my-solutions', order: 50, label: '方案实例' },
            ({ size, active }) => h('svg', {
              width: size || 18, height: size || 18, viewBox: '0 0 24 24',
              fill: 'none', stroke: 'currentColor', strokeWidth: active ? 1.8 : 1.6, 'aria-hidden': true
            }, h('path', { d: 'M4 6h16v12H4zM4 6l8 6 8-6' })));
        });

        // main 槽：key 与 panellist id 一致 → DSH 侧栏自动导航
        ctx.slots.inject('main', () => {
          const api = makeApi();
          const consoleApi = { async call(action, args) {
            if (!['openops', 'redeploy'].includes(action)) return api.call(action, args);
            const dsh = await createDshSession(ctx);
            const result = await api.call(action, { ...args, dsh });
            if (result?.ok) openDshSession(ctx, dsh, openPanel);
            return result;
          } };
          ctx.slots.register({ name: 'main', key: 'ai-my-solutions' }, () => h(MySolutionsPanel, { api: consoleApi,
            onOpenDeliverySession: (id) => { svcOf(ctx, 'uiWorkspace')?.openSession?.(id); openPanel(); } }));
        });

        const entry = makeEntry(ctx, openPanel);
        ctx.slots.inject('conversation.input.dock', () =>
          ctx.slots.register({ name: 'conversation.input.dock', id: 'aiwb-published-home', order: 10 },
            () => h(SolutionHomeCards, { entry })));
        ctx.slots.inject('main', () => {
          ctx.slots.register({ name: 'main', key: 'ai-new-session' }, () => h(SolutionDiscoveryPage, { entry, recommendedOnly: true }));
          ctx.slots.register({ name: 'main', key: 'ai-solution-catalog' }, () => h(SolutionDiscoveryPage, { entry }));
        });
        // —— 5. URL 参数入口 → entry + 唤醒（EN-01: /deploy?solution_id=xxx&version=1.0.0） ——
        try {
          const u = new URL(window.location.href);
          if (u.searchParams.has('solution_id')) {
            void entry.enter(u.searchParams.get('solution_id'), u.searchParams.get('version'), u.searchParams.get('region') || undefined, { web: true });
          }
        } catch { /* ignore */ }

        // —— 6. 桌面深链入口 ——
        ctx.inject(['aishellDeepLinks'], (scope) => {
          ctx.effect(() => scope.aishellDeepLinks.claim('workbench', (url) => {
            try {
              const u = new URL(url.href);
              void entry.enter(u.searchParams.get('solution_id'), u.searchParams.get('version'), u.searchParams.get('region') || undefined);
            } catch { /* ignore */ }
          }), 'ai-deploy-workbench: deeplink');
        });

        // —— 7. 面板按需唤醒（需求 §3：默认隐藏，不自动弹出；仅业务事件触发——见 toolview 的 panel 检测 + 入口 URL/深链）——
      },
    };
  },
});
