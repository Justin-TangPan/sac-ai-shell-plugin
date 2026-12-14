import { test, expect, request as playwrightRequest } from '@playwright/test';
import { createEvidenceSink } from './local-harness.mjs';

const USER = 'http://127.0.0.1:5000';
const ADMIN = 'http://127.0.0.1:6001';

test.beforeEach(async ({ page }, testInfo) => {
  const evidence = createEvidenceSink(testInfo.title.replace(/\W+/g, '_'));
  evidence.attach(page);
  page.on('pageerror', async (error) => {
    await testInfo.attach('pageerror', { body: error.message, contentType: 'text/plain' });
  });
});

test('user service and admin service are reachable', async ({ request }) => {
  const user = await request.get(`${USER}/`);
  expect(user.status()).toBe(200);
  const admin = await playwrightRequest.newContext({
    baseURL: ADMIN,
    extraHTTPHeaders: { Authorization: `Basic ${Buffer.from('admin:1234').toString('base64')}` }
  });
  const adminResponse = await admin.get('/api/catalog');
  expect(adminResponse.status()).toBe(200);
  await admin.dispose();
});

test('solution library lists DeepSeek Harness', async ({ page }) => {
  await page.goto(`${USER}/?solution_id=deepseek-harness&version=1.0.1&region=cn-north-4&demo=true`);
  await page.getByRole('button', { name: '方案库', exact: true }).click();
  await expect(page.getByText('DeepSeek Harness 部署', { exact: false }).first()).toBeVisible();
});

test('DeepSeek Harness browser journey reaches deployment confirmation', async ({ page }) => {
  await page.goto(`${USER}/?solution_id=deepseek-harness&version=1.0.1&region=cn-north-4&demo=true`);
  const card = page.getByRole('button').filter({ hasText: 'DeepSeek Harness 部署' }).first();
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.getByRole('button', { name: '方案库', exact: true }).click();
    try {
      await card.waitFor({ state: 'visible', timeout: 3000 });
      break;
    } catch {
      if (attempt === 2) throw new Error('DeepSeek Harness card did not become visible after retries');
    }
  }
  await card.click();
  const resource = page.getByRole('button', { name:'下一步：资源选购', exact:true }).last();
  await expect(resource).toBeVisible({ timeout: 15000 });
  await resource.click();
  const deliver = page.getByRole('button', { name:'下一步：部署交付', exact:true }).last();
  await expect(deliver).toBeVisible({ timeout: 10000 });
  await deliver.click();
  await expect(page.getByRole('button', { name:'确认部署', exact:true }).last()).toBeVisible({ timeout: 10000 });
});
