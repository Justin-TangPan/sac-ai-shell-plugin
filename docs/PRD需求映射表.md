# PRD 需求映射表（AI 商用部署工作台 → DSH 插件交付）

基线：`解决方案实践_AI商用部署工作台_PRD_内部原型V1.docx`、HTML 原型 V1。
交付形态：**DeepSeek Harness 插件** `@local/ai-deploy-workbench`（Host 引擎 + 工具 + 命令 + Client 交付面板卡片）。

> 产品计划与对话的最新不一致与裁决，集中见 [产品计划与对话裁决不一致清单](产品计划与对话裁决不一致清单.md)。

## 冲突与裁决记录（PRD > 原型）

| # | 冲突 | 裁决依据 |
|---|---|---|
| C1 | 原型 5 阶段（含应用使用/运维管理） | 取 PRD 4 阶段：方案规划/资源选购/部署交付/实例管理；应用访问入口在交付结果与实例管理中给出（PRD §2.1/§7） |
| C2 | 原型含资源扩容、监控大屏、日志 | 移除（PRD §1.3/§7.2 明确不纳入本期） |
| C3 | 原型 localStorage 持久化 + 预置示例实例 | Host 进程状态 + JSON 文件持久化（`~/.aishell/ai-deploy-workbench/state.json`）；实例列表初始为空（PRD §3.2 表注） |
| C4 | 原型禁止删除已部署会话 | 允许删除任何状态会话，实例保留（PRD §3.1 删除只删会话数据） |
| C5 | 原型改参数即算价格 | 参数变化 → 原报价置失效，必须重新询价且指纹一致才可部署（PRD §3.2） |
| C6 | 原型双方案（Hermes Agent）切换 | 单方案资产化；多方案属 V1.0（PRD §9.1）；范围门禁由插件描述约束 |
| C7 | 原型定时器在浏览器 | 任务推进在 Host 进程 + 持久化，重启 resumeRunning 续跑（PRD §3.5） |
| C8 | 原型"记住偏好/我的解决方案" | 暂缓（PRD §4.3 待研发评审） |

## 需求映射

| PRD 章节 | 需求 | 实现（插件内位置） | 状态 |
|---|---|---|---|
| §3.1 | 固定 RFS 模板、Schema 白名单 | `engine.js` SOLUTION.schema（冻结）；`updateConfig` 白名单校验，越界拦截且原配置不变 | ✅ 已实现（测试 2） |
| §3.1 | 再次部署独立任务 | `newSession({redeployFrom})` 复用配置、不继承报价/任务 | ✅（测试 9） |
| §3.1 | 会话状态可辨识/搜索/重命名/归档/上限 | `sessions/renameSession/archiveSession` + `sessionLimit`（100，待合规确认项已注明） | ✅（测试 13） |
| §3.2 | AI⇄表单同一份配置 | 引擎唯一状态源：`solution_workbench action=config`（模型路径）与表单语义同源；变更入 trace | ✅ |
| §3.2 | 参数变化报价失效、重新询价 | 报价带 configFingerprint + TTL；变化置 stale；部署守卫校验指纹 | ✅（测试 3、12） |
| §3.2 | AI 失效仍可走表单流程 | 工具/命令直连引擎，不依赖模型即可操作（/workbench）；表单侧为 DSH 宿主交互面 | ✅（Host 侧）/ ⚠️ 独立表单 UI 非插件范围 |
| §3.3 | 会话与实例完全解耦 | 删除会话不触碰任务/实例（`deleteSession` 返回实例保留确认）；实例独立 list/get/uninstall | ✅（测试 8） |
| §3.4 | 交易前置校验、明确授权 | 部署守卫：参数/报价/校验/confirm + 幂等键（重复提交 DUPLICATE_TASK） | ✅（测试 5） |
| §3.5 | 真实任务 ID/事件/输出、刷新不中断 | 任务事件、externalTaskId、stackId；Host 定时器 + 持久化 + resumeRunning | ✅（测试 11） |
| §5.1 | 方案规划只读说明 | overview 返回方案资产（模板/拓扑/Schema/默认值）+ Client 面板卡片展示 | ✅ |
| §5.2 | 询价明细/部署前校验 | `quote` 明细 + `validate`（配额/可售 Mock 规则） | ✅（测试 4） |
| §6.1/§6.2 | 异常覆盖与修复重试 | arm_fault（timeout/vpc/name）；超时可重试（repairKey 授权），冲突类引导工单 | ✅（测试 6、7） |
| §7.1 | 应用访问/实例查询/卸载 | 实例 accessUrl 由"RFS 输出"生成；卸载 agree+confirm 双确认；已卸载无地址 | ✅（测试 8） |
| §9.2 | 验收用例 | `test/engine.test.mjs` 14 项全过 | ✅ |

## 版本完成情况

- **V0.1 内部验证**：✅ 完成——固定资产加载、参数联动、询价/校验/确认、模拟部署全流程、失败诊断与重试、实例管理与卸载、会话管理、持久化恢复、自动化测试。
- **V0.5 商用 MVP**：⚠️ 工程就绪、真实接入阻塞——适配点已收敛到 `engine.js` 的五处 Mock 调用点（询价/校验/订单/RFS 提交与输出/卸载），替换为真实 API 即可（见《外部接口适配说明》）。
- **V1.0 多方案**：SOLUTION 资产已数据化（单方案常量 → 多方案注册表），Skills/Prompt 资产加载接口已预留。

## 明确不做（按 PRD 边界）

官网外框、营销页、支付结算系统、通用资源控制台、应用业务界面、扩容/监控/日志/费用分析（C2）、跨方案切换（C6）、偏好记忆（C8）。

## 0.8.0 / V3.0 评审稿与 v11 standalone 原型差异映射（2026-12-02）

V3.0 仍为评审稿；本节以用户明确确认的实现项为工程目标，以 v11 原型为最新 UI 验收参照。未确认事项不硬编码；详细状态、证据与阻塞见 [冲刺闭环 BUG 清单](BUG清单_冲刺闭环.md) 与 [验收证据索引](验收证据索引.md)。

| 需求 | 插件/后台映射 | 当前实现与证据 | 状态 |
|---|---|---|---|
| C-04 会话删除保护（替代本表旧 C4 裁决） | `engine.js deleteSession()` | 未部署或已卸载允许删除；执行中、已部署、失败/可能残留会话返回 `SESSION_PROTECTED`；回归覆盖状态边界。 | 代码实现；客户桌面/Web 点击验收仍待 |
| C-03/C-05 命名与会话计数 | `engine.js renameSession()/sessions()` | 名称最多 60 字符；活动计数按非草稿且未归档口径；60/61 边界与草稿复用回归。 | 代码实现；客户 UI 验收待 |
| A-09 测试预览 | `catalog.js recordTest()/publish()`、`admin.js /api/preview-draft`、`admin.html` | 只提供经授权的草稿元数据；缺隔离执行证明时不能记录 pass，UI 测试按钮禁用，发布阻断。 | 防伪门禁已实现；隔离客户组件与执行器未接入，故不满足最终需求 |
| A-10/A-11 审核发布、回退 | `catalog.js` 状态机 | 保留审核、不可变发布与版本指针回退；发布必须有当前 revision、checksum 的验证测试记录。 | 状态机已实现；由于隔离执行器缺失，新版本发布保持阻断 |
| A-13 按人/方案授权与审计 | `admin.js` 单一管理员密码及 `catalog.js` audit | 产品最终裁决不要求按人身份或方案范围授权；后台统一密码授权，操作者审计值为 `admin`。 | 需求驳回/取消（本版本） |
| C-11/C-12/C-13 真实 consent、RFS 事件、健康检查 | `engine.js`/Host 适配层 | 模拟 consent/节点映射/health unknown 不构成真实 Host 证据。 | 未闭环，详见 BUG 表中的接口契约 |

0.9.0 仍为开发、未发布、未验收。当前工作树增加 UX-01 原生输入 dock 提示词与 UX-02 正式模板规划页；客户 UI 复验前均不算关闭。具体证据见冲刺 BUG 清单和验收证据索引。真实 cloud apply/destroy、正式配置修改和对外发布均未执行。

### 2026-12-02 最终认证需求裁决（覆盖本表 V3.0 A-13 描述）

产品评审选择单一管理密码。A-13 的按人身份/方案授权不是本版本验收要求，标记需求驳回/取消；SR-18 同样标记需求驳回/取消。运营后台读取 `SAC_ADMIN_PASSWORD`；2026-12-03 用户裁决恢复开发验收期默认密码 `1234`，未显式配置时直接启动，登录后统一具有全部后台权限；操作审计值 `admin` 不代表个人身份。SR-03 的隔离预览与测试执行器、真实 Host 的 RFS/健康/consent 仍按上述状态未闭环。

### 2026-12-02 UX-01/UX-02 原型差异映射（0.9.0）

| 需求 | 映射 | 实现口径 | 当前状态 |
|---|---|---|---|
| v11 原型 `#suggestions` 位于原生输入框正上方；按阶段显示问题并发送到当前会话 | `dsh-plugin/client-entry.js` `conversation.input.dock` | Host 原生 session slot + 发布版本 `presetPrompts` 阶段过滤；右侧工作台不再重复展示 | 客户已确认提示词位置和点击进入原会话通过；阶段完整流程随综合验收持续核对 |
| 已发布方案架构、资源清单、配置与部署说明 | `PublishedPlan` + `published-plan-model.js` | 当前 Hermes 1.0.3 catalog plan/schema/defaults/config/usage 为事实源；展示真实依赖、中文资源名、ECS 内嵌系统盘、`keypair_name` 必填、不展示模拟价格；新增 HCL EPS 变量与当前 catalog/Host 配置能力差距说明 | 客户在 60472 确认规划页主体视觉及 EPS 差距说明显示准确；目标 EPS 选择/注入和真实权限/归属核验仍属 BUG-EPS-01 P0，未闭环 |
| V1.1 DP-03、SK-04 企业项目归属 | `catalog.js`、`deployment-assets.js`、`precheck-plan.js`、Host EPS adapter | HCL 声明 `enterprise_project_id`、默认 null，并映射 VPC/SG/EIP/ECS；active catalog 未将变量列入 Schema；当前参数文件只写 Schema 白名单；EPS Token 查询仍因 Host domain-token 通道不可用为 unknown | P0 未闭环。不得把“模板无变量”当成事实；需版本化 EPS 选择/注入契约、授权和真实范围核验。当前只修复事实表述，不更改 1.0.3/不开放任意 ID |

版本记录：开发版已由 0.8.0 升至 0.9.0；`package.json`、lockfile、README、开发变更记录同步。该版本未验收、未发布。BUG-UX-03 下拉标签/单位已由客户 Web 点击确认；BUG-EPS-01 P0 仍打开。

| BUG-UX-04 / 资源选购部署前检查 | `client-entry.js`、`published-plan-model.js`、`host-evidence.js` | 单一状态卡汇总必填参数、配额规格、EPS、当前清单与报价；声明型 EPS pass 继续显示待确认；原始状态收于技术详情；真实报价缺失时不渲染价格，CTA 禁用并说明门槛。状态模型覆盖未开始/检查中/通过/未通过/待确认与失效证据。 | 实现和自动化回归完成；客户在 60472 通过初始未配置态、EPS 声明详情和窄幅 UI 复验。真实云预检成功/失败、配置变更后证据失效及完整部署门禁仍待验证，不关闭。 |
