# 解决方案实践工作台

基于 AI Shell 的 Web 自助交付工作台。运营人员注册并发布固定 Terraform 方案；用户在浏览器中查看方案、配置参数、查询配额与报价，经确认后由 AI Shell 受控执行 RFS 部署，再查看应用与管理实例。

当前插件包为 `@local/ai-deploy-workbench` **0.9.2**。仓库保留插件源码、自动化测试和 DeepSeek Harness 北京四模板。产品设计、原型、运行状态、凭据与测试报告只保存在本地工作目录，不随仓库发布。

## 当前能力

- **用户端**：原生新会话直接展示已发布方案；工作台提供方案规划、资源选购、部署交付、应用使用、运维管理五个阶段。
- **运营端**：单一管理员密码；录入方案名称、预置提示词和模板信息，完成资产校验后发布，支持下线与版本回退。当前页面接收模板地址及 SHA-256 摘要，尚未实现直接上传本地 `.tf` 文件。
- **参数与询价**：从 Terraform `variable`、默认值和校验规则生成表单；配额和报价走只读云 API，彼此独立，也不要求先填写 ECS 登录密码。
- **部署与清理**：经用户确认后通过 AI Shell 的权限与审批链执行 RFS；第三步展示真实任务进度、失败资源和 RFS 原因。实例状态需要以云端查询核验，查询失败不能当作卸载成功。
- **实例密码**：使用模板变量 `ecs_password`。输入页可主动显示或隐藏；整页刷新后只显示已配置掩码，普通查询接口不返回明文。

当前发布与测试重点是 **DeepSeek Harness / `cn-north-4`**。仓库中的 Terraform 仅作为固定部署资产；模板和 `user_data` 不因 UI 验收而改写。完整云验收须分别记录报价、部署、应用健康、资源对账与卸载结果，不能用浏览器测试或 RFS 提交成功代替应用可用。

## 仓库结构

```text
sac-ai-shell/
├─ dsh-plugin/
│  ├─ index.js                 # AI Shell 工具与 Web API
│  ├─ client-entry.js          # 用户端界面源码
│  ├─ client.js                # 构建后的客户端资源
│  ├─ admin.js / admin.html    # 运营后台
│  ├─ engine.js                # 会话、任务与实例状态
│  ├─ rfs-*.js                 # RFS 请求、执行与诊断
│  ├─ start-web.js             # 用户端与运营端启动器
│  ├─ test/                   # Node 测试
│  └─ e2e/                    # Playwright 浏览器测试
├─ candidates/deepseek-harness-cn-north4/
│  └─ deploying-deepseek-harness_v1.tf
├─ start-sac-web.bat          # Windows 持续运行入口
└─ README.md
```

本地运行时的 `.sac-web/`、`docs/`、产品原型及 `dsh-plugin/test-results/` 均被忽略。`dsh-plugin/` 是源码来源；启动器会让 Web 配置中的插件加载目录指向它。不要在另一份运行时插件副本中单独开发。

## 本地启动

需要 Windows 上已安装的 AI Shell、Node.js 和可用的 npm。进入仓库根目录后执行：

```powershell
Set-Location .\dsh-plugin
npm ci
npm run build
npm test
npm run web
```

`npm run web` 同时启动用户端 `http://127.0.0.1:5000/` 和运营端 `http://127.0.0.1:6001/`；默认启用云能力，真实只读查询需要已在 AI Shell 中登录并具备相应华为云凭据。云写操作仍受宿主权限和确认门禁约束。运行状态和会话保存在仓库根目录的 `.sac-web/`。

Windows 上需在进程退出后自动拉起两个服务时，从仓库根目录运行：

```powershell
.\start-sac-web.bat
```

### Linux 启动

在 Linux 安装官方 AI Shell 后，可从仓库根目录启动工作台与运营端：

```bash
./start-sac-web.sh --port 5000
```

默认从 `~/.aishell-app/linux-unpacked` 查找运行时；安装位置不同可设置 `SAC_AI_SHELL_INSTALL`。无桌面服务器需安装 AI Shell 依赖的 GTK/NSS 运行库，通过 SSH 转发 `5000`、`6001` 端口后在本地浏览器访问启动日志中的带 Token 地址。`Ctrl+C`、`SIGTERM` 或 `SIGHUP` 会停止宿主及运营端子进程。

运营端开发环境默认管理员密码为 `1234`；可用 `SAC_ADMIN_PASSWORD` 环境变量覆盖。该口令只适用于当前本地单管理员模式。

## 测试

```powershell
Set-Location .\dsh-plugin
npm test
npm run build
npm run test:ui
```

`npm test` 运行引擎、目录、RFS、运营端等单元及集成测试。`npm run test:ui` 通过本地 Playwright CLI 操作实际 Web；运行前需启动服务，并按所选用例准备登录态、已发布方案及必要历史会话。涉及真实资源创建或销毁的操作不得因测试失败盲目重试。Playwright 的截图、Trace、录像、JSON 和 HTML 报告写入本地忽略目录。

## 方案注册与交付边界

运营端保存方案草稿、模板来源与摘要，校验 Terraform 资产及变量后发布不可变版本。发布版本决定可部署资源和可调参数；变更需发布新版本。用户端优先使用云 API 读取配额、报价和资源状态，AI 负责解释与受控工具调用。

RFS 栈不存在时，系统应继续核对关联资源；只删除本地会话不会释放云资源。运行中的实例、失败部署和可能残留资源需要保留可追溯记录，直到云端核验完成。
