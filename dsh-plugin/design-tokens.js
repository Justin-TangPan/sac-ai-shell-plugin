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

export const TOKENS = {
  red: '#c7000b',   // 主操作（华为红）
  ink: '#20242c',   // 主文字
  mut: '#687381',   // 次文字
  line: '#e3e6eb',  // 分割线/边框
  soft: '#f5f6f8',  // 辅助背景
  blue: '#3d63d8',  // 导航/链接选中
  green: '#16834d'  // 成功状态
};

export const FONT = "14px/1.55 'Microsoft YaHei','PingFang SC',Arial,sans-serif";

export function buildCSS() {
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

/* ===== L4 底栏 ===== */
.aiwb2-foot{border-top:1px solid var(--line);padding:14px 22px;background:#fff;display:flex;align-items:center;gap:16px;flex-wrap:wrap;flex:none}
.aiwb2-foot .aiwb2-btn.pri{margin-left:auto}
.aiwb2-footcost{display:flex;flex-direction:column;line-height:1.2}
.aiwb2-footcost .lbl{font-size:11px;color:var(--mut)}
.aiwb2-footcost .row{display:flex;align-items:baseline;gap:6px}

/* ===== 杂项（令牌换新） ===== */
.aiwb2-note{font-size:11px;color:var(--mut);margin-top:10px}
.aiwb2-code{font-family:ui-monospace,monospace;font-size:12px;background:var(--soft);border-radius:3px;padding:3px 8px;color:#47505e}
.aiwb2-ok{color:var(--green);font-weight:600}
.aiwb2-warn{color:#9e5a10;background:#fff5e9;border:1px solid #f4d5ae;border-radius:4px;padding:10px 12px;display:block;margin:8px 0;font-size:12px}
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
  .aiwb2-foot .aiwb2-btn.pri{margin-left:0;width:100%}
  .aiwb2-btn{padding:7px 14px;font-size:12px}
  .aiwb2-btn.pri{padding:9px 16px}
}
`;
}
