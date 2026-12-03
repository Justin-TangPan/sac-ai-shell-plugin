import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRfsApplyExecutionPlanRequest,
  buildRfsCreateExecutionPlanRequest,
  buildRfsCreateStackRequest,
  rfsApplyExecutionPlanUrl,
  rfsCreateExecutionPlanUrl,
  rfsCreateStackUrl
} from '../rfs-api.js';

test('RFS URL builders follow official v1 stack and execution-plan paths', () => {
  assert.equal(rfsCreateStackUrl('https://aos.example', 'pid-1'), 'https://aos.example/v1/pid-1/stacks');
  assert.equal(
    rfsCreateExecutionPlanUrl('https://aos.example', 'pid-1', 'stack 1'),
    'https://aos.example/v1/pid-1/stacks/stack%201/execution-plans'
  );
  assert.equal(
    rfsApplyExecutionPlanUrl('https://aos.example', 'pid-1', 'stack 1', 'plan 1'),
    'https://aos.example/v1/pid-1/stacks/stack%201/execution-plans/plan%201'
  );
});

test('RFS request builders use official field names and required request IDs', () => {
  const createStack = buildRfsCreateStackRequest({
    stackName: 'demo-stack',
    templateBody: 'terraform {}',
    varsStructure: { ecs_password: 'secret-ref' },
    clientRequestId: 'request-id-1'
  });
  assert.equal(createStack.method, 'POST');
  assert.equal(createStack.headers['Client-Request-Id'], 'request-id-1');
  assert.equal(createStack.body.stack_name, 'demo-stack');
  assert.equal(createStack.body.template_body, 'terraform {}');
  assert.deepEqual(createStack.body.vars_structure, { ecs_password: 'secret-ref' });

  const createPlan = buildRfsCreateExecutionPlanRequest({
    executionPlanName: 'demo-plan',
    templateBody: 'terraform {}',
    clientRequestId: 'request-id-2'
  });
  assert.equal(createPlan.body.execution_plan_name, 'demo-plan');
  assert.equal(createPlan.headers['Client-Request-Id'], 'request-id-2');

  const applyPlan = buildRfsApplyExecutionPlanRequest({
    stackId: 'stack-1',
    executionPlanId: 'plan-1',
    clientRequestId: 'request-id-3'
  });
  assert.equal(applyPlan.body.stack_id, 'stack-1');
  assert.equal(applyPlan.body.execution_plan_id, 'plan-1');
});
