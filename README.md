# sac-ai-shell-plugin

**解决方案实践工作台（Solution Practice Workbench）** —— 面向华为云「解决方案实践」的固定方案交付插件。它运行于 AI Shell 对话中，将「注册方案 → 规划 → 询价 → 部署 → 运维 → 卸载」串成一个受限、可审计的固定交付流程，并配套本地运营后台完成方案发布。

## 简介

本仓库为固定方案工作台插件，包名 `@local/ai-deploy-workbench`（当前 v0.7.0），在原 AI Shell「解决方案实践插件开发」挂载代码基础上继续开发。产品设计以本目录的《解决方案实践工作台_产品设计文档》为准，HTML 原型用于页面与交互参考。

## 特性

- **五阶段交付面板**：与 AI Shell 原生对话融合，提供品牌控制台与方案规划、架构、版本、资源及初始化说明。
- **运营发布与版本管理**：编辑员 / 发布员角色边界，草稿与校验、发布 / 下线；版本不可覆盖，发布记录含角色、时间、版本及模板摘要。
- **Terraform 资产核验**：接受 OBS HTTPS 模板（`.tf` / `.tf.json` / 根模块同目录 `.zip`）并配 SHA-256 摘要；每次解析与部署准备都重验字节，拒绝本地路径、路径逃逸与符号链接。
- **受管模板寻址**：`catalog://sha256/<摘要>/<文件名>`，按摘要定位受管模板。
- **参数白名单与表单**：以解析后的 Terraform 内容生成规划与参数表单（`hcl2-parser`），开放参数限定为有默认值的非敏感标量变量。
- **凭据与权限**：华为云凭证经 AI Shell 原生凭证库读取，在宿主内完成 IAM 只读校验，不复制凭据文件。
- **会话与工作区隔离**：固定方案必须先调用原生 `create_deployment`，再由工作台 `prepare` 写入经摘要核验的 Terraform；原生 plan / pricing / apply 保留宿主权限与审批门禁。
- **读写隔离**：面板 GET 只读，写操作用同源随机令牌 + POST；预览版 Host 策略阻止 apply / destroy 与 OpenAPI 写请求。

## 技术栈

- Node.js（ESM）
- 包名 `@local/ai-deploy-workbench`，版本 0.7.0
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
npm run web -- --port 60471
```

启动器使用 Windows 已安装的 AI Shell 运行时，在本项目 `.sac-web` 下创建独立运行配置、方案目录、工作区与会话数据，不复用日常 AI Shell 的对话或工作区。服务监听 `127.0.0.1`，默认打开浏览器完成 AI Shell 本地认证（自动化验证可加 `--no-open`）。开发环境以只读姿态启动。

需要真实询价与配额预检时：

```powershell
npm run web -- --port 60471 --enable-cloud
```

### 运营后台

```powershell
Set-Location .\dsh-plugin
$env:SAC_CATALOG_DIR = '<方案目录>'
$env:SAC_WORKBENCH_WEB_URL = 'http://127.0.0.1:60471'
npm run admin
```

浏览器进入 <http://127.0.0.1:8587/>。编辑员与发布员分别使用独立的本地令牌（`SAC_EDITOR_TOKEN` / `SAC_PUBLISHER_TOKEN`，至少 24 字符，仅放在进程环境变量中）。

## 方案注册

1. 填写 Solution ID、版本、应用名、简介、预置 Prompt、企业项目参数与 Outputs；专属 Skill 按方案选填。
2. 提供可读取的华为云 OBS HTTPS 模板及其 SHA-256 摘要。
3. 在「可修改参数及允许值」录入 JSON（如 `{"instance_name":["lab","prod"]}`），键应为模板中有默认值的非敏感标量变量。
4. 保存草稿并执行资产校验（源地址、摘要、Terraform 语法、资源、参数、企业项目变量、Outputs）。
5. 用发布员令牌发布；更新资产时保存并发布新版本，下线后入口停止接受新部署。

## Hermes 示例

`solution_id=hermes-agent` 为独立发布的固定交付方案，入口为 `/deploy?solution_id=hermes-agent`。用户在资源选购页可改配规格、磁盘、带宽与计费选项，并填写已有 SSH 密钥对名称（仅名称，不提供私钥）；文本参数白名单仅接受字母、数字、下划线与连字符。

## 说明

- 当前为本地令牌与本地指纹版本，不等同于正式单点认证与按人审计。
- 华为云**真实云部署、完整计价与应用健康仍需实际账号验收**；缺少前置结果时阻断部署。
- 单机方案不承诺高可用或免维护。