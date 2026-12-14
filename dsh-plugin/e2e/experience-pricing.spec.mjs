import { test, expect } from '@playwright/test';

test('customer home hides operator surfaces and published configuration offers preset flavor options and unit prices', async ({ page }, info) => {
  const errors = [];
  let flavorRequests = 0;
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (new URL(request.url()).searchParams.get('action') === 'flavors') flavorRequests++;
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-aiwb-ui-mode', 'user');
  await expect(page.getByRole('button', { name: /部署模式/ })).toBeHidden();
  await expect(page.locator('button[aria-label^="Select model"]')).toBeHidden();
  await expect(page.locator('button[aria-label*="read-only mode"]')).toBeHidden();
  await expect(page.getByRole('button', { name: /^(Plugins|插件)$/ })).toBeHidden();
  await expect(page.getByRole('button', { name: /^(Automation tasks|自动化任务)$/ })).toBeHidden();
  await page.goto('/?solution_id=deepseek-harness&version=1.0.1&region=cn-north-4&demo=true');
  const panel = page.getByTestId('workbench-panel');
  await expect(panel).toBeVisible({ timeout:30000 });
  await panel.getByRole('button', { name: '下一步：资源选购', exact: true }).click();
  await expect(panel.getByRole('combobox', { name: '云服务器规格' })).toBeVisible();
  await expect(panel.getByRole('textbox', { name: '云服务器规格' })).toHaveCount(0);
  const billingMode = panel.getByText('计费模式', { exact: true }).locator('..').locator('select');
  const billingUnit = panel.getByText('订购周期类型', { exact: true }).locator('..').locator('select');
  await expect(billingUnit).toBeDisabled();
  await expect(billingUnit.locator('option:checked')).toHaveText('月（默认，按需计费时不生效）');
  await billingMode.selectOption('prePaid');
  await expect(billingUnit).toBeEnabled();
  await expect(billingUnit.locator('option:checked')).toHaveText('月（默认）');
  await billingMode.selectOption('postPaid');
  await expect(billingUnit).toBeDisabled();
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
  await expect(page.getByRole('heading', { name:'方案管理', exact:true })).toBeVisible();
  await expect(page.getByRole('button', { name:'用户端体验', exact:true })).toHaveCount(0);
  await expect(page.locator('#sidenav button')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('operator-single-menu.png'), fullPage: true });
});
