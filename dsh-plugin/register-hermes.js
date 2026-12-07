import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createCatalog } from './catalog.js';
import { importManagedTemplate } from './managed-assets.js';

// Save into the isolated project catalog by default. Publication uses the same
// source and digest checks as the operational backend; no local bypass.
const project = fileURLToPath(new URL('../', import.meta.url));
const { values } = parseArgs({ options: {
  'catalog-dir': { type: 'string', default: path.join(project, '.sac-web/catalog') },
  'template-url': { type: 'string' },
  validate: { type: 'boolean', default: false },
  managed: { type: 'boolean', default: false },
  publish: { type: 'boolean', default: false },
  'solution-id': { type: 'string' }
} });
if (values.managed && values['template-url']) throw new Error('请选择受管资产或 OBS 地址中的一种。');
const template = await readFile(path.join(project, 'candidates/hermes-agent-formal/deploying-hermes-agent_v1_candidate.tf'));
const draft = JSON.parse(await readFile(path.join(project, 'candidates/hermes-agent-formal/catalog-draft.json'), 'utf8'));
if (values['solution-id']) {
  draft.id = values['solution-id'];
  draft.name = 'Hermes Agent 旅程验收';
  draft.description = 'Hermes Agent 固定 Terraform 方案的本地用户旅程验收版本。' + draft.description;
}
draft.recommended = true;
draft.displayOrder = 10;
draft.parameterOptions = {};
draft.skill = (await readFile(path.join(project, 'candidates/hermes-agent-formal/SKILL.md'), 'utf8'))
  .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();
draft.checksum = createHash('sha256').update(template).digest('hex');
if (values['template-url']) draft.templateUrl = values['template-url'];
if (values.managed) Object.assign(draft, await importManagedTemplate({
  dir: values['catalog-dir'], name: 'deploying-hermes-agent_v1.tf', bytes: template
}));
const catalog = createCatalog({ dir: values['catalog-dir'] });
const checked = values.validate || values.publish ? await catalog.validate(draft) : null;
const previous = (await catalog.list()).find((row) => row.id === draft.id);
const release = previous?.releases?.[draft.version];
if (values.publish && release && (previous.activeVersion !== draft.version ||
    Object.keys(checked.asset).some((key) => JSON.stringify(checked.asset[key]) !== JSON.stringify(release[key])))) {
  throw new Error('该版本已有不同发布内容或已下线，请注册新的版本，不能覆盖。');
}
let row = await catalog.save(draft);
if (values.publish && !release) {
  row = await catalog.publish(draft.id, 'admin');
}
console.log(JSON.stringify({ id: row.id, version: row.draft.version,
  status: row.activeVersion === draft.version ? 'published' : 'draft', published: row.activeVersion === draft.version,
  checksum: row.draft.checksum, catalogDir: values['catalog-dir'],
  source: row.draft.templateUrl,
  deliveryChecks: ['实例登录密码须符合模板约束且敏感值不回显', '应用初始化及就绪须在部署后实机验收'],
  commercialAcceptance: 'not-yet-verified' }, null, 2));
