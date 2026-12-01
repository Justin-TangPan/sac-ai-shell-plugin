# AI 商用部署工作台（华为云解决方案实践 · 模拟环境）

将"华为云解决方案实践 · AI 自服务工作台"接入 DeepSeek Harness：客户通过与 AI 对话，在**固定 RFS 模板**允许的范围内完成方案的资源规划、配置、询价、配额预检、部署交付、应用使用与运维管理。V0.2 升级为**多方案资产**（DeepSeek Harness + Hermes Agent 双方案验证）与**五阶段方案交付面板**。

## 能力

- **三个工具**（模型自动可见，Agent 路径）：
  - `solution_workbench` —— 方案规划与资源配置：`overview / config / quote / validate / sessions / new_session / set_stage / rename_session / archive_session / delete_session / entry / ops / bind`
  - `solution_deploy` —— 部署交付：`submit / status / diagnose / retry / decline / arm_fault`
  - `solution_instances` —— 实例管理（与会话解耦）：`list / get / uninstall`
- **方案交付面板**（Client，页面路径）：
  - 右栏 Tab（`ai-workbench` 类型，`ctx.sidebarRightTabs` 公开注册面）+ main 全局面板（`ai-workbench` key）双挂载，同一根组件；
  - 五阶段视图：方案规划 / 资源选购（Schema 动态表单 + 询价 + 配额 + 确认弹窗）/ 部署交付（进度/节点/诊断/修复卡）/ 应用使用（访问地址/打开/复制）/ 运维管理（指标/日志/资源/卸载双重确认）；
  - **进入工作台默认展开**：URL 含参（`?solution_id=…`）或桌面深链（`aishell://workbench?solution_id=…`）进入时自动初始化方案并打开交付面板；
  - 与对话共用同一 Host 引擎（单一事实源）：面板表单与 Agent 工具改的是同一份配置。
- **方案 Prompt 注入**（`systemPrompt.section`）：按当前会话方案注入资产 Prompt（角色边界/固定模板/参数白名单/当前状态），通用 Agent 转方案专属助手。
- **`/workbench` 命令**：状态概览、`new` 新部署会话、`sessions`、`instances`。
- **`/wb` 命令族**（插件内部 API，面板数据通道）：`get entry set quote validate stage deploy retry decline ops bind sessions uninstall track events`；另有 Web 兜底 `GET /api/aiwb?action=…`。
- **V2.6 业务埋点**（`telemetry.js`）：33 类事件字典中已接入引擎侧（session_created / config_update_result / quote_result / quota_result / deploy_* / delivery_ready_result / diagnosis_result / retry_result / uninstall_result / workspace_enter / session_restore_result）与前端白名单类（stage_view / deploy_confirm_view / deploy_authorization_result / app_open_click / app_link_copy 等），公共字段按 V2.6 §7.4.4（visit_id 关联链 / UTC 入库 / dedupe 去重），本地 `events.json` 滚动留存可导出；上报网关为外部依赖待接入。
- **双方案资产**：`assets/solutions/<id>/solution.json` + `prompt.md`（schema/默认值/价格规则/预置提示词/方案介绍）；新增方案仅需新增资产目录。

## 业务规则（引擎层强制）

1. **固定模板**：仅模板 Schema 白名单参数可调；AI 不可增删资源或修改拓扑，白名单外的参数修改被拦截且原配置保持不变。
2. **报价失效**：参数变化后原报价立即失效（configVersion 递增），必须重新询价且与当前配置一致才允许部署。
3. **部署守卫**：模板参数校验 + 有效报价 + 配额/可售预检 + 客户明确确认；重复提交被幂等拦截。
4. **五阶段守卫**：部署成功自动进入「应用使用」；use/ops 需部署成功；失败可返回选购重新调整发起新任务（旧任务日志保留）。
5. **任务持久**：部署任务在 Host 进程推进并持久化，页面刷新与服务重启不中断（resumeRunning 续跑）。
6. **会话/实例解耦**：删除历史会话不删除实例；卸载需双重确认；已卸载记录保留但不再提供访问地址。
7. **异常处理**：超时类故障核对资源后可授权重试（repairKey）；VPC/名称冲突类引导工单，不自动删除或重建。

## 模拟边界

当前为**模拟模式（mock）**：询价、配额、交易订单、RFS 任务、资源、监控指标与访问地址全部为演示数据，不创建真实云资源、不产生费用。真实商用接入见 `ai-deploy-workbench/docs/外部接口适配说明.md`（5 处调用点）。

## 凭据与安全边界

- 插件**可读取**用户在 AI Shell 配置的华为云 AK/SK，但仅限 **Host 进程内**经官方 `credentials` 服务读取，且只在发起真实云 API 调用（V0.5 真实化的询价/配额/RFS/卸载）的瞬间 resolve 并签名——对齐 AI Shell 内置华为云工具与 hw-iac/landingzone 两插件的同款做法。
- AK/SK **值永不离开 Host**：不进入模型上下文、工具结果、右侧面板状态、埋点事件、state.json 或任何日志（V2.6 §7.4.5 数据安全红线 / PRD AP-02）。
- 面板与对话可见的只有**凭据状态**：`credstatus` 通道返回 `configured / hints（提示名）/ note`，与 Landing Zone 工作台"只回 credentialsStored 与 accessKeyIdHint"的三闸模式一致；提示名本身不含任何密钥材料。
- 当前 mock 模式不发起任何真实云调用，也不采集任何凭据信息。

## 配置（cordis.patch.yml 中本插件行的 config）

| 字段 | 默认 | 说明 |
|---|---|---|
| `dataFile` | `~/.aishell/ai-deploy-workbench/state.json` | 状态持久化文件 |
| `eventsFile` | `~/.aishell/ai-deploy-workbench/events.json` | 埋点事件本地留存 |
| `assetsDir` | 插件目录 `assets` | 方案资产目录 |
| `stepMs` | `1350` | 模拟部署步进间隔（毫秒） |
| `quoteTtlMin` | `30` | 报价有效期（分钟） |
| `sessionLimit` | `100` | 会话数量上限（保留期限待合规确认） |
