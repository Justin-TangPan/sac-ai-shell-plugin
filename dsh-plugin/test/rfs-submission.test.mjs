import test from 'node:test';import assert from 'node:assert/strict';import {createEngine} from '../engine.js';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
test('rejected RFS submission survives reload without fabricating a cloud task',()=>{
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rfs-rejected-'));const dataFile=path.join(dir,'state.json');const engine=createEngine({solutions:{},dataFile});engine.openRelease({id:'unit',version:'1',name:'Unit',schema:{},defaults:{},plan:{}},'chat');const sid=engine.boundSession('chat').id;engine.recordRfsSubmission({sessionId:sid,error:{code:'QUOTE_REQUIRED',message:'请先获取真实报价'}});engine.persist();engine.dispose();const restored=createEngine({solutions:{},dataFile});restored.load();const v=restored.overview({sessionId:sid}).payload.view;assert.equal(v.rfsSubmission.error.code,'QUOTE_REQUIRED');assert.equal(v.task,null);restored.dispose();fs.rmSync(dir,{recursive:true,force:true});});

test('new confirmation archives the old failed task and shows only the current submission',()=>{
 const e=createEngine({solutions:{}});e.openRelease({id:'unit-retry',version:'1',name:'Retry',schema:{},defaults:{},plan:{}},'chat-retry');const sid=e.boundSession('chat-retry').id;
 e.reportRfsProgress({sessionId:sid,step:3,status:'failed',message:'旧任务失败',stackId:'old-stack'});
 const old=e.overview({sessionId:sid}).payload.view.task;
 e.recordRfsSubmission({sessionId:sid});let v=e.overview({sessionId:sid}).payload.view;
 assert.equal(v.task,null);assert.equal(v.conversation.status,'提交中');assert.equal(v.previousDeployments[0].id,old.id);assert.equal(v.previousDeployments[0].stackId,'old-stack');
 e.recordRfsSubmission({sessionId:sid,error:{code:'QUOTE_REQUIRED',message:'本次报价已失效'}});v=e.overview({sessionId:sid}).payload.view;assert.equal(v.conversation.status,'提交未通过');assert.equal(v.task,null);assert.equal(v.rfsSubmission.error.message,'本次报价已失效');assert.equal(v.previousDeployments.length,1);
 e.recordRfsSubmission({sessionId:sid});e.reportRfsProgress({sessionId:sid,step:0,message:'正在读取模板'});v=e.overview({sessionId:sid}).payload.view;assert.notEqual(v.task.id,old.id);assert.equal(v.task.stackId,null);assert.equal(v.task.diagnostics,null);assert.equal(v.rfsSubmission.status,'accepted');assert.equal(v.previousDeployments[0].stackId,'old-stack');e.dispose();
});
