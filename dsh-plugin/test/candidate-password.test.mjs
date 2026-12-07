import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseTemplate } from '../catalog.js';

const candidateTf = new URL('../../candidates/hermes-agent-formal/deploying-hermes-agent_v1_candidate.tf', import.meta.url);
const catalogDraft = new URL('../../candidates/hermes-agent-formal/catalog-draft.json', import.meta.url);
const candidateSkill = new URL('../../candidates/hermes-agent-formal/SKILL.md', import.meta.url);

test('candidate Hermes template exposes a sensitive admin_password secret and ECS admin_pass', async () => {
  const [tf, draft] = await Promise.all([readFile(candidateTf), readFile(catalogDraft, 'utf8')]);
  const text = tf.toString('utf8');
  assert.doesNotMatch(text, /keypair_name|key_pair/);
  assert.match(text, /variable\s+"admin_password"\s*\{/);
  assert.match(text, /sensitive\s*=\s*true/);
  assert.match(text, /admin_pass\s*=\s*var\.admin_password/);

  const asset = JSON.parse(draft);
  const parsed = parseTemplate(
    new URL('https://unit-test.obs.cn-north-4.myhuaweicloud.com/deploying-hermes-agent_v1_candidate.tf'),
    tf,
    asset
  );
  assert.equal(parsed.schema.admin_password.type, 'secret');
  assert.equal(parsed.schema.admin_password.default, '');
  assert.equal(parsed.schema.admin_password.required, true);
  assert.equal(parsed.schema.admin_password.minLength, 8);
  assert.equal(parsed.schema.admin_password.maxLength, 26);
  assert.equal(parsed.schema.admin_password.label, '实例登录密码');
  assert.equal(parsed.plan.requiredVariables.includes('admin_password'), true);
});

test('candidate guidance uses password login without legacy keypair instructions', async () => {
  const skill = await readFile(candidateSkill, 'utf8');
  assert.match(skill, /admin_password/);
  assert.match(skill, /admin_pass/);
  assert.doesNotMatch(skill, /keypair_name|密钥对|私钥/);
});
