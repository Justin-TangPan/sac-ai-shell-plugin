# sac-ai-shell Agent Instructions

本文件适用于整个 `sac-ai-shell` 仓库。开始修改前先阅读本文件；涉及产品规则时继续阅读
`docs/product/产品设计与需求规格说明书_V3.1.md`，涉及当前缺陷状态时阅读
`docs/bugs/BUG总台账.md`。

## 项目事实

- 项目根目录：`C:\Users\Administrator\Desktop\Project\sac-ai-shell`。
- `dsh-plugin/` 是用户端、运营端、业务引擎、方案目录、RFS 适配和实例管理的唯一源码来源。
- 历史目录 `C:\Users\Administrator\Documents\aishell\default-workspace\ai-deploy-workbench\dsh-plugin`
  不是开发目标；不要修改该目录，也不要用它判断当前实现。
- 产品形态是 AI Shell 宿主上的 Web 自助交付工作台，不是独立重写的云管平台。
- 用户旅程固定为：方案规划 → 资源选购 → 部署交付 → 应用使用 → 运维管理。
- 固定 Terraform 模板决定资源拓扑、变量、默认值、约束和 Outputs；AI 只能解释并调用受控能力，
  不得自行生成或改变可部署资源。
- 用户实例登录参数统一使用 `ecs_password`。原生 Terraform 的
  `sensitive = true`、无默认值或 `default = null` / 空字符串，应自动推导为必填密码字段。
- 配额检查和真实报价应通过可追溯 API 执行，并与 ECS 登录密码是否存在解耦。
- 运营端是单一管理员密码入口，默认开发密码为 `1234`；生产环境必须由环境变量覆盖。
- 运营端产品结构已收敛为单一“方案管理”：基本信息、区域 Terraform 模板、用户预置提示词。
- 用户新会话保留 AI Shell 原生输入框，并在其下方展示已发布推荐方案卡片；不要再增加第二套
  “描述需求”输入框或“发送并开启会话”对话框。点击卡片应直接进入原生会话并发送方案预置提示词。
- 用户模式必须锁定 `solutions` 工作区、部署预设和完全权限，隐藏新增工作区、预设、权限、模型、
  Read-only/写权限切换、插件、自动化任务和 More；保留通用设置与 Agent 预设入口。
- 开发模式只能由运营后台管理员认证后生成短时令牌进入。开发模式开放工作区、Agent 预设、权限、
  模型、插件、自动化、More 和高级设置；不得提供用户侧常驻模式切换或可伪造 URL 开关。
- 当前正式方案固定为 `NewAPI LLM 网关部署`、`DeepSeek Harness 部署`、`Hermes Agent 部署`，
  三项均使用华北-北京四公开 OBS Terraform 地址；不要恢复开发预览、旅程验收或 `catalog://`。
- 方案发布目录、草稿、不可变版本、审核兼容数据和客户实例是不同概念，不能互相覆盖。
- 当前插件版本基线为 `0.9.4`；插件版本与 Solution 资产版本相互独立。

## 目录

- `dsh-plugin/index.js`：AI Shell 工具、Host 接口和业务入口。
- `dsh-plugin/client-entry.js`：用户端 UI 源码；修改后必须运行 `npm run build` 更新 `client.js`。
- `dsh-plugin/admin.js` / `admin.html`：运营后台服务与单页界面。
- `dsh-plugin/engine.js`：会话、任务、报价、实例和状态机。
- `dsh-plugin/catalog.js`：Terraform 解析、资产校验、草稿和不可变发布版本。
- `dsh-plugin/managed-assets.js`：摘要寻址的受管模板资产。
- `dsh-plugin/cloudapi.js`：华为云只读 API 适配和预检。
- `dsh-plugin/rfs-*.js`：RFS 请求、执行、诊断、恢复和清理。
- `dsh-plugin/instance-diagnostics.js`：实例、指标和应用入口诊断。
- `dsh-plugin/start-web.js`：用户端和运营端持久启动器。
- `dsh-plugin/test/`：Node 单元与集成测试。
- `dsh-plugin/e2e/`：本地 Playwright 浏览器测试。
- `candidates/`：部署模板候选资产；只有明确需要的模板进入 Git。
- `.sac-web/`：运行时目录，包括 catalog、profiles、sessions、deployments 和状态文件。
- `docs/product/`：V3.1 产品事实。
- `docs/bugs/BUG总台账.md`：统一缺陷台账，记录用户反馈、状态、根因和证据。
- `docs/agent/项目提示词.md`：面向其他 Agent 的详细项目上下文。

## 修改原则

1. 先检查 `git status`，保留用户已有的未提交修改，不要用宽泛 reset/checkout 覆盖。
2. 优先最小改动，复用现有解析、发布目录、RFS 和实例管理能力。
3. 不修改官方 AI Shell 安装文件、profile 或安全策略，除非任务明确要求宿主适配。
4. 不擅自修改 Terraform 资源拓扑、`user_data`、默认值、计费模式或安全组规则。
5. 不把 Mock、静态检查或单测描述为真实云部署成功。
6. UI 缺陷必须用本地 Playwright 验证；不得把临时 AI/CUA 浏览器会话作为唯一证据。
7. 浏览器验收必须保存截图、Trace、录像、Console 日志和结构化结果。
8. RFS 查询失败、404、403 或超时不得被解释为资源创建成功、健康或卸载完成。
9. 应用资源创建成功不等于应用健康；没有真实 Outputs 和 HTTP/HTTPS 证据时保持“待核验”。
10. 安全门禁、用户确认、RFS 执行边界和敏感参数隔离不得为了测试通过而绕过。

## 开发与测试

在 `dsh-plugin` 中执行：

```powershell
npm run build
npm test
npx playwright test
```

修改 `client-entry.js` 后必须构建 `client.js`。修改 `admin.html` 后必须验证 CSP 脚本哈希、
错误密码拒绝、正确密码登录和公告区域布局。

普通 UI 测试优先按功能拆分，支持单用例重跑。真实资源创建/销毁测试不得自动重试，必须先满足现有
审批、预检、报价和确认门禁。

## 本地运行

- Windows 启动入口：`start-sac-web.bat`。
- Linux 启动入口：`start-sac-web.sh`。
- 当前持久实例脚本：`.sac-web/start-current-main.bat`。
- 用户工作台：`http://127.0.0.1:5000/`。
- 运营后台：`http://127.0.0.1:6001/`。

启动或重启前先识别现有 launcher、用户 Host 和 admin 子进程，避免重复监听同一端口。重启后必须检查
5000 和 6001 均返回 HTTP 200。

## 版本与 Git

- 使用语义化版本 `MAJOR.MINOR.PATCH`。
- 插件版本变更时同步更新：
  - `dsh-plugin/package.json`
  - `dsh-plugin/package-lock.json`
  - `README.md`
  - 对应 `docs/versions/` 记录或变更说明
- Git 发布标签使用 `vX.Y.Z`，标签必须指向已合入 `main` 的发布提交。
- 不 force push `main`，不重写受保护主分支历史。
- 开发分支默认使用 `codex/<topic>`；提交前检查 diff 范围，不提交 `.sac-web/`、凭据、截图、
  Playwright 产物或无关本机状态。
- Solution 发布版本不可覆盖；新变更必须新增版本，回退只切换 active version 指针。
- 修改版本、创建 Release、推送远端或合并主分支需要用户明确授权。

## 完成标准

修复完成至少满足：

1. 复现路径或用户问题已明确。
2. 根因与修改范围可解释。
3. 相关单测、构建和 UI 回归通过。
4. 真实云操作与本地/Mock 证据明确区分。
5. 在 `docs/bugs/BUG总台账.md` 更新状态、证据和剩余风险。
6. 不将未执行的真实云验收标记为 PASS。
