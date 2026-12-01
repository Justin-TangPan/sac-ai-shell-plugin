import { readFile, writeFile } from 'node:fs/promises';
import { Script } from 'node:vm';
const read = (name) => readFile(new URL(name, import.meta.url), 'utf8');
const [entry, consoleSource] = await Promise.all([read('./client-entry.js'), read('./my-solutions.js')]);
const marker = '/* INLINE_CONSOLE */';
if (!entry.includes(marker)) throw new Error('Missing client console marker');
const consoleFactory = consoleSource.replace('export function createMySolutionsPanel', 'function createMySolutionsPanel');
const bundle = entry.replace(marker, () =>
  'const { MySolutionsPanel } = (() => {\n' + consoleFactory + '\nreturn createMySolutionsPanel(React, h);\n})();');
new Script(bundle, { filename: 'client.js' });
await writeFile(new URL('./client.js', import.meta.url), bundle);
