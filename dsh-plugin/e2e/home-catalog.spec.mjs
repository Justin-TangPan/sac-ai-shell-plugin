import { test, expect } from '@playwright/test';

test('native session keeps published cards without the standalone recommendation dialog', async ({ page }, testInfo) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  const home = page.locator('[data-aiwb-home]');
  await expect(home).toBeVisible();
  await expect(home.getByRole('button').filter({ hasText:'DeepSeek Harness 部署' }).first()).toBeVisible();
  await expect(page.getByText('直接描述需求，由 AI 从已发布方案中推荐', { exact:true })).toHaveCount(0);
  await expect(home.getByRole('textbox')).toHaveCount(0);
  await expect(home.getByRole('button', { name:'发送并开启会话', exact:true })).toHaveCount(0);

  await page.getByRole('button', { name:'方案库', exact:true }).click();
  await expect(page.getByRole('heading', { name:'方案库', exact:true })).toBeVisible();
  const card = page.getByRole('button').filter({ hasText:'DeepSeek Harness 部署' }).first();
  await expect(card).toBeVisible();
  await page.screenshot({ path:testInfo.outputPath('native-home-and-catalog.png'), fullPage:true });

  await card.click();
  const panel = page.locator('.aiwb2').filter({ has: page.locator('.aiwb2-steps') });
  await expect(panel).toBeVisible({ timeout:30_000 });
  await page.screenshot({ path:testInfo.outputPath('catalog-card-opens-native-session.png'), fullPage:true });
  expect(errors).toEqual([]);
});
