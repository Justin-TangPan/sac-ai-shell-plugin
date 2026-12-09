import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readExperience, saveExperience } from '../experience-config.js';

test('体验配置默认隐藏系统入口且可保存回退', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sac-experience-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'experience.json');
  const first = readExperience(file);
  assert.equal(first.config.showPlugins, false);
  assert.equal(first.config.showAutomation, false);
  assert.equal(first.config.showAdvancedSettings, false);
  const saved = saveExperience(file, { revision: 0, config: { showPlugins: true, concisePrompt: '先简短回答。' } });
  assert.equal(saved.revision, 1);
  assert.equal(readExperience(file).config.showPlugins, true);
  assert.throws(() => saveExperience(file, { revision: 0, config: {} }), /已更新/);
  const restored = saveExperience(file, { revision: 1, restorePrevious: true });
  assert.equal(restored.config.showPlugins, false);
  assert.equal(restored.history.length, 0);
});

test('体验配置拒绝非法类型和超长提示词', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sac-experience-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'experience.json');
  assert.throws(() => saveExperience(file, { revision: 0, config: { showPlugins: 'false' } }), /布尔值/);
  assert.throws(() => saveExperience(file, { revision: 0, config: { concisePrompt: 'a'.repeat(601) } }), /600/);
  assert.equal(fs.existsSync(file), false);
});
