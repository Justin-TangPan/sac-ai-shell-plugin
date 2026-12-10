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

export function createMySolutionsPanel(React, h) {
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
