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

function varsStructureOf(session) {
  const schema = session.release?.schema || {};
  return Object.entries(session.config || {})
    .filter(([key, value]) => Object.hasOwn(schema, key) && value !== null && value !== undefined && value !== '')
    .map(([key, value]) => ({ var_key: key, var_value: String(value) }));
}

function evidenceOf({ session, stackId, taskId, resources, outputs, destroyed = false }) {
  const accessUrl = outputs.find((output) => output.name === 'eip_address')?.value || null;
  return {
    status: 'verified',
    solutionId: session.release.id,
    version: session.release.version,
    configVersion: session.configVersion,
    deployment: {
      applied: !destroyed,
      destroyed,
      stackId,
      stackName,
      taskId,
      source: 'rfs',
      accessUrl,
      resources: resources.map((resource) => ({
        type: resource.logical_resource_type,
        id: resource.physical_resource_id,
        address: resource.logical_resource_name
      }))
    }
  };
}

export async function runRfsDeployment({ engine, session, catalogDir, projectId, getCredentials, fetchImpl = globalThis.fetch }) {
  if (!session?.release) throw new Error('当前会话未绑定已发布固定方案。');
  if (!session.config?.admin_password) throw new Error('缺少实例登录密码，无法执行 RFS 部署。');

  const region = session.release.region || 'cn-north-4';
  const endpoint = endpointOf(region);
  const fetcher = createCatalogAssetFetcher({ dir: catalogDir, fetcher: fetchImpl });
  const templateResponse = await fetcher(session.release.templateUrl);
  if (!templateResponse.ok) throw new Error(`读取固定模板失败：HTTP ${templateResponse.status}。`);
  const templateBody = await templateResponse.text();

  const stackName = `${safeStackPrefix(session.release.id)}-${Date.now().toString(36)}`;
  const executionPlanName = `${stackName}-plan`;
  const bridge = createRfsBridge({ endpoint, projectId, getCredentials, fetchImpl });

  const created = await bridge.createStack({
    stackName,
    clientRequestId: randomUUID()
  });
  if (!created.ok) throw new Error(`CreateStack failed: ${created.error?.message || `HTTP ${created.error?.status}`}`);

  const planned = await bridge.createExecutionPlan({
    stackName,
    executionPlanName,
    templateBody,
    varsStructure: varsStructureOf(session),
    clientRequestId: randomUUID()
  });
  if (!planned.ok) throw new Error(`CreateExecutionPlan failed: ${planned.error?.message || `HTTP ${planned.error?.status}`}`);

  let planStatus = null;
  for (let attempt = 0; attempt < 120; attempt++) {
    await sleep(2000);
    const metadata = await bridge.getExecutionPlanMetadata({
      stackName,
      executionPlanName,
      stackId: created.data.stack_id,
      executionPlanId: planned.data.execution_plan_id,
      clientRequestId: randomUUID()
    });
    if (!metadata.ok) throw new Error(`GetExecutionPlanMetadata failed: ${metadata.error?.message || `HTTP ${metadata.error?.status}`}`);
    planStatus = metadata.data.status;
    if (planStatus === 'AVAILABLE' || planStatus === 'CREATION_FAILED') break;
  }
  if (planStatus !== 'AVAILABLE') throw new Error(`执行计划未就绪：${planStatus || 'UNKNOWN'}`);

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
    await sleep(5000);
    const metadata = await bridge.getStackMetadata({
      stackName,
      stackId: created.data.stack_id,
      clientRequestId: randomUUID()
    });
    if (!metadata.ok) throw new Error(`GetStackMetadata failed: ${metadata.error?.message || `HTTP ${metadata.error?.status}`}`);
    stackStatus = metadata.data.status;
    if (/DEPLOYMENT_(COMPLETE|FAILED)$/.test(stackStatus)) break;
  }
  if (stackStatus !== 'DEPLOYMENT_COMPLETE') throw new Error(`RFS 部署未完成：${stackStatus || 'UNKNOWN'}`);

  const [resources, outputs] = await Promise.all([
    bridge.listStackResources({ stackName, stackId: created.data.stack_id, clientRequestId: randomUUID() }),
    bridge.listStackOutputs({ stackName, stackId: created.data.stack_id, clientRequestId: randomUUID() })
  ]);
  if (!resources.ok || !outputs.ok) throw new Error('读取 RFS 资源或输出失败。');

  const evidence = evidenceOf({
    session,
    stackId: created.data.stack_id,
    taskId: applied.data.deployment_id,
    resources: resources.data.stack_resources || [],
    outputs: outputs.data.outputs || []
  });
  if (!engine.syncHostDeployment({ sessionId: session.id, evidence })) {
    throw new Error('RFS 部署成功，但工作台实例登记失败。');
  }

  return {
    ok: true,
    stackName,
    stackId: created.data.stack_id,
    executionPlanId: planned.data.execution_plan_id,
    deploymentId: applied.data.deployment_id,
    status: stackStatus,
    resourceCount: (resources.data.stack_resources || []).length,
    outputCount: (outputs.data.outputs || []).length
  };
}

export async function runRfsCleanup({ engine, session, projectId, getCredentials, fetchImpl = globalThis.fetch }) {
  if (!session?.release) throw new Error('当前会话未绑定已发布固定方案。');
  const instanceId = session.instanceId;
  if (!instanceId) throw new Error('当前会话尚未完成 RFS 部署，无法一键清理。');
  const instanceResult = engine.instance({ id: instanceId });
  const instance = instanceResult?.payload?.instance;
  if (!instance?.stackId) throw new Error('当前实例缺少 RFS 资源栈 ID，无法一键清理。');

  const region = session.release.region || 'cn-north-4';
  const bridge = createRfsBridge({ endpoint: endpointOf(region), projectId, getCredentials, fetchImpl });
  const deleted = await bridge.deleteStack({
    stackName: instance.stackName || instance.stackId,
    stackId: instance.stackId,
    clientRequestId: randomUUID()
  });
  if (!deleted.ok) throw new Error(`DeleteStack failed: ${deleted.error?.message || `HTTP ${deleted.error?.status}`}`);

  let finalStatus = 'DELETION_IN_PROGRESS';
  for (let attempt = 0; attempt < 120; attempt++) {
    await sleep(5000);
    const metadata = await bridge.getStackMetadata({
      stackName: instance.stackName || instance.stackId,
      stackId: instance.stackId,
      clientRequestId: randomUUID()
    });
    if (!metadata.ok) {
      finalStatus = 'DELETION_COMPLETE';
      break;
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
