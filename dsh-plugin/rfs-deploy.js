import { readRfsDiagnostics } from './rfs-diagnostics.js';
import { randomUUID } from 'node:crypto';
import { createCatalogAssetFetcher } from './managed-assets.js';
import { createRfsBridge } from './rfs-bridge.js';


const endpointOf = (region) => `https://aos.${region}.myhuaweicloud.com`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const safeStackPrefix = (value) => String(value || 'solution')
  .toLowerCase()
  .replace(/[^a-z0-9-]+/g, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, 40) || 'solution';

const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);

const isTransientRfsError = (result) => !result.ok && (
  result.error?.code === 'RFS_TRANSPORT_ERROR' || transientStatuses.has(result.error?.status)
);

function varsStructureOf(session) {
  const schema = session.release?.schema || {};
  return Object.entries(session.config || {})
    .filter(([key, value]) => Object.hasOwn(schema, key) && value !== null && value !== undefined && value !== '')
    .map(([key, value]) => ({ var_key: key, var_value: String(value) }));
}

function secretKeysOf(session) {
  const schema = session?.release?.schema || {};
  const fromSchema = Object.entries(schema)
    .filter(([, field]) => field?.type === 'secret')
    .map(([key]) => key);
  const legacyNames = ['ecs_password', 'admin_password'];
  return [...new Set([...fromSchema, ...legacyNames.filter((name) => Object.hasOwn(schema, name))])];
}

function missingSecretError(session) {
  const missing = secretKeysOf(session).filter((key) => !session.config?.[key]);
  return missing.length ? new Error('缺少实例登录密码，无法执行 RFS 部署。') : null;
}

function accessUrlOf(session, outputs) {
  const explicit = session.release?.output;
  if (explicit) {
    const found = outputs.find((output) => output.name === explicit);
    if (found?.value) {
      const url = String(found.value).match(/https?:\/\/[^\s\u4e00-\u9fa5，。"']+/i)?.[0];
      if (url) return url;
      return String(found.value);
    }
  }
  const fallback = outputs.find((output) => ['eip_address', 'access_instructions'].includes(output.name))?.value;
  return fallback ? String(fallback).match(/https?:\/\/[^\s\u4e00-\u9fa5，。"']+/i)?.[0] || String(fallback) : null;
}

function evidenceOf({ session, stackId, stackName, taskId, resources, outputs, destroyed = false }) {
  const sensitiveKeys = new Set(secretKeysOf(session));
  const safeOutputs = outputs
    .filter((output) => !sensitiveKeys.has(output.name) && !/password|secret|token|credential/i.test(String(output.name || '')))
    .map((output) => ({ name: output.name, value: output.value, type: output.value_type || output.type || null }));
  return {
    status: 'verified',
    solutionId: session.release.id,
    version: session.release.version,
    configVersion: session.configVersion,
    deployment: {
      applied: !destroyed,
      destroyed,
      region: session.release.region || session.config.region || 'cn-north-4',
      stackId,
      stackName,
      taskId,
      source: 'rfs',
      accessUrl: accessUrlOf(session, outputs),
      outputs: safeOutputs,
      resources: resources.map((resource) => ({
        type: resource.logical_resource_type,
        id: resource.physical_resource_id,
        address: resource.logical_resource_name
      }))
    }
  };
}

export async function readAllStackResources({ bridge, stackId, stackName, pageSize = 100 }) {
  const resources = [];
  const seen = new Set();
  let marker = '';
  for (let page = 0; page < 50; page++) {
    const response = await bridge.listStackResources({
      stackName, stackId, limit: pageSize, marker: marker || undefined,
      clientRequestId: randomUUID()
    });
    if (!response.ok) return { ok: false, error: response.error, status: response.status };
    resources.push(...(response.data?.stack_resources || []));
    marker = response.data?.page_info?.next_marker;
    if (!marker) return { ok: true, resources, data: { stack_resources: resources } };
    if (seen.has(marker)) return { ok: false, error: { code: 'RFS_PAGE_LOOP', message: 'RFS 资源分页游标重复。' } };
    seen.add(marker);
  }
  return { ok: false, error: { code: 'RFS_PAGE_LIMIT', message: 'RFS 资源分页超过安全上限。' } };
}

export async function readRfsDeploymentEvidence({ bridge, session, stackId, stackName, taskId }) {
  const [resources, outputs] = await Promise.all([
    readAllStackResources({ bridge, stackName, stackId }),
    bridge.listStackOutputs({ stackName, stackId, clientRequestId: randomUUID() })
  ]);
  if (!resources.ok || !outputs.ok) throw new Error('读取 RFS 资源或输出失败。');
  return evidenceOf({
    session,
    stackId,
    stackName,
    taskId,
    resources: resources.data.stack_resources || [],
    outputs: outputs.data.outputs || []
  });
}

export async function runRfsDeployment({
  engine,
  session,
  catalogDir,
  projectId,
  getCredentials,
  fetchImpl = globalThis.fetch,
  bridge: providedBridge = null,
  sleepImpl = sleep
}) {
  if (!session?.release) throw new Error('当前会话未绑定已发布固定方案。');
  const secretMissing = missingSecretError(session);
  if (secretMissing) throw secretMissing;

  const progress = (step, message, extra = {}) => engine.reportRfsProgress?.({ sessionId: session.id, step, message, ...extra });
  progress(0, '正在读取已发布固定模板');
  const region = session.release.region || 'cn-north-4';
  const endpoint = endpointOf(region);
  const fetcher = createCatalogAssetFetcher({ dir: catalogDir, fetcher: fetchImpl });
  const templateResponse = await fetcher(session.release.templateUrl);
  if (!templateResponse.ok) throw new Error(`读取固定模板失败：HTTP ${templateResponse.status}。`);
  const templateBody = await templateResponse.text();

  const stackName = `${safeStackPrefix(session.release.id)}-${Date.now().toString(36)}`;
  const executionPlanName = `${stackName}-plan`;
  const bridge = providedBridge ?? createRfsBridge({ endpoint, projectId, getCredentials, fetchImpl });
  const varsStructure = varsStructureOf(session);

  progress(1, '正在提交 RFS 资源栈');
  const created = await bridge.createStack({
    stackName,
    description: '解决方案控制台',
    clientRequestId: randomUUID()
  });
  if (!created.ok) throw new Error(`CreateStack failed: ${created.error?.message || `HTTP ${created.error?.status}`}`);

  progress(2, '正在生成 RFS 执行计划', { stackId: created.data.stack_id, stackName });
  const planned = await bridge.createExecutionPlan({
    stackName,
    executionPlanName,
    templateBody,
    varsStructure,
    clientRequestId: randomUUID()
  });
  if (!planned.ok) throw new Error(`CreateExecutionPlan failed: ${planned.error?.message || `HTTP ${planned.error?.status}`}`);

  let planStatus = null;
  for (let attempt = 0; attempt < 120; attempt++) {
    await sleepImpl(2000);
    const metadata = await bridge.getExecutionPlanMetadata({
      stackName,
      executionPlanName,
      stackId: created.data.stack_id,
      executionPlanId: planned.data.execution_plan_id,
      clientRequestId: randomUUID()
    });
    if (!metadata.ok) {
      if (!isTransientRfsError(metadata)) {
        throw new Error(`GetExecutionPlanMetadata failed: ${metadata.error?.message || `HTTP ${metadata.error?.status}`}`);
      }
      continue;
    }
    planStatus = metadata.data.status;
    if (planStatus === 'AVAILABLE' || planStatus === 'CREATION_FAILED') break;
  }
  if (planStatus !== 'AVAILABLE') throw new Error(`执行计划未就绪：${planStatus || 'UNKNOWN'}`);

  progress(3, '执行计划已就绪，正在提交资源部署');
  const applied = await bridge.applyExecutionPlan({
    stackName,
    executionPlanName,
    stackId: created.data.stack_id,
    executionPlanId: planned.data.execution_plan_id,
    clientRequestId: randomUUID()
  });
  if (!applied.ok) throw new Error(`ApplyExecutionPlan failed: ${applied.error?.message || `HTTP ${applied.error?.status}`}`);

  let stackStatus = null;
  for (let attempt = 0; attempt < 180; attempt++) {
    await sleepImpl(5000);
    const metadata = await bridge.getStackMetadata({
      stackName,
      stackId: created.data.stack_id,
      clientRequestId: randomUUID()
    });
    if (!metadata.ok) {
      if (!isTransientRfsError(metadata)) {
        throw new Error(`GetStackMetadata failed: ${metadata.error?.message || `HTTP ${metadata.error?.status}`}`);
      }
      continue;
    }
    if (stackStatus !== metadata.data.status) progress(3, 'RFS 资源栈状态：' + metadata.data.status, { externalTaskId: applied.data.deployment_id });
    stackStatus = metadata.data.status;
    if (/DEPLOYMENT_(COMPLETE|FAILED)$/.test(stackStatus)) break;
  }
  if (stackStatus !== 'DEPLOYMENT_COMPLETE') {
    try {
      const diagnostics = await readRfsDiagnostics({ bridge, stackId: created.data.stack_id, stackName, deploymentId: applied.data.deployment_id, secrets: secretKeysOf(session).map(key=>session.config?.[key]) });
      engine.saveRfsDiagnostics?.({ sessionId: session.id, diagnostics });
    } catch { /* The get view retries read-only diagnostics and exposes unavailable status. */ }
    throw new Error(`RFS 部署未完成：${stackStatus || 'UNKNOWN'}`);
  }

  progress(4, '资源部署成功，正在读取 Outputs 并登记实例');
  const verifiedEvidence = await readRfsDeploymentEvidence({
    bridge,
    session,
    stackId: created.data.stack_id,
    stackName,
    taskId: applied.data.deployment_id
  });
  if (!engine.syncHostDeployment({ sessionId: session.id, evidence: verifiedEvidence })) {
    throw new Error('RFS 部署成功，但工作台实例登记失败。');
  }

  progress(5, 'RFS 部署完成，实例已登记', { status: 'succeeded' });
  return {
    ok: true,
    stackName,
    stackId: created.data.stack_id,
    executionPlanId: planned.data.execution_plan_id,
    deploymentId: applied.data.deployment_id,
    status: stackStatus,
    resourceCount: verifiedEvidence.deployment.resources.length,
    outputCount: verifiedEvidence.deployment.outputs.length,
    accessUrl: verifiedEvidence.deployment.accessUrl,
    outputs: verifiedEvidence.deployment.outputs
  };
}

export async function runRfsCleanup({
  engine,
  session,
  projectId,
  getCredentials,
  fetchImpl = globalThis.fetch,
  bridge: providedBridge = null,
  sleepImpl = sleep
}) {
  if (!session?.release) throw new Error('当前会话未绑定已发布固定方案。');
  const instanceId = session.instanceId;
  if (!instanceId) throw new Error('当前会话尚未完成 RFS 部署，无法一键清理。');
  const instanceResult = engine.instance({ id: instanceId });
  const instance = instanceResult?.payload?.instance;
  if (!instance?.stackId) throw new Error('当前实例缺少 RFS 资源栈 ID，无法一键清理。');

  const region = session.release.region || 'cn-north-4';
  const bridge = providedBridge ?? createRfsBridge({ endpoint: endpointOf(region), projectId, getCredentials, fetchImpl });
  const deleted = await bridge.deleteStack({
    stackName: instance.stackName || instance.stackId,
    stackId: instance.stackId,
    clientRequestId: randomUUID()
  });
  if (!deleted.ok) throw new Error(`DeleteStack failed: ${deleted.error?.message || `HTTP ${deleted.error?.status}`}`);

  let finalStatus = 'DELETION_IN_PROGRESS';
  for (let attempt = 0; attempt < 120; attempt++) {
    await sleepImpl(5000);
    const metadata = await bridge.getStackMetadata({
      stackName: instance.stackName || instance.stackId,
      stackId: instance.stackId,
      clientRequestId: randomUUID()
    });
    if (!metadata.ok) {
      if (metadata.error?.status === 404) {
        finalStatus = 'DELETION_COMPLETE';
        break;
      }
      if (!isTransientRfsError(metadata)) {
        throw new Error(`GetStackMetadata failed: ${metadata.error?.message || `HTTP ${metadata.error?.status}`}`);
      }
      continue;
    }
    finalStatus = metadata.data.status;
    if (/DELETION_(COMPLETE|FAILED)$/.test(finalStatus)) break;
  }
  if (finalStatus !== 'DELETION_COMPLETE') throw new Error(`RFS 清理未完成：${finalStatus}`);

  const evidence = {
    status: 'verified',
    solutionId: session.release.id,
    version: session.release.version,
    configVersion: session.configVersion,
    deployment: {
      applied: false,
      destroyed: true,
      stackId: instance.stackId,
      taskId: instance.taskId || null,
      source: 'rfs',
      accessUrl: null,
      resources: []
    }
  };
  if (!engine.syncHostDeployment({ sessionId: session.id, evidence })) {
    throw new Error('RFS 清理成功，但工作台实例状态更新失败。');
  }
  return { ok: true, stackId: instance.stackId, status: finalStatus };
}
