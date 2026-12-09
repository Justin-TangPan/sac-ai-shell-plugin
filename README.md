# sac-ai-shell-plugin

<!-- BEGIN PRODUCT BASELINE V3.1 -->
## 当前产品定义 V3.1

当前唯一口径见 [产品设计与需求规格说明书 V3.1](docs/product/产品设计与需求规格说明书_V3.1.md)，阅读版见 [Word 文档](docs/product/产品设计与需求规格说明书_V3.1.docx)。配套原型为 [用户端](Solution_Practice_User.html) 和 [运营端](Solution_Practice_Admin.html)。

Web 为最终交付形态，AI Shell 提供宿主和执行能力；桌面项目 dsh-plugin 为唯一源码来源，实际加载目录须与其对齐。后台为单一管理员密码，资产校验后直接发布并保留回退。表单来自 Terraform 原生变量，实例密码统一 ecs_password。本期先验收 n8n 北京四，多区域、扩容和经营分析后续推进。

这是目标产品定义，不代表现有实现或云验收已完成。下文既有 Hermes、运行时与接口说明保留为工程现状参考；与当前产品定义冲突时以 V3.1 为准。历史需求与验收记录不作为本期 n8n 已通过的证据。
<!-- END PRODUCT BASELINE V3.1 -->


**解决方案实践工作台（Solution Practice Workbench）** —— 面向华为云「解决方案实践」的固定方案交付插件。它运行于 AI Shell 对话中，将「注册方案 → 规划 → 询价 → 部署 → 运维 → 卸载」串成一个受限、可审计的固定交付流程，并配套本地运营后台完成方案发布。

## 简介

本仓库为固定方案工作台插件，包名 `@local/ai-deploy-workbench`（当前开发版本 v0.9.1，未发布、未验收），在原 AI Shell「解决方案实践插件开发」挂载代码基础上继续开发。V1.1 为既有 0.7.0 验收基线；V3.0 文档为评审稿，确认的 C-04 会话删除保护已纳入开发版。v0.9.0 增加对话输入框上方的方案快捷问题和正式发布模板驱动的可读规划页；v0.9.1 记录模板/发布资产契约、EPS 域级鉴权与规格可售性事实核对（BUG-V0.9-05～09）。详情见 `docs/0.9.0开发变更记录.md` 与 `docs/0.9.1开发变更记录.md`。

## 特性

- **五阶段交付面板**：与 AI Shell 原生对话融合，提供品牌控制台与方案规划、架构、版本、资源及初始化说明。
- **运营发布与版本管理**：单一管理员密码保护本地运营后台，支持草稿校验后直接发布、下线与版本回退；发布记录含操作类别、时间、版本及模板摘要。
- **Web 方案发现**：新会话展示运营端配置的推荐方案，方案库展示已发布方案；点击推荐卡片预填可编辑 Prompt，发送后创建交付会话。
- **统一实例管理**：真实 Terraform 状态确认后登记独立实例，保留部署版本、区域及非敏感配置；实例详情提供概览、关联云资源、部署记录与运维记录。
- **Terraform 资产核验**：接受 OBS HTTPS 模板（`.tf` / `.tf.json` / 根模块同目录 `.zip`）并配 SHA-256 摘要；每次解析与部署准备都重验字节，拒绝本地路径、路径逃逸与符号链接。
- **受管模板寻址**：`catalog://sha256/<摘要>/<文件名>`，按摘要定位受管模板。
- **Terraform 原生参数表单**：由模板 `variable` 的默认值、类型、`sensitive` 与 `validation` 派生资源配置表单；运营端只做解析预览，不再手工维护参数白名单。
- **凭据与权限**：华为云凭证经 AI Shell 原生凭证库读取，在宿主内完成 IAM 只读校验，不复制凭据文件。
- **会话与工作区隔离**：固定方案必须先调用原生 `create_deployment`，再由工作台 `prepare` 写入经摘要核验的 Terraform；原生 plan / pricing / apply 保留宿主权限与审批门禁。
- **读写隔离**：面板 GET 只读，写操作用同源随机令牌 + POST；预览版 Host 策略阻止 apply / destroy 与 OpenAPI 写请求。

## 技术栈

- Node.js（ESM）
- 包名 `@local/ai-deploy-workbench`，开发版本 0.9.1（正式交付未验收）
- 开发运行时：AI Shell 0.0.8 · DSH 0.2.2-rc.5
- 依赖：`adm-zip` 0.5.17、`hcl2-parser` 1.0.3

## 目录结构

```
sac-ai-shell-plugin/
├── dsh-plugin/            # 插件源码（Node ESM）
│   ├── index.js           # 入口
│   ├── admin.js           # 运营后台
│   ├── start-web.js       # 独立 Web 启动器
│   ├── register-hermes.js # 方案注册
│   ├── test/              # 自动化测试
│   └── ...
├── docs/                  # 设计、需求与测试文档
├── candidates/            # 候选方案（如 hermes-agent-formal）
├── 解决方案实践工作台_产品设计文档_v1.1.docx   # 产品设计文档
└── 解决方案实践_产品原型_v1.0.html           # 页面 / 交互原型
```

## 快速开始

### 独立 Web 开发环境

```powershell
Set-Location .\dsh-plugin
npm ci
npm run build
npm test
npm run web -- --port 5000
```

启动器使用本机已安装的 AI Shell 运行时（Windows 或 Linux），在本项目 `.sac-web` 下创建独立运行配置、方案目录、工作区与会话数据，不复用日常 AI Shell 的对话或工作区。服务监听 `127.0.0.1`。

启动器默认值（自 0.9.2 起）：

| 项 | 默认 | 说明 |
|---|---|---|
| 浏览器 | 不自动打开 | 启动日志会打印带 `token=` 的地址，在浏览器打开它完成 AI Shell 本地认证 |
| 云凭据 | 启用 | 读取 AI Shell 凭证库，执行真实询价与配额预检（插件 `mode=real`） |
| 华为云权限 | `read-write` | 宿主权限模式为 `danger-full-access`，云资源变更仍受宿主确认与审批门禁约束 |

只需要只读姿态时显式指定：

```powershell
npm run web -- --port 5000 --huaweicloud-permission read-only
```

### Linux

```bash
# 1. 用官方脚本安装 AI Shell（装到 ~/.aishell-app，无桌面服务器会自动补装 GTK/NSS 等运行库）
curl -fsSL https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg/install.sh | bash
# 2. 启动工作台与运营后台（循环重启，参数透传给 start-web.js）
./start-sac-web.sh --port 5000
```

- 安装目录不在 `~/.aishell-app/linux-unpacked` 时，用 `SAC_AI_SHELL_INSTALL` 指向 `linux-unpacked` 目录。
- 无桌面服务器需要 `libgtk-3-0` 等运行库（AI Shell 主程序即使以 Node 模式运行也会链接它们），官方安装脚本会检测并安装；手工解压时请自行 `apt-get install libgtk-3-0`。
- 远程服务器上通过 SSH 端口转发在本地浏览器完成认证：`ssh -L 5000:127.0.0.1:5000 -L 6001:127.0.0.1:6001 <服务器>`，再打开启动日志里带 `token=` 的地址。
- 停止：`Ctrl+C` 或向启动器发送 `SIGTERM`/`SIGHUP`，会一并停止 AI Shell 宿主与运营后台进程。

### 运营后台

```powershell
Set-Location .\dsh-plugin
$env:SAC_CATALOG_DIR = '<方案目录>'
$env:SAC_WORKBENCH_WEB_URL = 'http://127.0.0.1:5000'
npm run admin
```

浏览器进入 <http://127.0.0.1:6001/>。运营后台仅使用一个管理员密码。当前开发验收期默认密码为 `1234`，也可通过环境变量 `SAC_ADMIN_PASSWORD` 覆盖；未显式配置时直接使用默认密码启动。该密码授权所有运营后台功能，操作审计操作者记为 `admin`；本版本不提供人员身份映射或方案级权限。运营人员完成资产校验后可直接发布；云资源变更仍受 AI Shell 宿主确认与安全门禁约束。

## 方案注册

1. 填写 Solution ID、版本、应用名、简介、预置 Prompt、企业项目参数与 Outputs；专属 Skill 按方案选填。
2. 提供可读取的华为云 OBS HTTPS 模板及其 SHA-256 摘要。
3. 不再手工录入参数白名单。保存模板地址与摘要后执行资产校验，系统解析原生 `variable`、默认值、类型、敏感性与 `validation`，并在「资源配置」页签展示客户端将生成的表单字段。
4. 保存草稿并执行资产校验（源地址、摘要、Terraform 语法、资源、参数、企业项目变量、Outputs）。
5. 校验通过后直接发布；更新资产时保存并发布新版本，下线后入口停止接受新部署，存量实例仍可管理。

## Hermes 示例

`solution_id=hermes-agent` 为独立发布的固定交付方案，入口为 `/deploy?solution_id=hermes-agent`。用户在资源选购页可改配规格、磁盘、带宽与计费选项，并填写 ECS 登录密码（敏感值，不回显、不进入对话、日志或输出）。部署前检查仅保留「资源配额」和「获取真实报价」两个只读操作。Hermes Terraform 声明了 `enterprise_project_id`（默认 `null`），当前工作台不开放 EPS 选择/注入；EPS 默认声明不代表实际项目 ID 或权限已核验。该项按 P0 缺口跟踪，不能通过自由文本或手工 tfvars 绕过发布契约。

## 说明

- 当前为本地单一管理员密码与本地指纹版本，不等同于正式单点认证与按人审计。
- 华为云**真实云部署、完整计价与应用健康仍需实际账号验收**；缺少前置结果时阻断部署。
- 单机方案不承诺高可用或免维护。
