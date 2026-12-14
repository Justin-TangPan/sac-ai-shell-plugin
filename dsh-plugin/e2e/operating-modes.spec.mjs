import { test, expect } from '@playwright/test';
import { createEvidenceSink } from './local-harness.mjs';
import { writeFile } from 'node:fs/promises';

test('customer mode locks the solution workspace, deployment preset, full access and hidden navigation', async ({ page }, testInfo) => {
  const evidence = createEvidenceSink('customer_operating_mode');
  evidence.attach(page);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-aiwb-ui-mode', 'user');
  await expect(page.locator('[contenteditable=true]')).toBeVisible({ timeout:20_000 });
  await expect(page.locator('button[aria-label="Choose workspace"]')).toHaveText('solutions');
  await expect(page.locator('button[aria-label="Choose workspace"]')).toBeHidden();
  await expect(page.getByRole('button', { name:'Add workspace', exact:true })).toBeHidden();
  await expect(page.getByRole('button', { name:'More', exact:true })).toBeHidden();
  await expect(page.getByRole('button', { name:'部署模式', exact:true })).toBeHidden();
  await expect(page.locator('button[aria-label^="Access mode"]')).toBeHidden();
  await expect(page.locator('button[aria-label^="Select model"]')).toBeHidden();
  await expect(page.locator('button[aria-label*="read-only mode"]')).toBeHidden();
  await expect(page.getByRole('button', { name:'Settings', exact:true })).toBeVisible();
  await expect(page.locator('[data-aiwb-home]')).toBeVisible();
  await expect(page.locator('[data-aiwb-developer-mode]')).toHaveCount(0);
  await page.screenshot({ path:testInfo.outputPath('01-customer-mode.png'), fullPage:true });
  await writeFile(testInfo.outputPath('acceptance.json'), JSON.stringify({
    at:new Date().toISOString(),
    mode:'user',
    controls:{ workspace:'solutions', workspaceSwitcher:'hidden', addWorkspace:'hidden', more:'hidden', agentPreset:'hidden', accessMode:'hidden', model:'hidden', readWriteToggle:'hidden', settings:'visible' }
  }, null, 2));
});

test('developer mode fixture exposes all controls and can return to customer mode', async ({ page }, testInfo) => {
  const token = 'a'.repeat(64);
  await page.addInitScript((value) => {
    sessionStorage.setItem('aiwb.developer-mode-token', value);
  }, token);
  await page.route('**/api/aiwb**', async (route) => {
    const request = route.request();
    let action = new URL(request.url()).searchParams.get('action');
    if (request.method() === 'POST') {
      try { action = request.postDataJSON()?.action; } catch {}
    }
    if (action !== 'devmode') return route.continue();
    await route.fulfill({
      status:200,
      contentType:'application/json',
      body:JSON.stringify({ ok:true, mode:'developer', expiresAt:'2026-12-11T12:00:00.000Z' })
    });
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-aiwb-ui-mode', 'developer');
  const badge = page.locator('[data-aiwb-developer-mode]');
  await expect(badge).toBeVisible();
  await expect(page.getByRole('button', { name:'More', exact:true })).toBeVisible();
  await expect(page.getByRole('button', { name:'Add workspace', exact:true })).toBeVisible();
  await expect(page.getByRole('button', { name:'部署模式', exact:true })).toBeVisible();
  await expect(page.locator('button[aria-label^="Access mode"]')).toBeVisible();
  await expect(page.locator('button[aria-label^="Select model"]')).toBeVisible();
  await expect(page.locator('button[aria-label*="read-only mode"]')).toBeVisible();
  await page.screenshot({ path:testInfo.outputPath('02-developer-mode.png'), fullPage:true });
  await writeFile(testInfo.outputPath('acceptance.json'), JSON.stringify({
    at:new Date().toISOString(),
    mode:'developer',
    controls:{ workspaceSwitcher:'visible', addWorkspace:'visible', more:'visible', agentPreset:'visible', accessMode:'visible', model:'visible', readWriteToggle:'visible', developerBadge:'visible' }
  }, null, 2));

  await badge.getByRole('button', { name:'退出', exact:true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-aiwb-ui-mode', 'user');
  await expect(badge).toHaveCount(0);
  await expect(page.getByRole('button', { name:'More', exact:true })).toBeHidden();
  await expect(page.getByRole('button', { name:'Add workspace', exact:true })).toBeHidden();
});

test('a forged or expired developer-mode hash cannot unlock customer controls', async ({ page }) => {
  await page.goto('/#developer-mode=' + 'f'.repeat(64));
  await expect(page.locator('html')).toHaveAttribute('data-aiwb-ui-mode', 'user');
  await expect(page.locator('[data-aiwb-developer-mode]')).toHaveCount(0);
  await expect(page.getByRole('button', { name:'Add workspace', exact:true })).toBeHidden();
  await expect(page.getByRole('button', { name:'More', exact:true })).toBeHidden();
  await expect(page.locator('button[aria-label^="Select model"]')).toBeHidden();
});
