// test/skills.test.mjs — 公共 Skills 自检（kebab-case/非空/红线/工具名白名单/注册面）
import test from 'node:test';
import assert from 'node:assert/strict';
import { WORKBENCH_SKILLS, registerWorkbenchSkills } from '../skills.js';

const NAME_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const TOOL_WHITELIST = new Set(['solution_design', 'solution_workbench', 'solution_deploy', 'solution_instances', 'solution_panel', 'action', 'confirm', 'agree', 'designId', 'templateText', 'templateUrl', 'name', 'designBrief', 'resources', 'topology', 'region', 'scenario', 'value', 'deliveryNotes', 'spec', 'config', 'quote', 'validate', 'list', 'get', 'open', 'submit', 'select', 'cost', 'ops', 'power', 'mine', 'aishell__auth', 'aishell__apiexplorer', 'aishell__lookup_specs', 'aishell__list_existing_resources', 'aishell__openapi_request', 'aishell__price_resources', 'aishell__provider_schema', 'aishell__terraform_init', 'aishell__terraform_plan', 'aishell__terraform_apply', 'aishell__terraform_destroy', 'aishell__terraform_state', 'aishell__terraform_refresh']);

test('10 个 Skills：命名/数量/去重/必填字段/红线', () => {
  assert.equal(WORKBENCH_SKILLS.length, 10);
  const names = WORKBENCH_SKILLS.map((s) => s.name);
  assert.equal(new Set(names).size, 10, '无重复');
  for (const s of WORKBENCH_SKILLS) {
    assert.ok(NAME_RE.test(s.name), `name 合法: ${s.name}`);
    assert.equal(typeof s.description, 'string');
    assert.ok(s.description.length > 0, `${s.name} description 非空`);
    assert.equal(typeof s.content, 'string');
    assert.ok(s.content.length > 200, `${s.name} content 有实质内容`);
    assert.ok(s.content.includes('红线'), `${s.name} content 含红线`);
    assert.equal(s.source, '@local/ai-deploy-workbench');
  }
});

test('content 引用的工具名 ⊆ 白名单（防拼错）', () => {
  for (const s of WORKBENCH_SKILLS) {
    const mentioned = [...s.content.matchAll(/solution_[a-z_]+/g)].map((m) => m[0]);
    for (const t of new Set(mentioned)) {
      assert.ok(TOOL_WHITELIST.has(t), `${s.name} 引用未知工具：${t}`);
    }
  }
});

test('published fixed solutions use RFS without exposing secret files', () => {
  const deploy = WORKBENCH_SKILLS.find((s) => s.name === 'solution-deploy');
  const select = WORKBENCH_SKILLS.find((s) => s.name === 'resource-selection');
  assert.ok(deploy, 'solution-deploy skill 已注册');
  assert.match(deploy.content, /调用 `solution_deploy action=rfs`/);
  assert.match(deploy.content, /Stack Resources 与 Outputs/);
  assert.match(select.content, /不得用 read_file、shell cat\/type/);
  assert.match(select.content, /solution.auto.tfvars.json/);
});

test('enterprise project guidance distinguishes HCL variables from catalog and Host parameter exposure', () => {
  const skill = WORKBENCH_SKILLS.find((item) => item.name === 'enterprise-project');
  assert.match(skill.content, /HCL 声明该变量但 catalog 未开放.*模板有变量/);
  assert.match(skill.content, /不能描述为已验证 EPS ID、权限或实际资源归属/);
  assert.doesNotMatch(skill.content, /模板无企业项目变量：明确提示/);
});

test('registerWorkbenchSkills：假 ctx 注册 10 个；无 skills 服务 no-op', () => {
  const registered = [];
  const fakeCtx = {
    get: (n) => (n === 'skills' ? { register: (d) => { registered.push(d.name); return () => {}; } } : undefined),
    effect: (f) => { f(); return () => {}; }
  };
  const n = registerWorkbenchSkills(fakeCtx);
  assert.equal(n, 10);
  assert.equal(registered.length, 10);
  // no-op 路径
  assert.equal(registerWorkbenchSkills({ get: () => undefined }), 0);
  assert.equal(registerWorkbenchSkills(null), 0);
});
