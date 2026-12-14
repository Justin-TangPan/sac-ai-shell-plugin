import { test, expect } from '@playwright/test';

for (const viewport of [{ width:1432, height:796 }, { width:1280, height:720 }, { width:900, height:700 }]) {
  test(`published cards stay complete without a custom dialog at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const home = page.locator('[data-aiwb-home]');
    const prompts = page.locator('[data-aiwb-home-prompts]');
    await expect(home.getByRole('button').filter({ hasText:'DeepSeek Harness 部署' }).first()).toBeVisible();
    await expect(prompts.getByRole('button')).toHaveText([
      '推荐 AI 网关方案',
      '推荐开发工作台',
      '推荐智能体环境'
    ]);
    for (const button of await prompts.getByRole('button').all()) {
      const prompt = await button.getAttribute('title');
      expect(prompt).toBeTruthy();
      expect(prompt).not.toContain('solution_workbench');
      expect(prompt).not.toContain('请先确认部署区域');
      expect(prompt.length).toBeLessThan(45);
    }
    await expect(page.locator('[class*="_previewBadge"]')).toBeHidden();
    await expect(page.locator('[data-aishell-powered-by]')).toBeHidden();
    expect(await page.locator('#aiwb-experience-controls').evaluate((node) => node.textContent)).toContain('_thinkingToggle');
    await expect(home.getByRole('textbox')).toHaveCount(0);
    await expect(home.getByRole('button', { name:'发送并开启会话', exact:true })).toHaveCount(0);
    const promptBox = await prompts.boundingBox();
    const inputBox = await page.locator('[data-composer-input="true"]').boundingBox();
    expect(promptBox).not.toBeNull();
    expect(inputBox).not.toBeNull();
    expect(promptBox.y + promptBox.height).toBeLessThanOrEqual(inputBox.y + 1);
    const layout = await home.evaluate((node) => {
      const box = node.getBoundingClientRect();
      return {
        width:node.clientWidth,
        scrollWidth:node.scrollWidth,
        right:box.right,
        buttons:[...node.querySelectorAll('button')].map((button) => {
          const rect = button.getBoundingClientRect();
          return { left:rect.left, right:rect.right, top:rect.top, bottom:rect.bottom };
        })
      };
    });
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.width + 1);
    for (const card of layout.buttons) {
      expect(card.left).toBeGreaterThanOrEqual(0);
      expect(card.right).toBeLessThanOrEqual(viewport.width + 1);
    }
    await page.screenshot({ path:info.outputPath('native-home-cards.png'), fullPage:true });
  });
}
