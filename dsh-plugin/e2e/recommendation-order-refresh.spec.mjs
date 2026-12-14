import { test, expect } from '@playwright/test';
import { createEvidenceSink } from './local-harness.mjs';
import { writeFile } from 'node:fs/promises';

function solution(id, name, displayOrder) {
  return {
    id,
    version:'1.0.0',
    name,
    app:name,
    description:`${name} 推荐顺序刷新测试`,
    category:'AI 基础设施',
    prompt:`请介绍 ${name}`,
    visibility:'public',
    recommended:true,
    displayOrder,
    regions:['cn-north-4'],
    updatedAt:new Date().toISOString()
  };
}

test('user home refreshes published recommendation order without a page reload', async ({ page }, testInfo) => {
  const evidence = createEvidenceSink('recommendation_order_refresh');
  evidence.attach(page);
  let catalogRequests = 0;
  let firstCatalogRequestAt = 0;
  await page.route('**/api/aiwb**', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('action') !== 'catalog') return route.continue();
    catalogRequests++;
    firstCatalogRequestAt ||= Date.now();
    const changed = Date.now() - firstCatalogRequestAt > 6000;
    const solutions = changed
      ? [solution('second', '顺序方案 B', 0), solution('first', '顺序方案 A', 1)]
      : [solution('first', '顺序方案 A', 0), solution('second', '顺序方案 B', 1)];
    await route.fulfill({
      status:200,
      contentType:'application/json',
      body:JSON.stringify({ ok:true, solutions })
    });
  });

  await page.goto('http://127.0.0.1:5000/');
  const home = page.locator('[data-aiwb-home]');
  await expect(home).toBeVisible({ timeout:20_000 });
  await expect(home.getByRole('textbox')).toHaveCount(0);
  await expect.poll(async () => home.locator('button strong').allTextContents(), { timeout:12_000, intervals:[500, 1000, 1000] })
    .toEqual(['顺序方案 A', '顺序方案 B']);
  await page.screenshot({ path:testInfo.outputPath('01-order-before-refresh.png'), fullPage:true });

  await expect.poll(async () => home.locator('button strong').allTextContents(), { timeout:12_000, intervals:[1000, 1000, 1000] })
    .toEqual(['顺序方案 B', '顺序方案 A']);
  expect(catalogRequests).toBeGreaterThanOrEqual(2);
  await page.screenshot({ path:testInfo.outputPath('02-order-auto-refreshed.png'), fullPage:true });
  await writeFile(testInfo.outputPath('acceptance.json'), JSON.stringify({
    at:new Date().toISOString(),
    results:[
      { case:'用户首页初始读取方案目录并按规定顺序展示', status:'PASS', evidence:'01-order-before-refresh.png' },
      { case:'后台顺序变化后用户首页自动刷新，无需整页重载', status:'PASS', evidence:'02-order-auto-refreshed.png' }
    ],
    catalogRequests
  }, null, 2));
});
