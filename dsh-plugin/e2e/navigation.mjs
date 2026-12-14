import{expect}from'@playwright/test';
export async function openSessionWorkbench(page,dsh){
 if(!/^session-[a-f0-9-]+$/.test(dsh))throw Error('Invalid session id');
 await page.goto('/');const home=page.locator('[data-aiwb-home]');await expect(home.getByRole('button').first()).toBeVisible();await expect(home.getByRole('textbox')).toHaveCount(0);const workspace=page.getByRole('treeitem',{name:/^solutions/}).first();if(await workspace.getAttribute('aria-expanded')!=='true')await workspace.click();
 const target=page.locator('[data-row-key="session:'+dsh+'"]');
 for(let i=0;i<20&&!(await target.count());i++){const more=page.getByRole('button',{name:/Show .* more sessions|显示.*更多/});if(!await more.isVisible())break;const count=await page.getByRole('treeitem').count();await more.click();await expect.poll(async()=>await page.getByRole('treeitem').count()).toBeGreaterThan(count);}
 await target.click();await page.getByRole('button',{name:'解决方案实践',exact:true}).last().click();const panel=page.getByTestId('workbench-panel');await expect(panel).toBeVisible();return panel;
}
