# Hermes 固定资产静态审查

审查时间：2026-11-30（Asia/Shanghai）  
对象：`hermes-agent-preview@1.0.0`（`previewOnly=true`）  
Terraform 来源：用户提供的 [Hermes Agent OBS 模板](https://documentation-samples.obs.cn-north-4.myhuaweicloud.com/solution-as-code-publicbucket/solution-as-code-moudle/deploying-hermes-agents/deploying-hermes-agent.tf)  
Terraform SHA-256：`992d1f056f7991e54452119c369f13e96dbe8b5239c44a10aa22a57988fb6875`  
安装脚本 SHA-256：`94e6ffd7f41a473cc1c2b21db2ac9d36ce2d059e615c2c63b4999c93135370e8`（此摘要仅记录审查时 OBS 返回内容；目前发布 catalog 只锁定 Terraform 文件，未锁定脚本。）

## 结论

该发布版可作为固定方案工作台的只读模板样本，不具备正式部署交付条件。`previewOnly=true` 是正确的安全状态，必须保持到正式资产重新审核、发布和实测。此次下载并读取 Terraform 与安装脚本；没有运行脚本、创建/删除云资源或更改 OBS 对象。随后在 AI Shell 原对话里对只读预览工作区执行了原生 init、plan 和询价；这些结果只用于诊断旧预览模板，不能作为正式资产发布或 apply 依据。

## Findings

| ID | 严重度 | 证据 | 影响 | 必须完成的修复 / 验收 |
|---|---|---|---|---|
| HERMES-01 | blocker / high | Terraform `ecs_password` 标为 sensitive，但 `user_data` 在同一字符串中将其展开为 `root:<password>` 并执行 `chpasswd`（Terraform 第 46–52、184 行）。 | 密码会进入 cloud-init/user-data，而不仅是受控输入；同一秘密重复传播到实例初始化数据与 Terraform state。 | 由资产负责人确认登录方式；删除 user-data 中的口令复制逻辑，保留受控的 `admin_pass` 输入并通过 Host 安全变量供应；不得将秘密放入 outputs、日志或演示数据。经安全复审确认 state 与输出脱敏。 |
| HERMES-02 | blocker | 模板没有 EPS 变量、没有任何 Terraform output；固定默认区域为 `cn-north-4`。 | 无法满足企业项目归属选择；交付阶段无法从 outputs 提取访问地址/初始化指引/资源 ID，不能完成实例登记和恢复。 | 加入并映射真实 `enterprise_project_id`（EPS 支持性须按资源逐项确认）；输出实际 ECS/EIP/访问方式所需值，且仅输出非秘密信息。运营发布时由 Catalog 校验 EPS 与 primary output。 |
| HERMES-03 | blocker / high | `user_data` 从可变 OBS URL `wget` 安装脚本后立即 `bash` 执行；Terraform 未校验脚本摘要（第 184 行）。脚本安装 Docker CE 并启动 Docker Compose。 | OBS 对象被替换时可在每次创建实例时执行未审核的新代码；当前发布摘要只锁定 `.tf`，没有锁定 bootstrap 内容。 | 将 bootstrap 脚本纳入同一不可变发布包并在发布时校验摘要；或经资产负责人批准改为经过审计的内联脚本。重新发布后验证每个交付文件的 SHA-256。 |
| HERMES-04 | blocker / cost | `bandwidth_size` 默认 `300` Mbit/s；EIP 的 `charge_mode="traffic"`，计费模式硬编码 `postPaid`（第 65–73、150–162 行）。 | 默认值允许高公网带宽并按流量计费；ECS 的包年包月参数不会同步 EIP，报价可能遗漏或误报此费用。 | 由业务/方案负责人批准默认带宽及其计费模型；把配置与 BSS product mapping 对齐，逐项报价 ECS、系统盘、EIP/带宽和流量费用，并显示未计价项。不得自行改默认值。 |
| HERMES-05 | blocker / reachability | 安装脚本 Compose 暴露 `8642` 和 `9119`；Terraform 安全组仅开放 `22/tcp` 到 `121.36.59.153/32` 和 `icmp` 到 `0.0.0.0/0`。没有 output 或访问说明。 | Hermes Web/API 端口不可从客户端直接访问；全网 ICMP 增加非必要入站面。是否应公网开放还涉及备案、认证、TLS 和访问控制。 | 由架构负责人明确访问路径（CloudShell 隧道、VPN/内网或受控公网入口）、认证/TLS、备案与端口来源 CIDR。默认拒绝新增应用端口；移除全网 ICMP 或给出明确必要性和来源范围。 |
| HERMES-06 | non-blocking / reproducibility | 公共 Ubuntu 镜像使用 `most_recent=true`；provider 版本为 `>=1.67.1`（第 1–6、109–113 行）。华为 RFS 文档明确建议用 `>=` 约束其支持的 provider 版本。 | `most_recent` 使后续创建可能选到新镜像，复现性下降；provider range 本身符合 RFS 当前文档最佳实践，不能仅凭范围判错。 | 方案负责人决定是否固定镜像；保留 RFS 要求的 provider source/version 方式，并在每次发布记录实际锁定版本与镜像数据。 |
| HERMES-07 | blocker / deployability | `ecs_password` 默认为空且 `nullable=true`；`requiredVariables` 因 Terraform default 被解析为空数组。 | 发布器认为没有必填变量，但资源 `admin_pass` 实际传入空字符串，真实 provider/API 是否接受未验证；当前会话也无法明确要求用户提供安全输入。 | 由资产负责人确定可行的凭据方式；将必填/敏感参数标记为工作台必填，不允许空值绕过；在隔离真实 plan 环境验证，禁止把密码写进普通 tfvars、聊天内容或日志。 |
| HERMES-08 | Provider 探测器缺陷已定位；直接 Terraform 校验通过 | Host Terraform 1.9.5 + 经官方 Registry SHA-256 核验的 Provider 1.99.2 已 init。`aishell__validate_design` 因检查器将 Provider 地址硬编码为 `registry.terraform.io/huaweicloud/huaweicloud`，但模板和 lock 使用 `huawei.com/provider/huaweicloud`，返回 `validation=skipped`、`verified=false`。同一 config-3 工作区直接执行 `terraform validate -json`：exit 0，`valid=true`，0 errors、0 warnings。 | 模板经 Terraform/provider schema 的直接只读校验通过，但 Host 的 validate_design 仍误判，提示层不可将 skipped 当通过。当前仅验证本地 Provider 1.99.2 可解析此配置；不等价于华为 RFS 对 Terraform 1.9.5 的生产执行兼容性认证。 | 保留直接校验回退和 exit/diagnostics 证据；修复 Host Provider 检测器，或由宿主正式支持可验证的 validate 路径；继续核实 RFS 支持矩阵。不得关闭 TLS 校验或更换模板 Provider source。参考：[华为云 RFS Provider 配置指南](https://support.huaweicloud.com/intl/zh-cn/tr-aos/rf_05_0008.html) 和 [RFS 支持 Provider 版本列表](https://support.huaweicloud.com/intl/zh-cn/productdesc-aos/rf_02_0006.html)。 |

## 可核验实现证据

- 原 AI Shell 对话已执行 `workspace → aishell__create_deployment → prepare`。
- Host `.deployment.json` 标明 `created_with=aishell-deploy`；状态为 `created`、`applied=false`、`destroyed=false`。
- 工作区目录：`C:\Users\Administrator\.aishell\ai-deploy-workbench\deployments\c-cd9b7b75f4\config-3`。
- 工作区 Terraform 与 OBS 发布模板逐字节相同，7145 bytes，SHA-256 与上文一致。
- `solution-manifest.json` 绑定版本 `1.0.0`、`configVersion=3`；`solution.auto.tfvars.json` 仅含 `system_disk_size=100`。
- 官方 Registry HuaweiCloud Provider 1.99.2 下载包与 Registry 元数据中的 Windows AMD64 SHA-256 一致；本地镜像 init 成功。不得把它理解为生产执行环境已认证。
- Host `.deployment.json` 的 `design_check.ok=false`；`cost.json` 的 `unpriced=[]` 与同轮文字报价列系统盘 UNPRICED 不一致，不能以该 JSON 作为完整报价证据。新增只读证据适配器已对实际工作区核验模板摘要与 plan/cost 指纹，并将报价标记为不完整；桌面面板重载验收仍待做。
- 原生 Terraform plan：7 create / 0 change / 0 destroy；未 apply。`validate_design` 返回 `validation=skipped`、`verified=false`，不能记作通过；同一目录的 Terraform 1.9.5 `validate -json` 直接校验 exit 0、`valid=true`、0 errors/0 warnings。
- `validate_design` 探测器常量为 `registry.terraform.io/huaweicloud/huaweicloud`，而安装目录与 `.terraform.lock.hcl` 使用 `huawei.com/provider/huaweicloud`；已证实为工具预检误判，不是 Terraform 配置错误。
- 询价工具返回 ECS 164.25 元/月 + EIP 14.60 元/月 = 178.85 元/月。工具文字结果确认 ECS 价格不含内嵌 100GB SAS 系统盘，并将磁盘描述为结构性 UNPRICED（模板内联，不是独立 EVS 资源）；但同工作区 Host `cost.json` 却记录 `unpriced: []`、total 178.85 元/月。故结构化报价文件存在漏记，178.85 元/月不含系统盘，不能称完整总价。EIP 出向流量另按 0.8 元/GB；此前按参考单价作的盘价估算不作为正式报价。
- 只读区域基线：cn-north-4 完整只读查询返回 ECS 41、VPC 44、安全组 201、EIP 62；EIP 经 VPC `publicips` 查询。本次计划资源未发现直接名称/地址冲突；历史 Hermes ECS `need-fss-84169368-hermes`、VPC `hermes-agent-cgea-vpc`（172.16.0.0/16）、ACTIVE 子网 `hermes-agent-cgea-subnet`（172.16.1.0/24）及路由 `rtb-hermes-agent-idbc-vpc` 仍存在。172.16/16 在账号内复用密度较高，可能影响未来 VPN/对等连接，需架构审查。
- 当前项目自动化测试 52/52 通过，`npm run build` 通过；这些是插件代码检查，不代表 Hermes 模板正式部署成功。

## 发布门禁

上述 blocker 全部修复并由资产负责人审查、新建不可变版本后，再跑真实 provider init、设计校验、Terraform plan 和逐资源报价。只有工作台能展示 plan、总费用、未计价项、EPS、访问输出、权限/配额检查，且用户明确批准这一次具体变更后，才进入真实 apply。实例持久化、跨会话恢复、运维及卸载需在真实实例上单独验收。

## 2026-12-02 对 HERMES-02 的版本纠正

上文 HERMES-02 对应较早资产基线，不能用于描述当前 active Hermes `1.0.3`。当前受管 HCL（SHA-256 `44291cba49c47ccba2233316fcf30d59aea613e9145b43c964858dc3a0e8fc11`）已声明 `enterprise_project_id`，默认 `null`，且 VPC、安全组、EIP、ECS 引用该值。当前缺口是 active catalog 参数白名单和 Host 工作台未开放此变量选择/注入，而不是 Terraform 模板缺少变量。EPS Token 查询仍为外部阻塞，项目选择、权限验证与注入不能宣称完成。
