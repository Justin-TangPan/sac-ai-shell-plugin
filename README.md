# SAC AI Shell Solution Practice

**基于 AI Shell 的华为云解决方案自助交付工作台**

[![Version](https://img.shields.io/badge/version-0.9.4-c7000b)](./dsh-plugin/package.json)
[![Node](https://img.shields.io/badge/node-%3E%3D20-339933)](https://nodejs.org/)
[![AI Shell](https://img.shields.io/badge/runtime-AI%20Shell-255c99)](https://github.com/deepseek-ai)
[![Terraform](https://img.shields.io/badge/deploy-RFS%20%2B%20Terraform-844fba)](https://www.terraform.io/)

SAC AI Shell Solution Practice 将固定 Terraform 方案封装为可注册、可配置、可询价、可部署和可运维的 Web 产品。用户通过浏览器完成从方案规划到资源卸载的完整旅程，AI Shell 负责会话、凭据、权限、工具调用和受控执行，华为云 RFS 负责真实资源交付。

当前版本：`0.9.4`。该版本聚焦运营极简化、用户端体验、RFS 任务可靠性和本地运维稳定性，仍处于生产化验收阶段。

## 核心旅程

```text
选择方案 → 方案规划 → 资源选购 → 部署交付 → 应用使用 → 运维管理
```

系统以运营端发布的不可变方案版本为事实源：

- Terraform `variable` 决定用户可配置参数。
- Terraform `resource` 决定资源架构和交付节点。
- Terraform `outputs` 决定访问入口和应用交付结果。
- 配额、价格、资源状态、RFS 事件和健康检查必须来自真实宿主或云端结果。
- 部署、变更、扩容和卸载必须经过明确确认和安全门禁。

## 0.9.4 发布重点

- 运营端收敛为单一“方案管理”入口，支持注册、模板解析、直接发布、下架和回退。
- 用户端固定使用 `solutions` 工作区、部署预设和完全权限，并通过运营后台签发短时开发模式令牌。
- 首页直接展示已发布方案和方案推荐提示词，不复制原生对话输入能力。
- 预置工具约束移入后台通用提示词，用户侧仅显示简短自然语言提示。
- 用户模式隐藏模型思考区域，开发模式保留完整轨迹用于调试；模型继续使用最低推理档 `low`。
- 新增空白原生会话自动清理，避免页面刷新或测试运行反复堆积未命名会话。
- 计费表单明确区分按需与包年包月；按需模式下订购周期类型不可编辑并标注“不生效”。
- RFS 部署恢复、失败诊断、资源对账、Outputs、访问地址和卸载状态保持持久化。
- Windows 启动器支持开机/登录双触发计划任务、异常重启和防重复启动。

## 产品组成

| 模块 | 主要职责 |
| --- | --- |
| 用户工作台 | 方案发现、配置规划、配额预检、真实报价、部署确认、应用访问、实例运维 |
| 运营后台 | 方案注册、区域模板接入、解析预览、资产校验、发布、下架和回退 |
| AI Shell 执行层 | 会话、凭据、权限、Agent 预设、工具调用、审批和 RFS 执行 |
| 华为云 RFS | Terraform 资源栈、执行计划、部署状态、事件、Outputs 和卸载 |

## 系统架构

```mermaid
flowchart LR
    User[用户浏览器] --> Web[用户工作台]
    Admin[运营后台] --> Catalog[不可变方案目录]
    Catalog --> Host[AI Shell Host]
    Web --> Host

    Host --> Session[原生会话与 Agent]
    Host --> Credentials[凭据与权限服务]
    Host --> CloudAPI[ECS / VPC / CES / IMS / EIP]
    Host --> Pricing[公开价格查询]
    Host --> RFS[华为云 RFS]
    Host --> Probe[应用访问与健康探测]

    RFS --> Resources[VPC / 子网 / 安全组 / EIP / ECS / 其他模板资源]
    CloudAPI --> Evidence[配额与资源证据]
    Pricing --> Evidence
    Evidence --> Web
    Resources --> Evidence
```

## 主要能力

### 用户工作台

- 原生会话输入与运营端发布的方案卡片。
- Terraform 原生变量生成配置表单，支持 HCL 与 Terraform JSON。
- 敏感参数使用 `sensitive = true` 和空默认值自动识别为必填密码。
- ECS 规格使用可售规格下拉，避免用户手工输入非标准规格 ID。
- 配额检查、部署清单、真实报价和密码填写解耦。
- 按需计费显示小时价与流量价，包年包月显示月度价与独立流量费用。
- 部署失败展示 RFS 事件、失败资源、错误码、请求 ID 和处理建议。
- 访问地址来自真实 Outputs；资源创建成功不会自动等同于应用健康。
- 实例管理与卸载使用独立业务记录，不依赖聊天会话是否保留。

### 运营后台

- 单一管理员密码登录，无多角色审批流程。
- 单页完成方案名称、简介、分类、区域模板和用户提示词配置。
- 自动解析 provider 区域、变量、资源、Outputs、约束和模板摘要。
- 发布版本不可修改；更新方案必须生成新版本。
- 支持首页推荐顺序、发布、下架、版本切换和审计记录。
- 运行期重新校验模板摘要，防止已发布资产被静默替换。
- 后台不暴露 SHA-256、JSON 映射等非必要技术字段。

### 执行与可靠性

- 基于 RFS 执行 Terraform，不使用 Terraform CLI 绕过交付流程。
- 保存 Stack ID、Deployment ID、资源、Outputs、执行事件和失败诊断。
- 页面刷新或服务重启后按资源栈状态恢复，不伪造成功或失败。
- 查询未知、超时、403 和部分结果均保持待核验状态。
- 卸载只有在云端明确确认删除完成后才标记为已卸载。
- 原生空会话在服务启动时自动清理，有真实内容的会话默认保留。

### 安全边界

- 浏览器不持有长期华为云 AK/SK。
- 凭据只在 AI Shell Host 进程内使用。
- 密码不进入模型提示词、业务快照、工具轨迹或普通日志。
- 通用 OpenAPI 写请求不能绕过 RFS 和宿主审批。
- 健康探测阻止访问回环、内网和云元数据地址。
- 开发模式令牌只保存哈希，有效期 8 小时，支持主动退出。
- 运营资产、运行状态、测试证据和本地凭据不进入 Git。

## 快速开始

### 环境要求

- Node.js 20 或更高版本
- 官方 AI Shell 桌面运行时
- 华为云账号与目标区域权限
- 可访问 RFS、ECS、VPC、CES、IMS、EIP 和公开价格接口
- Windows 10/11 或受支持的 Linux 环境

### 安装依赖

```powershell
cd dsh-plugin
npm ci
npm run build
```

### 启动

Windows：

```powershell
cd ..
.\start-sac-web.bat
```

Linux：

```bash
cd ..
chmod +x start-sac-web.sh
./start-sac-web.sh
```

默认访问地址：

| 服务 | 地址 |
| --- | --- |
| 用户工作台 | `http://127.0.0.1:5000/` |
| 运营后台 | `http://127.0.0.1:6001/` |

运营后台默认开发密码为 `1234`。共享环境必须通过 `SAC_ADMIN_PASSWORD` 覆盖。

### AI Shell 路径

Windows 默认查找：

```text
%LOCALAPPDATA%\Programs\AI Shell
```

Linux 默认查找：

```text
~/.aishell-app/linux-unpacked
```

自定义安装位置：

```powershell
$env:SAC_AI_SHELL_INSTALL = "D:\AI Shell"
```

```bash
export SAC_AI_SHELL_INSTALL=/opt/aishell/linux-unpacked
```

## 运行配置

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `SAC_ADMIN_PASSWORD` | `1234` | 运营后台管理员密码 |
| `SAC_ADMIN_PORT` | `6001` | 运营后台端口 |
| `SAC_CATALOG_DIR` | `.sac-web/catalog` | 已发布方案目录 |
| `SAC_WORKBENCH_WEB_URL` | `http://127.0.0.1:5000` | 后台生成的用户端入口 |
| `SAC_AI_SHELL_INSTALL` | 平台默认路径 | AI Shell 安装目录 |
| `DSH_HOME` | `~/.aishell` | AI Shell 默认数据根目录 |

启动正式工作台时，建议显式指定状态目录和方案目录：

```powershell
node dsh-plugin/start-web.js `
  --state-dir .sac-web `
  --catalog-dir .sac-web/catalog `
  --port 5000 `
  --admin-port 6001
```

## 方案注册契约

运营端的最小输入：

1. 方案名称。
2. 方案分类、简介和官网详情页（可选）。
3. 每个区域对应的 Terraform 模板地址或 `.tf` / `.tf.json` 文件。
4. 用户预置提示词。
5. 首页推荐状态与顺序。

发布前系统自动完成：

- 下载或读取模板并计算 SHA-256。
- 解析区域、变量、默认值、约束、资源依赖和 Outputs。
- 拒绝不存在、不可下载、摘要不匹配或结构无效的模板。
- 生成用户端配置 Schema 和运营端预览。
- 校验成功后立即发布，无需额外审批角色。

## 数据与运行目录

源码位于 `dsh-plugin/`。本地运行状态位于 `.sac-web/`，该目录默认不进入 Git：

```text
.sac-web/
├─ catalog/          # 已发布方案、版本和模板资产
├─ deployments/      # 部署工作区、计划、报价和预检证据
├─ sessions/         # AI Shell 原生会话与项目缓存
├─ workspaces/       # solutions 工作区
├─ profiles/web/     # AI Shell Web profile
├─ state.json        # 会话、任务、实例与配额状态
└─ developer-mode.json
```

## 开发者与用户模式

用户模式固定：

- 工作区：`solutions`
- Agent 预设：部署模式
- 权限：完全权限
- 模型：`aishell / trial`
- 推理档：`low`
- 隐藏工作区切换、模型选择、Agent 预设、插件、自动化任务和 More

运营管理员登录后可以生成 8 小时开发模式令牌。开发模式开放完整工作区、模型、权限、插件、自动化、轨迹和高级设置。令牌过期或浏览器会话结束后自动恢复用户模式。

## 测试与验收

### Node 测试

```powershell
cd dsh-plugin
npm test
```

### Playwright 测试

服务启动后：

```powershell
cd dsh-plugin
$env:SAC_TEST_BASE_URL = "http://127.0.0.1:5000"
npm run test:ui
```

验收产物包括：

- 截图
- Playwright Trace
- 测试录像
- Console 日志
- HTML 报告
- JSON 结构化结果

真实资源创建、变更和卸载不得因测试失败自动重试，必须遵循现有确认门禁。

## 仓库结构

```text
sac-ai-shell/
├─ dsh-plugin/
│  ├─ index.js                    # AI Shell 工具、Prompt Section 与 API
│  ├─ client-entry.js             # 用户端源码
│  ├─ client.js                   # 构建后的浏览器资源
│  ├─ admin.js / admin.html       # 运营后台
│  ├─ engine.js                   # 会话、任务、实例和状态机
│  ├─ catalog.js                  # 发布、版本、回退和校验
│  ├─ published-plan-model.js     # 资源与参数展示模型
│  ├─ precheck-plan.js            # Terraform 预检解析
│  ├─ cloudapi.js                 # 华为云只读 API
│  ├─ rfs-*.js                    # RFS 执行、诊断、恢复与 HTTP 适配
│  ├─ instance-diagnostics.js     # 健康、指标和资源对账
│  ├─ prune-blank-sessions.mjs    # 原生空会话清理
│  ├─ test/                       # Node 单元与集成测试
│  └─ e2e/                        # Playwright 验收测试
├─ candidates/                    # 固定 Terraform 候选资产
├─ AGENTS.md                      # Agent 工程约束
├─ start-sac-web.bat              # Windows 启动入口
├─ start-sac-web.sh               # Linux 启动入口
└─ README.md
```

## 开发约束

- 不修改 AI Shell 官方插件和安全门禁来绕过测试。
- 不手工覆盖已经发布的不可变版本。
- 不为通过测试而伪造配额、价格、RFS 状态、Outputs 或健康结果。
- 不将客户密码、Token、AK/SK、临时状态或验收证据提交到 Git。
- 修改 `client-entry.js` 后执行 `npm run build` 更新 `client.js`。
- 修改 Terraform 参数契约时发布新方案版本。

## 当前边界

- 当前稳定验收范围以华为云北京四 `cn-north-4` 为主。
- 实例升配仍依赖 RFS 更新计划的差异与费用确认能力。
- 文件日志尚未统一接入 LTS/AOM，当前主要依赖 RFS 事件和宿主日志。
- CES 无数据时显示待确认，不推断健康或容量。
- 应用健康以资源状态和 HTTP/HTTPS 探测为主，不等同于完整业务 SLA。
- 多区域经营分析、自动扩容和完整计费治理仍在后续范围。

## 版本策略

- 插件采用语义化版本。
- 方案资产版本与插件版本相互独立。
- 已发布方案不可覆盖，更新必须创建新版本。
- 回退仅切换 Catalog active version，不修改已部署资源。
- 生产发布前必须完成构建、Node 测试、Playwright 回归和真实环境验收。

## 相关入口

- 用户端：`http://127.0.0.1:5000/`
- 运营端：`http://127.0.0.1:6001/`
- 插件包：[`dsh-plugin/package.json`](./dsh-plugin/package.json)
- Agent 工程约束：[`AGENTS.md`](./AGENTS.md)

---

**Maintainers:** Huawei Cloud Solution Practice Team

**Runtime:** AI Shell + Huawei Cloud RFS

**Current release:** `v0.9.4`
