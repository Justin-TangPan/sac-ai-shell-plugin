import {randomUUID} from 'node:crypto';

export function summarizeRfsFailure(events = []) {
 const failures=events.filter(e=>/FAILED|ERROR/i.test(e.type||''));
 return failures.map(e=>{
  const message=e.message||'';
  const code=message.match(/\b(?:VPC|ECS|EIP|BSS|IAM|APIG)\.[A-Za-z0-9_.]+/)?.[0]||null;
  const duplicate=code==='VPC.0115'||/router name has exist/i.test(message);
  return {resource:e.resource||'资源栈',code,reason:duplicate?'VPC 名称已存在，创建新 VPC 被云端拒绝。':message,
   requestId:message.match(/request[_ -]?id\s*[:=]\s*([a-z0-9-]+)/i)?.[1]||null,
   suggestions:duplicate?['返回资源选购，为 VPC 选择未使用的名称；如果当前版本未开放该参数，请由运营发布可配置该变量的新版本。','确认本次失败栈已创建资源的归属，再通过该栈的清理流程处理；不要删除其他实例的同名 VPC。','配置调整后重新检查、询价并确认部署；当前失败栈不要直接反复提交。']: /quota|insufficient/i.test(message)?['核对日志中对应资源的区域配额或可用容量，再调整允许的配置。','保留失败栈和请求 ID，处理完成后再确认部署。']:['按下方云端错误码和原始原因核对配置、权限及区域资源条件。','若无法自行处理，携带栈 ID、资源名和请求 ID 联系云服务支持；不要盲目重复部署。']};
 });
}

export async function readRfsDiagnostics({bridge,stackId,stackName,deploymentId,secrets=[]}) {
 const redact=value=>{let text=String(value||'');for(const secret of secrets.filter(x=>typeof x==='string'&&x.length>=4))text=text.split(secret).join('[REDACTED]');return text.replace(/Diagnostic snippet\s*:[\s\S]*/i,'Diagnostic snippet: [已收纳模板片段]').replace(/((?:password|secret|token)\s*[:=]\s*)[^\s,;]+/gi,'$1[REDACTED]').slice(0,8000);};
 const result={queriedAt:new Date().toISOString(),stackId,stackName,deploymentId,status:'complete',events:[],resources:[],errors:[],failures:[]};
 if(!stackName){let marker;const seen=new Set();for(let i=0;i<20;i++){
   const listed=await bridge.listStacks({marker,limit:100,clientRequestId:randomUUID()});if(!listed.ok)throw Error('查询资源栈名称失败：'+redact(listed.error?.message));
   const found=(listed.data?.stacks||[]).find(s=>s.stack_id===stackId);if(found){stackName=found.stack_name;break;}
   marker=listed.data?.page_info?.next_marker;if(!marker||seen.has(marker))break;seen.add(marker);
 }if(!stackName)throw Error('未查询到该资源栈，无法读取云端事件。');result.stackName=stackName;}
 const opts={stackId,stackName,deploymentId,limit:100};
 let marker;const seen=new Set();for(let i=0;i<20;i++){
   const page=await bridge.listStackEvents({...opts,marker,clientRequestId:randomUUID()});
   if(!page.ok){result.status='partial';result.errors.push('云端事件读取失败：'+redact(page.error?.message));break;}
   for(const e of page.data?.stack_events||[])result.events.push({at:e.time,type:e.event_type,resource:[e.resource_type,e.resource_name].filter(Boolean).join('.'),message:redact(e.event_message)});
   marker=page.data?.page_info?.next_marker;if(!marker)break;if(seen.has(marker)||i===19){result.status='partial';result.errors.push('云端事件分页尚未读取完整。');break;}seen.add(marker);
 }
 const resources=await bridge.listStackResources({...opts,clientRequestId:randomUUID()});
 if(resources.ok){result.resources=(resources.data?.stack_resources||[]).map(r=>({name:r.logical_resource_name,type:r.logical_resource_type,id:r.physical_resource_id,status:r.resource_status}));if(resources.data?.page_info?.next_marker){result.status='partial';result.errors.push('资源清单还有后续分页，当前显示已读取部分。');}}
 else {result.status='partial';result.errors.push('资源清单读取失败：'+redact(resources.error?.message));}
 result.events.sort((a,b)=>String(a.at).localeCompare(String(b.at)));result.failures=summarizeRfsFailure(result.events);
 return result;
}

/** A stack 404 is evidence of a missing stack, never proof that all owned resources were deleted. */
export async function readInstanceStackState({ bridge, stackId, stackName }) {
 const result=await bridge.getStackMetadata({stackId,stackName,clientRequestId:randomUUID()});
 const checkedAt=new Date().toISOString();
 if(result.ok)return {status:'verified',checkedAt,stackStatus:result.data?.status,reason:'已读取当前云端资源栈状态。'};
 if(result.error?.status===404&&result.error?.body?.error_code==='RF.10013001')return {status:'stack_missing',checkedAt,reason:'云端资源栈不存在，关联资源仍需核验；历史部署成功记录已保留。'};
 return {status:'query_failed',checkedAt,reason:'云端状态查询未成功，当前资源状态待核验。',httpStatus:result.error?.status||null};
}
