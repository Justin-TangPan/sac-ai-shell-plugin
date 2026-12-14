import { readRfsDiagnostics, readInstanceStackState } from './rfs-diagnostics.js';
import { createRfsBridge } from './rfs-bridge.js';
// index.js — Host 半（V0.2）
// 职责：3 个 Agent 工具 + /workbench 人工命令 + /wb 面板命令族（同一引擎 = 单一事实源）
//      + 方案 Prompt 注入（systemPrompt.section）+ V2.6 业务埋点接线 + webServer 兜底 API。
// 业务规则全部在 engine.js；方案资产在 solutions.js + assets/solutions/*。
// 联动契约（user-actions）：一次实现（引擎方法），两个调用方（Agent 工具 / 面板命令）。
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createEngine } from './engine.js';
import { loadSolutions } from './solutions.js';
import { createTelemetry, CLIENT_EVENTS } from './telemetry.js';
import { createCloudApi } from './cloudapi.js';
import { createObsStore } from './obs-store.js';
import { registerWorkbenchSkills } from './skills.js';
import { createCatalog, defaultCatalogDir } from './catalog.js';
import { prepareFixedDeployment, prepareFixedPrecheckWorkspace } from './deployment-assets.js';
import { previewOnlyExecutionGuard, sensitiveFileReadGuard } from './execution-policy.js';
import { readHostDeploymentEvidence } from './host-evidence.js';
import { deriveTerraformPrecheckPlan } from './precheck-plan.js';
import { createNativeReadTool } from './native-tools.js';
import { registerDeployRoute } from './web-entry.js';
import { fixedWorkflow } from './fixed-workflow.js';
import { parameterValueAllowed } from './parameter-schema.js';
import { createRfsDeploymentChannel } from './rfs-channel.js';
import { readRfsDeploymentEvidence, runRfsCleanup, runRfsDeployment } from './rfs-deploy.js';
import { readExperience } from './experience-config.js';
import { lookupTemplateTariffs } from './quote-tariffs.js';
import { probeApplicationEndpoint, summarizeCesMetric } from './instance-diagnostics.js';
import { validateDeveloperModeToken } from './developer-mode.js';

const firstConfigValue = (config, keys) => keys
  .map((key) => config?.[key])
  .find((value) => value !== undefined && value !== null && String(value).trim() !== '');

const pricingInputsOf = (view) => ({
  region: view?.solution?.region || view?.solution?.regions?.[0]?.region || 'cn-north-4',
  flavorId: firstConfigValue(view?.config, ['ecs_flavor_id', 'ecs_flavor', 'flavor_id', 'spec']),
  systemDiskSize: firstConfigValue(view?.config, ['system_disk_size', 'disk_size', 'disk']),
  billingMode: firstConfigValue(view?.config, ['charging_mode', 'billing']) || 'postPaid'
});

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const hostProfileDir = process.env.SAC_DSH_PROFILE_DIR
  || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.aishell'), 'profiles', 'desktop');
const hostResolve = createRequire(path.resolve(hostProfileDir, 'package.json'));

let defineTool = null;
try {
  ({ defineTool } = await import('@deepseek-ai/dsh-tools'));
} catch {
  try { ({ defineTool } = await import(pathToFileURL(hostResolve.resolve('@deepseek-ai/dsh-tools')).href)); }
  catch { /* Standalone contract tests can use a stub registry. */ }
}

export const inject = ['tools', 'commands', 'systemPrompt', 'connection'];

/** 渲染工具结果：摘要行 + <wb>结构化载荷</wb>（视图 + panel 事件；Client 解析后者驱动面板开合，不解析模型文本）。 */
const render = (_args, value) => {
  const text = value?.summary ?? (value?.error ? `错误：${value.error.message}` : JSON.stringify(value));
  const view = value?.view || value?.data?.view;
  const payload = view ? { ...view, ...(value.schema ? { schema: value.schema } : {}), panel: value?.panel || view.panel || null } : null;
  if (payload) return [{ type: 'text', text: `${text}\n<wb>${JSON.stringify(payload).replaceAll('<', '\\u003c')}</wb>` }];
  const { ok, summary, ...data } = value || {};
  return [{ type: 'text', text: Object.keys(data).length ? text + '\n' + JSON.stringify(data) : text }];
};

/** 引擎完整视图 → 面板紧凑视图（不把 trace/messages 全量塞进模型内容）。 */
function compact(v) {
  if (!v) return null;
  return {
    mode: v.mode,
    solution: v.solution,
    conversation: v.conversation,
    config: v.config,
    configLocked: v.configLocked,
    rfsSubmission: v.rfsSubmission || null,
    previousDeployments: v.previousDeployments || [],
    quote: v.quote ? { status: v.quote.status, total: v.quote.total, unit: v.quote.unit, items: v.quote.items, expiresAt: v.quote.expiresAt } : null,
    validation: v.validation,
    task: v.task ? {
      diagnostics: v.task.diagnostics || null, stackName: v.task.stackName || null,
      id: v.task.id, source: v.task.source, submittedAt: v.task.submittedAt, finishedAt: v.task.finishedAt,
      status: v.task.status, currentStep: v.task.currentStep, total: v.task.steps?.length || v.task.total || 0,
      steps: v.task.steps, failCode: v.task.failCode, failMessage: v.task.failMessage,
      externalTaskId: v.task.externalTaskId, stackId: v.task.stackId, repair: v.task.repair,
      events: (v.task.events || []).slice(-12)
    } : null,
    instance: v.instance,
    design: v.design || null
  };
}

const wrap = (r) => {
  if (!r.ok) {
    const view = r.data?.view || r.data || null;
    const payload = r.data && !r.data.view ? r.data : undefined;
    return { ok: false, error: r.error, summary: r.error.message, ...(view ? { view } : {}), ...(payload ? { payload } : {}) };
  }
  const out = { ok: true, ...r.payload };
  if (out.view) out.view = compact(out.view);
  if (!out.summary) {
    const v = r.payload.view;
    out.summary = v
      ? `阶段：${v.conversation.stage}；状态：${v.conversation.status}；配置 ${Object.entries(v.config).map(([key, value]) => key + '=' + value).join('、') || '使用模板默认值'}` +
        (v.quote ? `；报价 ¥${v.quote.total} ${v.quote.unit}（${v.quote.status === 'valid' ? '有效' : '已失效'}）` : '；无有效报价') +
        (v.task ? `；任务 ${v.task.status}${v.task.failCode ? `（${v.task.failCode}）` : ''}` : '') +
        (v.instance ? `；实例 ${v.instance.id}（${v.instance.state}）` : '')
      : '操作完成。';
  }
  return out;
};

function verifiedTerraformBinary(dataFile) {
  if (process.platform !== 'win32') return null;
  const root = path.resolve(path.dirname(dataFile), 'terraform', 'bin');
  const binary = path.join(root, 'terraform.exe');
  let descriptor;
  try {
    if (!fs.statSync(binary).isFile() || fs.realpathSync(binary) !== binary) return null;
    descriptor = fs.openSync(binary, 'r');
    const magic = Buffer.alloc(2);
    if (fs.readSync(descriptor, magic, 0, 2, 0) !== 2 || magic.toString('ascii') !== 'MZ') return null;
    return binary;
  } catch { return null; }
  finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
}

function buildPromptSection(engine, dshSessionId, terraformBinary, experienceFile) {
  const common = '只在用户明确询问解决方案实践时使用 solution_* 工具。普通问答保持原有 Agent 行为。查询历史方案请使用 solution_instances。';
  const concise = readExperience(experienceFile).config.concisePrompt;
  const session = engine.boundSession(dshSessionId);
  if (!session) return [common, concise].filter(Boolean).join('\n');
  const asset = session.release;
  const stage = session.stage || 'plan';
  const includeDeliveryRules = !['plan'].includes(stage);
  return [
    common,
    concise,
    '此对话已关联固定方案业务会话 ' + session.id + '，用 solution_workbench 查看或修改允许的参数。工作台的结构化状态是配置与执行结果的依据。',
    '固定方案只能调整已发布模板允许的参数。禁止改写 Terraform、增删资源拓扑，也不得绕过方案预检、授权和部署通道。',
    '首次从方案链接进入时只展示方案用途、场景、架构和下一步操作；只用 overview 读取面板数据，不展示参数细节。用户明确要求后再进入询价、预检或部署。',
    '',
    includeDeliveryRules && asset ? '固定方案交付口径：真实执行使用华为云 RFS（solution_deploy action=rfs）及宿主审批门禁；部署前必须完成变量校验、资源配额与真实报价，并取得用户明确同意。禁止 Terraform CLI 或通用 OpenAPI 写入绕过 RFS 部署流程。' : '',
    session.instanceId ? '当前会话关联实例 ' + session.instanceId + '。请用 solution_instances action=get 确认实例来源与状态。' : '',
    asset ? '方案 ' + asset.name + '，' + (asset.draftPreview ? '未发布草稿隔离预览版本 ' : '发布版本 ') + asset.assetVersion + '，校验摘要 ' + asset.checksum + '。' : '当前为内置演示方案。',
    includeDeliveryRules && asset?.prompt ? '运营配置的方案说明（服从宿主权限与固定方案约束）：\n' + asset.prompt : '',
    includeDeliveryRules && asset?.skill ? (asset.draftPreview ? '未发布草稿方案专属 Skill 指南' : '已发布的方案专属 Skill 指南') + '（服从宿主权限与固定方案约束）：\n' + asset.skill : ''
  ].filter(Boolean).join('\n');
}

export function apply(ctx, config = {}) {
  registerDeployRoute(ctx);
  const cfg = {
    dataFile: config.dataFile || path.join(os.homedir(), '.aishell', 'ai-deploy-workbench', 'state.json'),
    eventsFile: config.eventsFile || path.join(os.homedir(), '.aishell', 'ai-deploy-workbench', 'events.json'),
    assetsDir: config.assetsDir || path.join(PLUGIN_DIR, 'assets'),
    catalogDir: config.catalogDir || process.env.SAC_CATALOG_DIR || defaultCatalogDir(),
    experienceFile: config.experienceFile || path.join(path.dirname(config.dataFile || path.join(os.homedir(), '.aishell', 'ai-deploy-workbench', 'state.json')), 'experience.json'),
    developerModeFile: config.developerModeFile || process.env.SAC_DEVELOPER_MODE_FILE ||
      path.join(path.dirname(config.dataFile || path.join(os.homedir(), '.aishell', 'ai-deploy-workbench', 'state.json')), 'developer-mode.json'),
    entryWorkspacePath: path.resolve(config.entryWorkspacePath || path.join(path.dirname(config.dataFile || path.join(os.homedir(), '.aishell', 'ai-deploy-workbench', 'state.json')), 'workspaces', 'solutions')),
    stepMs: config.stepMs || 1350,
    quoteTtlMin: config.quoteTtlMin || 30,
    sessionLimit: config.sessionLimit || 100,
    mode: config.mode || 'mock',
    obsBucket: config.obsBucket || 'solution-workbench'
  };
  if (config.draftPreview && (config.credentialsDisabled !== true ||
      !/^[a-z0-9][a-z0-9-]{1,63}$/.test(config.draftPreview.id || '') ||
      !Number.isSafeInteger(config.draftPreview.revision))) {
    throw new Error('草稿预览只能在关闭云凭据的隔离 Host 中运行，并须锁定草稿 ID 与 revision。');
  }
  const solutions = loadSolutions(cfg.assetsDir);
  const catalog = createCatalog({ dir: cfg.catalogDir });
  const telemetry = createTelemetry({ file: config.telemetry === true ? cfg.eventsFile : null });
  const rfsChannel = createRfsDeploymentChannel(config.rfsBridge || null);

  // ============ 真实云适配层（TF-01/TF-02/R1/R6）：凭据经 credentials 服务注入，值不出 Host ============
  let credsRef = null;
  const credentialsDisabled = config.credentialsDisabled === true;
  const nativeCredentialReader = credentialsDisabled ? null : Promise.all([
    '@huaweidevtools/aishell-dsh-credentials-store',
    '@huaweidevtools/aishell-dsh-credentials-store/accounts',
    '@huaweidevtools/aishell-dsh-credentials-store/verify'
  ].map(async (id) => import(pathToFileURL(hostResolve.resolve(id)).href))).then(([native, accounts, verification]) => {
    const store = native.createCredentialsStore();
    return { read: () => accounts.readStoredPair(store), verify: verification.verifyCredentials };
  }).catch(() => null);
  if (!credentialsDisabled) ctx.inject(['credentials'], (scope) => { credsRef = scope.credentials; });
  async function resolveHuaweiCreds() {
    if (credentialsDisabled) return null;
    const nativeReader = await nativeCredentialReader;
    if (nativeReader) return nativeReader.read() || null;
    const creds = credsRef;
    if (!creds?.readRecord) return null;
    try {
      // 华为侧约定：单条记录 aishell-credential 持华为云对（与 credentials-store 一致）
      const rec = await creds.readRecord('aishell-credential');
      if (!rec?.value) return null;
      // 记录值为 base64 JSON bundle（ak/sk/securityToken/e2bKey）
      const json = (() => { try { return JSON.parse(Buffer.from(String(rec.value), 'base64').toString('utf8')); } catch { return null; } })();
      const direct = (() => { try { return JSON.parse(String(rec.value)); } catch { return null; } })();
      const pair = json?.ak ? json : direct?.ak ? direct : (rec.value?.ak ? rec.value : null);
      return pair ? { ak: pair.ak, sk: pair.sk, securityToken: pair.securityToken } : null;
    } catch { return null; }
  }
  const cloud = createCloudApi({ getCredentials: resolveHuaweiCreds, region: 'cn-north-4' });
  const deploymentsRoot = path.join(path.dirname(cfg.dataFile), 'deployments');

  // —— P3 真实预检（固定模板会话）：action=precheck 写证据 prechecks.json；validate 门同步读取（runValidate 为同步签名） ——
  const readPrechecksDoc = (c) => {
    try {
      const dir = path.resolve(deploymentsRoot, String(c.id), 'config-' + Number(c.configVersion || 1));
      return JSON.parse(fs.readFileSync(path.join(dir, 'prechecks.json'), 'utf8'));
    } catch { return null; }
  };
  const precheckGateErrors = (c) => {
    const pc = readPrechecksDoc(c);
    if (!pc) return [{ code: 'PRECHECKS_REQUIRED', message: '尚未执行资源配额检查。', advice: '在资源选购阶段运行「资源配额」后重新校验。' }];
    if (String(pc.solution_id) !== String(c.release.id) || String(pc.release_version) !== String(c.release.version) || Number(pc.config_version) !== Number(c.configVersion || 1)) {
      return [{ code: 'PRECHECKS_STALE', message: '资源配额证据与当前发布版本/配置不一致（配置已变更后须重检）。', advice: '参数变更后重新执行资源配额检查。' }];
    }
    const quotaItems = ['iam_project', 'iam_auth_scope', 'ecs_quota', 'vpc_quota', 'vpc_quota_v3', 'ims_image_quota', 'eip_bandwidth_limit'];
    const quotaScope = pc.scope === 'quota';
    const requiredItems = quotaScope ? quotaItems : null;
    if (pc.plan_digest !== c.release.checksum || !Array.isArray(pc.items) || (quotaScope && !requiredItems.every((name) => pc.items.some((x) => x?.item === name)))
      || pc.all_known !== true || pc.all_pass !== true || pc.items.some((x) => x?.status !== 'pass')) {
      return [{ code: 'PRECHECKS_INVALID', message: '资源配额证据摘要或完整性检查未通过；未知、失败或缺项均不可部署。', advice: '重新执行资源配额检查。' }];
    }
    const unknownItems = (pc.items || []).filter((x) => x?.status === 'unknown').map((x) => x?.item);
    const failItems = (pc.items || []).filter((x) => x?.status === 'fail').map((x) => x?.item);
    const out = [];
    if (unknownItems.length) out.push({ code: 'PRECHECKS_UNKNOWN', message: `存在 ${unknownItems.length} 项未知资源配额检查（${unknownItems.join('、')}）：未知即不可部署（红线）。`, advice: '修复凭据/通道后重新执行资源配额检查。' });
    if (failItems.length) out.push({ code: 'PRECHECKS_FAIL', message: `存在 ${failItems.length} 项未通过资源配额检查（${failItems.join('、')}）。`, advice: '按各项 reason/advice 调整配置或提交配额工单，随后重新检查。' });
    return out;
  };
  // Match the DSH native workbench bridge contract: nested calls use the root
  // executor and do not re-enter the active Agent's model-turn view/log scope.
  const nativeReadTool = createNativeReadTool(ctx.tools?.execute?.bind(ctx.tools), {
    makeId: () => `sac-precheck-${randomBytes(8).toString('hex')}`
  });
  const runFixedPrechecks = async ({ session, epsAcknowledged }) => {
    if (credentialsDisabled) throw new Error('当前独立开发环境未启用华为云凭据，无法执行真实预检。');
    const workspace = path.resolve(deploymentsRoot, String(session.id), 'config-' + Number(session.configVersion || 1));
    if (!fs.existsSync(path.join(workspace, 'solution-manifest.json'))) {
      await prepareFixedPrecheckWorkspace({
        release: session.release,
        configVersion: session.configVersion,
        sessionId: session.id,
        root: deploymentsRoot,
        catalogDir: cfg.catalogDir
      });
    }
    const derived = await deriveTerraformPrecheckPlan({ workspace, release: session.release, config: session.config });
    let authResultPromise;
    const resolveAuth = () => {
      if (!authResultPromise) authResultPromise = nativeReadTool('aishell__auth', {});
      return authResultPromise;
    };
    const nativeCloud = createCloudApi({
      getCredentials: resolveHuaweiCreds, region: derived.region,
      nativeProjects: async () => (await resolveAuth()).projects,
      nativeDomainId: async () => (await resolveAuth()).domainId || null,
      nativeRequest: ({ method, url, headers }) => nativeReadTool('aishell__openapi_request', { method, url, headers })
    });
    const r = await nativeCloud.runPrechecks({ region: derived.region, plan: derived.plan, epsAcknowledged, scope: 'quota' });
    if (derived.unknown.length) {
      r.items.push({ item: 'template_plan', api: 'verified Terraform template parser', status: 'unknown', reason: derived.unknown.join('；'),
        evidence: { checked_at: new Date().toISOString(), api: 'verified Terraform template parser' } });
      r.allKnown = false;
      r.allPass = false;
    } else {
      r.items.push({ item: 'template_plan', api: 'verified Terraform template parser', status: 'pass',
        summary: { region: derived.region, resourceTypes: Object.entries(derived.plan).filter(([, value]) => value && typeof value === 'object' && 'count' in value).map(([key, value]) => `${key}:${value.count}`) },
        evidence: { checked_at: new Date().toISOString(), api: 'verified Terraform template parser' } });
    }
    fs.mkdirSync(workspace, { recursive: true });
    const file = path.join(workspace, 'prechecks.json');
    const doc = {
      precheck_version: 1,
      session_id: session.id, solution_id: session.release.id, release_version: session.release.version,
      config_version: Number(session.configVersion || 1), region: r.region, project_id: r.projectId,
      checked_at: new Date().toISOString(),
      scope: 'quota',
      plan_digest: session.release.checksum || null,
      source: 'verified Terraform workspace; resource inputs derived from HCL',
      items: (r.items || []).map((x) => ({ item: x.item, status: x.status, api: x.api, reason: x.reason || null, advice: x.advice || null, evidence: x.evidence || null, summary: x.summary || null })),
      all_known: r.allKnown, all_pass: r.allPass
    };
    fs.writeFileSync(file, JSON.stringify(doc, null, 2));
    return { ...r, file, unknownItems: (r.items || []).filter((x) => x.status === 'unknown').map((x) => x.item), failItems: (r.items || []).filter((x) => x.status === 'fail').map((x) => x.item) };
  };
  const obsStore = createObsStore({
    cloud,
    bucket: cfg.obsBucket || 'solution-workbench',
    prefix: 'solution-workbench',
    localDir: path.dirname(cfg.dataFile)
  });
  // The panel receives this capability over its same-origin read channel.
  // Mutating operations never execute from GET requests.
  const panelMutationToken = randomBytes(32).toString('hex');

  const engine = createEngine({
    dataFile: cfg.dataFile, stepMs: cfg.stepMs, quoteTtlMin: cfg.quoteTtlMin, sessionLimit: cfg.sessionLimit,
    solutions,
    mode: cfg.mode,
    deployChannel: rfsChannel,
    publishedValidate: (c, { sol }) => {
      const errors = [];
      for (const [key, field] of Object.entries(sol.schema || {})) {
        if (field?.type !== 'secret' && !parameterValueAllowed(field, c.config[key])) errors.push({ code: 'PARAM_OUT_OF_SCHEMA', message: `参数「${field.label || key}」缺失或超出固定模板白名单。` });
      }
      for (const error of precheckGateErrors(c)) errors.push(error);
      return { errors };
    },
    adapters: cfg.mode === 'real' ? {
      bssQuote: async ({ items }) => {
        // Fixed-solution quote adapter: use Huawei Cloud calculator live prices.
        const r = await cloud.calculatorQuote(items);
        if (!r.ok) return r;
        return { ok: true, total: r.total, currency: r.currency, items: r.items.map((it) => ({ name: it.name, amount: it.amount })) };
      },
      validate: (c, { sol, d }) => {
        // 配额适配器（同步签名——引擎 runValidate 是同步的，真实 BSS/ECS 查询由 Agent 经 openapi_request 做异步补填）
        // 此处只做可同步判定的结构校验；真实配额/可售/归属预检由 action=precheck 写入 prechecks.json 后在此门同步读取
        const errors = [];
        if (d) {
          for (const r of d.resources) if (!r.name) errors.push({ code: 'DESIGN_INVALID', message: '方案存在未命名资源' });
        } else {
          for (const [k, f] of Object.entries(sol.schema)) {
            if (f?.type !== 'secret' && !parameterValueAllowed(f, c.config[k])) errors.push({ code: 'PARAM_OUT_OF_SCHEMA', message: `参数「${f.label}」的值 ${c.config[k]} 不在固定模板允许范围内` });
          }
        }
        // 固定模板（release）会话：真实预检证据门——缺失/过期/未知/失败均阻断部署
        if (c.release) for (const e of precheckGateErrors(c)) errors.push(e);
        return { errors };
      }
      // deployExecutor 不注入：真实部署走 Agent terraform 通道（引擎守卫会给出 REAL_DEPLOY_CHANNEL 指引）
    } : null,
    onEvent: ({ name, extra }) => telemetryRecord({ name, extra })
  });
  const loaded = engine.load();
  if (!loaded && cfg.mode === 'real') {
    // 本地无状态：从客户 OBS 恢复实例索引灌回引擎（异步非阻塞；真实资源状态仍以 RFS State 为准）。
    obsStore.recover().then((r) => {
      if (r?.ok && Array.isArray(r.solutions)) engine.hydrateInstances(r.solutions);
    }).catch(() => {});
  }
  if (typeof ctx.tools.guard === 'function') {
    const previewGuard = previewOnlyExecutionGuard(engine);
    const secretReadGuard = sensitiveFileReadGuard(engine);
    ctx.effect(() => ctx.tools.guard((execution) => {
      const denied = previewGuard(execution);
      if (denied) return denied;
      const secretDenied = secretReadGuard(execution);
      if (secretDenied) return secretDenied;
      const session = engine.deploymentSession(engine.boundSession(execution?.agent?.id));
      if (!session?.release) return undefined;
      const name = String(execution.name || '').replace(/^aishell__/, '').toLowerCase();
      if (name === 'openapi_request' && !['GET', 'HEAD'].includes(String(execution.arguments?.method || 'GET').toUpperCase())) {
        return '固定方案资源变更必须使用 RFS 执行通道及宿主审批，不能通过 Terraform CLI 或通用 OpenAPI 写请求绕过。';
      }
      return undefined;
    }), 'ai-deploy-workbench: fixed solution execution guard');
  }
  engine.resumeRunning();
  ctx.effect(() => () => engine.dispose());

  // 业务对象双写 OBS（§9；离线/无凭据时自动本地兜底，不阻断业务）
  const persistToObs = async (event) => {
    try {
      if (event.name === 'session_created' || event.name === 'design_selected' || event.name === 'solution_imported') {
        const c = engine.overview({}).payload?.view?.conversation;
        if (c) await obsStore.putSession(c);
      }
      if (event.name === 'design_submitted' || event.name === 'solution_imported') {
        // design 对象从引擎 listDesigns 取最新
        const r = engine.listDesigns({});
        const latest = r?.payload?.designs?.[0];
        if (latest) await obsStore.putDesign(latest);
      }
      if (event.name === 'deploy_task_status' || event.name === 'uninstall_result' || event.name === 'ops_action_result') {
        // 实例状态已变更：deploy_task_status 的 ev 先于 db.instances 写入，故延迟到下一宏任务读取完整快照；
        // putInstance 为幂等 upsert，逐条落盘不阻断业务。
        setImmediate(async () => {
          try {
            for (const inst of engine.instancesSnapshot()) await obsStore.putInstance(inst);
          } catch { /* 持久化失败不阻断业务（ST-06） */ }
        });
      }
    } catch { /* 持久化失败不阻断业务（ST-06） */ }
  };
  const telemetryRecord = ({ name, extra }) => { if (config.telemetry === true) telemetry.record({ name, extra }); if (cfg.mode === 'real') persistToObs({ name, extra }); };

  const engine2 = null; void engine2;
  // 华为云身份核验只返回状态和可见项目数量。
  async function credentialStatus() {
    const pair = await resolveHuaweiCreds();
    const verifier = (await nativeCredentialReader)?.verify;
    const iam = pair && verifier ? await verifier(pair, { region: 'global', timeoutMs: 8000 }).catch(() => null) : null;
    return {
      ok: true,
      configured: !!pair,
      iamVerified: iam?.ok === true,
      projectCount: iam?.ok ? iam.account.projects.length : null,
      storageMode: obsStore.mode(),
      note: iam?.ok ? '已通过华为云 IAM 只读身份核验。'
        : pair ? '已配置华为云凭证，尚未通过 IAM 核验。' : '未配置华为云凭证。'
    };
  }

  // ============ 公共 Skills 注册（TF-07/R5） ============
  ctx.inject(['skills'], (scope) => {
    const count = registerWorkbenchSkills(scope);
    if (count) console.log(`[aiwb] registered ${count} workbench skills`);
  });

  // ============ OBS 桶探测（启动异步执行，不阻塞插件加载） ============
  if (cfg.mode === 'real' && config.obsBucket) obsStore.ensureBucket().then((r) => {
    if (!r.ok && r.error?.code !== 'BUCKET_NOT_FOUND') console.warn('[aiwb] OBS ensureBucket:', r.error?.code);
  }).catch(() => {});

  const OUT = { schema: { type: 'object', properties: {}, additionalProperties: true }, render };
  const tool = (definition) => {
    const execute = definition.execute;
    const normalized = {
      ...definition,
      async execute(args, context) {
        const result = await execute(args, context);
        return JSON.parse(JSON.stringify(result));
      }
    };
    return ctx.tools.register(defineTool ? defineTool(normalized) : normalized);
  };
  const solutionList = () => Object.values(solutions).map((s) => ({ id: s.id, name: s.name, templateId: s.templateId }));

  const fail = (code, message) => ({ ok: false, error: { code, message } });
  const loadEntryRelease = async (solutionId, version, region) => {
    if (!solutionId) return fail('BAD_SOLUTION', '缺少 Solution ID。');
    try {
      if (config.draftPreview) {
        if (solutionId !== config.draftPreview.id || !version) return fail('BAD_SOLUTION_VERSION', '隔离预览只允许打开锁定的草稿版本。');
        const snapshot = await catalog.previewDraft(solutionId);
        if (snapshot.revision !== config.draftPreview.revision || snapshot.draft.version !== version) {
          return fail('DRAFT_CHANGED', '草稿已变化，请重新启动隔离预览。');
        }
        const { asset, ...parsed } = await catalog.validate(snapshot.draft);
        return { ok: true, release: { ...asset, ...parsed, previewOnly: true, draftPreview: true } };
      }
      const release = await catalog.resolve(solutionId, version, region);
      if (!release) return fail('BAD_SOLUTION_VERSION', '方案不存在、版本无效或已下线。');
      return { ok: true, release };
    } catch {
      return fail('ASSET_UNAVAILABLE', '无法读取或校验已发布的 Terraform，请重试或联系运营人员。');
    }
  };
  const resolveEntry = async (solutionId, requestedVersion, region) => {
    const result = await loadEntryRelease(solutionId, requestedVersion, region);
    if (!result.ok) return result;
    const { id, version, previewOnly } = result.release;
    fs.mkdirSync(cfg.entryWorkspacePath, { recursive: true });
    return { ok: true, payload: { solutionId: id, version, region: result.release.region || null, previewOnly: previewOnly === true, workspacePath: cfg.entryWorkspacePath } };
  };
  const enter = async ({ solutionId, version, region, dshSessionId, demo = false, resume = false }) => {
    if (!solutionId) return fail('BAD_SOLUTION', '缺少 Solution ID。');
    if (resume) {
      const existing = engine.boundSession(dshSessionId);
      if (!existing?.release) return fail('DSH_SESSION_UNBOUND', '此对话未绑定可恢复的发布方案。');
      if (existing.release.id !== solutionId || existing.release.version !== version) {
        return fail('SESSION_IN_USE', '此对话已绑定其他方案或版本。');
      }
      return engine.overview({ sessionId: existing.id });
    }
    if (demo) return engine.entry({ solutionId, version, dshSessionId });
    const result = await loadEntryRelease(solutionId, version, region);
    if (!result.ok) return result;
    if (!dshSessionId) return fail('DSH_SESSION_REQUIRED', '请从 AI Shell 打开入口并绑定专属对话。');
    return engine.openRelease(result.release, dshSessionId);
  };

  const scopeArgs = (args, execution) => {
    if (!execution?.agent?.id) return null;
    const session = engine.boundSession(execution.agent.id);
    if (!session || (args.sessionId && args.sessionId !== session.id)) return null;
    return { ...args, sessionId: session.id };
  };

  const instanceReads = new Map();
  const instanceTelemetryReads = new Map();
  const refreshInstanceStates = async (ids) => {
    const rows = ids || (engine.mine({}).payload?.instances || []).filter(i => i.simulated === false && i.state !== 'uninstalled').map(i => i.instanceId);
    await Promise.all(rows.map(async id => {
      const i = engine.instance({ id }).payload?.instance;
      if (!i || i.simulated !== false || i.source !== 'rfs' || !i.stackId || !i.stackName || i.state === 'uninstalled') return;
      if (i.cloudCheck?.checkedAt && Date.now() - Date.parse(i.cloudCheck.checkedAt) < 60000) return;
      if (instanceReads.has(id)) return instanceReads.get(id);
      const query = (async () => {
        let evidence;
        try {
          const project = await cloud.discoverProject(i.region || 'cn-north-4'); if (!project.ok) throw Error('project unavailable');
          const bridge = createRfsBridge({endpoint:'https://aos.'+(i.region||'cn-north-4')+'.myhuaweicloud.com',projectId:project.projectId,getCredentials:resolveHuaweiCreds});
          evidence = await readInstanceStackState({bridge,stackId:i.stackId,stackName:i.stackName});
        } catch { evidence = {status:'query_failed',checkedAt:new Date().toISOString(),reason:'云端状态查询未成功，当前资源状态待核验。'}; }
        engine.recordInstanceCloudCheck({instanceId:id,evidence});
      })(); instanceReads.set(id,query);try {await query;}finally{instanceReads.delete(id);}
    }));
  };
  const collectInstanceTelemetry = async (instanceId, { force = false } = {}) => {
    if (!instanceId) return null;
    if (instanceTelemetryReads.has(instanceId)) return instanceTelemetryReads.get(instanceId);
    const instanceResult = engine.instance({ id: instanceId });
    const instance = instanceResult.payload?.instance;
    if (!instanceResult.ok || instance.simulated !== false || instance.state === 'uninstalled') return null;
    if (!force && instance.telemetry?.checkedAt && Date.now() - Date.parse(instance.telemetry.checkedAt) < 30000) {
      return instance.telemetry;
    }
    const read = (async () => {
      const checkedAt = new Date().toISOString();
      const region = instance.region || 'cn-north-4';
      const sources = [];
      const issues = [];
      let ecs = { status: 'unknown', reason: '未找到 ECS 资源。' };
      let metrics = { cpu: null, memory: null };
      let rfs = { status: 'unknown', events: [], resources: [], reason: '未读取 RFS 事件。' };
      let stack = { status: 'unknown', reason: '未读取 RFS 资源栈状态。' };
      try {
        const authPromise = nativeReadTool('aishell__auth', {});
        const nativeCloud = createCloudApi({
          getCredentials: resolveHuaweiCreds,
          region,
          nativeProjects: async () => (await authPromise).projects,
          nativeDomainId: async () => (await authPromise).domainId || null,
          nativeRequest: ({ method, url, headers }) => nativeReadTool('aishell__openapi_request', { method, url, headers })
        });
        const project = await nativeCloud.discoverProject(region);
        if (!project.ok) throw new Error(project.error?.message || '项目查询失败');
        const ecsResource = (instance.resources || []).find((resource) => resource.type === 'huaweicloud_compute_instance');
        const ecsName = instance.deployedConfig?.ecs_name || null;
        const servers = ecsName ? await nativeCloud.listServersByName({ region, projectId: project.projectId, name: ecsName }) : null;
        const server = servers?.ok
          ? (servers.servers || []).find((row) => row.id === ecsResource?.id) || (servers.servers || [])[0]
          : null;
        ecs = server
          ? { status: server.status, name: server.name, id: server.id, reason: `ECS 当前状态 ${server.status}` }
          : { status: 'unknown', reason: servers?.error?.message || 'ECS 清单中未找到对应实例。' };
        if (server?.status === 'ACTIVE') sources.push('ECS');
        if (server?.id) {
          const [cpuRaw, memoryRaw] = await Promise.all([
            nativeCloud.ecsMetricData({ region, projectId: project.projectId, instanceId: server.id, metricName: 'cpu_util' }),
            nativeCloud.ecsMetricData({ region, projectId: project.projectId, instanceId: server.id, metricName: 'memory_util' })
          ]);
          metrics = {
            cpu: summarizeCesMetric(cpuRaw, 'cpu_util'),
            memory: summarizeCesMetric(memoryRaw, 'memory_util')
          };
          if (metrics.cpu.status === 'pass' || metrics.memory.status === 'pass') sources.push('CES');
        }
        if (instance.stackName) {
          const bridge = createRfsBridge({
            endpoint: 'https://aos.' + region + '.myhuaweicloud.com',
            projectId: project.projectId,
            getCredentials: resolveHuaweiCreds
          });
          const [diagnostics, stackState] = await Promise.all([
            readRfsDiagnostics({
              bridge, stackId: instance.stackId, stackName: instance.stackName,
              deploymentId: instance.taskId, secrets: []
            }),
            readInstanceStackState({ bridge, stackId: instance.stackId, stackName: instance.stackName })
          ]);
          stack = stackState;
          rfs = {
            status: diagnostics.status,
            events: (diagnostics.events || []).slice(-50).map((event) => ({ ...event, source: 'RFS' })),
            resources: diagnostics.resources || [],
            errors: diagnostics.errors || [],
            reason: diagnostics.errors?.[0] || 'RFS 事件读取完成。'
          };
          sources.push('RFS');
        }
      } catch (error) {
        issues.push(String(error?.message || error));
      }
      const probe = await probeApplicationEndpoint(instance.accessUrl);
      if (probe.reachable) sources.push('HTTP');
      if (ecs.status !== 'ACTIVE') issues.push(ecs.reason || 'ECS 状态未确认。');
      if (stack.status !== 'verified' || stack.stackStatus !== 'DEPLOYMENT_COMPLETE') {
        issues.push(stack.reason || 'RFS 资源栈状态未确认。');
      }
      if (probe.status !== 'pass') issues.push(probe.reason);
      const healthStatus = issues.some((issue) => /HTTP 5\d\d|不可访问|非 ACTIVE|未找到 ECS|状态 ERROR|状态 SHUTOFF/i.test(String(issue)))
        ? 'fail'
        : ecs.status === 'ACTIVE' && stack.stackStatus === 'DEPLOYMENT_COMPLETE' && probe.status === 'pass' ? 'pass' : 'unknown';
      const telemetry = {
        checkedAt,
        sources: [...new Set(sources)],
        health: {
          status: healthStatus,
          checkedAt,
          checks: {
            rfs: {
              status: stack.status === 'verified' && stack.stackStatus === 'DEPLOYMENT_COMPLETE' ? 'pass' : 'unknown',
              reason: stack.reason || rfs.reason
            },
            ecs,
            application: probe
          },
          issues
        },
        monitoring: {
          source: sources.includes('CES') ? 'Huawei Cloud CES' : null,
          cpu: metrics.cpu,
          memory: metrics.memory
        },
        logs: {
          source: rfs.events.length ? 'RFS 资源栈事件' : null,
          items: rfs.events,
          note: '当前接入部署、资源栈和 HTTP 可访问性；应用内部文件日志尚未接入 LTS/AOM。'
        }
      };
      engine.recordInstanceTelemetry({ instanceId, telemetry });
      return telemetry;
    })();
    instanceTelemetryReads.set(instanceId, read);
    try { return await read; } finally { instanceTelemetryReads.delete(instanceId); }
  };
  const liveOps = async ({ sessionId, force = false } = {}) => {
    const result = engine.ops({ sessionId });
    if (!result.ok || !result.payload?.instanceId) return result;
    const telemetry = await collectInstanceTelemetry(result.payload.instanceId, { force }).catch(() => null);
    const nextView = telemetry ? engine.overview({ sessionId }).payload?.view : null;
    return telemetry
      ? { ...result, payload: { ...result.payload, telemetry, monitorAvailable: !!telemetry.monitoring?.source,
          metrics: telemetry.monitoring, logs: telemetry.logs?.items || [], health: telemetry.health,
          accessUrl: nextView?.instance?.accessUrl || result.payload.accessUrl,
          view: nextView } }
      : result;
  };
  const diagnosticReads = new Map();
  const rfsRunningReconciles = new Map();
  const reconcileRunningRfs = async (session) => {
    const view = engine.overview({ sessionId: session?.id }).payload?.view;
    const task = view?.task;
    if (task?.source !== 'rfs' || task.status !== 'running' || !task.stackId || !task.stackName) return;
    if (task.reconciledAt && Date.now() - Date.parse(task.reconciledAt) < 10000) return;
    if (rfsRunningReconciles.has(task.stackId)) return rfsRunningReconciles.get(task.stackId);
    const read = (async () => {
      try {
        const project = await cloud.discoverProject(session.release?.region || 'cn-north-4');
        if (!project.ok) return;
        const bridge = createRfsBridge({
          endpoint: 'https://aos.' + (session.release?.region || 'cn-north-4') + '.myhuaweicloud.com',
          projectId: project.projectId,
          getCredentials: resolveHuaweiCreds
        });
        const stack = await readInstanceStackState({ bridge, stackId: task.stackId, stackName: task.stackName });
        if (stack.status !== 'verified') {
          if (stack.status === 'stack_missing') {
            engine.reportRfsProgress({
              sessionId: session.id, step: 4, status: 'failed',
              message: 'RFS 资源栈不存在，无法自动登记部署结果。',
              stackId: task.stackId, stackName: task.stackName, externalTaskId: task.externalTaskId
            });
          }
          return;
        }
        if (stack.stackStatus === 'DEPLOYMENT_FAILED') {
          const diagnostics = await readRfsDiagnostics({
            bridge, stackId: task.stackId, stackName: task.stackName,
            deploymentId: task.externalTaskId, secrets: []
          });
          engine.saveRfsDiagnostics({ sessionId: session.id, diagnostics });
          engine.reportRfsProgress({
            sessionId: session.id, step: 4, status: 'failed',
            message: 'RFS 资源栈部署失败，请查看资源级诊断。',
            stackId: task.stackId, stackName: task.stackName, externalTaskId: task.externalTaskId
          });
          return;
        }
        if (stack.stackStatus !== 'DEPLOYMENT_COMPLETE') {
          engine.reportRfsProgress({
            sessionId: session.id, step: 3, status: 'running',
            message: 'RFS 资源栈状态：' + (stack.stackStatus || 'UNKNOWN'),
            stackId: task.stackId, stackName: task.stackName, externalTaskId: task.externalTaskId
          });
          return;
        }
        const evidence = await readRfsDeploymentEvidence({
          bridge, session,
          stackId: task.stackId, stackName: task.stackName, taskId: task.externalTaskId
        });
        if (!engine.syncHostDeployment({ sessionId: session.id, evidence })) {
          throw new Error('RFS 已完成，但实例登记校验失败。');
        }
        engine.reportRfsProgress({
          sessionId: session.id, step: 5, status: 'succeeded',
          message: 'RFS 部署完成，已恢复并登记实例。',
          stackId: task.stackId, stackName: task.stackName, externalTaskId: task.externalTaskId
        });
      } catch (error) {
        engine.reportRfsProgress({
          sessionId: session.id, step: 3, status: 'running',
          message: '云端部署已完成核验重试，当前仍等待 RFS 终态：' + String(error?.message || error),
          stackId: task.stackId, stackName: task.stackName, externalTaskId: task.externalTaskId
        });
      }
    })();
    rfsRunningReconciles.set(task.stackId, read);
    try { await read; } finally { rfsRunningReconciles.delete(task.stackId); }
  };
  const refreshRfsDiagnostics = async (session) => {
    const task = engine.overview({ sessionId: session.id }).payload?.view?.task;
    if (task?.source !== 'rfs' || task.status !== 'failed' || !task.stackId) return;
    if (task.diagnostics?.status === 'complete') return;
    if (task.diagnostics?.queriedAt && Date.now() - Date.parse(task.diagnostics.queriedAt) < 30000) return;
    if (diagnosticReads.has(task.stackId)) return diagnosticReads.get(task.stackId);
    const read = (async () => {
      try {
        const project = await cloud.discoverProject(session.release.region || 'cn-north-4');
        if (!project.ok) throw Error(project.error.message);
        const bridge = createRfsBridge({ endpoint: 'https://aos.' + (session.release.region || 'cn-north-4') + '.myhuaweicloud.com', projectId: project.projectId, getCredentials: resolveHuaweiCreds });
        const diagnostics = await readRfsDiagnostics({ bridge, stackId: task.stackId, stackName: task.stackName, deploymentId: task.externalTaskId, secrets: Object.entries(session.release.schema || {}).filter(([,f])=>f.type==='secret').map(([k])=>session.config?.[k]) });
        engine.saveRfsDiagnostics({ sessionId: session.id, diagnostics });
      } catch (error) {
        engine.saveRfsDiagnostics({ sessionId: session.id, diagnostics: { stackId: task.stackId, status: 'unavailable', queriedAt: new Date().toISOString(), failures: [], events: [], resources: [], errors: ['无法读取 RFS 日志，请稍后重试。'] } });
      }
    })(); diagnosticReads.set(task.stackId, read);
    try { await read; } finally { diagnosticReads.delete(task.stackId); }
  };
  const rfsSessionForPanel = (sid, dsh) => {
    const raw = dsh ? engine.boundSession(dsh) : null;
    if (!raw?.release) return null;
    const session = engine.deploymentSession(raw);
    if (sid && session.id !== sid) return null;
    return session;
  };

  const runRfsFromController = async ({ session, kind, confirm }) => {
    if (!session?.release) return fail('WORKBENCH_UNBOUND', '当前对话未绑定已发布固定方案。');
    if (session.release.previewOnly) return fail('PREVIEW_ONLY', '当前版本仅供规划预览，不能部署或卸载云资源。');
    if (confirm !== true) return fail('CONFIRM_REQUIRED', kind === 'cleanup'
      ? '一键清理会删除 RFS 资源栈及关联资源，必须取得用户明确同意。'
      : '真实 RFS 部署必须先展示资源、费用和影响，并取得用户明确同意。');
    const view = engine.overview({ sessionId: session.id }).payload?.view;
    if (kind === 'rfs' && view?.instance?.cloudCheck?.status === 'stack_missing') return fail('RESOURCES_RECONCILIATION_REQUIRED', '原资源栈已不存在，请先核验关联资源归属；如需重新部署，请新建独立部署会话。');
    if (kind === 'rfs' && (view?.task?.status === 'running' || (!view?.task && view?.rfsSubmission?.status === 'submitting'))) return fail('DUPLICATE_TASK', '当前部署任务仍在执行，请在第三步查看进度，不要重复提交。');
    if (kind === 'cleanup') {
      const instance = view?.instance;
      if (!instance || !session.instanceId) return fail('INSTANCE_NOT_FOUND', '当前会话没有可卸载的方案实例。');
      if (instance.state === 'uninstalled') return fail('ALREADY_UNINSTALLED', '该方案实例已经卸载。');
      if (instance.cleanup?.status === 'running') return fail('DUPLICATE_TASK', '卸载任务正在执行，请在实例管理中查看进度。');
      if (!instance.stackId || !instance.stackName) return fail('RFS_STACK_REQUIRED', '实例缺少 RFS 资源栈信息，无法安全卸载。');
      const projectIdResult = await cloud.discoverProject(session.release?.region || 'cn-north-4');
      if (!projectIdResult.ok) return fail('RFS_PROJECT_UNAVAILABLE', projectIdResult.error.message);
      engine.recordRfsCleanup({ instanceId: session.instanceId, status: 'running', message: '已提交 RFS 资源栈删除，正在等待云端完成。' });
      setImmediate(async () => {
        try {
          const result = await runRfsCleanup({
            engine,
            session,
            projectId: projectIdResult.projectId,
            getCredentials: resolveHuaweiCreds
          });
          engine.recordRfsCleanup({
            instanceId: session.instanceId,
            status: 'succeeded',
            message: `RFS 资源栈删除完成（${result.status}）。`
          });
        } catch (error) {
          engine.recordRfsCleanup({
            instanceId: session.instanceId,
            status: 'failed',
            message: `RFS 清理未完成：${String(error?.message || error)}`
          });
        }
      });
      return {
        ok: true,
        payload: {
          stackId: instance.stackId,
          stackName: instance.stackName,
          status: 'DELETION_IN_PROGRESS',
          cleanup: engine.instance({ id: session.instanceId }).payload?.instance?.cleanup || null,
          view: engine.overview({ sessionId: session.id }).payload.view
        },
        summary: '卸载任务已提交，云端资源栈正在删除。页面会自动刷新状态。'
      };
    }
    const reject = (result) => {
      if (kind === 'rfs') engine.recordRfsSubmission({ sessionId: session.id, error: result.error || { code: 'VALIDATION_FAILED', message: '部署校验未通过，请查看检查详情。' } });
      return result;
    };
    if (kind === 'rfs') engine.recordRfsSubmission({ sessionId: session.id });
    if (kind === 'rfs' && Object.entries(session.release.schema || {}).some(([key, field]) => field.type === 'secret' && field.required !== false && !session.config?.[key])) return reject(fail('DEPLOYMENT_PASSWORD_REQUIRED', '本次部署缺少实例登录密码，请返回资源选购填写后重新确认。'));
    const validation = engine.validate({ sessionId: session.id });
    if (!validation.ok) return reject(validation);
    if (!view?.quote || view.quote.status !== 'valid') {
      return reject(fail('QUOTE_REQUIRED', '请先完成与当前配置一致的真实报价。'));
    }
    const projectIdResult = await cloud.discoverProject(session.release?.region || 'cn-north-4');
    if (!projectIdResult.ok) return reject(fail('RFS_PROJECT_UNAVAILABLE', projectIdResult.error.message));
    try {
      const result = await runRfsDeployment({
        engine,
        session,
        catalogDir: cfg.catalogDir,
        projectId: projectIdResult.projectId,
        getCredentials: resolveHuaweiCreds
      });
      return { ok: true, payload: { ...result, view: engine.overview({ sessionId: session.id }).payload.view } };
    } catch (error) {
      if (kind === 'rfs') engine.reportRfsProgress({ sessionId: session.id, step: engine.overview({ sessionId: session.id }).payload?.view?.task?.currentStep || 0, status: 'failed', message: error.message });
      return fail('RFS_DEPLOY_FAILED', error.message);
    }
  };

  // —— 工具 1：方案规划与资源配置（含会话管理、工作台入口）——
  tool({
    name: 'solution_workbench',
    description: '华为云解决方案实践固定方案规划与资源配置。'
      + '固定 Terraform 模板只允许调整原生变量 Schema 范围内的参数，不可增删资源或修改拓扑。'
      + 'action=overview 查看方案与当前配置；config 修改参数（先 quote 询价，参数变化会使原报价失效）；'
      + '固定发布方案使用 action=workspace 获取摘要核验的资产工作区，再 action=prepare 完成参数锁定；部署前使用 action=precheck 完成真实资源配额检查，报价使用 quote；previewOnly 版本禁止 apply。'
      + 'validate 配额预检；sessions/new_session/rename_session/archive_session/delete_session 管理历史会话（删除会话不影响实例）；'
      + 'catalog 列出运营端已发布方案并引导用户选择；entry 打开已发布方案（指定 Solution ID 和可选版本）；ops 查询当前绑定实例的运维快照。',
    parameters: {
      action: { type: 'string', required: true, description: 'catalog | overview | workspace | prepare | config | quote | precheck | validate | sessions | set_stage | rename_session | archive_session | delete_session | entry | ops' },
      sessionId: { type: 'string', description: '可省略，省略时使用当前 DSH 对话所绑定的业务会话' },
      solutionId: { type: 'string', description: 'entry：运营后台已发布的方案标识' },
      version: { type: 'string', description: 'entry：已发布的方案版本' },
      region: { type: 'string', description: 'entry：区域资产 ID，例如 cn-north-4。多区域方案必选；单区域方案可省略。' },
      key: { type: 'string', description: 'config：参数名（以 overview 返回的 Schema 为准）' },
      value: { type: 'string', description: 'config：参数值（必须在模板 Schema 允许范围内）' },
      stage: { type: 'string', description: 'set_stage：plan|select|deliver|use|ops' },
      name: { type: 'string', description: 'rename_session：新会话名称' },
      archived: { type: 'boolean', description: 'archive_session：true 归档 / false 恢复' },
      q: { type: 'string', description: 'sessions：按名称搜索' },
      redeployFrom: { type: 'string', description: 'new_session：复用某历史会话配置再次部署（报价与任务不继承）' },
      plan: { type: 'object', additionalProperties: true, description: '兼容字段；固定方案预检忽略模型传入值，只从已验摘要 Terraform 工作区提取资源清单。' },
      epsAcknowledged: { type: 'boolean', description: 'precheck：模板可含 enterprise_project_id 变量，但仅当发布参数通道没有暴露该变量、Terraform 默认值为 null 且客户明确接受账号默认项目时才传 true；此值只记录声明，不代表 EPS 项目 ID/权限已核验。' }
    },
    output: OUT,
    async execute(args, execution) {
      if (args.action === 'catalog') return wrap({ ok: true, payload: { solutions: await catalog.listPublished() } });
      if (args.action === 'entry') {
        return wrap(await enter({ solutionId: args.solutionId, version: args.version, region: args.region, dshSessionId: execution?.agent?.id }));
      }
      if (args.action === 'workspace') {
        const session = engine.deploymentSession(engine.boundSession(execution?.agent?.id));
        if (!session?.release) return wrap(fail('WORKBENCH_UNBOUND', '当前对话未绑定已发布固定方案。'));
        const directory = path.resolve(path.dirname(cfg.dataFile), 'deployments', session.id, 'config-' + session.configVersion);
        return { ok: true, directory, solutionId: session.release.id, version: session.release.version,
          configVersion: session.configVersion, previewOnly: session.release.previewOnly === true,
          summary: session.release.previewOnly
            ? '仅预览版本：可创建工作区、校验、plan 和询价；禁止任何云写入。'
            : '固定工作区已定位。创建后先 prepare，再做只读校验与真实报价；经用户确认后使用 solution_deploy action=rfs 提交 RFS 部署。' };
      }
      if (args.action === 'prepare') {
        const session = engine.deploymentSession(engine.boundSession(execution?.agent?.id));
        if (!session?.release) return wrap(fail('WORKBENCH_UNBOUND', '当前对话未绑定已发布固定方案。'));
        try {
          const prepared = await prepareFixedDeployment({
            release: session.release, config: session.config, configVersion: session.configVersion,
            sessionId: session.id, root: path.join(path.dirname(cfg.dataFile), 'deployments'), catalogDir: cfg.catalogDir
          });
          return { ok: true, ...prepared, summary: '已生成摘要核验后的固定模板工作区，可使用宿主 Terraform 工具执行 init、plan 和真实询价。必填敏感变量需经安全机制提供。' };
        } catch (error) {
          return wrap(fail('PREPARE_FAILED', error.message));
        }
      }
      if (args.action === 'precheck') {
        const session = engine.boundSession(execution?.agent?.id);
        if (!session?.release) return wrap(fail('WORKBENCH_UNBOUND', '当前对话未绑定已发布固定方案。'));
        try {
          const result = await runFixedPrechecks({ session, epsAcknowledged: args.epsAcknowledged === true });
          const unknown = result.unknownItems.join('、') || '无';
          const failed = result.failItems.join('、') || '无';
          return wrap({ ok: true, ...result, unknown, failed,
            summary: result.allPass
              ? `真实预检 ${result.items.length} 项全部通过；结果已同步到当前配置，可直接进入下一步。`
              : result.allKnown
                ? `预检存在未通过项（${failed}）；请按各项提示调整后重新预检。`
              : `预检存在未知项（${unknown}）——未知即不可部署。请检查凭据/通道后重新预检。` });
        } catch (error) {
          return wrap(fail('PRECHECK_FAILED', error.message));
        }
      }
      if (args.action === 'sessions') return wrap(engine.sessions(args));
      if (['bind', 'new_session'].includes(args.action)) return wrap(fail('USE_FIXED_ENTRY', '请使用已发布固定方案入口。'));
      args = scopeArgs(args, execution);
      if (!args) return wrap(fail('WORKBENCH_UNBOUND', '当前对话未绑定方案，请打开已发布方案或从统管控制台选择实例。'));
      switch (args.action) {
        case 'overview': return wrap(engine.overview(args));
        case 'config': return wrap(engine.updateConfig(args));
        case 'quote': return wrap(await engine.quote(args));
        case 'validate': return wrap(engine.validate(args));
        case 'set_stage': return wrap(engine.setStage(args));
        case 'rename_session': return wrap(engine.renameSession(args));
        case 'archive_session': return wrap(engine.archiveSession(args));
        case 'delete_session': return wrap(engine.deleteSession(args));
        case 'ops': return wrap(await liveOps({ sessionId: args.sessionId }));
        default:
          return { ok: false, error: { code: 'BAD_ACTION', message: `未知 action：${args.action}` }, summary: `未知 action：${args.action}` };
      }
    }
  });

  // —— 工具 2：部署交付（确认 → 提交 → 进度/诊断/重试）——
  tool({
    name: 'solution_deploy',
    description: 'AI 商用部署工作台·部署交付。'
      + 'submit 提交部署：必须先有有效报价（solution_workbench action=quote）且校验通过；confirm=true 仅在向用户展示最终配置与费用并获得明确同意后传入。'
      + '固定方案真实交付请使用 action=rfs，执行前必须完成 precheck/quote/validate 并获得用户明确同意；cleanup 用于 RFS 资源栈一键卸载。'
      + 'status 查询任务进度；diagnose 诊断失败原因；retry 按修复卡 repairKey 授权重试（仅超时类故障可自动重试，VPC/名称冲突需工单）；'
      + 'decline 拒绝修复；arm_fault 预置模拟故障用于演示异常流程（仅模拟环境）。',
    parameters: {
      action: { type: 'string', required: true, description: 'submit | rfs | cleanup | status | diagnose | retry | decline | arm_fault' },
      sessionId: { type: 'string', description: '目标会话 ID；省略时使用最近活跃会话' },
      confirm: { type: 'boolean', description: 'submit：用户明确同意配置与费用后设为 true' },
      repairKey: { type: 'string', description: 'retry/decline：修复授权卡 key（diagnose 结果或失败卡片中给出）' },
      kind: { type: 'string', description: 'arm_fault：timeout | vpc | name' }
    },
    output: OUT,
    async execute(args, execution) {
      args = scopeArgs(args, execution);
      if (!args) return wrap(fail('WORKBENCH_UNBOUND', '当前对话未绑定固定方案。'));
      switch (args.action) {
        case 'submit': return wrap(engine.deploy(args));
        case 'rfs': {
          const session = engine.deploymentSession(engine.boundSession(execution.agent.id));
          return wrap(await runRfsFromController({ session, kind: 'rfs', confirm: args.confirm === true }));
        }
        case 'cleanup': {
          const session = engine.deploymentSession(engine.boundSession(execution.agent.id));
          return wrap(await runRfsFromController({ session, kind: 'cleanup', confirm: args.confirm === true }));
        }
        case 'status': return wrap(engine.task(args));
        case 'diagnose': return wrap(engine.diagnose(args));
        case 'retry': return wrap(engine.retry(args));
        case 'decline': return wrap(engine.declineRepair(args));
        case 'arm_fault': return wrap(engine.armFault(args));
        default:
          return { ok: false, error: { code: 'BAD_ACTION', message: `未知 action：${args.action}` }, summary: `未知 action：${args.action}` };
      }
    }
  });

  // —— 工具 3：方案实例管理（与会话解耦）——
  tool({
    name: 'solution_instances',
    description: 'AI 商用部署工作台·方案实例（与会话解耦：删除历史会话后实例仍可查询与卸载）。'
      + 'list 实例列表；get 实例详情（状态、关联资源、应用访问方式来自实际 Terraform outputs/state，已卸载实例不提供地址）；'
      + 'uninstall 卸载方案：释放计算/存储/网络资源，不可逆；agree 与 confirm 均为 true 仅在向用户说明风险并获得双重确认后传入。',
    parameters: {
      action: { type: 'string', required: true, description: 'list | get | uninstall' },
      id: { type: 'string', description: 'get/uninstall：实例 ID（如 INS-0001）' },
      agree: { type: 'boolean', description: 'uninstall：用户确认资源释放风险后设为 true' },
      confirm: { type: 'boolean', description: 'uninstall：用户二次确认后设为 true' }
    },
    output: OUT,
    async execute(args) {
      switch (args.action) {
        case 'list': {
          const result = engine.instances(args);
          return wrap({ ...result, payload: { ...result.payload, summary: '工作台本地实例索引，模拟记录已标注。当前结果未查询华为云资源。' } });
        }
        case 'get': return wrap(engine.instance(args));
        case 'uninstall': return wrap(engine.uninstall(args));
        default:
          return { ok: false, error: { code: 'BAD_ACTION', message: `未知 action：${args.action}` }, summary: `未知 action：${args.action}` };
      }
    }
  });

  // —— 工具 5：控制台逻辑接口（§6 双向联动：open/close/update/restore/get/status）——
  tool({
    name: 'solution_panel',
    description: '解决方案实践工作台·控制台逻辑接口：open/restore 打开右侧控制台；close 关闭控制台（不影响部署任务与云资源）；'
      + 'update 刷新面板数据；get 获取当前方案对象（方案/配置/报价/任务/实例）；status 查看当前业务状态摘要。'
      + '按业务事件调用（方案选定/部署授权/运维请求时打开；简单查询不强制打开）。',
    parameters: {
      action: { type: 'string', required: true, description: 'open | close | update | restore | get | status' },
      sessionId: { type: 'string', description: '目标会话 ID；省略用最近活跃会话' }
    },
    output: OUT,
    async execute(args, execution) {
      args = scopeArgs(args, execution);
      if (!args) return wrap(fail('WORKBENCH_UNBOUND', '当前对话未绑定固定方案。'));
      const r = wrap(engine.overview({ sessionId: args.sessionId }));
      switch (args.action) {
        case 'open': case 'restore':
          return { ...r, panel: { action: 'open' }, summary: '已打开解决方案控制台' };
        case 'close':
          return { ...r, panel: { action: 'close' }, summary: '已关闭解决方案控制台（不影响部署任务与云资源）' };
        case 'update': case 'get': case 'status':
        default:
          return r;
      }
    }
  });

  // ============ /wb 面板命令族（Client 经 ctx.remote.commands.execute 调用；不产生模型消息） ============
  // 面板与 Agent 工具共用同一引擎实例：同一份业务状态（PRD §3.2）。
  const wbResult = (ok, data) => ({ kind: ok ? 'success' : 'error', text: JSON.stringify(data) });
  ctx.commands.register({
    name: 'wb',
    description: '解决方案 AI 工作台数据命令（插件内部 API）：面板与 Agent 共用同一业务引擎',
    input: { hint: '<get|entry|set|quote|validate|stage|deploy|retry|decline|ops|resize|bind|sessions|dshsessions|newsession|uninstall|credstatus|track|events> …' },
    handler: async ({ rawInput }) => {
      try {
        const line = String(rawInput || '').trim();
        const parts = line.split(/\s+/);
        const sub = (parts[0] || '').toLowerCase();
        const rest = parts.slice(1);
        const sidOf = () => (rest.find((x) => x.startsWith('sid:')) || '').slice(4) || undefined;
        switch (sub) {
          case 'get': return wbResult(true, engine.overview({ sessionId: sidOf() }));
          case 'entry': return wbResult(true, engine.entry({ solutionId: rest[0], dshSessionId: (rest[1] || '').startsWith('dsh:') ? rest[1].slice(4) : undefined }));
          case 'set': {
            const value = rest.slice(1).join(' ');
            return wbResult(true, engine.updateConfig({ sessionId: sidOf(), key: rest[0], value, source: 'form' }));
          }
          case 'quote': return wbResult(true, await engine.quote({ sessionId: sidOf() }));
          case 'validate': return wbResult(true, engine.validate({ sessionId: sidOf() }));
          case 'stage': return wbResult(true, engine.setStage({ sessionId: sidOf(), stage: rest[0] }));
          case 'deploy': return wbResult(true, engine.deploy({ sessionId: sidOf(), confirm: true })); // 面板确认弹窗「确认部署」按钮（用户显式授权）
          case 'retry': return wbResult(true, engine.retry({ sessionId: sidOf(), repairKey: rest[0] }));
          case 'decline': return wbResult(true, engine.declineRepair({ sessionId: sidOf(), repairKey: rest[0] }));
          case 'ops': return wbResult(true, engine.ops({ sessionId: sidOf() }));
          case 'bind': return wbResult(true, engine.bind({ sessionId: sidOf(), dshSessionId: (rest[0] || '').replace(/^dsh:/, '') }));
          case 'sessions': return wbResult(true, engine.sessions({}));
          case 'uninstall': return wbResult(true, engine.uninstall({ id: rest[0], agree: true, confirm: true })); // 面板双重确认弹窗后的「确认卸载」
          case 'credstatus': return wbResult(true, await credentialStatus());
          case 'track': {
            // 前端点击/展示类事件（CLIENT_EVENTS 白名单；业务结果事件仅由引擎产生）
            const name = rest[0];
            if (!CLIENT_EVENTS.has(name)) return wbResult(false, { ok: false, error: { code: 'EVENT_NOT_ALLOWED', message: `事件 ${name} 不在前端上报白名单` } });
            let extra = {};
            try { extra = JSON.parse(decodeURIComponent(rest.slice(1).join(' ')) || '{}'); } catch { /* extra 忽略 */ }
            if (config.telemetry === true) telemetry.record({ name, extra });
            return wbResult(true, { ok: true });
          }
          case 'events': return wbResult(true, { ok: true, data: telemetry.export() });
          default:
            return { kind: 'error', text: `未知 wb 子命令：${sub}（可用：get entry set quote validate stage deploy retry decline ops bind sessions uninstall track events）` };
        }
      } catch (e) {
        return { kind: 'error', text: `wb 命令执行异常：${e?.message || e}` };
      }
    }
  });

  // —— 人工命令 /workbench（保留 V0.1 行为，不产生模型消息）——
  ctx.commands.register({
    name: 'workbench',
    description: 'AI 商用部署工作台：查看当前方案部署状态概览（new 新会话 / sessions 会话列表 / instances 实例列表）',
    input: { hint: '[new|sessions|instances]' },
    handler: ({ rawInput }) => {
      const sub = String(rawInput || '').trim().toLowerCase();
      if (sub === 'new') {
        const r = engine.newSession({});
        if (!r.ok) return { kind: 'error', text: r.error.message };
        const sv = engine.session({ sessionId: r.payload.sessionId });
        const name = sv.ok ? sv.payload.view.conversation.name : r.payload.sessionId;
        return { kind: 'success', text: `已创建新会话「${name}」，可在对话中让助手开始规划与配置。` };
      }
      if (sub === 'sessions') {
        const r = engine.sessions({});
        const lines = r.payload.sessions.map((s) => `· ${s.name} —— ${s.status}（${s.id}）`);
        return { kind: 'success', text: lines.length ? `历史会话 ${lines.length} 条：\n${lines.join('\n')}` : '暂无历史会话。' };
      }
      if (sub === 'instances') {
        const r = engine.instances();
        const lines = r.payload.instances.map((i) => `· ${i.label} —— ${i.state}（${i.id}）`);
        return { kind: 'success', text: lines.length ? `方案实例 ${lines.length} 个：\n${lines.join('\n')}` : '暂无方案实例（初始为空；部署成功后自动创建）。' };
      }
      const r = engine.overview({});
      if (!r.ok) return { kind: 'error', text: r.error.message };
      const v = r.payload.view;
      const q = v.quote ? `报价 ¥${v.quote.total} ${v.quote.unit}（${v.quote.status === 'valid' ? '有效' : '已失效'}）` : '无有效报价';
      return {
        kind: 'success',
        text: `【AI 商用部署工作台 · 模拟环境】\n方案：${v.solution.name}（固定模板 ${v.solution.templateId}）\n会话：${v.conversation.name} · ${v.conversation.status} · 阶段 ${v.conversation.stage}\n配置：${v.config.spec} / ${v.config.disk}GB / ${v.config.band}Mbps / ${v.config.region} / ${v.config.billing}\n${q}\n提示：在对话中让助手"调整配置/询价/部署/查看实例"，或输入 /workbench new 开始新部署。`
      };
    }
  });

  // ============ 方案 Prompt 注入（AI-01/05：通用 Agent → 方案专属助手） ============
  ctx.systemPrompt.section({
    name: 'solution-workbench',
    order: 500,
    interpolate: false,
    text: ({ agent }) => buildPromptSection(engine, agent?.id, verifiedTerraformBinary(cfg.dataFile), cfg.experienceFile)
  });

  // ============ /api/aiwb 面板数据 API（connection 共享 fetch 通道；写法对齐 aishell-dsh-deeplink） ============
  // 面板与 Agent 工具共用同一引擎实例（单一事实源）；GET 只读，POST 写入。
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/aiwb',
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const url = new URL(request.url, 'http://aiwb.invalid');
        let params = Object.fromEntries(url.searchParams.entries());
        if (request.method === 'POST') {
          const raw = await request.text();
          if (raw.length > 16384) throw new Error('面板请求超出大小限制。');
          const body = raw ? JSON.parse(raw) : {};
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('面板请求格式无效。');
          if (request.headers.get('x-aiwb-token') !== panelMutationToken) {
            return new Response(JSON.stringify({ ok: false, error: { code: 'PANEL_AUTH_REQUIRED', message: '面板授权已失效，请刷新后重试。' } }), {
              status: 403, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
            });
          }
          params = body;
        }
        const q = (k) => params[k] == null || params[k] === '' ? undefined : String(params[k]);
        const action = q('action') || 'get';
        const readActions = new Set(['get', 'credstatus', 'instance', 'dshsessions', 'mine', 'designs', 'events', 'cost', 'ops', 'sessions', 'resolveentry', 'catalog', 'experience', 'flavors', 'tariffs']);
        if (request.method === 'GET' && !readActions.has(action)) {
          return new Response(JSON.stringify({ ok: false, error: { code: 'POST_REQUIRED', message: '此操作需要通过已授权的面板交互提交。' } }), {
            status: 405, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', allow: 'POST' }
          });
        }
        let r;
        let evidenceSession = null;
        switch (action) {
          case 'get': {
            const scoped = q('dsh') ? engine.boundSession(q('dsh')) : null;
            evidenceSession = scoped;
            r = q('dsh') && !scoped ? fail('WORKBENCH_UNBOUND', '当前对话未绑定固定方案。') : engine.overview({ sessionId: scoped?.id || q('sid') });
            break;
          }
          case 'resolveentry': r = await resolveEntry(q('solution_id'), q('version'), q('region')); break;
          case 'catalog': r = { ok: true, payload: { solutions: await catalog.listPublished() } }; break;
          case 'experience': r = { ok: true, payload: { revision: readExperience(cfg.experienceFile).revision, config: readExperience(cfg.experienceFile).config } }; break;
          case 'devmode': {
            const verified = await validateDeveloperModeToken(cfg.developerModeFile, q('token'));
            r = verified.valid
              ? { ok: true, payload: { mode: 'developer', expiresAt: verified.expiresAt } }
              : fail(verified.reason, verified.reason === 'DEVELOPER_TOKEN_EXPIRED' ? '开发模式令牌已过期。' : '开发模式令牌无效。');
            break;
          }
          case 'flavors': {
            const sessionResult = engine.session({ sessionId: q('sid') });
            const view = sessionResult?.payload?.view;
            if (!sessionResult?.ok || !view?.solution?.published) { r = fail('WORKBENCH_UNBOUND', '请先打开已发布方案后查询可售规格。'); break; }
            if (credentialsDisabled) { r = fail('CLOUD_DISABLED', '当前环境未启用华为云凭据，无法核验可售规格。'); break; }
            const region = view.solution.region || 'cn-north-4';
            const billingMode = q('billingMode') || view.config?.charging_mode || 'postPaid';
            if (!['postPaid', 'prePaid'].includes(billingMode)) { r = fail('BILLING_MODE_INVALID', '计费模式无效。'); break; }
            try {
              const authPromise = nativeReadTool('aishell__auth', {});
              const nativeCloud = createCloudApi({
                getCredentials: resolveHuaweiCreds, region,
                nativeProjects: async () => (await authPromise).projects,
                nativeDomainId: async () => (await authPromise).domainId || null,
                nativeRequest: ({ method, url, headers }) => nativeReadTool('aishell__openapi_request', { method, url, headers })
              });
              const project = await nativeCloud.discoverProject(region);
              if (!project.ok) r = project;
              else {
                const flavors = await nativeCloud.listSaleableFlavors({ region, projectId: project.projectId, billingMode });
                r = flavors.ok ? { ok: true, payload: flavors } : flavors;
              }
            } catch (error) { r = fail('FLAVOR_QUERY_FAILED', '可售规格查询失败：' + String(error?.message || error)); }
            break;
          }
          case 'tariffs': {
            const sessionResult = engine.session({ sessionId: q('sid') });
            const view = sessionResult?.payload?.view;
            if (!sessionResult?.ok || !view?.solution?.published) { r = fail('WORKBENCH_UNBOUND', '请先打开已发布方案后查询价格。'); break; }
            const config = view.config || {};
            if (config.charging_mode === 'prePaid' && config.charging_unit !== 'month') {
              r = fail('TARIFF_TERM_UNSUPPORTED', '当前订购周期为年，月价不能代表实际订单金额；请在真实询价中查看年价。'); break;
            }
            try {
              const pricing = pricingInputsOf(view);
              const tariffs = await lookupTemplateTariffs({
                ...pricing
              });
              r = { ok: true, payload: { tariffs } };
            } catch (error) { r = fail('TARIFF_QUERY_FAILED', '公开价查询失败：' + String(error?.message || error)); }
            break;
          }
          case 'entry':
            r = await enter({
              solutionId: q('solution_id'),
              version: q('version'),
              region: q('region'),
              dshSessionId: q('dsh'),
              demo: q('demo') === 'true' && cfg.mode === 'mock',
              resume: params.resume === true
            });
            break;
          case 'set': r = engine.updateConfig({ sessionId: q('sid'), key: q('key'), value: q('value'), source: 'form' }); break;
          case 'quote': r = await engine.quote({ sessionId: q('sid') }); break;
          case 'workflow': {
            const operation = q('operation');
            const session = rfsSessionForPanel(q('sid'), q('dsh'));
            if (!session?.release) {
              r = fail('WORKBENCH_UNBOUND', '操作必须绑定当前方案对话。');
            } else if (operation === 'deploy') {
              r = await runRfsFromController({ session, kind: 'rfs', confirm: q('confirm') === 'true' });
            } else if (operation === 'cleanup' || operation === 'uninstall') {
              r = await runRfsFromController({ session, kind: 'cleanup', confirm: q('confirm') === 'true' });
            } else {
              r = fixedWorkflow(session, operation, q('dsh'));
            }
            break;
          }
          case 'validate': r = engine.validate({ sessionId: q('sid') }); break;
          case 'precheck': {
            const session = q('dsh') ? engine.boundSession(q('dsh')) : null;
            if (!session?.release || session.id !== q('sid')) r = fail('WORKBENCH_UNBOUND', '预检必须在当前发布方案会话中发起。');
            else {
              try { r = { ok: true, payload: await runFixedPrechecks({ session, epsAcknowledged: params.epsAcknowledged === true }) }; }
              catch (error) { r = fail('PRECHECK_FAILED', error.message); }
            }
            break;
          }
          case 'stage': r = engine.setStage({ sessionId: q('sid'), stage: q('stage') }); break;
          case 'deploy': case 'rfs': {
            const session = rfsSessionForPanel(q('sid'), q('dsh'));
            r = session
              ? await runRfsFromController({ session, kind: 'rfs', confirm: q('confirm') === 'true' })
              : fail('WORKBENCH_UNBOUND', '部署必须绑定当前方案对话。');
            break;
          }
          case 'retry': r = engine.retry({ sessionId: q('sid'), repairKey: q('key') }); break;
          case 'decline': r = engine.declineRepair({ sessionId: q('sid'), repairKey: q('key') }); break;
          case 'ops': r = await liveOps({ sessionId: q('sid'), force: q('refresh') === 'true' }); break;
          case 'dshsessions': r = engine.dshSessions({ sessionId: q('sid') }); break;
          case 'newsession': r = engine.newSession({ solutionId: q('solution_id') || undefined }); break;
          case 'mine': await refreshInstanceStates(); r = engine.mine({ q: q('q'), status: q('status'), solutionType: q('type') }); break;
          case 'instance': await refreshInstanceStates([q('id')]); r = engine.instance({ id: q('id') }); break;
          case 'openops': r = engine.openOperation({ instanceId: q('id'), dshSessionId: q('dsh') }); break;
          case 'removeinstance': r = engine.removeInstance({ id: q('id'), confirm: q('confirm') === 'true' }); break;
          case 'redeploy': {
            const previous = engine.releaseForInstance(q('id'));
            r = previous
              ? previous.release
                ? engine.openRelease(previous.release, q('dsh'))
                : await enter({ solutionId: previous.solutionId, dshSessionId: q('dsh') })
              : fail('INSTANCE_NOT_FOUND', '方案实例不存在。');
            break;
          }
          case 'power': r = engine.power({ sessionId: q('sid'), instanceId: q('id'), action: q('operation'), confirm: q('confirm') === 'true' }); break;
          case 'cost': r = engine.cost({ sessionId: q('sid'), instanceId: q('id') }); break;
          case 'designs': r = { ok: true, payload: { designs: [] } }; break;
          case 'selectdesign': r = fail('FIXED_ONLY', '请从已发布固定方案入口进入。'); break;
          case 'credstatus': r = { ok: true, payload: await credentialStatus() }; break;
          case 'resize': r = engine.resize({ sessionId: q('sid'), spec: q('spec'), agree: q('agree') === 'true', confirm: q('confirm') === 'true' }); break;
          case 'bind': r = engine.bind({ sessionId: q('sid'), dshSessionId: q('dsh') }); break;
          case 'sessions': r = engine.sessions({}); break;
          case 'delete_session': {
            const bound = q('dsh') ? engine.boundSession(q('dsh')) : null;
            r = engine.deleteSession({ sessionId: q('sid') || bound?.id });
            break;
          }
          case 'uninstall': case 'cleanup': {
            const session = rfsSessionForPanel(q('sid'), q('dsh'));
            r = session
              ? await runRfsFromController({ session, kind: 'cleanup', confirm: q('confirm') === 'true' })
              : fail('WORKBENCH_UNBOUND', '卸载必须绑定当前方案对话。');
            break;
          }
          case 'sendprompt': {
            const dshSessionId = q('dsh');
            const promptText = q('text');
            if (!dshSessionId || !promptText) { r = fail('SEND_PROMPT_ARGS', '缺少 dsh 或 text。'); break; }
            const sessions = ctx.get('sessions');
            if (!sessions || typeof sessions.retain !== 'function') { r = fail('SESSIONS_UNAVAILABLE', '当前 Host 未提供 DSH session 消息桥。'); break; }
            try {
              const handle = sessions.retain(dshSessionId, { source: 'controllerOperation' });
              const binding = await handle.ready;
              const result = await binding.session.prompt([{ type: 'text', text: promptText }], 'queue');
              if (result?.ok === false) throw new Error(result.error?.message || 'AI 对话未能启动。');
              r = { ok: true, summary: '已投递到绑定 AI 会话。' };
            } catch (error) {
              r = fail('SEND_PROMPT_FAILED', String(error?.message || error));
            }
            break;
          }
          case 'track': {
            const name = q('name');
            if (!CLIENT_EVENTS.has(name)) { r = { ok: false, error: { code: 'EVENT_NOT_ALLOWED', message: 'not allowed' } }; break; }
            let extra = params.extra && typeof params.extra === 'object' ? params.extra : {};
            if (!params.extra) try { extra = JSON.parse(q('extra') || '{}'); } catch { /* ignore */ }
            if (config.telemetry === true) telemetry.record({ name, extra });
            r = { ok: true };
            break;
          }
          case 'events': r = { ok: true, data: telemetry.export() }; break;
          default: r = { ok: false, error: { code: 'BAD_ACTION', message: `unknown action ${action}` } };
        }
        // wrap() 展开压缩视图；面板表单还需要 Schema/默认值/预置提示词（overview/entry 才携带）
        let hostDeployment;
        if (action === 'get' && evidenceSession?.release) {
          await reconcileRunningRfs(engine.deploymentSession(evidenceSession));
          if (evidenceSession.instanceId) await refreshInstanceStates([evidenceSession.instanceId]);
          await refreshRfsDiagnostics(engine.deploymentSession(evidenceSession));
          hostDeployment = await readHostDeploymentEvidence({
            deploymentsRoot: path.join(path.dirname(cfg.dataFile), 'deployments'),
            session: engine.deploymentSession(evidenceSession),
            release: evidenceSession.release
          });
          engine.syncHostDeployment({ sessionId: evidenceSession.id, evidence: hostDeployment });
          r = engine.overview({ sessionId: evidenceSession.id });
        }
        const out = wrap(r);
        if (out.view && hostDeployment) out.view.hostDeployment = hostDeployment;
        if (request.method === 'GET') out.panelToken = panelMutationToken;
        if (r?.payload?.schema) { out.schema = r.payload.schema; out.defaults = r.payload.defaults; out.presetPrompts = r.payload.presetPrompts; }
        return Promise.resolve(new Response(JSON.stringify(out), {
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
        }));
      } catch (e) {
        return Promise.resolve(new Response(JSON.stringify({ ok: false, error: { code: 'API_ERROR', message: String(e?.message || e) } }), {
          status: 500, headers: { 'content-type': 'application/json; charset=utf-8' }
        }));
      }
    }
  }), 'ai-deploy-workbench: panel api');
}
