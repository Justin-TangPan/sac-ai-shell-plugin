import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseTemplate } from '../catalog.js';

const candidateTf = new URL('../../candidates/deepseek-harness-cn-north4/deploying-deepseek-harness_v1.tf', import.meta.url);
const catalogDraft = {
  id: 'deepseek-harness',
  version: '1.0.0',
  name: 'DeepSeek Harness 部署',
  app: 'DeepSeek Harness',
  description: 'DeepSeek Harness',
  prompt: 'Deploy DeepSeek Harness.',
  epsVar: 'none',
  output: '访问入口',
  templateUrl: 'https://unit-test.obs.cn-north-4.myhuaweicloud.com/deploying-deepseek-harness_v1.tf',
  userVariables: ['ecs_name', 'ecs_flavor_id', 'ecs_password', 'system_disk_size', 'eip_size', 'charging_mode', 'charging_period'],
  bom: [],
  regions: [],
  delivery: {}
};

test('DeepSeek Harness template exposes a sensitive ecs_password secret and ECS admin_pass', async () => {
  const tf = await readFile(candidateTf);
  const text = tf.toString('utf8');
  assert.doesNotMatch(text, /variable\s+"(?:admin_password|keypair_name|key_pair|password)"\s*\{/);
  assert.match(text, /variable\s+"ecs_password"\s*\{/);
  assert.match(text, /sensitive\s*=\s*true/);
  assert.match(text, /admin_pass\s*=\s*var\.ecs_password/);
  const parsed = parseTemplate(
    new URL(catalogDraft.templateUrl),
    tf,
    catalogDraft
  );
  assert.equal(parsed.schema.ecs_password.type, 'secret');
  assert.equal(parsed.schema.ecs_password.default, '');
  assert.equal(parsed.schema.ecs_password.required, true);
  assert.equal(parsed.schema.ecs_password.minLength, 8);
  assert.equal(parsed.schema.ecs_password.maxLength, 26);
  assert.equal(parsed.schema.ecs_password.label, 'ECS 登录密码');
  assert.deepEqual([...Object.keys(parsed.schema)].sort(), [...catalogDraft.userVariables].sort());
  assert.deepEqual(parsed.plan.outputs, ['访问入口']);
});

test('native sensitive ecs_password with null or empty Terraform default is inferred as required', () => {
  for (const defaultValue of ['null', '""']) {
    const bytes = Buffer.from(`
variable "ecs_password" {
  type = string
  sensitive = true
  default = ${defaultValue}
}
resource "huaweicloud_compute_instance" "app" {
  admin_pass = var.ecs_password
}
`);
    const parsed = parseTemplate(
      new URL('https://unit-test.obs.cn-north-4.myhuaweicloud.com/ecs-password.tf'),
      bytes,
      {
        id: 'native-password',
        epsVar: 'none',
        output: 'none',
        userVariables: ['ecs_password'],
        previewOnly: false
      }
    );
    assert.equal(parsed.schema.ecs_password.type, 'secret');
    assert.equal(parsed.schema.ecs_password.required, true);
    assert.equal(parsed.schema.ecs_password.default, '');
    assert.equal(parsed.schema.ecs_password.minLength, 8);
    assert.equal(parsed.schema.ecs_password.maxLength, 26);
  }
  assert.throws(() => parseTemplate(
    new URL('https://unit-test.obs.cn-north-4.myhuaweicloud.com/ecs-password.tf'),
    Buffer.from(`
variable "ecs_password" {
  type = string
  sensitive = true
  default = "plain-text-password"
}
resource "huaweicloud_compute_instance" "app" {
  admin_pass = var.ecs_password
}
`),
    {
      id: 'native-password',
      epsVar: 'none',
      output: 'none',
      userVariables: ['ecs_password'],
      previewOnly: false
    }
  ), /不得携带明文默认值/);
});
