import assert from 'node:assert/strict';
import test from 'node:test';
import { createRfsHttpClient } from '../rfs-http.js';

const endpoint = 'https://aos.cn-north-4.myhuaweicloud.com';
const projectId = 'project-1';

const clientWith = (status, json = {}) => {
  const calls = [];
  const transport = async (url, request) => {
    calls.push({ url, request });
    return { status, json };
  };
  return { client: createRfsHttpClient({ endpoint, projectId, transport }), calls };
};

test('RFS HTTP client sends CreateStack with the official path and body', async () => {
  const { client, calls } = clientWith(201, { stack_id: 'stack-1' });
  const result = await client.createStack({
    stackName: 'demo-stack',
    templateBody: 'terraform {}',
    varsStructure: { ecs_password: 'encrypted-ref' },
    clientRequestId: 'request-id-1'
  });
  assert.equal(result.ok, true);
  assert.equal(calls[0].url, `${endpoint}/v1/${projectId}/stacks`);
  assert.equal(calls[0].request.method, 'POST');
  assert.equal(calls[0].request.headers['Client-Request-Id'], 'request-id-1');
  assert.equal(calls[0].request.body, JSON.stringify({
    stack_name: 'demo-stack',
    template_body: 'terraform {}',
    vars_structure: { ecs_password: 'encrypted-ref' }
  }));
});

test('RFS HTTP client sends CreateExecutionPlan with the official path', async () => {
  const { client, calls } = clientWith(202, { execution_plan_id: 'plan-1' });
  const result = await client.createExecutionPlan({
    stackName: 'demo-stack',
    executionPlanName: 'demo-plan',
    templateBody: 'terraform {}',
    clientRequestId: 'request-id-2'
  });
  assert.equal(result.ok, true);
  assert.equal(calls[0].url, `${endpoint}/v1/${projectId}/stacks/demo-stack/execution-plans`);
  assert.equal(calls[0].request.method, 'POST');
  assert.equal(calls[0].request.headers['Client-Request-Id'], 'request-id-2');
});

test('RFS HTTP client sends ApplyExecutionPlan with stack and plan names', async () => {
  const { client, calls } = clientWith(202, { deployment_id: 'deployment-1' });
  const result = await client.applyExecutionPlan({
    stackName: 'demo-stack',
    executionPlanName: 'demo-plan',
    stackId: 'stack-1',
    executionPlanId: 'plan-1',
    clientRequestId: 'request-id-3'
  });
  assert.equal(result.ok, true);
  assert.equal(calls[0].url, `${endpoint}/v1/${projectId}/stacks/demo-stack/execution-plans/demo-plan`);
  assert.equal(calls[0].request.method, 'POST');
  assert.equal(calls[0].request.body, JSON.stringify({ stack_id: 'stack-1', execution_plan_id: 'plan-1' }));
});

test('RFS HTTP client reads stack metadata, events, resources and outputs', async () => {
  const { client, calls } = clientWith(200, { stack_id: 'stack-1' });
  assert.equal((await client.getStackMetadata({ stackName: 'demo-stack', stackId: 'stack-1', clientRequestId: 'request-id-4' })).ok, true);
  assert.equal((await client.listStackEvents({ stackName: 'demo-stack', deploymentId: 'deployment-1', clientRequestId: 'request-id-5' })).ok, true);
  assert.equal((await client.listStackResources({ stackName: 'demo-stack', stackId: 'stack-1', clientRequestId: 'request-id-6' })).ok, true);
  assert.equal((await client.listStackOutputs({ stackName: 'demo-stack', stackId: 'stack-1', clientRequestId: 'request-id-7' })).ok, true);
  assert.equal((await client.getExecutionPlanMetadata({
    stackName: 'demo-stack',
    executionPlanName: 'demo-plan',
    stackId: 'stack-1',
    executionPlanId: 'plan-1',
    clientRequestId: 'request-id-8'
  })).ok, true);
  assert.deepEqual(calls.map((call) => call.url), [
    `${endpoint}/v1/${projectId}/stacks/demo-stack/metadata?stack_id=stack-1`,
    `${endpoint}/v1/${projectId}/stacks/demo-stack/events?deployment_id=deployment-1`,
    `${endpoint}/v1/${projectId}/stacks/demo-stack/resources?stack_id=stack-1`,
    `${endpoint}/v1/${projectId}/stacks/demo-stack/outputs?stack_id=stack-1`
    ,
    `${endpoint}/v1/${projectId}/stacks/demo-stack/execution-plans/demo-plan/metadata?stack_id=stack-1&execution_plan_id=plan-1`
  ]);
});

test('RFS HTTP client sends DeleteStack with the official path and query', async () => {
  const { client, calls } = clientWith(202, {});
  const result = await client.deleteStack({ stackName: 'demo-stack', stackId: 'stack-1', clientRequestId: 'request-id-8' });
  assert.equal(result.ok, true);
  assert.equal(calls[0].url, `${endpoint}/v1/${projectId}/stacks/demo-stack?stack_id=stack-1`);
  assert.equal(calls[0].request.method, 'DELETE');
});

test('RFS HTTP client rejects non-success status without fabricating data', async () => {
  const { client } = clientWith(400, { error_code: 'AOS.0001', error_msg: 'bad request' });
  const result = await client.createStack({ stackName: 'bad stack' });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'RFS_HTTP_ERROR');
  assert.equal(result.error.status, 400);
});
