import { test, expect } from '@playwright/test';

test('uninstalled instance disables AI operations and clears from the instance list after confirmation', async ({ page }, info) => {
  const instance = {
    instanceId: 'INS-TEST-CLEARED', name: '已卸载验收实例', solutionId: 'deepseek-harness',
    solutionName: 'DeepSeek Harness 部署', solutionVersion: '1.0.0', region: 'cn-north-4',
    state: 'uninstalled', simulated: false, resourceCount: 0, createdAt: '2026-12-09T00:00:00Z'
  };
  let cleared = false;
  let clearRequest = null;
  await page.route('**/api/aiwb*', async (route) => {
    const request = route.request();
    const action = request.method() === 'GET'
      ? new URL(request.url()).searchParams.get('action') : request.postDataJSON()?.action;
    if (action === 'mine') return route.fulfill({ json: { ok: true, instances: cleared ? [] : [instance] } });
    if (action === 'instance') return route.fulfill({ json: { ok: true, instance } });
    if (action === 'removeinstance') {
      clearRequest = request.postDataJSON();
      cleared = true;
      return route.fulfill({ json: { ok: true, instanceId: instance.instanceId, removed: true } });
    }
    return route.continue();
  });
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto('/');
  await page.getByRole('button', { name: '方案实例', exact: true }).click();
  const row = page.getByRole('row').filter({ hasText: instance.instanceId });
  await expect(row).toBeVisible();
  await expect(row.getByRole('button', { name: 'AI 运维' })).toBeDisabled();
  await row.getByRole('button', { name: '详情' }).click();
  await expect(page.getByRole('button', { name: 'AI 运维' })).toBeDisabled();
  await page.screenshot({ path: info.outputPath('uninstalled-detail.png'), fullPage: true });
  await page.getByRole('button', { name: '清除记录' }).click();
  await expect(page.getByText('已清除实例记录：已卸载验收实例')).toBeVisible();
  await expect(page.getByText(instance.instanceId)).toHaveCount(0);
  expect(clearRequest).toMatchObject({ action: 'removeinstance', id: instance.instanceId, confirm: true });
  await page.screenshot({ path: info.outputPath('record-cleared.png'), fullPage: true });
});
