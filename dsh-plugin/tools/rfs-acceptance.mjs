import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../catalog.js';
import { createCatalogAssetFetcher } from '../managed-assets.js';
import { createRfsBridge } from '../rfs-bridge.js';

const require = createRequire(path.join(os.homedir(), '.aishell', 'profiles', 'desktop', 'package.json'));
const credentialStore = await import(pathToFileURL(require.resolve('@huaweidevtools/aishell-dsh-credentials-store')).href);
const credentialAccounts = await import(pathToFileURL(require.resolve('@huaweidevtools/aishell-dsh-credentials-store/accounts')).href);
const credentialVerify = await import(pathToFileURL(require.resolve('@huaweidevtools/aishell-dsh-credentials-store/verify')).href);

const catalogDir = process.env.SAC_CATALOG_DIR
  || path.join(process.cwd(), '..', '.sac-web', 'catalog');
const reportFile = process.env.SAC_RFS_ACCEPTANCE_REPORT
  || path.join(process.cwd(), '..', '.sac-web', 'rfs-acceptance-report.json');
const cleanup = process.argv.includes('--cleanup');

const pair = credentialAccounts.readStoredPair(credentialStore.createCredentialsStore());
if (!pair?.ak || !pair?.sk) throw new Error('Huawei Cloud credentials are unavailable.');

const verified = await credentialVerify.verifyCredentials(pair, { region: 'cn-north-4', timeoutMs: 15000 });
if (!verified?.ok) throw new Error('Huawei Cloud credential verification failed.');
const project = verified.account.projects.find((item) => item.name === 'cn-north-4');
if (!project?.id) throw new Error('cn-north-4 project was not found for the current credentials.');

const catalog = createCatalog({
  dir: catalogDir,
  fetcher: createCatalogAssetFetcher({ dir: catalogDir })
});
const release = await catalog.resolve('hermes-agent', '1.0.4');
if (!release) throw new Error('hermes-agent@1.0.4 is unavailable.');

const catalogAssetFetcher = createCatalogAssetFetcher({ dir: catalogDir });
const templateResponse = await catalogAssetFetcher(release.templateUrl);
if (!templateResponse.ok) throw new Error(`Failed to read the managed Hermes template: HTTP ${templateResponse.status}.`);
const templateBody = await templateResponse.text();

const generatedPassword = randomBytes(18).toString('base64url').replace(/[-_]/g, 'A').slice(0, 18) + 'a9!';
const stackName = `sac-hermes-rfs-${Date.now().toString(36)}`;
const executionPlanName = `${stackName}-plan`;
const bridge = createRfsBridge({
  endpoint: 'https://aos.cn-north-4.myhuaweicloud.com',
  projectId: project.id,
  getCredentials: async () => pair
});

const report = {
  solutionId: 'hermes-agent',
  version: '1.0.4',
  region: 'cn-north-4',
  projectId: project.id,
  stackName,
  executionPlanName,
  startedAt: new Date().toISOString(),
  passwordPolicy: 'generated 8-26 character password; not logged',
  steps: []
};

try {
  const created = await bridge.createStack({
    stackName,
    clientRequestId: randomUUID()
  });
  if (!created.ok) throw new Error(`CreateStack failed: HTTP ${created.error?.status || 'unknown'} ${JSON.stringify(created.error?.body || {})}`);
  report.stackId = created.data.stack_id;
  report.steps.push({ step: 'createStack', status: 'accepted', stackId: created.data.stack_id });

  const planned = await bridge.createExecutionPlan({
    stackName,
    executionPlanName,
    templateBody,
    varsStructure: [{ var_key: 'admin_password', var_value: generatedPassword }],
    clientRequestId: randomUUID()
  });
  if (!planned.ok) throw new Error(`CreateExecutionPlan failed: HTTP ${planned.error?.status || 'unknown'}`);
  report.executionPlanId = planned.data.execution_plan_id;
  report.steps.push({ step: 'createExecutionPlan', status: 'accepted', executionPlanId: planned.data.execution_plan_id });

  let planStatus = null;
  for (let attempt = 0; attempt < 120; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const planMetadata = await bridge.getExecutionPlanMetadata({
      stackName,
      executionPlanName,
      stackId: created.data.stack_id,
      executionPlanId: planned.data.execution_plan_id,
      clientRequestId: randomUUID()
    });
    if (!planMetadata.ok) throw new Error(`GetExecutionPlanMetadata failed: HTTP ${planMetadata.error?.status || 'unknown'} ${JSON.stringify(planMetadata.error?.body || {})}`);
    planStatus = planMetadata.data.status;
    report.executionPlanStatus = planStatus;
    if (/^(AVAILABLE|CREATION_FAILED)$/.test(planStatus)) break;
  }
  if (planStatus !== 'AVAILABLE') throw new Error(`Execution plan did not become available; final status: ${planStatus}`);
  report.steps.push({ step: 'executionPlan', status: 'available' });

  const applied = await bridge.applyExecutionPlan({
    stackName,
    executionPlanName,
    stackId: created.data.stack_id,
    executionPlanId: planned.data.execution_plan_id,
    clientRequestId: randomUUID()
  });
  if (!applied.ok) throw new Error(`ApplyExecutionPlan failed: HTTP ${applied.error?.status || 'unknown'} ${JSON.stringify(applied.error?.body || {})}`);
  report.deploymentId = applied.data.deployment_id;
  report.steps.push({ step: 'applyExecutionPlan', status: 'accepted', deploymentId: applied.data.deployment_id });

  let status = null;
  for (let attempt = 0; attempt < 180; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10000));
    const metadata = await bridge.getStackMetadata({
      stackName,
      stackId: created.data.stack_id,
      clientRequestId: randomUUID()
    });
    if (!metadata.ok) throw new Error(`GetStackMetadata failed: HTTP ${metadata.error?.status || 'unknown'}`);
    status = metadata.data.status;
    report.stackStatus = status;
    if (/DEPLOYMENT_(COMPLETE|FAILED)$/.test(status)) break;
  }
  if (status !== 'DEPLOYMENT_COMPLETE') throw new Error(`RFS deployment did not complete; final status: ${status}`);
  report.steps.push({ step: 'deployment', status: 'complete' });

  const [resources, outputs, events] = await Promise.all([
    bridge.listStackResources({ stackName, stackId: created.data.stack_id, clientRequestId: randomUUID() }),
    bridge.listStackOutputs({ stackName, stackId: created.data.stack_id, clientRequestId: randomUUID() }),
    bridge.listStackEvents({ stackName, stackId: created.data.stack_id, deploymentId: applied.data.deployment_id, clientRequestId: randomUUID() })
  ]);
  if (!resources.ok || !outputs.ok || !events.ok) throw new Error('Failed to read stack resources, outputs, or events.');
  report.resources = resources.data.stack_resources || [];
  report.outputs = outputs.data.outputs || [];
  report.events = events.data.stack_events || [];
  report.steps.push({
    step: 'operationalSnapshot',
    status: 'complete',
    resourceCount: report.resources.length,
    outputCount: report.outputs.length,
    eventCount: report.events.length
  });
} catch (error) {
  report.error = String(error?.message || error);
  report.failedAt = new Date().toISOString();
} finally {
  if (cleanup && report.stackId) {
    const deleted = await bridge.deleteStack({
      stackName,
      stackId: report.stackId,
      clientRequestId: randomUUID()
    });
    report.cleanup = deleted.ok
      ? { status: 'accepted' }
      : { status: 'failed', error: deleted.error?.message || `HTTP ${deleted.error?.status || 'unknown'}` };
    if (deleted.ok) {
      report.steps.push({ step: 'deleteStack', status: 'accepted' });
      for (let attempt = 0; attempt < 60; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        const metadata = await bridge.getStackMetadata({
          stackName,
          stackId: report.stackId,
          clientRequestId: randomUUID()
        });
        if (!metadata.ok) {
          report.cleanup.status = 'DELETION_COMPLETE';
          break;
        }
        report.cleanup.status = metadata.data.status;
        if (/DELETION_(COMPLETE|FAILED)$/.test(metadata.data.status)) break;
      }
    }
  }
  report.finishedAt = new Date().toISOString();
  await mkdir(path.dirname(reportFile), { recursive: true });
  await writeFile(reportFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({
    ok: !report.error,
    stackName,
    stackId: report.stackId,
    status: report.stackStatus,
    resourceCount: report.resources?.length || 0,
    outputCount: report.outputs?.length || 0,
    eventCount: report.events?.length || 0,
    cleanup: report.cleanup?.status || 'not-requested',
    reportFile
  }, null, 2));
}
