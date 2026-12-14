import { test, expect } from '@playwright/test';

test('successful cleanup keeps the operations panel rendered and recovers after reload', async ({ page }, info) => {
  let phase = 'running';
  const pageErrors = [];
  const cleanupRequests = [];

  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route('**/api/aiwb*', async (route) => {
    const request = route.request();
    const action = request.method() === 'GET'
      ? new URL(request.url()).searchParams.get('action')
      : request.postDataJSON()?.action;

    if (action === 'cleanup') {
      cleanupRequests.push(request.postDataJSON());
      phase = 'deleting';
      return route.fulfill({
        json: { ok: true, cleanup: { status: 'running', message: 'RFS 资源栈清理已启动。' } }
      });
    }

    if (action !== 'get') return route.continue();

    const response = await route.fetch();
    const body = await response.json();
    if (!body?.ok || !body.view) return route.fulfill({ response, json: body });

    const uninstalled = phase === 'uninstalled';
    body.view.conversation.stage = 'ops';
    body.view.conversation.status = '部署成功';
    body.view.instance = {
      id: 'INS-CLEANUP-TEST',
      label: 'NewAPI LLM 网关 · 卸载反馈验收',
      solutionId: 'newapi',
      state: uninstalled ? 'uninstalled' : phase === 'deleting' ? 'deleting' : 'running',
      region: 'cn-north-4',
      spec: 'x1.8u.16g',
      accessUrl: 'http://127.0.0.1:3000/',
      resources: [
        { name: 'ECS', type: 'huaweicloud_compute_instance', id: 'resource-ecs', state: '已记录' },
        { name: 'EIP', type: 'huaweicloud_vpc_eip', id: 'resource-eip', state: '已记录' }
      ],
      cleanup: phase === 'running'
        ? null
        : {
            status: uninstalled ? 'succeeded' : 'running',
            message: uninstalled ? '云端资源已释放。' : '正在等待 RFS 完成资源释放。'
          }
    };
    return route.fulfill({ response, json: body });
  });

  await page.goto('/?solution_id=newapi&version=1.0.2&dsh_session_id=session-c91cf9a2-246f-4798-93fe-01240ad3504e&region=cn-north-4');

  const panel = page.locator('[data-testid="workbench-panel"]');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  const uninstallCard = panel.locator('.aiwb2-card').filter({ hasText: '方案卸载' });
  await uninstallCard.getByRole('button', { name: '执行' }).click();
  await panel.getByRole('checkbox').check();

  await panel.getByRole('button', { name: '确认卸载' }).click();

  await expect(panel.getByRole('status')).toContainText('卸载任务已提交');
  await expect(panel.getByText('卸载进行中', { exact: true })).toBeVisible();
  await expect(panel.getByText('交付面板加载失败', { exact: true })).toHaveCount(0);
  expect(cleanupRequests).toHaveLength(1);
  expect(pageErrors).toEqual([]);
  await page.screenshot({ path: info.outputPath('cleanup-in-progress.png'), fullPage: true });

  phase = 'uninstalled';
  await page.reload();
  await expect(panel.getByText('卸载完成', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(panel.getByText('交付面板加载失败', { exact: true })).toHaveCount(0);
  expect(pageErrors).toEqual([]);
  await page.screenshot({ path: info.outputPath('cleanup-recovered-after-reload.png'), fullPage: true });
});
