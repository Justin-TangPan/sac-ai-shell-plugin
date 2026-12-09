import {test,expect} from '@playwright/test';
test('confirmation immediately opens delivery and preserves submission failures (cloud write intercepted)',async({page},info)=>{
 let requested=false, complete=false, finish;const responseReady=new Promise(resolve=>{finish=resolve});
 const sessions = await (await page.request.get('/api/aiwb?action=sessions')).json();
 const sid=sessions.sessions.find(s=>s.name.includes('DeepSeek')).id;
 await page.route('**/api/aiwb**',async route=>{
   if(route.request().method()==='GET') {
     const url=new URL(route.request().url());
     if(url.searchParams.get('action')==='get') {url.searchParams.delete('dsh');url.searchParams.set('sid',sid);const response=await route.fetch({url:url.toString()});const json=await response.json();
       if(requested&&!complete&&json.view){json.view.conversation.stage='deliver';json.view.conversation.status='部署中';json.view.task={id:'ui-fixture',source:'rfs',status:'running',currentStep:2,events:[{at:new Date().toISOString(),message:'UI验收模拟执行计划状态'}],steps:['读取固定模板','创建资源栈','生成执行计划','执行资源部署','登记交付结果'].map((name,i)=>({name,status:i<2?'done':i===2?'run':'wait',detail:''}))};}
       await route.fulfill({json});return;}
     await route.continue();return;
   }
   const body=route.request().postDataJSON();
   if(body?.action==='rfs'){requested=true;await responseReady;await route.fulfill({json:{ok:false,error:{code:'UI_TEST_FAILURE',message:'UI 验收模拟：RFS 提交失败，未创建云资源'}}});return;}
   await route.continue();
 });
 await page.goto('/?solution_id=deepseek-harness&version=1.0.0&region=cn-north-4');
 const panel=page.locator('.aiwb2').filter({has:page.locator('.aiwb2-steps')});
 await expect(panel.locator('.aiwb2-steps')).toBeVisible();
 await panel.locator('.aiwb2-step').filter({hasText:'资源选购'}).click();
 await panel.getByRole('button',{name:'下一步：部署交付',exact:true}).click();
 await panel.getByRole('button',{name:'确认部署',exact:true}).click();
 await expect(panel.getByText('部署进度与交付结果',{exact:true})).toBeVisible();
 await expect(panel.getByText('正在提交部署请求，请在第三步查看进度。',{exact:true})).toBeVisible();
 await expect.poll(()=>requested).toBe(true);
 await page.screenshot({path:info.outputPath('delivery-submitting.png'),fullPage:true});
 await expect(panel.getByText('生成执行计划',{exact:true})).toBeVisible();
 await expect(panel.locator('.aiwb2-stepitem').filter({hasText:'登记交付结果'})).toBeVisible();
 await page.screenshot({path:info.outputPath('delivery-progress-ui-fixture.png'),fullPage:true});
 complete=true; finish();
 await expect(panel.getByText(/最近一次操作异常：.*UI 验收模拟/)).toBeVisible();
 await page.screenshot({path:info.outputPath('delivery-submit-failed.png'),fullPage:true});
 const poll=page.waitForResponse(r=>r.url().includes('/api/aiwb?')&&r.url().includes('action=get'));
 await poll;
 await expect(panel.getByText(/最近一次操作异常：.*UI 验收模拟/)).toBeVisible();
});
