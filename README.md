# 解决方案实践工作台

基于 AI Shell 的固定方案 Web 自助交付平台。项目将 Terraform 方案封装为可注册、可配置、可询价、可部署和可运维的解决方案实例，并通过华为云 RFS 执行真实云资源操作。

当前版本：`@local/ai-deploy-workbench@0.9.3`

## 产品定位

平台由三个部分组成：

| 模块 | 职责 |
| --- | --- |
| 用户工作台 | 方案发现、资源选购、部署确认、应用访问、实例运维 |
| 运营后台 | 方案注册、模板解析、资产校验、发布、下线、版本回退 |
| AI Shell 执行层 | 会话、凭据、权限、工具调用、确认门禁和 RFS 执行 |

用户按以下五阶段完成交付：

```text
方案规划 -> 资源选购 -> 部署交付 -> 应用使用 -> 运维管理
```

AI 负责解释方案、引导操作并调用受控工具。可部署资源、参数白名单、默认值、计费选项和 Outputs 均由固定 Terraform 模板决定。

## 核心能力

### 用户端

- 原生新会话和方案库直接展示运营端已发布方案
- 表单由 Terraform `variable`、默认值和 validation 自动生成
- 支持 HCL `.tf` 和 Terraform JSON `.tf.json`
- 云服务器规格使用下拉选择，不要求用户手工输入规格 ID
- 配额检查和真实报价相互独立，不依赖 ECS 登录密码
- 部署前展示资源、费用、计费口径、密码和危险操作确认
- 通过 RFS 创建资源栈、生成执行计划、应用部署并读取 Outputs
- 部署失败展示 RFS 事件、失败资源、错误码、请求 ID 和处理建议
- 任务持久化；页面刷新、服务重启或轮询中断后可按 Stack ID 恢复对账
- 实例访问地址来自真实 Outputs，健康状态不把资源创建成功等同于应用就绪

### 运营后台

- 单管理员密码登录
- 录入方案名称、预置提示词并直接上传 Terraform 模板
- 自动解析 provider 区域、变量、资源、Outputs 和模板摘要
- 自动生成发布 Schema、默认配置和资源架构
- 资产校验通过后直接发布，不依赖独立审核角色
- 支持版本下线、回退和审计记录
- 模板和发布版本使用 SHA-256 固定，运行期再次校验内容
- 缺省值为空的敏感变量自动生成密码输入项

### 实例运维

- ECS 运行状态查询
- CES CPU、内存指标查询
- RFS 资源栈状态、资源和部署事件查询
- 应用 HTTP/HTTPS 可达性探测
- TLS-only 端口自动切换为 HTTPS 探测地址
- 健康状态分为通过、失败和待确认
- 未返回真实数据时明确显示“待确认”，不生成模拟值
- 已卸载实例禁用 AI 运维，并支持清理本地实例记录
- RFS 卸载异步执行，页面显示“卸载中”“卸载完成”或“卸载失败”

## 系统架构

```mermaid
flowchart LR
    Browser[浏览器用户端] --> Web[工作台 Web]
    Admin[运营后台] --> Catalog[方案目录]
    Web --> Host[AI Shell Host]
    Host --> Credentials[凭据服务]
    Host --> RFS[华为云 RFS]
    Host --> ECS[ECS API]
    Host --> CES[CES API]
    Host --> Probe[应用入口探测]
    RFS --> Resources[VPC / 子网 / 安全组 / EIP / ECS]
    Catalog --> Host
```

安全边界：

- 浏览器不持有长期华为云 AK/SK
- 云凭据只在 Host 进程内使用
- 敏感变量不进入模型提示词、业务快照、轨迹或日志
- 通用 OpenAPI 写请求不能绕过 RFS 和宿主审批
- 健康探测阻止访问本机、内网和云元数据地址
- RFS 查询未知或失败不会自动转换成部署成功或卸载成功

## 交付流程

```mermaid
sequenceDiagram
    actor User as 用户
    participant UI as 工作台
    participant Host as AI Shell Host
    participant Cloud as 华为云
    participant RFS as RFS
    User->>UI: 选择方案并填写配置
    UI->>Host: 执行配额检查和真实询价
    Host->>Cloud: ECS / VPC / IMS / EIP / 价格 API
    Cloud-->>Host: 只读结果
    User->>UI: 确认部署
    UI->>Host: solution_deploy action=rfs
    Host->>RFS: 创建资源栈和执行计划
    RFS->>Cloud: 创建云资源
    RFS-->>Host: Stack / Deployment ID
    Host->>RFS: 读取资源与 Outputs
    Host-->>UI: 登记实例和访问地址
```

部署任务保存 Stack ID 和 Deployment ID。服务重启后，工作台会查询原资源栈：

- `DEPLOYMENT_COMPLETE`：读取全部资源和 Outputs，恢复实例登记
- `DEPLOYMENT_FAILED`：读取资源级事件并展示失败原因
- 查询失败：保持待核验，不误判成功或失败

## 目录结构

```text
sac-ai-shell/
├─ dsh-plugin/
│  ├─ index.js                  # AI Shell 工具与面板 API
│  ├─ client-entry.js           # 用户端界面源码
│  ├─ client.js                 # 构建后的浏览器资源
│  ├─ admin.js / admin.html     # 运营后台
│  ├─ engine.js                 # 会话、任务、实例和状态机
│  ├─ catalog.js                # 运营发布与不可变版本目录
│  ├─ managed-assets.js         # 本地受管模板资产
│  ├─ cloudapi.js               # 华为云只读 API 适配
│  ├─ precheck-plan.js          # Terraform HCL / JSON 预检解析
│  ├─ quote-tariffs.js          # 公开价格计算器适配
│  ├─ rfs-*.js                  # RFS 请求、执行、诊断与恢复
│  ├─ instance-diagnostics.js   # 健康探测与指标归一化
│  ├─ start-web.js              # Web 与后台启动器
│  ├─ test/                     # Node 单元和集成测试
│  └─ e2e/                      # Playwright 用户旅程测试
├─ candidates/                  # 可部署 Terraform 候选资产
├─ start-sac-web.bat            # Windows 持续运行入口
├─ start-sac-web.sh             # Linux 持续运行入口
└─ README.md
```

运行时状态保存在仓库根目录 `.sac-web/`，该目录不进入 Git：

```text
.sac-web/
├─ catalog/          # 已发布方案、版本和受管模板
├─ deployments/      # 每次部署的工作区、计划、报价和预检
├─ sessions/         # 会话索引
├─ state.json        # 本地实例、会话和任务快照
└─ profiles/         # AI Shell Web profile
```

## 环境要求

- Node.js 20 或更高版本
- 官方 AI Shell 安装
- 华为云账号凭据，用于真实配额、报价、资源查询和 RFS
- RFS 服务可用
- Windows 或 Linux

Windows 默认从 AI Shell 桌面安装目录查找运行时。Linux 默认从 `~/.aishell-app/linux-unpacked` 查找。

## 安装与启动

### Windows

```powershell
Set-Location .\dsh-plugin
npm ci
npm run build
npm test

Set-Location ..
.\start-sac-web.bat
```

### Linux

```bash
cd dsh-plugin
npm ci
npm run build
npm test

cd ..
chmod +x start-sac-web.sh
./start-sac-web.sh
```

Linux AI Shell 安装位置不同时：

```bash
SAC_AI_SHELL_INSTALL=/opt/aishell/linux-unpacked ./start-sac-web.sh
```

默认端口：

| 服务 | 地址 |
| --- | --- |
| 用户工作台 | `http://127.0.0.1:5000/` |
| 运营后台 | `http://127.0.0.1:6001/` |

启动器同时管理用户端和运营端子进程。Windows 批处理包含重启循环；Linux 脚本处理 `SIGINT`、`SIGTERM` 和 `SIGHUP`，退出时会停止子进程。

## 配置

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `SAC_ADMIN_PASSWORD` | `1234` | 本地单管理员密码 |
| `SAC_ADMIN_PORT` | `6001` | 运营后台端口 |
| `SAC_CATALOG_DIR` | `.sac-web/catalog` | 方案目录 |
| `SAC_WORKBENCH_WEB_URL` | `http://127.0.0.1:5000` | 后台生成的用户端入口 |
| `SAC_AI_SHELL_INSTALL` | 平台默认路径 | AI Shell 安装目录 |
| `DSH_HOME` | `~/.aishell` | AI Shell 数据根目录 |

生产或共享环境必须通过 `SAC_ADMIN_PASSWORD` 覆盖默认开发密码。

## 方案注册

最小注册流程：

1. 登录运营后台。
2. 填写方案名称。
3. 填写预置系统提示词。
4. 上传 `.tf`、`.tf.json` 或受支持的根模块压缩包。
5. 系统解析区域、变量、资源和 Outputs。
6. 执行资产校验。
7. 直接发布。

运营端不允许手工覆盖 Terraform 参数事实。需要改变资源拓扑或变量契约时，应上传并发布新版本。

## 测试

```bash
cd dsh-plugin
npm run build
npm test
```

浏览器验收使用本地 Playwright，不依赖临时 AI 浏览器会话：

```bash
SAC_TEST_BASE_URL=http://127.0.0.1:5000 npm run test:ui
```

Playwright 根据配置保存截图、Trace、录像、HTML 和 JSON 结果。涉及真实资源创建或销毁的操作必须遵循方案确认门禁，不得因测试失败自动重试云写操作。

## 安全要求

- 不在模板、日志、报告、会话记录或浏览器持久存储中写入明文密码
- 不通过 Terraform CLI 或通用 OpenAPI 写入绕过 RFS
- 不把未知、403、超时或查询失败解释为卸载成功
- 不把 ECS 运行中解释为应用健康
- 不从外部让健康检查访问内网、回环地址或云元数据地址
- `.sac-web/`、本地凭据、验收截图和测试产物不得提交到仓库

## 当前边界

- 固定方案目前以 Web 交互和 RFS 为主，不开放自由生成 Terraform
- 实例升配仍需通过“生成 RFS 更新计划 -> 展示差异与费用 -> 明确确认 -> 应用计划”的受控流程
- 应用内部文件日志尚未统一接入 LTS/AOM；当前运行日志主要来自 RFS 事件
- CES 没有返回数据时，指标显示待确认
- 应用健康以 ECS 状态和 HTTP/HTTPS 探测为主，不等同完整业务验收
- 多区域运营和经营分析尚未纳入当前稳定版本

## 版本策略

- 插件版本使用语义化版本
- 方案目录版本不可覆盖，必须发布新版本
- 回退只切换 Catalog 的 active version，不操作客户资源
- 插件版本与方案资产版本相互独立

## 发布信息

- 当前插件版本：`0.9.3`
- 当前支持的固定方案包括 DeepSeek Harness、Hermes Agent、NewAPI LLM 网关
- Windows 和 Linux 均提供启动器
- 当前验证以 Node 全量测试和本地 Playwright 用户旅程为主
