import assert from 'node:assert/strict';
import test from 'node:test';
import { readAllStackResources, runRfsCleanup, runRfsDeployment } from '../rfs-deploy.js';

const noSleep = async () => {};

const deploymentSession = () => ({
  id: 'session-1',
  instanceId: 'instance-1',
  configVersion: 2,
  config: { region: 'cn-north-4', admin_password: 'unit-secret' },
  release: {
    id: 'unit-solution',
    version: '1.0.0',
    region: 'cn-north-4',
    templateUrl: 'https://unit-test.obs.cn-north-4.myhuaweicloud.com/main.tf'
  }
});

const transient = (message) => ({
  ok: false,
  error: { code: 'RFS_TRANSPORT_ERROR', message }
});

const serverError = () => ({
  ok: false,
  error: { code: 'RFS_HTTP_ERROR', message: 'server unavailable', status: 503 }
});

const notFound = () => ({
  ok: false,
  error: { code: 'RFS_HTTP_ERROR', message: 'not found', status: 404 }
});

test('RFS deployment retries transient polling failures before registering the instance', async () => {
  const syncedEvidence = [];
  const progress = [];
  const engine = {
    reportRfsProgress: (event) => progress.push(event),
    syncHostDeployment({ evidence }) {
      syncedEvidence.push(evidence);
      return true;
    }
  };
  const metadata = {
    executionPlan: [transient('plan metadata timeout'), { ok: true, data: { status: 'AVAILABLE' } }],
    stack: [serverError(), { ok: true, data: { status: 'DEPLOYMENT_COMPLETE' } }]
  };
  let createStackOptions = null;
  const bridge = {
    createStack: async (options) => {
      createStackOptions = options;
      return { ok: true, data: { stack_id: 'stack-1' } };
    },
    createExecutionPlan: async () => ({ ok: true, data: { execution_plan_id: 'plan-1' } }),
    applyExecutionPlan: async () => ({ ok: true, data: { deployment_id: 'deployment-1' } }),
    getExecutionPlanMetadata: async () => metadata.executionPlan.shift(),
    getStackMetadata: async () => metadata.stack.shift(),
    listStackResources: async () => ({ ok: true, data: { stack_resources: [] } }),
    listStackOutputs: async () => ({ ok: true, data: { outputs: [] } })
  };
  const fetchImpl = async () => new Response('terraform {}', { status: 200 });
  const result = await runRfsDeployment({
    engine,
    session: deploymentSession(),
    catalogDir: null,
    projectId: 'project-1',
    getCredentials: async () => ({ ak: 'AKEXAMPLE', sk: 'SKEXAMPLE' }),
    fetchImpl,
    bridge,
    sleepImpl: noSleep
  });
  assert.equal(result.ok, true);
  assert.equal(metadata.executionPlan.length, 0);
  assert.equal(metadata.stack.length, 0);
  assert.equal(syncedEvidence.length, 1);
  assert.equal(syncedEvidence[0].deployment.stackId, 'stack-1');
  assert.equal(createStackOptions.description, '解决方案控制台');
  assert.deepEqual(progress.map(x=>x.step), [0,1,2,3,3,4,5]);
  assert.equal(progress.at(-1).status, 'succeeded');
});

test('RFS cleanup waits through transient metadata failures before marking deletion complete', async () => {
  const syncedEvidence = [];
  const engine = {
    instance: () => ({ payload: { instance: { stackId: 'stack-1', stackName: 'stack-1' } } }),
    syncHostDeployment({ evidence }) {
      syncedEvidence.push(evidence);
      return true;
    }
  };
  const metadataResults = [serverError(), transient('metadata timeout'), notFound()];
  const bridge = {
    deleteStack: async () => ({ ok: true, data: {} }),
    getStackMetadata: async () => metadataResults.shift()
  };
  const result = await runRfsCleanup({
    engine,
    session: deploymentSession(),
    projectId: 'project-1',
    getCredentials: async () => ({ ak: 'AKEXAMPLE', sk: 'SKEXAMPLE' }),
    bridge,
    sleepImpl: noSleep
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'DELETION_COMPLETE');
  assert.equal(metadataResults.length, 0);
  assert.equal(syncedEvidence.length, 1);
  assert.equal(syncedEvidence[0].deployment.destroyed, true);
});

test('RFS cleanup never treats a non-404 metadata failure as deletion success', async () => {
  const engine = {
    instance: () => ({ payload: { instance: { stackId: 'stack-1', stackName: 'stack-1' } } }),
    syncHostDeployment: () => {
      assert.fail('must not mark an uncertain stack as destroyed');
    }
  };
  const bridge = {
    deleteStack: async () => ({ ok: true, data: {} }),
    getStackMetadata: async () => ({
      ok: false,
      error: { code: 'RFS_HTTP_ERROR', message: 'access denied', status: 403 }
    })
  };
  await assert.rejects(
    () => runRfsCleanup({
      engine,
      session: deploymentSession(),
      projectId: 'project-1',
      getCredentials: async () => ({ ak: 'AKEXAMPLE', sk: 'SKEXAMPLE' }),
      bridge,
      sleepImpl: noSleep
    }),
    /access denied/
  );
});

test('RFS deployment failure reads and saves resource-level cloud diagnostics', async () => {
  let saved;
  const engine={reportRfsProgress(){},saveRfsDiagnostics({diagnostics}){saved=diagnostics;}};
  const bridge={
    createStack:async()=>({ok:true,data:{stack_id:'failed-stack'}}),
    createExecutionPlan:async()=>({ok:true,data:{execution_plan_id:'plan'}}),
    getExecutionPlanMetadata:async()=>({ok:true,data:{status:'AVAILABLE'}}),
    applyExecutionPlan:async()=>({ok:true,data:{deployment_id:'deployment'}}),
    getStackMetadata:async()=>({ok:true,data:{status:'DEPLOYMENT_FAILED'}}),
    listStackEvents:async()=>({ok:true,data:{stack_events:[{event_type:'CREATION_FAILED',resource_type:'huaweicloud_vpc',resource_name:'vpc',event_message:'VPC.0115 The router name has exist'}]}}),
    listStackResources:async()=>({ok:true,data:{stack_resources:[]}})
  };
  await assert.rejects(runRfsDeployment({engine,session:deploymentSession(),catalogDir:null,projectId:'project',bridge,sleepImpl:noSleep,fetchImpl:async()=>new Response('terraform {}')}),/DEPLOYMENT_FAILED/);
  assert.equal(saved.stackId,'failed-stack');assert.equal(saved.failures[0].code,'VPC.0115');assert.equal(saved.failures[0].resource,'huaweicloud_vpc.vpc');
});

test('RFS resource registration follows every pagination marker', async () => {
  const pages = [
    { stack_resources: [{ logical_resource_type: 'a', physical_resource_id: '1' }], page_info: { next_marker: 'next' } },
    { stack_resources: [{ logical_resource_type: 'b', physical_resource_id: '2' }] }
  ];
  const bridge = {
    listStackResources: async ({ marker }) => ({ ok: true, data: pages[marker ? 1 : 0] })
  };
  const result = await readAllStackResources({ bridge, stackId: 'stack', stackName: 'stack-name' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.resources.map((row) => row.physical_resource_id), ['1', '2']);
});
