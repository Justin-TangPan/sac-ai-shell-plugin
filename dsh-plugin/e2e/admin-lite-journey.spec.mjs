import { test, expect } from '@playwright/test';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEvidenceSink } from './local-harness.mjs';
import { createCatalog } from '../catalog.js';

const pluginDir = fileURLToPath(new URL('..', import.meta.url));

async function waitForHttp(url, child) {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (child.exitCode !== null) throw new Error(`isolated admin exited with ${child.exitCode}`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`isolated admin did not become ready: ${url}`);
}

function stopProcessTree(child) {
  if (!child?.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio:'ignore', windowsHide:true });
  } else {
    child.kill('SIGTERM');
  }
}

const template = Buffer.from(`
provider "huaweicloud" {
  region = "cn-north-4"
}
variable "ecs_password" {
  type = string
  description = "ECS 登录密码"
  sensitive = true
  default = null
  nullable = false
  validation {
    condition = length(var.ecs_password) >= 8 && length(var.ecs_password) <= 26
    error_message = "密码长度须为 8-26 位"
  }
}
variable "ecs_flavor_id" {
  type = string
  description = "ECS 规格"
  default = "c7.large.2"
}
variable "ecs_name" {
  type = string
  description = "ECS 名称"
  default = "lite-app"
}
resource "huaweicloud_vpc" "main" {
  name = var.ecs_name
}
resource "huaweicloud_compute_instance" "app" {
  name = var.ecs_name
  flavor = var.ecs_flavor_id
  admin_pass = var.ecs_password
}
output "app_url" {
  value = huaweicloud_compute_instance.app.access_ip
}
`);
const southTemplate = Buffer.from(template.toString().replace('region = "cn-north-4"', 'region = "cn-south-1"'));

test('lite operator journey covers registration, multi-region parsing, publication, ordering and offline', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'sac-admin-lite-e2e-'));
  const catalogDir = path.join(root, 'catalog');
  const logs = [];
  const child = spawn(process.execPath, [path.join(pluginDir, 'admin.js')], {
    cwd: pluginDir,
    env: { ...process.env, SAC_ADMIN_PORT:'0', SAC_CATALOG_DIR:catalogDir, SAC_ADMIN_PASSWORD:'1234' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  let childOutput = '';
  child.stdout.on('data', (chunk) => { childOutput += String(chunk); logs.push(String(chunk)); });
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));
  const adminOrigin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('isolated admin did not report its origin')), 15_000);
    child.once('error', reject);
    child.stdout.on('data', () => {
      const match = childOutput.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (!match) return;
      clearTimeout(timer);
      resolve(match[0]);
    });
  });
  await waitForHttp(adminOrigin + '/', child);
  const results = [];
  try {
    const evidence = createEvidenceSink('admin_lite_journey');
    evidence.attach(page);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto(adminOrigin + '/');
    await page.locator('#password').fill('1234');
    await page.locator('#password').press('Enter');
    await expect(page.getByRole('heading', { name:'方案管理', exact:true })).toBeVisible();
    await expect(page.locator('#sidenav button')).toHaveCount(1);
    await expect(page.getByRole('button', { name:'发布中心', exact:true })).toHaveCount(0);
    await page.screenshot({ path:testInfo.outputPath('01-single-menu-list.png'), fullPage:true });
    results.push({ case:'运营后台仅保留方案管理一级菜单', status:'PASS', evidence:'01-single-menu-list.png' });

    await page.getByRole('button', { name:'＋ 注册方案', exact:true }).click();
    await expect(page.getByRole('heading', { name:'注册方案', exact:true })).toBeVisible();
    await page.getByRole('button', { name:'直接发布', exact:true }).click();
    await expect(page.locator('#toast')).toContainText('请填写方案名称');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    results.push({ case:'必填项未完成时阻断发布并显示原因', status:'PASS' });
    await page.locator('#field-name').fill('轻量运营验收方案');
    await page.locator('#field-category').selectOption({ label:'AI 基础设施' });
    await page.locator('#field-description').fill('只提供基本信息、Terraform 模板和预置提示词即可发布。');
    await page.locator('#field-prompt').fill('请读取当前固定方案，并引导我完成配置、询价和部署。');
    await page.locator('#field-displayOrder').fill('1');
    await page.locator('[data-region-file]').setInputFiles({
      name:'lite-main.tf',
      mimeType:'text/plain',
      buffer:template
    });
    const region = page.locator('.region').first();
    await expect(region.getByText('模板已解析', { exact:false })).toBeVisible();
    await expect(region.getByText('ecs_password', { exact:false })).toBeVisible();
    await page.getByRole('button', { name:'＋ 添加区域', exact:true }).click();
    await expect(page.locator('.region')).toHaveCount(2);
    const southRegion = page.locator('.region').nth(1);
    await southRegion.locator('[data-region-field="region"]').selectOption('cn-south-1');
    await southRegion.locator('[data-region-file]').setInputFiles({
      name:'lite-south.tf',
      mimeType:'text/plain',
      buffer:southTemplate
    });
    await expect(southRegion.getByText('模板已解析', { exact:false })).toBeVisible();
    await southRegion.getByRole('button', { name:'删除区域', exact:true }).click();
    await expect(page.locator('.region')).toHaveCount(1);
    await page.getByRole('button', { name:'＋ 添加区域', exact:true }).click();
    await expect(page.locator('.region')).toHaveCount(2);
    const restoredSouthRegion = page.locator('.region').nth(1);
    await restoredSouthRegion.locator('[data-region-field="region"]').selectOption('cn-south-1');
    await restoredSouthRegion.locator('[data-region-file]').setInputFiles({
      name:'lite-south.tf',
      mimeType:'text/plain',
      buffer:southTemplate
    });
    await expect(restoredSouthRegion.getByText('模板已解析', { exact:false })).toBeVisible();
    await expect(page.locator('#preview-card')).toContainText('华北-北京四');
    await expect(page.locator('#preview-card')).toContainText('华南-广州');
    await expect(page.locator('#preview-card')).toContainText('开启 · 顺序 1');
    await page.screenshot({ path:testInfo.outputPath('02-live-template-preview.png'), fullPage:true });
    results.push({ case:'真实 Terraform 文件读取、参数与输出解析', status:'PASS', evidence:'02-live-template-preview.png' });
    results.push({ case:'多区域模板上传、区域校验与预览', status:'PASS' });

    await page.getByRole('button', { name:'保存草稿', exact:true }).click();
    await expect(page.locator('#status')).toContainText('草稿已保存');
    const headers = { Authorization:'Basic ' + Buffer.from('admin:1234').toString('base64') };
    const catalogResponse = await page.request.get(adminOrigin + '/api/catalog', { headers });
    const catalog = await catalogResponse.json();
    const row = catalog.rows.find((item) => item.draft?.name === '轻量运营验收方案');
    expect(row).toBeTruthy();
    expect(row.activeVersion).toBeNull();
    expect(row.draft.regions).toHaveLength(2);
    expect(row.draft.regions[0].region).toBe('cn-north-4');
    expect(row.draft.regions[1].region).toBe('cn-south-1');
    results.push({ case:'保存草稿不影响线上目录', status:'PASS' });

    await page.locator('#field-prompt').fill('请读取当前固定方案，展示资源配置并引导我完成部署交付。');
    await page.getByRole('button', { name:'直接发布', exact:true }).click();
    await expect(page.getByRole('dialog')).toContainText('确认发布方案');
    const modalBox = await page.getByRole('dialog').locator('.modal').boundingBox();
    const viewport = page.viewportSize();
    expect(modalBox).not.toBeNull();
    expect(Math.abs((modalBox.x + modalBox.width / 2) - viewport.width / 2)).toBeLessThan(2);
    expect(Math.abs((modalBox.y + modalBox.height / 2) - viewport.height / 2)).toBeLessThan(2);
    await page.screenshot({ path:testInfo.outputPath('03-publish-confirm-modal.png'), fullPage:true });
    await page.getByRole('button', { name:'确认发布', exact:true }).click();
    await expect(page.getByRole('heading', { name:'方案管理', exact:true })).toBeVisible();
    const publishedRow = page.locator(`tr[data-id="${row.id}"]`);
    await expect(publishedRow).toContainText('已上线');
    await expect(publishedRow).toContainText('华北-北京四');
    await expect(publishedRow).toContainText('华南-广州');
    await page.screenshot({ path:testInfo.outputPath('03-published-list.png'), fullPage:true });
    await page.locator('#search').fill('不存在方案');
    await expect(page.locator('#rows')).toContainText('没有符合条件的方案');
    await page.locator('#search').fill('');
    await page.locator('#status-filter').selectOption('published');
    await expect(publishedRow).toBeVisible();
    await publishedRow.getByRole('button', { name:'部署入口', exact:true }).click();
    await expect(page.getByRole('dialog')).toContainText('方案部署入口');
    await expect(page.locator('[aria-label="华北-北京四部署入口"]')).toBeVisible();
    await expect(page.locator('[aria-label="华南-广州部署入口"]')).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name:'关闭', exact:true }).click();
    results.push({ case:'方案搜索、状态筛选和双区域部署入口', status:'PASS' });
    const catalogReader = createCatalog({ dir:catalogDir });
    const userCatalog = await catalogReader.listPublished();
    expect(userCatalog).toHaveLength(1);
    expect(userCatalog[0]).toMatchObject({ id:row.id, name:'轻量运营验收方案', category:'AI 基础设施', regions:['cn-north-4', 'cn-south-1'] });
    results.push({ case:'发布后用户端 listPublished 目录立即可见', status:'PASS', evidence:'03-published-list.png' });

    await page.getByRole('button', { name:'＋ 注册方案', exact:true }).click();
    await page.locator('#field-name').fill('推荐顺序对照方案');
    await page.locator('#field-category').selectOption({ label:'AI Agent' });
    await page.locator('#field-description').fill('用于验证推荐顺序调整立即同步到用户方案目录。');
    await page.locator('#field-prompt').fill('请介绍当前对照方案。');
    await page.locator('#field-displayOrder').fill('0');
    await page.locator('[data-region-file]').setInputFiles({ name:'order-main.tf', mimeType:'text/plain', buffer:template });
    await expect(page.locator('.region').first().getByText('模板已解析', { exact:false })).toBeVisible();
    await page.getByRole('button', { name:'直接发布', exact:true }).click();
    await page.getByRole('button', { name:'确认发布', exact:true }).click();
    await expect(page.getByRole('heading', { name:'方案管理', exact:true })).toBeVisible();
    const afterSecondCatalog = await (await page.request.get(adminOrigin + '/api/catalog', { headers })).json();
    const secondRow = afterSecondCatalog.rows.find((item) => item.draft?.name === '推荐顺序对照方案');
    expect(secondRow).toBeTruthy();
    const orderedCatalog = await catalogReader.listPublished();
    expect(orderedCatalog.map(({ id }) => id)).toEqual([secondRow.id, row.id]);
    await page.screenshot({ path:testInfo.outputPath('04-recommendation-order-updated.png'), fullPage:true });
    results.push({ case:'新增低序号推荐方案后用户目录顺序更新', status:'PASS', evidence:'04-recommendation-order-updated.png' });

    await publishedRow.getByRole('button', { name:'编辑', exact:true }).click();
    await expect(page.locator('.region').first().getByText('模板已解析', { exact:false })).toBeVisible();
    await page.locator('#field-description').fill('编辑后再次发布，验证版本递增与用户端同步。');
    await page.locator('#field-displayOrder').fill('0');
    await expect(page.locator('#preview-card')).toContainText('推荐顺序与 推荐顺序对照方案 相同');
    await page.getByRole('button', { name:'直接发布', exact:true }).click();
    await expect(page.getByRole('dialog')).toContainText('确认发布方案');
    await page.getByRole('button', { name:'确认发布', exact:true }).click();
    await expect(page.getByRole('heading', { name:'方案管理', exact:true })).toBeVisible();
    const editedCatalog = await (await page.request.get(adminOrigin + '/api/catalog', { headers })).json();
    const editedRow = editedCatalog.rows.find((item) => item.id === row.id);
    expect(editedRow.activeVersion).toBe('1.0.1');
    expect(editedRow.draft.description).toContain('编辑后再次发布');
    expect((await catalogReader.listPublished()).map(({ id }) => id)).toEqual([row.id, secondRow.id]);
    await page.screenshot({ path:testInfo.outputPath('05-recommendation-order-refreshed.png'), fullPage:true });
    results.push({ case:'编辑后自动递增版本并再次同步用户目录', status:'PASS' });
    results.push({ case:'并列推荐顺序按最近更新时间重新排序', status:'PASS', evidence:'05-recommendation-order-refreshed.png' });

    await page.locator('#status-filter').selectOption('');
    await page.locator(`tr[data-id="${row.id}"]`).getByRole('button', { name:'下架', exact:true }).click();
    await expect(page.getByRole('dialog')).toContainText('下架方案');
    await page.getByRole('button', { name:'确认下架', exact:true }).click();
    await expect(page.locator(`tr[data-id="${row.id}"]`)).toContainText('已下线');
    expect((await catalogReader.listPublished()).map(({ id }) => id)).toEqual([secondRow.id]);
    await page.locator(`tr[data-id="${secondRow.id}"]`).getByRole('button', { name:'下架', exact:true }).click();
    await page.getByRole('button', { name:'确认下架', exact:true }).click();
    await expect(page.locator(`tr[data-id="${secondRow.id}"]`)).toContainText('已下线');
    expect(await catalogReader.listPublished()).toEqual([]);
    results.push({ case:'下架后用户端不再提供新部署入口', status:'PASS' });
    await page.screenshot({ path:testInfo.outputPath('06-offline-list.png'), fullPage:true });
    await writeFile(testInfo.outputPath('acceptance.json'), JSON.stringify({ at:new Date().toISOString(), results }, null, 2));
    expect(errors).toEqual([]);
  } finally {
    stopProcessTree(child);
    await testInfo.attach('isolated-process-log', { body:logs.join(''), contentType:'text/plain' });
    await rm(root, { recursive:true, force:true });
  }
});
