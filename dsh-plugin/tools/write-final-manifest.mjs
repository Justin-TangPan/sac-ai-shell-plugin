import fs from 'node:fs';
const root='test-results/final-20261208-verified';
const report=JSON.parse(fs.readFileSync(`${root}/results.json`,'utf8'));
const cases=[];
function walk(s){for(const x of s.specs||[])for(const t of x.tests||[])cases.push({case:x.title,status:t.results.at(-1)?.status==='passed'?'PASS':'FAIL',evidence:`${root}/${x.file||''}`});for(const y of s.suites||[])walk(y)}
for(const s of report.suites)walk(s);
cases.push({case:'INS-0004 应用实际访问和健康',status:'BLOCKED',evidence:'test-results/final-20261208/app-investigation/cloud-and-network.json',reason:'RFS 原栈 404 RF.10013001，ECS 未找到，3081 超时'});
cases.push({case:'真实资源卸载与残留资源核对',status:'NOT RUN',reason:'原栈缺失；需确认关联资源归属后才能安全处置'});
fs.writeFileSync(`${root}/acceptance-manifest.json`,JSON.stringify({date:'2026-12-09',uiTests:10,backendTests:197,cases},null,2)+'\n');
