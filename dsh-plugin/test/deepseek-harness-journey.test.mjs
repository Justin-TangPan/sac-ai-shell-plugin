import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseTemplate } from '../catalog.js';
import { createEngine } from '../engine.js';
import { runRfsCleanup, runRfsDeployment } from '../rfs-deploy.js';

const noSleep = async () => {};
const templatePath = new URL('../../candidates/deepseek-harness-cn-north4/deploying-deepseek-harness_v1.tf', import.meta.url);
const templateUrl = new URL('https://unit-test.obs.cn-north-4.myhuaweicloud.com/deploying-deepseek-harness_v1.tf');
const templateBytes = readFileSync(templatePath);
const asset = {
  id: 'deepseek-harness',
  version: '1.0.0',
  epsVar: 'none',
  output: '访问入口',
  templateUrl: templateUrl.href,
  checksum: createHash('sha256').update(templateBytes).digest('hex'),
  userVariables: [
    'ecs_name',
    'ecs_flavor_id',
    'ecs_password',
    'system_disk_size',
    'eip_size',
    'charging_mode',
    'charging_period'
  ]
};

const release = {
  ...asset,
  ...parseTemplate(templateUrl, templateBytes, asset),
  name: 'DeepSeek Harness 部署',
  region: 'cn-north-4',
  presetPrompts: [],
  delivery: {
    nodeMapping: [],
    stateMapping: {},
    healthCheck: { enabled: false, type: '', urlTemplate: '' },
    exceptionPolicy: {},
    capability: { monitor: false, logs: false, resize: false, uninstall: true },
    supportTicket: ''
  }
};

function createJourneyEngine() {
  return createEngine({
    solutions: {},
    mode: 'real',
    adapters: {
      validate: () => ({ errors: [] }),
      bssQuote: async ({ items }) => ({
        ok: true,
        total: 188.88,
        unit: '元/月',
        items: items.map((item) => ({ name: item.name, amount: 62.96 }))
      })
    }
  });
}

function outputBridge() {
  let createStackOptions = null;
  return {
    get options() {
      return createStackOptions;
    },
    createStack: async (options) => {
      createStackOptions = options;
      return { ok: true, data: { stack_id: 'stack-deepseek-1' } };
    },
    createExecutionPlan: async () => ({ ok: true, data: { execution_plan_id: 'plan-deepseek-1' } }),
    applyExecutionPlan: async () => ({ ok: true, data: { deployment_id: 'deployment-deepseek-1' } }),
    getExecutionPlanMetadata: async () => ({ ok: true, data: { status: 'AVAILABLE' } }),
    getStackMetadata: async () => ({ ok: true, data: { status: 'DEPLOYMENT_COMPLETE' } }),
    listStackResources: async () => ({ ok: true, data: { stack_resources: [{ logical_resource_type: 'huaweicloud_compute_instance', logical_resource_name: 'ecs', physical_resource_id: 'ecs-1' }] } }),
    listStackOutputs: async () => ({
      ok: true,
      data: { outputs: [{ name: '访问入口', value: 'http://203.0.113.10:3081/', value_type: 'string' }] }
    })
  };
}

test('DeepSeek Harness simulated journey: plan, quote, RFS deploy, access and cleanup', async () => {
  const engine = createJourneyEngine();
  const opened = engine.openRelease(release, 'journey-dsh');
  assert.equal(opened.ok, true);
  const session = engine.boundSession('journey-dsh');
  assert.ok(session);

  assert.equal(session.release.schema.vpc_name, undefined);
  assert.equal(session.release.schema.secgroup_name, undefined);
  assert.equal(session.release.schema.ecs_password.type, 'secret');

  engine.updateConfig({ sessionId: session.id, key: 'ecs_name', value: 'deepseek-harness-acceptance' });
  engine.updateConfig({ sessionId: session.id, key: 'ecs_flavor_id', value: 'x1.2u.4g' });

  const validation = engine.validate({ sessionId: session.id });
  assert.equal(validation.ok, true);
  assert.equal(validation.payload.validation.ok, true);

  const quote = await engine.quote({ sessionId: session.id });
  assert.equal(quote.ok, true);
  assert.equal(quote.payload.quoteId, session.activeQuoteId);
  assert.equal(quote.payload.view.quote.total, '188.88');
  const quoted = engine.overview({ sessionId: session.id }).payload.view;
  const configVersionBeforeSecret = quoted.conversation.configVersion;
  const quoteIdBeforeSecret = quoted.quote.id;

  engine.updateConfig({ sessionId: session.id, key: 'ecs_password', value: 'Strong1Pass!' });
  const afterSecret = engine.overview({ sessionId: session.id }).payload.view;
  assert.equal(afterSecret.conversation.configVersion, configVersionBeforeSecret);
  assert.equal(afterSecret.quote.id, quoteIdBeforeSecret);
  assert.equal(afterSecret.quote.status, 'valid');

  const fetchImpl = async () => new Response(templateBytes, { status: 200 });
  const bridge = outputBridge();
  const deployment = await runRfsDeployment({
    engine,
    session: engine.boundSession('journey-dsh'),
    catalogDir: null,
    projectId: 'project-deepseek-1',
    getCredentials: async () => ({ ak: 'AKEXAMPLE', sk: 'SKEXAMPLE' }),
    fetchImpl,
    bridge,
    sleepImpl: noSleep
  });
  assert.equal(deployment.ok, true);
  assert.equal(deployment.accessUrl, 'http://203.0.113.10:3081/');
  assert.equal(bridge.options.description, '解决方案控制台');

  const deployed = engine.boundSession('journey-dsh');
  const instanceId = deployed.instanceId;
  assert.ok(instanceId);
  const instance = engine.instance({ id: instanceId }).payload.instance;
  assert.equal(instance.stackId, 'stack-deepseek-1');
  assert.equal(instance.source, 'rfs');

  const cleanup = await runRfsCleanup({
    engine,
    session: engine.boundSession('journey-dsh'),
    projectId: 'project-deepseek-1',
    getCredentials: async () => ({ ak: 'AKEXAMPLE', sk: 'SKEXAMPLE' }),
    fetchImpl,
    bridge: {
      deleteStack: async () => ({ ok: true, data: {} }),
      getStackMetadata: async () => ({ ok: false, error: { code: 'RFS_HTTP_ERROR', status: 404, message: 'not found' } })
    },
    sleepImpl: noSleep
  });
  assert.equal(cleanup.ok, true);
  assert.equal(engine.instance({ id: instanceId }).payload.instance.state, 'uninstalled');
});
