// solutions.js — 方案资产注册表（PRD §7 方案资产配置及加载）。
// 单一事实源：内建双方案资产 + assets/solutions/<id>/solution.json 资产包覆盖/扩展加载。
// 新增解决方案 = 新增资产目录（solution.json [+ prompt.md]），不改插件代码。
import fs from 'node:fs';
import path from 'node:path';

const freeze = (x) => (x && typeof x === 'object' ? Object.freeze(x) : x);

export const DSH_ASSET = freeze({
  id: 'sol-dsh',
  name: 'DeepSeek Harness',
  templateId: 'rfs-dsh-single',
  templateName: 'DeepSeek Harness 单机模板',
  assetVersion: 'demo-1',
  topology: '用户 → EIP → Flexus 云服务器（DeepSeek Harness）→ 模型服务（应用侧）',
  summary: '方案团队预置固定 RFS 模板 · AI 不生成或修改资源拓扑',
  description: 'DeepSeek Harness 单机部署：一台 Flexus 云服务器 + 弹性公网 IP + 系统盘，开箱即用的本地 Agent 运行环境；模型服务在应用侧配置。',
  usage: '部署完成后进入应用自身界面完成初始化与模型服务配置（API Key 等）；工作台不收集模型密钥。',
  schema: freeze({
    region: { label: '区域', options: freeze(['华北-北京四', '华东-上海一', '华南-广州', '亚太-新加坡']), default: '华北-北京四' },
    billing: { label: '计费模式', options: freeze(['包年包月', '按需计费']), default: '包年包月' },
    spec: { label: '云服务器', options: freeze(['2核4GB', '4核8GB', '8核16GB', '16核32GB']), default: '2核4GB' },
    disk: { label: '系统盘', options: freeze(['40', '80', '100', '200']), default: '40' },
    band: { label: '公网带宽', options: freeze(['1', '3', '5', '10']), default: '3' },
    term: { label: '购买时长', options: freeze(['1', '3', '6', '12']), default: '1' }
  }),
  defaults: freeze({ region: '华北-北京四', billing: '包年包月', spec: '2核4GB', disk: '40', band: '3', term: '1' }),
  priceRules: freeze({
    compute: freeze({ '2核4GB': 45, '4核8GB': 90, '8核16GB': 180, '16核32GB': 360 }),
    diskPerGb: 0.3, eipPerMbps: 8,
    regionFactor: freeze({ '华北-北京四': 1, '华东-上海一': 1, '华南-广州': 1, '亚太-新加坡': 1.25 })
  }),
  presetPrompts: freeze(['该方案是拿来干什么的？', '费用明细', '查看方案架构', '会不会额外收费？', '当前AI会不会消耗自己的Tokens？', '今天的天气怎么样？'])
});

export const HERMES_ASSET = freeze({
  id: 'sol-hermes',
  name: 'Hermes Agent',
  templateId: 'rfs-hermes-single',
  templateName: 'Hermes Agent 单机模板',
  assetVersion: 'demo-1',
  topology: '用户 → EIP → Flexus 云服务器（Hermes Agent）→ 模型服务（应用侧）',
  summary: '第二接入方案：验证公共工作台能力与方案资产可插拔（PRD §4 多方案验证）',
  description: 'Hermes Agent 单机部署：一台 Flexus 云服务器 + 弹性公网 IP + 系统盘。与 DeepSeek Harness 共用同一工作台插件，仅方案资产不同。',
  usage: '部署完成后进入应用自身界面完成初始化；模型服务在应用侧配置，工作台不收集模型密钥。',
  schema: freeze({
    region: { label: '区域', options: freeze(['华北-北京四', '华东-上海一', '华南-广州']), default: '华北-北京四' },
    billing: { label: '计费模式', options: freeze(['包年包月', '按需计费']), default: '包年包月' },
    spec: { label: '云服务器', options: freeze(['2核4GB', '4核8GB', '8核16GB']), default: '2核4GB' },
    disk: { label: '系统盘', options: freeze(['40', '80', '100']), default: '40' },
    band: { label: '公网带宽', options: freeze(['1', '3', '5', '10']), default: '3' },
    term: { label: '购买时长', options: freeze(['1', '3', '6', '12']), default: '1' }
  }),
  defaults: freeze({ region: '华北-北京四', billing: '包年包月', spec: '2核4GB', disk: '40', band: '3', term: '1' }),
  priceRules: freeze({
    compute: freeze({ '2核4GB': 48, '4核8GB': 95, '8核16GB': 190 }),
    diskPerGb: 0.3, eipPerMbps: 8,
    regionFactor: freeze({ '华北-北京四': 1, '华东-上海一': 1, '华南-广州': 1 })
  }),
  presetPrompts: freeze(['Hermes Agent 能做什么？', '费用明细', '查看方案架构', '会不会额外收费？'])
});

export const BUILTIN_SOLUTIONS = freeze({ [DSH_ASSET.id]: DSH_ASSET, [HERMES_ASSET.id]: HERMES_ASSET });

/** 从资产目录加载方案资产；目录缺失或格式非法时回退内建资产（不阻断插件启动）。 */
export function loadSolutions(assetsDir) {
  const solutions = { ...BUILTIN_SOLUTIONS };
  if (!assetsDir) return solutions;
  try {
    const root = path.join(assetsDir, 'solutions');
    if (!fs.existsSync(root)) return solutions;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(root, entry.name);
      const manifest = path.join(dir, 'solution.json');
      if (!fs.existsSync(manifest)) continue;
      try {
        const asset = JSON.parse(fs.readFileSync(manifest, 'utf8'));
        if (!asset?.id || !asset?.schema || !asset?.defaults) continue;
        const promptFile = path.join(dir, 'prompt.md');
        if (fs.existsSync(promptFile)) asset.promptText = fs.readFileSync(promptFile, 'utf8');
        for (const k of ['schema', 'defaults', 'priceRules', 'presetPrompts']) if (asset[k]) asset[k] = freeze(asset[k]);
        solutions[asset.id] = freeze(asset);
      } catch { /* 单个资产损坏跳过，不影响其他资产 */ }
    }
  } catch { /* 资产目录不可读：使用内建资产 */ }
  return solutions;
}
