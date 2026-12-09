import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createEngine} from '../engine.js';
test('real RFS progress remains visible after reload and does not become a mock task',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rfs-progress-'));const dataFile=path.join(dir,'state.json');
 const e=createEngine({solutions:{},dataFile});e.openRelease({id:'test',version:'1',name:'Test',schema:{ecs_password:{type:'secret'}},defaults:{},plan:{}},'chat');const sid=e.boundSession('chat').id;
 assert.equal(e.setStage({sessionId:sid,stage:'deliver'}).ok,true);
 e.reportRfsProgress({sessionId:sid,step:2,message:'生成执行计划',stackId:'stack-1'});
 let v=e.overview({sessionId:sid}).payload.view;assert.equal(v.conversation.stage,'deliver');assert.equal(v.task.source,'rfs');assert.equal(v.task.steps[2].status,'run');assert.equal(v.configLocked,true);
 e.persist();e.dispose();const recovered=createEngine({solutions:{},dataFile});recovered.load();v=recovered.overview({sessionId:sid}).payload.view;assert.equal(v.task.stackId,'stack-1');assert.equal(recovered.resumeRunning(),0);
 recovered.reportRfsProgress({sessionId:sid,step:2,status:'failed',message:'RFS execution plan failed'});v=recovered.overview({sessionId:sid}).payload.view;assert.equal(v.conversation.status,'部署失败');assert.equal(v.task.steps[2].status,'err');assert.match(v.task.failMessage,/failed/);recovered.dispose();fs.rmSync(dir,{recursive:true,force:true});
});
