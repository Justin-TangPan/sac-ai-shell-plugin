# 解决方案实践工作台 BUG 任务台账

本文件是当前产品验收与开发返工的统一任务索引。历史冲刺项见 [BUG清单_冲刺闭环](BUG清单_冲刺闭环.md)，已发布资产不得因更新台账而改动。

## 协作规则

- PM 创建任务，填写复现路径、预期、证据、优先级和验收结论。
- DEV 在本文件更新开发状态、根因、修改文件、提交、测试结果和待验收说明；不得自行填写“产品验收通过”。
- 状态采用：待开发 → 开发中 → 待产品验收 → 验收通过；失败则改为“返工中”，并记录失败证据。仅 PM 可将任务改为“验收通过”。
- UI 功能必须以真实浏览器用户路径复验。自动化测试或静态代码检查不能单独证明产品验收通过。

## 当前任务

| 编号 | 优先级 | 问题 | DEV 状态 | 产品验收 | 负责人 |
| --- | --- | --- | --- | --- | --- |
| PM-2026-12-03-001 | P0 | 隔离草稿预览 Host 新建会话失败 | 待产品验收 | 验收通过 | DEV Agent |
| PM-2026-12-03-005 | P0 | Hermes 登录方式仍未从 SSH 密钥对切换为实例登录密码 | 待产品验收 | 验收通过 | DEV Agent |
| PM-2026-12-03-006 | P0 | 管理员密码被 16 位安全校验阻塞，用户要求恢复开发验收默认密码 | 待产品验收 | 验收通过 | PM/DEV Agent |
| PM-2026-12-03-003 | P0 | 后台草稿预览仅返回元数据，客户页面与真实测试记录未闭环 | 返工中 | 未通过 | DEV Agent |
| PM-2026-12-03-002 | P2 | 资产搜索/筛选无匹配时误导注册，编辑区仍显示旧方案 | 待产品验收 | 未通过 | DEV Agent |
| PM-2026-12-03-004 | P2 | 从注册新方案切回已有草稿后编辑模式和错误提示残留 | 待产品验收 | 未通过 | DEV Agent |



## 当前门禁快照（2026-12-03）

- npm test：159/159 通过；新增 catalog.test.mjs 后台草稿迁移回归；PM-005 本地源码/测试语义已闭环，后台旧草稿 read-time 迁移修复已通过产品浏览器复验。
- 管理员密码回滚：用户 2026-12-03 明确要求产品优先，恢复 `SAC_ADMIN_PASSWORD || '1234'`；`admin.test.mjs` 改为无环境变量默认 `1234` 可登录，`README.md` 与验收证据同步更新。
- npm run build：通过。
- git diff --check：通过。
- git status：仍有 PM-001/PM-005 相关未提交改动，含 dsh-plugin/start-web.js、catalog.js、client 构建产物、测试、两份台账/推送清单。
- PM 浏览器复验：PM-2026-12-03-001 已通过；PM-005 已通过；PM-2026-12-03-002、003、004 仍复现，未通过。
- Push 阻塞点：feat/isolated-draft-preview 尚未远程跟踪；PM-001/PM-005 浏览器验收已通过，但仍需完成 commit、回归检查后再 push。
- Goal/预算：目标仍为 active，当前 remainingTokens=null，不存在 tokens 预算限制；当前进入第一批 P0 安全修复后通过浏览器验收，下一批本地可验证断点继续消缺。
- DEV 最新进展：PM-001、PM-005 均进入产品验收通过；PM-002、PM-004 已在本地完成修复并提交待产品验收；PM-003 返工中：仅将预览文案改为“隔离预览未接入”，/api/record-test 仍固定 501、隔离客户预览测试执行器未接入，发布门禁继续阻断，该单仍是能力缺口，不得视为闭环。

## 下批本地可验证风险（PM 已预读，暂不下发避免打扰 DEV）

- EPS / X-Domain-Id：cloudapi.js 在缺少域上下文的每股代码分支返回 EPS_DOMAIN_CONTEXT_REQUIRED；需要 Host/AIShell 侧提供最小模拟凭证或明确通道后再复验，不能本地伪通过。
- Flexus X 规格：x1.2u.4g 已有 flavorId；flavorSellable() 对 postPaid/prePaid 会返回 sellModeUnsupported，需要产品规格/报价证据后确认“未知阻断”文案是否准确。
- CIDR 冲突：无网段清单时预检按 unknown，文案已诚实；需要仅读 VPC/Subnet mock 或结构化 fixture 后做产品级验证。
- 隔离测试执行器：admin /api/record-test 固定 501，发布门禁阻断；与 PM-003 同一链路段，不允许网关绕过。
- 应用健康/consent：HealthBadge 对 unknown 有“不代表应用已就绪”的合规文案；Host apply consent 仅在 engine 测试层覆盖，真实浏览器验收仍缺用户授权场景闭环。
## PM-2026-12-03-001 · 隔离预览会话创建

- 复现：启动本地只读隔离预览 Host，打开 `/?solution_id=hermes-agent&version=1.0.4`，点击“新建会话”。
- 实际：页面显示 `agent-preset/invalid`，提示 `deployment:persona-prefix` 已注册；此前排查还见 `context:file-reference` 重复注册。禁用全部 presets 会造成 `Unknown agent preset: standard`。
- 预期：标准 Agent preset 可用，新会话创建成功，方案绑定到指定草稿 revision；不出现重复 prompt section。
- 产品验收：2026-12-03，真实浏览器通过。使用 aishell web 打印的带 token URL 打开隔离预览，首屏由 aishell web authentication required 变为正常 AI Shell 工作台；点击“新建会话”无 agent-preset/invalid、无 deployment:persona-prefix、无 context:file-reference 报错；打开“选择新任务使用的 Agent 预设”菜单可见“标准模式 / PTC 模式 / 极简模式 / 创造模式”。Host 日志无 session create failed，60476 正常 Listen。本次未发现 PM-001 重复注册或会话创建失败。
- DEV 根因：隔离预览 profile 的 `cordis.patch.yml` 把 `persona`、`agent-instructions`、`tool-fs` 等共享插件再次挂载到 `preset-standard/ptc/cordis`，而这些插件已在 profile 基础作用域注册 `deployment:persona-prefix` 与 `context:file-reference`，重复挂载触发 `agent-preset/invalid`。
- DEV 根因：前一版 `configurePluginDependency()` 曾执行 `bundles.filter(name => name !== packageName)`，把 `@local/ai-deploy-workbench` 从 profile bundles 剔除，导致工作台未加载、页面退回原生 AI Shell 欢迎页，与第一项叠加形成本次返工现象。
- DEV 修改文件：`dsh-plugin/start-web.js`（撤销 bundle 过滤，恢复“仅去重、缺失时补一次”的语义并始终保留 workbench；新增 `buildPreviewPresetOverrides()`，`--preview-draft-id` 时把 `standard→[]`、`ptc→[tool-executor-ptc]`、`cordis→[tool-cordis]` 写入 `workbench.patch.yml`）；新增 `dsh-plugin/test/start-web.test.mjs`。
- DEV 测试：`node --check start-web.js` 通过；`node --test test/start-web.test.mjs` 4/4；`npm run build` 通过；`npm test` 158/158；`git diff --check` 通过。最终配置 dump 证据 `sac-dump-patched.txt` 显示 `preset-standard.plugins=[]`、`preset-ptc` 仅 `tool-executor-ptc`、`preset-cordis` 仅 `tool-cordis`，`persona` 仅存在于不可选择的 `preset-minimal`。
- DEV Git：未提交（遵守 DEV 边界，不 commit/push）。
- 待产品验收：用全新临时目录重启预览 Host，真实点击“新建会话”，确认无重复 prompt section，standard/ptc/cordis 可选且 workbench skills 已注册。

## PM-2026-12-03-003 · 客户草稿预览与测试记录

- 复现：运营后台 `http://127.0.0.1:8587/` → 方案资产 → Hermes 1.0.4 revision 4 → “草稿预览”。
- 实际：只返回 revision、checksum，并提示“此结果不是客户组件预览，也不能生成测试通过记录”；发布管理提示隔离客户预览测试执行器未接入。
- 预期：管理员进入绑定 id、revision、checksum 的隔离客户页面，按客户真实路径预览并形成同一快照的真实测试证据；旧 revision 的记录不可复用。无真实执行器时保持发布阻断。
- DEV 根因：运营后台“草稿预览”按钮只回显草稿 revision/checksum；`/api/record-test` 在 `admin.html` 中固定返回 501，隔离客户预览测试执行器尚未接入。本轮把回显文案从“此结果不是客户组件预览，也不能生成测试通过记录”改为诚实说明，未实现客户组件预览或真实测试记录。
- DEV 改动：`dsh-plugin/admin.html` 预览回显文案改为“隔离预览未接入，以下仅为草稿元数据：revision=...、checksum=...。发布门禁保持阻断。”，明确本结果不是客户组件预览，也不能生成测试通过记录。
- DEV 测试：`node --check admin.js` 通过；`npm run build` 通过；`npm test` 全量通过（本单未新增等价功能用例，仍属能力缺口）。
- DEV Git：未提交（遵守 DEV 边界，不 commit/push）。本单仅修改 `dsh-plugin/admin.html`（与 PM-002/004 同文件增量）。
- 返工中/能力缺口：未实现客户组件预览与真实测试记录，`/api/record-test` 仍固定 501，隔离测试执行器未接入；不得因文案诚实视为闭环，发布门禁保持阻断。
- 产品验收证据：2026-12-03 真实浏览器复验。进入方案资产并选中 Hermes Agent 草稿后点击“查看草稿元数据”，页面仅显示“仅草稿元数据：revision=0，checksum=44291c...。此结果不是客户组件预览，也不能生成测试通过记录。”，没有客户预览页面或测试通过记录闭环。

## PM-2026-12-03-002 · 资产列表空结果

- 复现一：资产列表存在 Hermes 草稿，搜索“不存在方案”。
- 复现二：状态筛选改为“已发布”；当前只有 Hermes 草稿。
- 实际：均显示“暂无匹配方案。点击「注册新方案」开始接入。”，下方仍保留编辑区，标题仍为“注册 / 复制草稿”。清空筛选恢复列表。
- 预期：区分资产库为空和筛选无匹配；提供清除筛选入口或说明，明确当前编辑对象与筛选结果的关系。
- DEV 根因：`renderAssetTable()` 对所有 `!matched.length` 统一渲染“暂无匹配方案。点击「注册新方案」开始接入。”，把“目录本来为空”和“有数据但搜索/筛选后无匹配”混为同一分支。
- DEV 改动：`dsh-plugin/admin.html` 将空目录 (`state.rows.length === 0`) 与筛选后无匹配 (`matched.length === 0`) 分为两支：真正空目录保留“注册新方案”引导，筛选后无匹配显示“无匹配项，请调整搜索/筛选。”；搜索/筛选变化后自动重绘，不再误导注册。
- DEV 测试：`node --check admin.js` 通过；`npm run build` 通过；`npm test` 全量通过（本单为 UI 呈现调整，真实浏览器验收为准）。
- DEV Git：未提交（遵守 DEV 边界，不 commit/push）。仅修改 `dsh-plugin/admin.html`。
- 待产品验收：搜索“不存在方案”或状态筛选“已发布”等无匹配场景，必须显示“无匹配项，请调整搜索/筛选。”而非“暂无匹配方案/点击注册新方案”；真正空目录才显示注册引导。
- 产品验收证据：2026-12-03 真实浏览器复验两类路径均复现。搜索无匹配时资产表文案误导为“注册新方案”，编辑区继续显示；状态改“已发布”时同样复现。
- 证据定位：`dsh-plugin/admin.html:253`；`renderAssetTable()` 对 `state.rows.filter` 后的空数组统一渲染“暂无匹配方案。点击「注册新方案」开始接入。”，未区分 `state.rows.length === 0` 与“有数据但筛选无匹配”。

## PM-2026-12-03-004 · 注册与编辑模式切换

- 复现：运营后台 →“注册新方案”→ 空表单点击“保存草稿”出现合法 ID/版本错误 → 点击列表中已有 Hermes 行。
- 实际：字段切回 `hermes-agent`，但标题仍为“注册 / 复制草稿”，顶部残留空表单错误。
- 根因线索：`admin.html` 列表行点击只设置 `state.activeId`，未重置 `state.editingNew`；标题由 `editingNew` 决定。
- 预期：显示“编辑 hermes-agent”，清除旧错误，既有草稿内容不丢失；复制草稿切回已有方案同样正确。
- DEV 根因：`admin.html` 列表行点击只设置 `state.activeId` 后重绘，未调用 `startEditor(id, false)`，导致 `state.editingNew` 保持 true、旧 `tell()` 错误未清。
- DEV 改动：`dsh-plugin/admin.html` 行点击改为 `guardLeaving(() => startEditor(tr.dataset.id, false))`；`startEditor()` 开头先 `tell('')` 清空状态，从而标题回“编辑 hermes-agent”、旧表单错误被清除，既有草稿内容不丢失。
- DEV 测试：`node --check admin.js` 通过；`npm run build` 通过；`npm test` 全量通过（本单为 UI 状态重置，真实浏览器验收为准）。
- DEV Git：未提交（遵守 DEV 边界，不 commit/push）。仅修改 `dsh-plugin/admin.html`。
- 待产品验收：先“注册新方案”并空表单保存产生错误，再点击既有 Hermes 行，标题应为“编辑 hermes-agent”，且 `#status` 旧错误已清除；从“复制为新草稿”切回已有方案同样正确。
- 产品验收证据：2026-12-03 真实浏览器复验。先点“注册新方案”并空表单保存，出现“请填写合法的 Solution ID 和版本”；随后点击“Hermes Agent 单机部署”行，Solution ID 回填为 `hermes-agent`，但标题仍为“注册 / 复制草稿”，`#status` 仍显示同一条空表单错误。
- 证据定位：`dsh-plugin/admin.html:272` 行点击仅 `state.activeId = tr.dataset.id` 后重绘；`dsh-plugin/admin.html:319` `startEditor(id, false)` 才设置 `editingNew=false`。`dsh-plugin/admin.html:355` 标题由 `state.editingNew` 决定。`state.status` 错误提示未在列表行点击时清除。
## PM-2026-12-03-005 · Hermes SSH 密码化

- 决策：DEC-2026-12-03-001，允许 DEV 修改本地源码、本地方案 Skill/测试/候选资产；禁止修改已发布 Hermes Catalog/Terraform，禁止发布、apply/destroy、覆盖远端历史。
- 复现：用户此前明确要求 SSH 密钥改为密码；Hermes 方案 Skill、发布计划模型、资源选购字段仍把 `keypair_name` 作为必填 SSH 密钥对项。
- 本地源码证据（仅说明 DEV 已改磁盘，不代表页面通过）：`rg` 在 `dsh-plugin/client-entry.js`、`client.js`、`published-plan-model.js` 及 Hermes 本地 `SKILL.md`/`solution.json` 中已查不到 `keypair_name`，可查到 `admin_password`/实例登录密码。
- 预期：Hermes 发布会话、资源选购、Terraform 参数、预检、交付说明统一使用 `admin_password` / 实例登录密码；不再把 `keypair_name` 作为 Hermes 必填项；不存在两套登录语义并存。
- 禁止：把“keypair_name 必填但未接入”保留为隐藏潜在配置；测试与文档只改不删，不能通过移除断言掩盖问题。
- DEV 根因：后台 `GET /api/catalog` 走 `catalog.read()`，直接读取持久化文件 `~/.aishell/solution-catalog/catalog.json` 中的 Hermes 草稿；此前本地源码与本地方案资产已切到 `admin_password`，但该持久化旧草稿仍保存 `keypair_name`/“登录方式（密钥对）”，页面真实展示的是旧草稿内容，未从仓库资产刷新。与已发布 Catalog/Terraform 无关。
- DEV 改动：`dsh-plugin/catalog.js` 新增 `migrateHermesDraft(row)`，仅在 `read()` 返回前对 `hermes-agent` 草稿做内存迁移：将 `parameterOptions` 中的 `keypair_name`/`key_pair`/`keypair` 替换为 `admin_password`（`secret`、required、8-26），并重写 `### 登录方式` 段落、清除旧“SSH 密钥/密钥对”标记行；clean draft 保持不变，不重写磁盘原文件。
- DEV 测试：`dsh-plugin/test/catalog.test.mjs` 新增“后台 catalog 读取迁移旧 Hermes keypair 草稿为 admin_password，且 clean draft 保持不变”。验证：`node --check catalog.js` 通过；`npm run build` 通过；`npm test` 159/159 通过。
- DEV Git：未提交（遵守 DEV 边界，不 commit/push）。修改文件为 `dsh-plugin/catalog.js`、`dsh-plugin/test/catalog.test.mjs`。
- 待产品验收：登录 admin（`http://127.0.0.1:8587/`）→ 进入 `hermes-agent` → “资源配置”与“AI 与 Skills”只显示 `admin_password`/实例登录密码；不再出现 `keypair_name`、`key_pair`、`SSH 密钥`、`密钥对`、`keypair`；占位密码不回显、不进日志/Prompt/测试报告快照。若页面仍显示旧语义，需重启后台服务并确认 `SA_CATALOG_DIR` 指向本次代码目录，再复验。
- 产品验收证据：2026-12-03 真实浏览器通过。使用浏览器 `3` 打开 `http://127.0.0.1:8587/`，标题为“解决方案实践 · 运营后台”，状态显示“管理员已登录 · 单一管理密码 / 登录成功”。当前编辑对象为“Hermes Agent 单机部署 / hermes-agent / 1.0.3”；“AI 与 Skills”和“资源配置”两条编辑路径只出现 `admin_password`、`admin_pass`、`实例密码`，并保留“敏感参数”“Terraform 仅以 admin_pass 注入实例”“部署前必填，长度 8-26 位且不得含控制字符”“工作台仅以密码输入框接收，不回显、不写入对话、日志、输出或 user_data”等新语义。页面未出现 `keypair_name`、`key_pair`、`keypair`、`SSH 密钥`、`密钥对`、`key_name`。


## PM-2026-12-03-006 · 管理员密码回滚为 1234

- 决策：用户 2026-12-03 明确表示产品尚未完成，不应被“奇奇怪怪的安全”阻塞，要求立即把运营后台管理员密码改回 `1234`。
- 复现/根因：此前 PM-2026-12-02-001 把 `admin.js` 改为 `SAC_ADMIN_PASSWORD` 必填且至少 16 字符、未配置拒绝启动；该安全默认值干扰本地产品验收。
- 目标行为：当前开发验收期无 `SAC_ADMIN_PASSWORD` 时使用默认密码 `1234`；显式配置仍可覆盖；不影响 Hermes `admin_password` 实例登录密码需求，不恢复多角色/按人权限。
- 改动：`dsh-plugin/admin.js` 恢复默认密码；`dsh-plugin/test/admin.test.mjs` 改为覆盖默认启动和显式 `1234`；`README.md`、验收证据、相关文档同步说明本次用户裁决。
- 验证：`node --check admin.js`、`npm test`、`npm run build`、`git diff --check` 均通过。
- 禁止：修改已发布 Catalog/Terraform、发布、apply/destroy、真实云资源操作、覆盖远端历史。
