import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatalog } from '../catalog.js';

const catalogDir = path.resolve(fileURLToPath(new URL('../../.sac-web/catalog', import.meta.url)));
const names = ['NewAPI LLM 网关部署', 'DeepSeek Harness 部署', 'Hermes Agent 部署'];

test('user and operator surfaces expose exactly the three formal solutions', async ({ page }, testInfo) => {
  await page.goto('/');
  const home = page.locator('[data-aiwb-home]');
  await expect(home).toBeVisible();
  await expect(home.locator('button strong')).toHaveText(names);
  await page.screenshot({ path:testInfo.outputPath('formal-user-catalog.png'), fullPage:true });

  await page.goto('http://127.0.0.1:6001/');
  await page.locator('#password').fill('1234');
  await page.locator('#password').press('Enter');
  await expect(page.getByRole('heading', { name:'方案管理', exact:true })).toBeVisible();
  await expect(page.locator('#rows tbody tr')).toHaveCount(3);
  await expect(page.locator('#rows tbody tr b')).toHaveText(names);
  await page.screenshot({ path:testInfo.outputPath('formal-admin-catalog.png'), fullPage:true });
});

test('all active formal releases use public OBS templates and retain expected metadata', async () => {
  const catalog = createCatalog({ dir:catalogDir });
  const rows = await catalog.listPublished();
  expect(rows.map(({ name }) => name)).toEqual(names);
  expect(rows.map(({ displayOrder }) => displayOrder)).toEqual([1, 2, 3]);
  for (const row of rows) {
    const release = await catalog.resolve(row.id, row.version);
    expect(release.templateUrl).toMatch(/^https:\/\/documentation-samples\.obs\./);
    expect(release.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(release.regions).toHaveLength(1);
    expect(release.regions[0]).toMatchObject({
      region:'cn-north-4',
      templateUrl:release.templateUrl,
      checksum:release.checksum
    });
    expect(release.prompt.length).toBeGreaterThan(100);
    expect(release.description.length).toBeGreaterThan(40);
  }
  expect(await readFile(path.join(catalogDir, 'catalog.json'), 'utf8')).not.toContain('catalog://');
});
