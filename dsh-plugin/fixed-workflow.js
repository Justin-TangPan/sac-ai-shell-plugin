/** Turn a panel intent into an explicit task for its already-bound native AI session. */
export function fixedWorkflow(session, operation, dshSessionId) {
  if (!session?.release || session.dshSessionId !== dshSessionId) {
    return { ok: false, error: { code: 'WORKBENCH_UNBOUND', message: '请在当前方案绑定的 AI 对话中操作。' } };
  }
  const tasks = {
    quote: '请为当前配置执行真实询价。本次只做价格计算和费用展示，不调用 solution_workbench precheck/validate，不判断配额是否通过。先读取 solution_workbench overview 和 workspace，仅为了确认当前发布方案、区域和配置快照；没有原生工作区时用 aishell__create_deployment 创建，再用 solution_workbench prepare 写入固定资产。依次执行 terraform_install、terraform_init、terraform_plan、price_resources。逐资源展示动作、配置、费用、计价周期及所有未计价项；不能把小计说成总价。绝不读取、打印或向对话传递 solution.auto.tfvars.json、Terraform state/plan 原文或其他含密码文件，只使用脱敏摘要和原生工具的安全结果。不执行任何云写入。',    validate: '请核验当前方案配置：读取 overview 和 workspace，准备固定资产并完成只读设计校验与 plan；调用 solution_workbench precheck，再调用 validate。企业项目须同时核对已发布 Terraform HCL、epsVar、Schema/config 和当前工作区变量文件；不能仅因 catalog Schema 未列变量就说 Terraform 模板没有该变量。若模板声明 enterprise_project_id 而当前发布 Schema 未开放配置，明确说明该变量存在但工作台未开放项目选择，并以 HCL 实际默认值说明当前行为。客户明确接受账号默认项目才可记录声明；EPS Token 不可用时该声明不等于实际 EPS ID/权限/资源归属已核验。不能自动确认。列出未知项、失败项和修复建议，不执行云资源变更。',
    deploy: '请部署当前固定方案。先核对当前版本、区域模板、配置、报价和 solution_workbench precheck/validate。向用户展示此次逐资源变更、安全组规则、完整费用与未计价项并取得此次明确确认；点击部署按钮不能替代对尚未展示的计划和费用的同意。任何校验未知、失败、漏价或版本仅预览均停止。需要读写权限时请用户在界面切换。确认后仅调用 solution_deploy action=rfs 且 confirm=true；执行中不要改用 Terraform CLI 或通用 OpenAPI，失败时保留现场并如实报告，不编造成功。',
    rfs: '请执行真实 RFS 部署。先核对当前版本、配置、报价和预检，向用户逐项展示将创建的资源、费用与影响并取得明确同意；然后调用 solution_deploy action=rfs 且 confirm=true。该动作会创建资源栈、生成执行计划、Apply、读取真实资源与输出并登记工作台实例。执行中不要改用 Terraform CLI 或通用 OpenAPI；失败时保留现场并如实报告，不编造成功。',
    cleanup: '请执行 RFS 一键清理。先读取当前实例与资源栈，向用户逐项展示将删除的资源、系统盘数据风险和不可逆影响，取得明确同意后调用 solution_deploy action=cleanup 且 confirm=true。清理完成后确认资源栈已不存在，并同步工作台实例为已卸载；失败时保留现场并如实报告。',
    ops: '请检查当前固定方案真实运行状态：定位当前方案已部署的 Host 工作区，用原生 terraform_state 与只读云资源查询核对资源、Outputs 和实际状态；有可验证应用地址时检查健康。没有实例、没有数据或没有监控通道时明确说明，不显示模拟指标，不执行资源变更。',
    uninstall: '请准备清理当前 RFS 方案：先读取当前实例与资源栈，向用户逐项展示将删除的资源、系统盘数据风险和不可逆影响，取得明确同意后调用 solution_deploy action=cleanup 且 confirm=true。清理完成后确认资源栈已不存在，并同步工作台实例为已卸载；失败时保留现场并如实报告。没有可核验的实例或权限时停止。不要改写固定模板，不使用 OpenAPI 删除资源。'
  };
  if (!Object.hasOwn(tasks, operation)) return { ok: false, error: { code: 'BAD_OPERATION', message: '不支持的方案操作。' } };
  if (session.release.previewOnly && ['deploy', 'uninstall', 'rfs', 'cleanup'].includes(operation)) {
    return { ok: false, error: { code: 'PREVIEW_ONLY', message: '当前版本仅供规划预览，不能部署或卸载云资源。' } };
  }
  return { ok: true, payload: { workflow: {
    operation, dshSessionId, sessionId: session.id, configVersion: session.configVersion,
    prompt: `方案工作台操作：${operation}。方案 ${session.release.id}@${session.release.version}，业务会话 ${session.id}，配置版本 ${session.configVersion}。\n${tasks[operation]}`
  }, summary: '已生成当前方案的 AI 操作任务；请在绑定对话中执行，结果以原生工具回执为准。' } };
}
