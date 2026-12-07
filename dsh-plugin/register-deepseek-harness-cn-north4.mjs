import { readFile } from 'node:fs/promises';
import { createCatalog } from './catalog.js';
import { importManagedTemplate } from './managed-assets.js';

const bytes = await readFile('../candidates/deepseek-harness-cn-north4/deploying-deepseek-harness_v1.tf');
const managed = await importManagedTemplate({ dir: '../.sac-web/catalog', name: 'deploying-deepseek-harness_v1.tf', bytes });

const catalog = createCatalog({ dir: '../.sac-web/catalog' });
const draft = {
  id: 'deepseek-harness',
  version: '1.0.0',
  name: 'DeepSeek Harness 部署',
  app: 'DeepSeek Harness',
  description: '部署具备公网 WebUI 的 DeepSeek Harness 工作台，区域固定 cn-north-4。',
  category: 'AI 应用开发',
  usage: '部署后通过 Terraform Output「访问入口」打开 DeepSeek Harness Web 界面。',
  prompt: '你是 DeepSeek Harness 交付助手。请读取当前已发布方案，展示固定资源架构与访问方式，帮助用户完成配置、询价、部署、应用访问和运维管理。',
  skill: 'DeepSeek Harness 固定方案：支持公网 WebUI，访问地址以 Terraform Outputs 为准。区域 cn-north-4。',
  epsVar: 'none',
  previewOnly: false,
  presetPrompts: [
    { id: 'understand', label: '了解方案', prompt: '请介绍当前 DeepSeek Harness 方案的用途、资源架构和公开访问方式。', stages: ['plan'] },
    { id: 'quote', label: '获取真实报价', prompt: '请按当前配置执行真实询价和预检，不部署。', stages: ['select'] }
  ],
  userVariables: [
    'ecs_name',
    'ecs_flavor_id',
    'ecs_password',
    'system_disk_size',
    'eip_size',
    'charging_mode',
    'charging_period'
  ],
  output: '访问入口',
  templateUrl: managed.templateUrl,
  checksum: managed.checksum,
  owner: 'solution-practice',
  detailUrl: '',
  docs: '',
  visibility: 'public',
  recommended: true,
  displayOrder: 1,
  changelog: '接入 DeepSeek Harness cn-north-4 本地模板',
  entryParams: '',
  bom: [],
  regions: [],
  delivery: {
    nodeMapping: [],
    stateMapping: {},
    healthCheck: { enabled: false, type: '', urlTemplate: '' },
    exceptionPolicy: {},
    capability: { monitor: false, logs: false, resize: false, uninstall: true },
    supportTicket: ''
  }
};

await catalog.save(draft);
await catalog.publish('deepseek-harness', 'admin');

for (const row of await catalog.list()) {
  if (row.id === 'n8n' && row.activeVersion) await catalog.offline('n8n', 'admin');
}

console.log(JSON.stringify({
  id: 'deepseek-harness',
  version: '1.0.0',
  checksum: managed.checksum,
  n8nOfflined: true
}, null, 2));
