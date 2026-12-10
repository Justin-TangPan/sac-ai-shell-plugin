import { test, expect } from '@playwright/test';

test('customer home hides operator surfaces and published configuration offers preset flavor options and unit prices', async ({ page }, info) => {
  const errors = [];
  let flavorRequests = 0;
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (new URL(request.url()).searchParams.get('action') === 'flavors') flavorRequests++;
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: /部署模式/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /reasoning effort low/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /Switch to read-only mode|切换为只读模式/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^(Plugins|插件)$/ })).toBeHidden();
  await expect(page.getByRole('button', { name: /^(Automation tasks|自动化任务)$/ })).toBeHidden();
  const home = page.locator('[data-aiwb-home]');
  await home.getByRole('button').filter({ hasText: 'DeepSeek Harness 部署' }).click();
  await home.getByRole('textbox').fill('只介绍当前方案，不执行云写操作。');
  await home.getByRole('button', { name: '发送并开启会话' }).click();
  const panel = page.getByTestId('workbench-panel');
  await panel.getByRole('button', { name: '下一步：资源选购', exact: true }).click();
  await expect(panel.getByRole('combobox', { name: '云服务器规格' })).toBeVisible();
  await expect(panel.getByRole('textbox', { name: '云服务器规格' })).toHaveCount(0);
  const flavorSelect = panel.getByRole('combobox', { name: '云服务器规格' });
  await expect(flavorSelect).toBeEnabled({ timeout: 30000 });
  expect(await flavorSelect.locator('option').count()).toBeGreaterThan(0);
  expect(await flavorSelect.locator('option').count()).toBeLessThanOrEqual(9);
  await expect(flavorSelect).toHaveValue('x1.4u.8g');
  await expect(flavorSelect.locator('option')).toHaveCount(3);
  await flavorSelect.selectOption('x1.2u.4g');
  await expect(flavorSelect).toHaveValue('x1.2u.4g');
  expect(flavorRequests).toBe(0);
  await expect(panel.getByRole('region', { name: '公开价参考' })).toContainText(/按需计费参考|包月计费参考/);
  await expect(panel.getByRole('region', { name: '公开价参考' })).toContainText(/\/小时|\/月|价格暂不可用|查询失败/);
  const footer = await panel.locator('.aiwb2-foot').boundingBox();
  const delivery = await panel.getByRole('button', { name: '下一步：部署交付' }).boundingBox();
  expect((footer.x + footer.width) - (delivery.x + delivery.width)).toBeLessThanOrEqual(24);
  await page.screenshot({ path: info.outputPath('published-configuration.png'), fullPage: true,
    mask: [panel.locator('[data-secret-field]')] });
  expect(errors).toEqual([]);
});

test('operator can see reversible customer experience settings', async ({ page }, info) => {
  await page.goto(process.env.SAC_TEST_ADMIN_URL || 'http://127.0.0.1:6001/');
  await page.locator('#password').fill('1234');
  await page.locator('#password').press('Enter');
  await page.getByRole('button', { name: '用户端体验' }).click();
  await expect(page.getByRole('heading', { name: '用户端体验' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '全局回答提示词' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('operator-experience.png'), fullPage: true });
});
