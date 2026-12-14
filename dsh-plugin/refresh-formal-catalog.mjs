import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createCatalog } from './catalog.js';

const root = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const catalogDir = path.join(root, '.sac-web', 'catalog');
const catalogFile = path.join(catalogDir, 'catalog.json');
const backupDir = path.join(root, '.sac-web', 'backups');
const formal = [
  {
    id: 'newapi',
    name: 'NewAPI LLM 网关部署',
    app: 'NewAPI',
    category: 'AI 基础设施',
    description: '基于华为云北京四部署 NewAPI LLM 网关，提供统一的模型 API 接入、路由与配额管理能力。固定模板包含 VPC、子网、安全组、弹性公网 IP 和 ECS。',
    usage: '部署完成后访问 ECS 公网地址上的 NewAPI 控制台，按应用初始化说明创建管理员账号并配置模型渠道。',
    templateUrl: 'https://documentation-samples.obs.cn-north-4.myhuaweicloud.com/solution-as-code-publicbucket/solution-as-code-moudle/building-a-newapi-llm-gateway/building-a-newapi-llm-gateway.tf.json',
    output: '说明',
    userVariables: ['vpc_name','security_group_name','ecs_name','ecs_flavor','ecs_password','system_disk_size','bandwidth_size','charging_mode','charging_unit','charging_period'],
    displayOrder: 1
  },
  {
    id: 'deepseek-harness',
    name: 'DeepSeek Harness 部署',
    app: 'DeepSeek Harness',
    category: 'AI 应用开发',
    description: '基于华为云北京四部署 DeepSeek Harness Web 工作台，用于 AI 任务编排、能力验证和方案演示。固定模板包含 VPC、子网、安全组、弹性公网 IP 和 ECS。',
    usage: '部署完成后通过 Terraform Output「访问入口」打开 DeepSeek Harness Web 工作台，并按应用提示完成首次初始化。',
    templateUrl: 'https://documentation-samples.obs.cn-north-4.myhuaweicloud.com/solution-as-code-publicbucket/solution-as-code-moudle/deploy-deepseek-harness/deploying-deepseek-harness.tf',
    output: '访问入口',
    userVariables: ['solution_name','ecs_flavor_id','ecs_password','system_disk_size','eip_size','charging_mode','charging_unit','charging_period'],
    displayOrder: 2
  },
  {
    id: 'hermes-agent',
    name: 'Hermes Agent 部署',
    app: 'Hermes Agent',
    category: 'AI Agent',
    description: '基于华为云北京四部署 Hermes Agent 单机实例，面向个人智能体、持久记忆和任务自动化场景。固定模板包含 VPC、子网、安全组、弹性公网 IP 和 ECS。',
    usage: '部署完成后通过受控 SSH 或 Cloud Shell 登录实例，完成 Hermes Agent 初始化与应用侧模型配置。模板不直接提供应用访问 URL。',
    templateUrl: 'https://documentation-samples.obs.cn-north-4.myhuaweicloud.com/solution-as-code-publicbucket/solution-as-code-moudle/deploying-hermes-agents/deploying-hermes-agent.tf',
    output: 'none',
    userVariables: ['vpc_name','security_group_name','ecs_name','ecs_flavor','ecs_password','system_disk_size','bandwidth_size','charging_mode','charging_unit','charging_period'],
    displayOrder: 3
  }
];

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const nextVersion = (version) => {
  const match = String(version || '').match(/^(\d+)\.(\d+)\.(\d+)$/);
  return match ? `${match[1]}.${match[2]}.${Number(match[3]) + 1}` : '1.0.0';
};
const promptFor = (item) => [
  `你是华为云「${item.name}」解决方案交付助手。`,
  `当前方案使用公开发布的固定 Terraform 模板，区域为华北-北京四，方案标识为 ${item.id}。`,
  '先通过工作台读取方案、参数、资源和输出，再用简洁中文引导用户完成方案规划、资源选购、真实报价、部署交付、应用访问和运维管理。',
  '不得修改模板拓扑或参数白名单。价格、配额、预检、部署、应用健康和实例状态必须以真实宿主结果为准。',
  '部署、变更或卸载前必须展示具体影响并取得明确确认；未知、失败或查询异常时不得宣称为成功。'
].join('');

const catalog = createCatalog({ dir: catalogDir });
const beforeRows = await catalog.list();
const beforeById = new Map(beforeRows.map((row) => [row.id, row]));
await mkdir(backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
await copyFile(catalogFile, path.join(backupDir, `catalog-before-formal-${stamp}.json`));

const results = [];
for (const item of formal) {
  const response = await fetch(item.templateUrl, { redirect:'follow', signal:AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`${item.id}: OBS HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const checksum = hash(bytes);
  const inspected = await catalog.inspectTemplate({ region:'cn-north-4', templateUrl:item.templateUrl });
  const available = new Set(inspected.variables.map((variable) => variable.name));
  for (const variable of item.userVariables) {
    if (!available.has(variable)) throw new Error(`${item.id}: variable not found: ${variable}`);
  }
  const previous = beforeById.get(item.id);
  const version = nextVersion(previous?.activeVersion || previous?.draft?.version);
  const prompt = promptFor(item);
  const draft = {
    id:item.id,
    version,
    name:item.name,
    app:item.app,
    category:item.category,
    description:item.description,
    usage:item.usage,
    prompt,
    skill:`${item.name} 使用华为云北京四固定 Terraform 模板。只允许使用已发布参数白名单；应用访问、健康与运维状态必须来自真实输出和云端查询。`,
    epsVar:'none',
    previewOnly:false,
    presetPrompts:[
      { id:'start', label:'开始配置', prompt:`请介绍「${item.name}」的用途、固定资源架构、必要配置和访问方式，并引导我选择下一步。`, stages:['plan','select','deliver','use','ops'] },
      { id:'precheck', label:'检查与报价', prompt:`请基于「${item.name}」当前配置执行真实配额预检和逐项报价，不创建或变更云资源。`, stages:['select'] },
      { id:'ops', label:'实例运维', prompt:`请查询「${item.name}」当前实例的真实资源、健康、指标和运行状态；任何变更或卸载先说明影响并等待确认。`, stages:['use','ops'] }
    ],
    userVariables:item.userVariables,
    output:item.output,
    templateUrl:item.templateUrl,
    checksum,
    owner:'解决方案实践团队',
    detailUrl:'',
    docs:'',
    visibility:'public',
    recommended:true,
    displayOrder:item.displayOrder,
    changelog:`正式模板来源统一为公开 OBS，并更新方案展示与提示词。`,
    entryParams:'',
    bom:[],
    regions:[{ region:'cn-north-4', templateUrl:item.templateUrl, checksum }],
    delivery:{
      nodeMapping:[],
      stateMapping:{},
      healthCheck:{ enabled:false, type:'', urlTemplate:'' },
      exceptionPolicy:{},
      capability:{ monitor:false, logs:false, resize:false, uninstall:true },
      supportTicket:''
    }
  };
  await catalog.validate(draft);
  await catalog.save(draft);
  const published = await catalog.publish(item.id, 'admin');
  results.push({
    id:item.id,
    name:item.name,
    version:published.activeVersion,
    templateUrl:item.templateUrl,
    checksum,
    resources:inspected.resources.length,
    variables:inspected.variables.length,
    output:item.output
  });
}

const keep = new Set(formal.map((item) => item.id));
const current = JSON.parse(await readFile(catalogFile, 'utf8'));
for (const id of Object.keys(current)) {
  if (!keep.has(id)) {
    delete current[id];
    continue;
  }
  const row = current[id];
  const active = row.activeVersion;
  if (active && row.releases?.[active]) {
    row.releases = { [active]: row.releases[active] };
  }
}
await writeFile(catalogFile + '.tmp', JSON.stringify(current, null, 2), { mode:0o600 });
await rename(catalogFile + '.tmp', catalogFile);
console.log(JSON.stringify({ backup:path.join(backupDir, `catalog-before-formal-${stamp}.json`), retained:[...keep], results }, null, 2));
