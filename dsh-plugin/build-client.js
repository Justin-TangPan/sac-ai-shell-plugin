import { readFile, writeFile } from 'node:fs/promises';
import { Script } from 'node:vm';
const read = (name) => readFile(new URL(name, import.meta.url), 'utf8');
const [entry, consoleSource, planModelSource, permissionModeSource, priceSource] = await Promise.all([
  read('./client-entry.js'), read('./my-solutions.js'), read('./published-plan-model.js'), read('./permission-mode.js'), read('./price-presentation.js')
]);
const marker = '/* INLINE_CONSOLE */';
if (!entry.includes(marker)) throw new Error('Missing client console marker');
const planMarker = '/* INLINE_PUBLISHED_PLAN_MODEL */';
if (!entry.includes(planMarker)) throw new Error('Missing published plan model marker');
const permissionMarker = '/* INLINE_PERMISSION_MODE */';
if (!entry.includes(permissionMarker)) throw new Error('Missing permission mode marker');
const priceMarker = '/* INLINE_PRICE_PRESENTATION */';
if (!entry.includes(priceMarker)) throw new Error('Missing price presentation marker');
const consoleFactory = consoleSource.replace('export function createMySolutionsPanel', 'function createMySolutionsPanel');
const planModelFactory = planModelSource.replace(/export function (buildPublishedPlanModel|formatPublishedOptionLabel|formatPublishedOptionDisplay|buildDeploymentCheckSummary)/g, 'function $1');
const permissionModeFactory = permissionModeSource
  .replace('export const PERMISSION_ROUTE', 'const PERMISSION_ROUTE')
  .replace('export async function readPermissionMode', 'async function readPermissionMode')
  .replace('export const PERMISSION_TEXT', 'const PERMISSION_TEXT')
  .replace('export function permissionText', 'function permissionText');
let bundle = entry.replace(marker, () =>
  'const { MySolutionsPanel } = (() => {\n' + consoleFactory + '\nreturn createMySolutionsPanel(React, h);\n})();')
  .replace(planMarker, () => planModelFactory);
bundle = bundle.replace(permissionMarker, () => permissionModeFactory);
bundle = bundle.replace(priceMarker, () => priceSource.replace('export function billingPeriod', 'function billingPeriod').replace('export function presentQuote', 'function presentQuote'));
new Script(bundle, { filename: 'client.js' });
await writeFile(new URL('./client.js', import.meta.url), bundle);
