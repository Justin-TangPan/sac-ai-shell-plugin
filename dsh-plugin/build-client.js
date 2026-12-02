import { readFile, writeFile } from 'node:fs/promises';
import { Script } from 'node:vm';
const read = (name) => readFile(new URL(name, import.meta.url), 'utf8');
const [entry, consoleSource, planModelSource] = await Promise.all([read('./client-entry.js'), read('./my-solutions.js'), read('./published-plan-model.js')]);
const marker = '/* INLINE_CONSOLE */';
if (!entry.includes(marker)) throw new Error('Missing client console marker');
const planMarker = '/* INLINE_PUBLISHED_PLAN_MODEL */';
if (!entry.includes(planMarker)) throw new Error('Missing published plan model marker');
const consoleFactory = consoleSource.replace('export function createMySolutionsPanel', 'function createMySolutionsPanel');
const planModelFactory = planModelSource.replace(/export function (buildPublishedPlanModel|formatPublishedOptionLabel|buildDeploymentCheckSummary)/g, 'function $1');
const bundle = entry.replace(marker, () =>
  'const { MySolutionsPanel } = (() => {\n' + consoleFactory + '\nreturn createMySolutionsPanel(React, h);\n})();')
  .replace(planMarker, () => planModelFactory);
new Script(bundle, { filename: 'client.js' });
await writeFile(new URL('./client.js', import.meta.url), bundle);
