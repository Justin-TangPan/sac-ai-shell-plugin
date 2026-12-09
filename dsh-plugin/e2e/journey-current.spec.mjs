import {test,expect} from '@playwright/test';
import fs from 'node:fs';
import {randomBytes} from 'node:crypto';
test('live user journey: homepage to real deployment submission and reload' + (process.env.ACCEPTANCE_READONLY ? ' with real quote and quota' : ' without quote'),async({page},info)=>{
 test.setTimeout(process.env.ACCEPTANCE_REAL_DEPLOY ? 1500000 : 150000);
 const results=[];const api=[];const log=info.outputPath('events.jsonl');
 const note=(event,data={})=>fs.appendFileSync(log,JSON.stringify({at:new Date().toISOString(),event,...data})+'\n');
 page.on('pageerror',e=>note('pageerror',{message:e.message}));
 page.on('response',async r=>{if(!r.url().includes('/api/aiwb'))return;let a;try{a=r.request().postDataJSON()?.action;}catch{}a ||= new URL(r.url()).searchParams.get('action');if(!['rfs','stage','precheck','quote','entry'].includes(a))return;try{const j=await r.json();const item={action:a,http:r.status(),ok:j.ok,error:j.error?{code:j.error.code,message:j.error.message}:undefined,stage:j.view?.conversation?.stage};api.push(item);note('api',item);}catch{}});
 const shot=async name=>{await page.screenshot({path:info.outputPath(name+'.png'),fullPage:true,mask:[page.locator('input[type=password]')]});};
 await page.goto('/');
 const home=page.locator('[data-aiwb-home]');await expect(home.getByRole('button').filter({hasText:'DeepSeek Harness 部署'})).toBeVisible();
 const input=await page.locator('[contenteditable=true]').boundingBox(),cards=await home.boundingBox();expect(cards.y).toBeGreaterThan(input.y+input.height);await shot('01-home');results.push({case:'首页具体方案位于输入框下方',status:'PASS',evidence:'01-home.png'});
 await home.getByRole('button').filter({hasText:'DeepSeek Harness 部署'}).click();await home.getByRole('textbox').fill('仅用中文读取当前方案 overview，介绍方案用途和架构。不要询价、预检、部署，不要调用任何云写操作。后续操作由我在交付面板点击。');await home.getByRole('button',{name:'发送并开启会话'}).click();
 const panel=page.locator('.aiwb2').filter({has:page.locator('.aiwb2-steps')});await expect(panel).toBeVisible();await shot('02-solution-bound');results.push({case:'卡片开启独立绑定方案会话',status:'PASS',evidence:'02-solution-bound.png'});
 await panel.getByRole('button',{name:'下一步：资源选购',exact:true}).click();await expect(panel.getByRole('button',{name:'下一步：部署交付',exact:true})).toBeVisible();await shot('03-resource-selection');
 if(process.env.ACCEPTANCE_REAL_DEPLOY){
   const secret=panel.locator('input[type=password]');await expect(secret).toHaveCount(1);
   await secret.fill('Aa9!'+randomBytes(10).toString('hex'));await secret.blur();
   await expect(panel.getByRole('button',{name:'下一步：部署交付',exact:true})).toBeEnabled();
   await shot('03-configured');
 }
 if(process.env.ACCEPTANCE_READONLY){
   for(const [label,action] of [['资源配额','precheck'],['获取真实报价','quote']]){
     const reply=page.waitForResponse(r=>r.url().endsWith('/api/aiwb')&&r.request().method()==='POST'&&r.request().postDataJSON()?.action===action,{timeout:60000});
     await panel.getByRole('button',{name:label,exact:true}).click();const r=await reply;const j=await r.json();
     await shot('03-'+action);results.push({case:'真实'+label,status:j.ok?'PASS':'BLOCKED',reason:j.error?.message,evidence:'03-'+action+'.png'});
   }
 }
 await panel.getByRole('button',{name:'下一步：部署交付',exact:true}).click();await expect(panel.getByRole('button',{name:'确认部署',exact:true})).toBeVisible();await shot('04-confirmation');results.push({case:'资源选购打开二次确认弹窗',status:'PASS',evidence:'04-confirmation.png'});
 const submitted=page.waitForResponse(async r=>r.url().endsWith('/api/aiwb')&&r.request().method()==='POST'&&r.request().postDataJSON()?.action==='rfs',{timeout:process.env.ACCEPTANCE_REAL_DEPLOY ? 1450000 : 60000});
 await panel.getByRole('button',{name:'确认部署',exact:true}).click();await expect(panel.getByText('部署进度与交付结果',{exact:true})).toBeVisible();await shot('05-entered-delivery');results.push({case:'确认后立即进入第三步',status:'PASS',evidence:'05-entered-delivery.png'});
 let response;
 if(process.env.ACCEPTANCE_REAL_DEPLOY){
   let done=false;let lastStep=-1;const final=submitted.then(r=>{done=true;return r;});
   while(!done){
     const next=page.waitForResponse(r=>r.url().includes('/api/aiwb?')&&r.url().includes('action=get'),{timeout:30000}).catch(()=>null);
     const r=await Promise.race([final,next]);if(!r)continue;
     if(done){response=r;break;}
     const j=await r.json();const t=j.view?.task;
     if(t&&t.currentStep!==lastStep){lastStep=t.currentStep;note('real_progress',{taskId:t.id,step:t.currentStep,status:t.status,stackId:t.stackId});await shot('05-live-step-'+lastStep);}
   }
   response ||= await final;
 }else response=await submitted;
 const outcome=await response.json();
 if(!outcome.ok){await expect(panel.getByText(/最近一次操作异常：/)).toBeVisible();await shot('06-real-submit-error');results.push({case:'真实后端提交',status:'BLOCKED',reason:outcome.error?.message,code:outcome.error?.code,evidence:'06-real-submit-error.png'});const poll=page.waitForResponse(r=>r.url().includes('/api/aiwb?')&&r.url().includes('action=get'));await poll;await expect(panel.getByText(/最近一次操作异常：/)).toBeVisible();results.push({case:'错误不被普通轮询清除',status:'PASS',evidence:'06-real-submit-error.png'});}
 else{await shot('06-real-submit-result');results.push({case:'真实后端提交',status:'PASS',evidence:'06-real-submit-result.png'});}
 await page.reload();await expect(panel.getByText('部署进度与交付结果',{exact:true})).toBeVisible({timeout:20000});await shot('07-reloaded-delivery');
 const errorSurvives=await panel.getByText(/最近一次操作异常：/).isVisible().catch(()=>false);const hasTask=await panel.locator('.aiwb2-stepitem').count()>0;
 results.push({case:'刷新恢复第三步',status:'PASS',evidence:'07-reloaded-delivery.png'});
 results.push({case:'刷新恢复提交失败原因或真实任务',status:outcome.ok||errorSurvives||hasTask?'PASS':'FAIL',reason:!outcome.ok&&!errorSurvives&&!hasTask?'提交被拒后只在组件内保存错误，整页刷新丢失失败原因':undefined,evidence:'07-reloaded-delivery.png'});
 fs.writeFileSync(info.outputPath('acceptance.json'),JSON.stringify({at:new Date().toISOString(),mocked:false,scope:process.env.ACCEPTANCE_REAL_DEPLOY ? '真实页面、配置、只读检查、询价和 RFS 部署；未绕过审批' : '真实页面与真实面板 API；新会话未填实例密码；未绕过审批或伪造部署结果',results,api},null,2));
 expect(results.filter(x=>x.status==='FAIL'),'业务验收失败项').toEqual([]);
});
