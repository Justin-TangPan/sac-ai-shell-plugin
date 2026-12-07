---
name: hermes-agent-solution-practice
description: Hermes Agent 华为云解决方案实践专属指引——只补 Hermes 单机方案的特有约束（区域/登录/访问/初始化/镜像/数据），通用 Terraform/询价/预检/卸载编排复用 AI Shell 原生工具与工作台公共 Skills，不重复。
---

# Hermes Agent 解决方案实践（方案专属）

本 Skill 只承载 **Hermes Agent 单机方案的特有差异**。通用能力一律复用，不重复实现：

- **AI Shell 原生工具**：Terraform 安装/校验/计划/报价/执行（`aishell__terraform_*`、`aishell__price_resources`）、OpenAPI 只读、原生凭据与 IAM 核验——由 AI Shell 承担。
- **工作台公共 Skills**：资产加载、terraform 解析、资源选购、企业项目、部署、交付、实例管理、运维、卸载、持久化的通用编排——由公共 `solution-*` Skills 承担。
- **工作台引擎**：参数白名单、报价失效、部署守卫、会话/实例解耦、卸载双确认等业务规则——由引擎强制，本 Skill 不重复描述。

本 Skill 只补强下面这些 **Hermes 特有的、公共层不知道的约束**。

## Hermes Agent 固定交付边界

### 拓扑与区域
- 仅支持发布资产声明的区域 **`cn-north-4`**，固定单机拓扑：VPC / 子网 / 安全组 / EIP / ECS（7 个固定资源）。不得生成或改写 Terraform，不增删资源。
- 默认规格 `x1.2u.4g`（Flexus X 实例）、系统盘 100GB、按需 ECS、带宽 300 Mbit/s 按流量计费。

### 登录方式（实例登录密码）
- 实例登录采用 **`ecs_password` ECS 登录密码**，是部署前必填的敏感参数；Terraform 声明 `sensitive=true`，长度 8-26 个可打印字符，拒绝空值和控制字符。
- **密码只用于创建或重置云服务器登录密码，绝不进入工作台、对话、模板、Prompt、日志、user_data、outputs 或任何展示字段**；工作台只校验必填与格式，不回显任何密码值。

### 访问路径（受控 SSH 隧道，无公网入口）
- 安全组只开放 SSH `22/tcp` 到既有 Cloud Shell 来源 `/32`；应用端口不直接暴露到公网。
- Hermes 控制台 `/dashboard` 只发布到主机 `127.0.0.1:9119`，通过**受控 Cloud Shell SSH 隧道**访问。
- 本方案**不含公网 HTTPS / 域名入口**，不得向用户展示 `http://<EIP>:9119` 为可用地址。

### 应用初始化（云资源就绪 ≠ 应用就绪）
- 云 ECS 创建完成后，Hermes 应用默认以 `sleep infinity` 启动，初始状态文件 `/root/hermes-agent/delivery-status` 为 `awaiting-model-setup`。
- 用户在 SSH 内执行 `docker exec -it hermes hermes setup` 在应用内配置模型（模型凭据只在应用本地，工作台不收集 API Key）。
- 配置完成后在 `/root/hermes-agent/.env` 写 `HERMES_COMMAND=gateway run`，再 `docker compose up -d --wait --wait-timeout 240` 切到 gateway。
- **只有真实模型对话和健康检查都通过，才登记应用就绪**；仪表盘 HTTP 可访问只证明配置入口可达，不等于业务就绪。

### 镜像不可变
- 沿用镜像 `swr.cn-north-4.myhuaweicloud.com/sac/hermes-agent:v2026.5.7`，但执行固定在不可变 digest `sha256:bb976ccbfcb6989c04e331e0b3a4ddf959088fa6163782dc737ce6d62476905a`（发布时锁定，不随 tag 漂移）。
- 部署/重部署以该 digest 为准；不把 manifest 可读当作容器运行验收。

### 数据与卸载
- 应用状态持久化在主机 `/root/.hermes`（映射到容器 `/opt/data`），容器重建保留该目录。
- 模板沿用 `delete_disks_on_termination=true`：**卸载即删除系统盘及其中全部应用数据**。卸载前必须让用户确认备份，并展示完整删除清单与数据影响。
- 单节点方案**不含高可用或自动备份承诺**；生产数据由用户自行备份。

### 费用口径
- 云资源报价只含 ECS / 系统盘 / EIP 带宽等；**模型推理费、超额流量费另计**，不包含在工作台报价内。报价不等于账单。

## 阶段差异提醒（叠加在公共编排之上）

| 阶段 | 公共层已做（不重复） | Hermes 特有补充 |
|---|---|---|
| 规划 | overview + panel open | 按上述说明 Hermes 用途、区域、单机架构、SSH 登录与 9119 隧道访问方式 |
| 选购 | Terraform 模板参数选购、真实询价、配额检查 | 强调 `ecs_password` 必填且为 ECS 登录密码（敏感，不回显）；规格须 ≥2核4GB（镜像资源上限） |
| 部署 | 真实 plan → 宿主确认 → apply | 部署前核对 `ecs_password` 敏感值已写入 0600 tfvars、`cn-north-4` 区域、可售/配额/网络冲突 |
| 使用 | 交付 outputs 解析 | 引导 SSH 隧道访问 9119 + `hermes setup` 配置模型后才说"可使用" |
| 卸载 | 实例卸载双确认、destroy plan | 额外提醒系统盘含应用数据须先备份 |

## 红线
- 通用工具能力（terraform/询价/配额/RFS）一律走 AI Shell 原生工具，本 Skill 不自行实现、不重复、不 override。
- 与公共 Skills 有交集处，以引擎结构化状态（`solution_workbench`/`solution_deploy`/`solution_instances`）为唯一事实源；本 Skill 只补充 Hermes 差异，不另立规则。
- 不得编造价格、预检、资源状态或操作结果；`unknown` 即阻断，不放大放行。
- 实例登录密码、模型 API Key、镜像凭据等秘密一律不进入对话、模板、Prompt 或日志。不得读取或输出 Terraform tfvars、state、plan 原文；只使用脱敏配置摘要与原生工具安全结果。
