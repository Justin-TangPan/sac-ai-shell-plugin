# P3：配额 / EPS / IAM / 可售性预检接口映射与插件集成设计

> 工作包 P3 前置产物（task-2）。固定方案部署前的预检 API 全量映射 + cloudapi.js 集成设计。
> 产品红线：**未知即阻断 apply，不得用 Mock 替代真实预检**。
>
> **调研方法与证据可信度分级**
> - L1 契约核实：`aishell__apiexplorer` 分级查询（服务清单 → API 清单 → compact 契约 / 全量 schema），来源为 APIExplorer 官方定义。
> - L2 可达性实测：`aishell__openapi_request` 以本会话凭据（AK/SK SDK-HMAC-SHA256 签名）发 GET，记录状态码与关键返回值。
> - L3 未验证：本会话权限/工具拿不到的项，如实列出，**绝不凭记忆编造契约**。
>
> **实测环境**：区域 cn-north-4（project_id `8966ec7b…71`，经 `GET /v3/projects?name=cn-north-4` 核实）；华为云会话权限只读（仅 GET）；实测时间 **2026-11-30 20:14–20:16（Asia/Shanghai）**。APIExplorer 文档示例 host（如 eps.my-kualalumpur-1）不代表本区域端点，区域端点以 `endpoints=true` 查询为准。

---

## 0. 结论速览

| 检查项 | 主 API | 实测状态 | 判定 |
|---|---|---|---|
| ① EPS 列表/详情/配额 | `ListEnterpriseProject` 等（eps 全局端点） | **401（EPS.0003 Unauthorized user）** | 契约核实；AK/SK 需域级 X-Domain-Id 上下文，当前请求未注入 → 待验证 |
| ① EPS 资源归属 | `ShowResourceBindEnterpriseProject`（POST filter） | 未实测（POST + 同族 401） | 外部依赖；可用 VPC/ECS 列表 `enterprise_project_id` 过滤替代 |
| ② IAM 项目/区域核验 | `KeystoneListProjects`、`KeystoneListAuthProjects` | **200 ✓** | 可用（AK/SK 可用） |
| ② IAM 委托/授权记录核验 | `ListAgencies`、`ListProjectPermissionsForAgency`、`ShowDomainRoleAssignments` | 契约核实、未实测 | 需 Security Administrator 权限 Token → 外部依赖 |
| ③ ECS 配额 | `ShowServerLimits`（GET /v1/{pid}/cloudservers/limits） | **200 ✓**（200 实例配额/40 已用） | 可用 |
| ③ VPC+EIP 配额 | `ListQuotas`（GET /v1/{pid}/quotas，vpc 端点） | **200 ✓**（19 类配额全返回） | 可用（首选） |
| ③ VPC v3 配额 | `ShowQuota`（GET /v3/{pid}/vpc/quotas） | **200 ✓** | 可用（补充；vpc/virsubnet 数值字段为 -1 时回退 v1） |
| ③ IMS 镜像配额 | `ShowImageQuota`（GET /v1/cloudimages/quota） | **200 ✓**（image 200/14） | 可用 |
| ④ ECS 规格可售 | `ListFlavors` + `ListFlavorSellPolicies` | **200 ✓ / 200 ✓（仅 spot）** | 规格存在可用；postPaid/prePaid 可售性待验证 |
| ④ 镜像可用 | `ListImages`（GET /v2/cloudimages，含 `flavor_id` 过滤） | **200 ✓** | 可用 |
| ④ EIP 带宽可售 | `ListBandwidthsLimit`（GET /v3/{pid}/eip/eip-bandwidth-limits） | **200 ✓**（bandwidth 1–2000，traffic 1–300） | 可用 |
| ④ EIP 可用数 | `CountEipAvailableResources`（POST） | 未实测（POST） | 契约核实；只读会话仅验 GET → 待验证 |
| ⑤ 名称/CIDR 冲突 | `ListVpcs`/`ListSubnets`/`ListSecurityGroups`/`ListPublicips`/`ListCloudServers` | **全部 200 ✓**（name=hermes 命中 P0 基线历史资源） | 可用 |

**两个否定性发现（现有代码缺陷，本任务不改代码，仅记录）**：
1. `cloudapi.js` 的 `ecsQuotas()` 调用 `GET /v1.1/{pid}/cloudservers/quotas` → 实测 **404**，该路径不存在。应改用 `ShowServerLimits`（/v1/{pid}/cloudservers/limits）或 VPC 端点 `/v1/{pid}/quotas`。
2. `cloudapi.js` 的 `epsList()` 用 AK/SK 签名访问 `eps.myhuaweicloud.com/v1.0/enterprise-projects?status=ENABLED` → 实测 **401**（EPS.0003）；且契约中 `status` 取值为整数 1/2，非 `ENABLED` 字符串。

---

## 1. 检查项映射详表

### 1.1 企业项目（EPS）

APIExplorer 产品：EPS（17 个 API，全局服务）。cn-north-4 端点：`eps.myhuaweicloud.com`（无区域后缀，全局统一端点）。

| API 名称 | 方法与路径 | 必填参数 | 区域/项目要求 | 关键返回字段 | 判定规则（通过/失败/未知） |
|---|---|---|---|---|---|
| ListEnterpriseProject 查询企业项目列表 | GET `/v1.0/enterprise-projects` | Header `X-Auth-Token`（**可选**）；**AK/SK 调用需 `X-Domain-Id` 域级鉴权**；可选 query：id/name（模糊）/status（1=启用 2=停用）/limit（≤1000）/offset | 全局端点 eps.myhuaweicloud.com，无需 project_id | `enterprise_projects[]`（id,name,status）、`total_count` | **通过**：所选 EPS id 存在且 status=1；**失败**：不存在或已停用；**未知**：401/5xx/超时/未接通 → 阻断 |
| ShowEnterpriseProject 查询企业项目详情 | GET `/v1.0/enterprise-projects/{enterprise_project_id}` | path enterprise_project_id + `X-Auth-Token` | 同上 | 单个 enterprise_project 详情（id,name,status,描述） | 同上 |
| ShowEnterpriseProjectQuota 查询企业项目配额 | GET `/v1.0/enterprise-projects/quotas` | `X-Auth-Token` | 同上 | `quotas[]`（type,used,quota） | **通过**：所需类型 used+需求 ≤ quota；**失败**：超出；**未知**：401/解析失败 → 阻断 |
| ShowResourceBindEnterpriseProject 查询企业项目绑定的资源列表 | **POST** `/v1.0/enterprise-projects/{id}/resources/filter`（语义只读） | path id + body：`projects[]`（region 级服务必填）、`resource_types[]`（ecs/vpcs/security-groups/eip/shared_bandwidth/disk/images…），`matches[]` 可按 resource_name 模糊搜 | 同上 | 资源列表（含所属 EPS 归属） | **通过**：目标资源可定位且归属与计划一致；**失败**：归属冲突；**未知**：请求失败 → 阻断。**注意：POST 语义只读，本会话只读模式未实测** |
| ListProviders 查询企业项目支持的服务 | GET `/v1.0/enterprise-projects/providers` | `X-Auth-Token`；可选 provider/locale | 同上 | EPS 支持的服务/资源类型清单 | 用于逐资源核对 EPS 支持度 |

**实测证据（L2）**：
- `GET https://eps.myhuaweicloud.com/v1.0/enterprise-projects?limit=2&status=1` → **401**，响应 `{"error_code":"EPS.0003","error_msg":"Unauthorized user."}`，request_id `97be4395…`（2026-11-30 20:15:25 CST；首次 20:14:37 request_id `23f1a4fb…` 同样 401）。
- `GET https://eps.myhuaweicloud.com/v1.0/enterprise-projects/quotas` → **401** 同上（20:15:01）。
- **结论**：官方 `ListEnterpriseProject` 文档明确 `X-Auth-Token` 为可选；AK/SK 调用需 `X-Domain-Id` 域级鉴权。当前 `call()` 原生桥仅传 `{method,url}`，未注入 `X-Domain-Id`，因此根因是“请求缺域级上下文/鉴权不完整”，而非“AK/SK 不被接受”。EPS 预检通道列为本任务**外部依赖**（见 §5）。过渡替代：用各服务列表 API 的 `enterprise_project_id` 过滤参数（ListVpcs/ListSecurityGroups/ListCloudServers/ListImages 契约均已核实该参数，支持 `all_granted_eps`）核对资源归属。

### 1.2 IAM 权限核验

APIExplorer 产品：IAM（240 个 API，全局服务）。端点：`iam.myhuaweicloud.com`（全局）。

| API 名称 | 方法与路径 | 必填参数 | 区域/项目要求 | 关键返回字段 | 判定规则 | 实测 |
|---|---|---|---|---|---|---|
| KeystoneListProjects 查询项目列表 | GET `/v3/projects` | Header `X-Auth-Token`；可选 name/domain_id/parent_id | 全局端点 | `projects[]`（id,name,enabled） | **通过**：目标区域项目存在且 enabled=true；**失败**：项目不存在/禁用；**未知**：401/超时 | **200 ✓** 20:14:38，cn-north-4 → id `8966ec7b…71` |
| KeystoneListAuthProjects 查询当前用户可访问的项目列表 | GET `/v3/auth/projects` | `X-Auth-Token`（无需特殊权限） | 全局端点 | `projects[]` | **通过**：目标区域在当前凭据可访问项目内；**失败**：不在 → 提示授权缺失；**未知**：401/超时 | **200 ✓** 20:15:30（cn-south-4、cn-east-4…） |
| KeystoneListAuthDomains 查询可访问账号 | GET `/v3/auth/domains` | `X-Auth-Token` | 全局 | `domains[]` | 账号核验辅助 | 契约核实（L1） |
| ListAgencies 查询委托列表 | GET `/v3.0/OS-AGENCY/agencies` | `X-Auth-Token`（**Security Administrator 权限**）+ query `domain_id`（必填） | 全局 | `agencies[]`（id,name,…) | 委托存在性核验 | 契约核实（L1），**未实测** → 外部依赖 |
| ListProjectPermissionsForAgency 查询项目服务中的委托权限 | GET `/v3.0/OS-AGENCY/projects/{project_id}/agencies/{agency_id}/roles` | path project_id+agency_id + 高权限 Token | 目标项目 | `roles[]` | **通过**：委托含部署所需服务权限；**失败**：缺权限；**未知**：查询失败 | 契约核实（L1），未实测 |
| CheckProjectPermissionForAgency / CheckDomainPermissionForAgency / CheckAllProjectsPermissionForAgency | GET（HEAD 语义）`/v3.0/OS-AGENCY/...` | 同上（role_id 参数） | 目标项目 | 204=有权限 / 401/403=无 | 精确到 role 的布尔核验 | 契约核实（L1），未实测 |
| ShowDomainRoleAssignments 查询账号授权记录 | GET `/v3.0/OS-PERMISSION/role-assignments` | query `domain_id` + Token（Security Administrator 或 `iam:permissions:listRoleAssignments`） | 全局 | role_assignment 列表（subject=user/group/agency，scope=project/domain/enterprise_project） | 一次性核对用户/用户组/委托在项目/企业项目上的授权 | 契约核实（L1），未实测 |

**实用降级路线（已实测可用）**：在 AK/SK 凭据下，以「目标服务的只读 API 实测可达」作为权限核验的**事实判定**——例如 ECS `ShowServerLimits` 200 = 当前凭据具备 ECS 只读权限；401/403 = 无。IAM 高权限管理类查询（委托/授权记录）列为本任务外部依赖。

### 1.3 服务配额（ECS / VPC 含子网、安全组、EIP / IMS）

| 检查 | API 名称 | 方法与路径 | 必填参数 | 区域/项目要求 | 关键返回字段 | 判定规则 | 实测 |
|---|---|---|---|---|---|---|---|
| ECS 实例/Cores/Ram/密钥对/浮动 IP 配额 | ShowServerLimits（查询租户配额） | GET `/v1/{project_id}/cloudservers/limits` | path project_id + Token（实测 AK/SK 亦通） | `ecs.cn-north-4.myhuaweicloud.com`，需项目 ID | `absolute.maxTotalInstances / totalInstancesUsed / maxTotalCores / totalCoresUsed / maxTotalRamSize / totalRamUsed / maxTotalKeypairs / maxServerGroups / maxTotalFloatingIps / totalFloatingIpsUsed` | **通过**：used+本次需求 ≤ max（-1 视为不限）；**失败**：超出；**未知**：非 200/字段缺失 → 阻断 | **200 ✓** 20:14:38：maxTotalInstances=200/used=40、cores 3001/203、floatingIps 10/0 |
| VPC/EIP 19 类配额（vpc、subnet、securityGroup、securityGroupRule、publicIp、shareBandwidth、shareBandwidthIP、vpn、vpngw、vpcPeer、loadbalancer、listener、firewall 等） | ListQuotas（EIP 产品下的 v1 配额接口） | GET `/v1/{project_id}/quotas` | path project_id + Token；可选 `type` 过滤单个类型 | **vpc.cn-north-4.myhuaweicloud.com**（vpc 端点，不是 eip 端点），需项目 ID | `quotas.resources[]`（type,used,quota,min,max） | 同上；quota=-1 视为不限 | **200 ✓** 20:15:00：vpc 200/40、subnet 100/41、securityGroup 300/244、securityGroupRule 5000/2123、publicIp 300/61、shareBandwidth 5/0、shareBandwidthIP 20/0、loadbalancer 50/0 |
| VPC v3 配额（含安全组规则、地址组、流量镜像等细分配额） | ShowQuota（查询配额） | GET `/v3/{project_id}/vpc/quotas` | path project_id | vpc 端点 | `quota.security_group / security_group_rule / peering / address_group / vip …`、`request_id`；注意 `vpc`、`virsubnet` 字段值可能为 **-1（未上线）**，需回退 v1 接口 | **通过**：细分配额满足（如单安全组规则数）；-1 字段不作判定依据 | **200 ✓** 20:15:00：security_group=300、peering=50、virsubnet=-1 |
| IMS 镜像配额 | ShowImageQuota（查询镜像配额） | GET `/v1/cloudimages/quota` | Token（可选，实测 AK/SK 亦通） | `ims.cn-north-4.myhuaweicloud.com`，**无项目 ID 段** | `quotas.resources[]`（type=image,used,quota,min,max） | 私有镜像超配额仅影响自建镜像方案 | **200 ✓** 20:15:01：image 200/14（min 0 max 5000） |
| ECS 磁盘相关（EVS） | EVS 配额 API 未在本轮映射范围 | — | — | — | 后续如方案含独立数据盘，需补 EVS `GET /v3/{project_id}/os-quota-sets/…`（**待验证**） | 未知 → 阻断 | 未验证 |

> 命名注意：ECS 的 `ShowServerLimits` 在 APIExplorer 摘要即「查询租户配额」；**不存在** `GET /v1.1/{pid}/cloudservers/quotas`（实测 404，见 §0 缺陷 1）。

### 1.4 可售性（ECS 规格 / 镜像 / EIP 带宽）

| 检查 | API 名称 | 方法与路径 | 必填参数 | 区域/项目要求 | 关键返回字段 | 判定规则 | 实测 |
|---|---|---|---|---|---|---|---|
| 规格在 AZ 可选 | ListFlavors（查询规格详情和规格扩展信息列表） | GET `/v1/{project_id}/cloudservers/flavors` | path project_id；可选 `availability_zone`/`flavor_id`/limit/marker | ecs 区域端点 | `flavors[]`（id,name,vcpus,memory,os_flavor_access…）；顶层键 flavors、page_info | **通过**：目标 flavor_id 在所选 AZ 返回列表内；**失败**：不在 → 不可售；**未知**：查询失败 → 阻断 | **200 ✓** 20:15:30（az=cn-north-4a，首条 ac7.2xlarge.2/8 vCPU） |
| 规格销售状态（售罄/正常） | ListFlavorSellPolicies（查询规格销售策略） | GET `/v1/{project_id}/cloudservers/flavor-sell-policies` | path project_id；可选 `flavor_id`/`sell_status`(available\|sellout)/`sell_mode`(postPaid\|prePaid\|spot\|ri)/`availability_zone_id` | ecs 区域端点 | `sell_policies[]`（flavor_id,sell_mode,sell_status,availability_zone_id,…）；顶层键 count、sell_policies | **通过**：目标 AZ+**spot** 计费模式下 sell_status=available（官方文档注明该接口仅适用于竞价计费规格策略，postPaid/prePaid 参数暂不支持，因此 postPaid/prePaid 可售性判为未知）；**失败**：sellout 或无策略；**未知**：失败 → 阻断 | **200 ✓** 20:15:27（sell_status=available，首条 c6.2xlarge.2/spot/available） |
| AZ 有效性 | ListServerAzInfo（查询可用区列表） | GET `/v1/{project_id}/availability-zones` | path project_id | ecs 区域端点 | `availability_zone_info[]` | AZ 存在性 | 契约核实（L1），未实测（AZ 已由 ListFlavors 过滤参数侧面覆盖） |
| 镜像存在且可用 | ListImages（查询镜像列表） | GET `/v2/cloudimages` | 无必填 path 参数；query：`id`（精确）、`__imagetype`(gold\|private\|shared\|market)、`__isregistered=true`、`status=active`、`flavor_id`（按规格过滤可用公共镜像）、limit | `ims.cn-north-4.myhuaweicloud.com`，**无项目 ID 段** | `images[]`（id,name,status,__os_type,min_disk,min_ram…） | **通过**：目标 image_id 存在、status=active、__isregistered=true，且 flavor_id 关联查询不为空；**失败**：不存在/非 active；**未知**：失败 → 阻断 | **200 ✓** 20:15:30（gold+isregistered，首条 Huawei Cloud EulerOS 3.0…/active） |
| EIP 带宽档位可售 | ListBandwidthsLimit（查看租户带宽限制） | GET `/v3/{project_id}/eip/eip-bandwidth-limits` | path project_id；可选 charge_mode 过滤 | **vpc 区域端点** | `eip_bandwidth_limits[]`（charge_mode,max_size,min_size）；顶层键 eip_bandwidth_limits、page_info、request_id | **通过**：所选带宽值 ∈ [min_size,max_size] 且计费模式匹配（bandwidth/traffic）；**失败**：超出档位；**未知**：失败 → 阻断 | **200 ✓** 20:15:25：bandwidth 1–2000 Mbit/s、traffic 1–300 |
| EIP 公共池可用数 | CountEipAvailableResources（查询弹性公网IP可用数） | **POST** `/v3/{project_id}/eip/resources/available` | body：type（公共池类型）、limit（必填 int） | vpc 区域端点 | 可用数 | EIP 池耗尽判定 | 契约核实（L1），**POST 未实测**（只读会话仅验 GET）→ 待验证 |

### 1.5 名称与 CIDR 冲突（复用 P0 只读基线）

| 检查 | API 名称 | 方法与路径 | 名称过滤能力 | 关键返回字段 | 判定规则 | 实测 |
|---|---|---|---|---|---|---|
| VPC 名称/CIDR 冲突 | ListVpcs | GET `/v1/{project_id}/vpcs`（limit/marker 分页；enterprise_project_id 过滤） | **无 name 参数** → 全量分页拉取后在插件内比对 | `vpcs[]`（id,name,cidr,status） | **失败**：同名 VPC 或 CIDR 与计划网段重叠；**通过**：全量核对无冲突；**未知**：分页未拉全/请求失败 → 阻断 | **200 ✓** 20:15:53（首条 vpc-中转1/10.1.0.0/24/OK） |
| 子网名称/CIDR 冲突 | ListSubnets | GET `/v1/{project_id}/subnets`（vpc_id 过滤；企业项目细粒度授权时必传） | 无 name 参数 → 全量比对（注意跨 VPC 同段也算冲突风险） | `subnets[]`（id,name,cidr,vpc_id,status） | 同上 | **200 ✓** 20:15:54（首条 jiuwenswarm-subnet/172.16.1.0/24/ACTIVE） |
| 安全组名称冲突 | ListSecurityGroups | GET `/v1/{project_id}/security-groups`（vpc_id、enterprise_project_id 过滤） | 无 name 参数 → 全量比对 | `security_groups[]`（id,name） | 同名即冲突（华为云安全组同 VPC 内唯一） | **200 ✓** 20:15:54（首条 nacos-ecs-demo-sg） |
| EIP 名称/占用核对 | ListPublicips | GET `/v1/{project_id}/publicips`（VPC 端点） | public_ip_address/id 过滤 | `publicips[]`（id,public_ip_address,status） | EIP 数量核对（配合 publicIp 配额） | **200 ✓** 20:15:54（首条 124.70.29.6/ACTIVE） |
| ECS 名称冲突 | ListCloudServers | GET `/v1.1/{project_id}/cloudservers/detail?name=<name>`（**name 模糊匹配**）；limit ≤100 | **有 name 参数** → 服务端过滤 | `servers[]`（id,name,status）；顶层键 servers、request_id | **失败**：已存在同名服务器；**未知**：请求失败 | **200 ✓** 20:15:55：`name=hermes` → `need-fss-84169368-hermes`（SHUTOFF），**与 P0 基线的历史 Hermes ECS 记录完全吻合** |

**与 P0 只读基线的衔接（重要口径说明）**：
- P0 基线（[需求闭环计划.md](需求闭环计划.md) L48，2026-11-30 19:20 首轮）：cn-north-4 有 **ECS 41 / VPC 44 / 安全组 201 / EIP 62**；历史资源：Hermes ECS `need-fss-84169368-hermes`、VPC `hermes-agent-cgea-vpc`（172.16.0.0/16）、ACTIVE 子网 `hermes-agent-cgea-subnet`（172.16.1.0/24）、路由表 `rtb-hermes-agent-idbc-vpc`；结论「本次 7 项计划资源无直接名称/地址冲突，172.16/16 复用密度高需架构审查」。
- 本次实测（20:14–20:16，配额 API 实时数）：vpc used=40、subnet used=41、securityGroup used=244、securityGroupRule used=2123、publicIp used=61、ECS instances used=40。与 P0 有偏差：**RMS 只读清单是聚合快照、有滞后且口径不同（RMS 全账号线 vs 配额接口同项目实时计数）**。
- **衔接规则**：预检判定一律以**本次 API 实时返回**为准；P0 基线仅作静态历史对照（尤其历史 Hermes 资源名单与 172.16/16 复用风险提示），冲突判定不得引用滞后快照。本次 `name=hermes` 实测命中历史 ECS，证明名称核对接口可用且与 P0 记录一致。

---

## 2. cloudapi.js 侧预检函数签名设计（仅设计，不改代码）

沿用现有工厂 `createCloudApi({ getCredentials, region, projectId, fetchImpl, now, timeoutMs })` 与统一返回契约 `{ok:true,…} / {ok:false,error:{code,message}}`。所有预检函数签名均为**异步**，且一律只读（GET）；在返回体上增加三态判定字段，供引擎落证据：

```js
// —— 三态结果结构（新增，贯穿所有预检函数）——
// status: 'pass' | 'fail' | 'unknown'；unknown 时必须带 reason，引擎据此阻断
// { ok:true, status:'pass'|'fail', item:'ecs_quota', evidence:{api, request_id, checked_at, summary}, ... }
// { ok:true, status:'unknown', item:'eps_list', reason:'HTTP_401:EPS.0003', ... }  // 请求完成但不可判定 → unknown，非 ok:false
// { ok:false, error:{code,message} }  // 通道级失败（无凭据/网络）→ 引擎归为 unknown 并阻断

async discoverProject(regionName)                      // 已有：GET /v3/projects?name=（实测 200）→ 缓存 projectId

async ecsLimits({ region, projectId })                // ECS ShowServerLimits：GET /v1/{pid}/cloudservers/limits
                                                       // → { status, need:{instances,cores,ramGB,floatingIps}, evidence.summary:{maxTotalInstances,totalInstancesUsed,...} }

async vpcQuotasV1({ region, projectId, types? })       // ListQuotas：GET /v1/{pid}/quotas[?type=vpc]（vpc 端点）
                                                       // types 缺省拉全量 19 类；→ { status, resources:[{type,used,quota}], evidence }

async vpcQuotasV3({ region, projectId })               // ShowQuota：GET /v3/{pid}/vpc/quotas（细分配额；vpc/virsubnet=-1 时标注 notOnline）

async imsImageQuota({ region })                        // ShowImageQuota：GET /v1/cloudimages/quota（无项目段）

async eipBandwidthLimits({ region, projectId })        // ListBandwidthsLimit：GET /v3/{pid}/eip/eip-bandwidth-limits
                                                       // → 判定所选带宽 size ∈ [min,max] 且 charge_mode 匹配

async flavorSellable({ region, projectId, flavorId, azId, sellMode })   // ListFlavors + ListFlavorSellPolicies 二段：
                                                       // ① GET /v1/{pid}/cloudservers/flavors?availability_zone={az} 确认 flavor 存在
                                                       // ② GET /v1/{pid}/cloudservers/flavor-sell-policies?flavor_id=&availability_zone_id=&sell_mode=&sell_status=available
                                                       // → status:'fail' 当 sellout 或无策略；两段任一失败 → unknown

async imageUsable({ region, imageId, flavorId? })      // ListImages：GET /v2/cloudimages?id={imageId}&__isregistered=true
                                                       // 可选 &flavor_id={flavorId} 复核规格-镜像兼容；status=active 才算 pass

async listVpcsAll({ region, projectId })               // GET /v1/{pid}/vpcs?limit=2000 分页聚合 → [{id,name,cidr,status}]
async listSubnetsAll({ region, projectId, vpcId? })   // GET /v1/{pid}/subnets 分页聚合 → [{id,name,cidr,vpc_id,status}]
async listSecurityGroupsAll({ region, projectId })     // GET /v1/{pid}/security-groups 分页聚合 → [{id,name,vpc_id}]
async listPublicipsAll({ region, projectId })         // GET /v1/{pid}/publicips 分页聚合 → [{id,public_ip_address,status}]
async listServersByName({ region, projectId, name })   // ListCloudServers：GET /v1.1/{pid}/cloudservers/detail?name=&limit=100 分页

async iamAuthProjects()                                // KeystoneListAuthProjects：GET /v3/auth/projects（凭据可访问范围核验）

// —— 聚合入口：一次预检的全景 ——
async runPrechecks({ region, projectId, plan })        // plan = {resources:[{type,count,name,cidr,flavorId,imageId,azId,bandwidthSize,…}]}
                                                       // 返回 { items:[{item,status,reason?,evidence}], allKnown, allPass }
```

**需新增于 createCloudApi 的传参**：`iamHost`（缺省 `https://iam.myhuaweicloud.com`）、`epsHost`（缺省 `https://eps.myhuaweicloud.com`，Token 通道接通前 epsXxx 函数返回 status:'unknown'，不得伪造）。

**与现有代码的差异修复点（后续开发任务处理，本轮不动代码）**：
- `ecsQuotas()` 路径 `/v1.1/{pid}/cloudservers/quotas` → 404，改用 `ecsLimits()`（/v1/{pid}/cloudservers/limits）。
- `epsList()` 缺域级 `X-Domain-Id` 上下文而 401、`status=ENABLED` 参数不合约（应传 1/2 或省略）→ 在域级上下文接通前返回 unknown（`EPS_DOMAIN_CONTEXT_REQUIRED`）。
- `bssPriceEstimate()` 不在本任务范围（报价已有独立通道），但预检证据与报价证据需同 config_version 绑定（见 §3）。

---

## 3. 五阶段流程挂接点与「未知→阻断」语义

### 3.1 挂接点（现有五阶段 plan → select → deliver → use → ops）

| 阶段 | 挂接点 | 行为 |
|---|---|---|
| plan（方案规划） | 不挂预检 | 只读阅读方案；费用与配额在选购阶段呈现（PL-02） |
| **select（资源选购）** | ① 参数变更 `engine.js` runValidate（config 更新后自动触发，见 engine.js:707）；② 询价 `quote`（每次报价前/后刷新预检，quota_result 事件 engine.js:798）；③ 显式 `solution_workbench action=validate`（面板「重新预检」按钮） | `runValidate` 前置调用 `cloud.runPrechecks(plan)`：15 项逐个三态判定；结果写 `c.validation.prechecks` 并落 `prechecks.json`（证据文件）。任一项 `unknown` → validation.ok=false，但 errors 使用 `*_UNKNOWN` 码（可重试），与 `*_FAIL`（确定性不足，不可重试）区分 |
| **deliver（部署交付）** | deploy 提交守卫（engine.js:833「守卫：配额/可售」；VALIDATION_FAILED 阻断重试 engine.js:903） | 守卫改为三重条件：`validation.ok && validation.real && prechecks.allKnown && prechecks.allPass`。**任一 unknown → 阻断提交**，提示「凭据/通道/权限不足导致预检未知，未知即不可部署（红线）」；不可把 unknown 视作通过 |
| use / ops | 不挂 | 交付后运维走 SK-07/08 |

**异步补填兼容（保留现有机制）**：engine.js `runValidate` 是同步函数（index.js:169 注释已声明），cloudapi 预检是异步。设计：`runValidate` 内先落 `c.validation = {ok:false, errors:[{code:'PRECHECKS_PENDING', …}], real:true, checkedAt}`，由 Skill 指导 Agent 调 `aishell__openapi_request`/预检工具后异步回填（与现有「Agent 走 openapi_request 后回填」模式一致）；回填完成后再次 `runValidate` 收口。**回填失败/超时即维持 unknown → 持续阻断**。

### 3.2 失败语义错误码（对齐现有 errors 结构）

| 错误码 | 触发 | 语义 | 可重试 |
|---|---|---|---|
| QUOTA_FAIL | used+需求 > quota | 配额不足，引导提工单，保留配置（SK-03 既有规则） | 工单后复检 |
| QUOTA_UNKNOWN | 配额接口非 200/字段缺失/未回填 | **未知即阻断**（红线） | 修复凭据/通道后重检 |
| SELLABILITY_FAIL | 规格售罄 / 镜像不可用 / 带宽超档 | 不可售，引导换规格/AZ/计费 | 换参后重检 |
| SELLABILITY_UNKNOWN | 可售性接口失败 | 阻断 | 重检 |
| EPS_UNKNOWN | EPS 401/无 Token 通道（当前现状） | 通用旧规则允许显式声明账号默认项目；对 Hermes 1.0.3，HCL 实际声明 `enterprise_project_id` 且默认 null，catalog 未开放该变量，故声明仅记录接受模板默认行为，不证明真实 EPS ID/权限/归属。V1.1 SK-04 要求查询/创建/选择并注入，声明分支与该 P0 要求有差距，须由产品裁决部署准入；Token 未接通时仍不得宣称 EPS 已核验。 | 接通 Host domain Token + 已授权 EPS 项目选择/注入契约后复测；不可将本例错误描述为“模板无变量” |
| IAM_UNKNOWN / IAM_FAIL | auth/projects 不含目标区域 / 权限接口失败 | 阻断 | 授权后重检 |
| NAME_CONFLICT / CIDR_CONFLICT | 同名资源或网段重叠（含跨 VPC 同段风险提示） | 失败，改名/改段 | 改参后重检 |
| CONFLICT_CHECK_UNKNOWN | 列表分页未拉全/请求失败 | 阻断 | 重检 |

### 3.3 证据留存格式（对齐 host-evidence.js）

`readHostDeploymentEvidence`（host-evidence.js:17）的既有读取面：`solution-manifest.json` + `.deployment.json` + `cost.json` + `plan.tfplan`，靠摘要（sha256）与 `configVersion` 绑定，只读结构化字段、不透出账号标识。预检证据沿用同一套形态：

```json
// <deploymentsRoot>/<session.id>/config-<configVersion>/prechecks.json（与 cost.json 同目录同生命周期）
{
  "precheck_version": 1,
  "session_id": "…", "solution_id": "…", "release_version": "…", "config_version": 3,
  "region": "cn-north-4", "project_id": "8966ec7b…71",
  "checked_at": "2026-11-30T20:15:30+08:00",
  "plan_digest": "sha256:…（与 template checksum 同法，防计划漂移）",
  "items": [
    { "item": "ecs_quota", "status": "pass",
      "api": "GET /v1/{pid}/cloudservers/limits", "http_status": 200, "request_id": "68ad6671…",
      "summary": { "maxTotalInstances": 200, "totalInstancesUsed": 40, "need": 7 },
      "verdict": "40+7 ≤ 200" },
    { "item": "eps_list", "status": "unknown", "reason": "HTTP_401:EPS.0003 Unauthorized user",
      "api": "GET /v1.0/enterprise-projects", "http_status": 401, "request_id": "97be4395…",
      "summary": null, "verdict": "unknown" }
  ],
  "all_known": false, "all_pass": false
}
```

**对齐方式**：
1. **同工作区、同 configVersion、同摘要绑定**——`prechecks.json` 的 `plan_digest` 与 manifest.checksum 同源，config 变更（configVersion+1）即整文件失效，杜绝旧证据放行新配置（与 cost.json 的 tf_hash 门禁同构）。
2. **只读扩展点**：`readHostDeploymentEvidence` 增读 `prechecks.json`（`fs.stat` 同款 catch 兜底），投影为 `{prechecks:{checkedAt, allKnown, allPass, unknownItems:[…], warnings:[…]}}`；`unknownItems` 非空时 warnings 追加「存在未知预检项，禁止部署」。**本轮不改 host-evidence.js**，仅约定字段。
3. **不透密**：evidence 只存 request_id/状态码/计数摘要，不存 Token/AK/SK/响应全文（TF-01 红线）；请求摘要 = 方法+路径（path 参数以 {pid} 掩码）+ 查询时间。

---

## 4. 当前工具/权限拿不到的项 → 外部依赖与待验证清单

| # | 项 | 现状证据 | 需要什么 |
|---|---|---|---|
| ED-1 | **EPS 全家族预检**（列表/详情/配额/支持服务/资源归属） | 实测 401 `EPS.0003 Unauthorized user`（20:14:37、20:15:25） | 官方契约：`X-Auth-Token` 可选，AK/SK 需 `X-Domain-Id` 域级鉴权；当前原生桥未注入 `X-Domain-Id`。需要 Host 侧提供域级上下文或 Token 获取通道（IAM `KeystoneCreateUserTokenByPassword` 等用户名密码流程），或产品层改为 Agent 经带 Token 的 DevKit 云通道（solution-load 既有能力）核对 EPS。接通前该检查项恒为 EPS_UNKNOWN → 阻断 |
| ED-2 | **EPS 资源归属精确查询**（ShowResourceBindEnterpriseProject，POST） | 契约核实；本会话只读模式仅验 GET + 同族 401 | 除 ED-1 外还需确认只读权限模式对「语义只读的 POST」的放行策略；过渡用 VPC/ECS/IMS 列表 `enterprise_project_id` 过滤替代 |
| ED-3 | **IAM 委托/授权记录核验**（ListAgencies、ListProjectPermissionsForAgency、CheckXxxPermissionForAgency、ShowDomainRoleAssignments） | 契约核实；需 Security Administrator 级 Token + domain_id，本会话无此通道 | 高权限管理 Token 或改由运维侧预配并出具授权证明；接通前以「目标服务只读 API 实测 200」作事实降级判定 |
| ED-4 | **EIP 可用数 CountEipAvailableResources**（POST /v3/{pid}/eip/resources/available） | 契约核实；未实测 | 写侧通道验证（语义只读 POST）；过渡用 publicIp 配额（已实测）近似 |
| ED-5 | EVS 磁盘配额 | 未在映射范围实测 | 方案若含独立数据盘需补映射（GET EVS os-quota-sets） |
| ED-6 | ECS ListServerAzInfo | 契约核实、未单独实测 | 低风险（AZ 已由 ListFlavors 参数覆盖），联调时补测 |
| ED-7 | IMS 私有/共享/市场镜像可售细节、BSS 询价字段联调 | 未在本任务范围 | 各归其 P1/P2 工作包 |

**未验证标注原则**：上表所有项在插件中一律先落 `status:'unknown'`；**禁止**用估算、缓存或 Mock 顶替（产品红线）。

---

## 5. 实测证据附录（全部 GET，2026-11-30，Asia/Shanghai）

| # | 请求（方法+路径，pid 掩码） | 时间 (CST) | HTTP | request_id / 关键返回 |
|---|---|---|---|---|
| 1 | GET `iam.myhuaweicloud.com/v3/projects?name=cn-north-4` | 20:14:38 | 200 | projects[0].id=8966ec7b…71，enabled=true |
| 2 | GET `eps.myhuaweicloud.com/v1.0/enterprise-projects?limit=2&status=1` | 20:14:37 / 20:15:25 | **401** | `EPS.0003 Unauthorized user`，request_id 23f1a4fb… / 97be4395… |
| 3 | GET `eps.myhuaweicloud.com/v1.0/enterprise-projects/quotas` | 20:15:01 | **401** | 同上（bdfcb7e5…） |
| 4 | GET `ecs.cn-north-4…/v1/{pid}/cloudservers/limits` | 20:14:38 | 200 | maxTotalInstances=200/used=40；cores=3001/203；floatingIps=10/0（request_id 68ad6671…） |
| 5 | GET `ecs.cn-north-4…/v1.1/{pid}/cloudservers/quotas` | 20:14:38 | **404** | 路径不存在（现有代码缺陷） |
| 6 | GET `ecs.cn-north-4…/v1/{pid}/cloudservers/flavors?availability_zone=cn-north-4a&limit=2` | 20:15:30 | 200 | flavors[0]=ac7.2xlarge.2（8 vCPU）；顶层键 flavors、page_info |
| 7 | GET `ecs.cn-north-4…/v1/{pid}/cloudservers/flavor-sell-policies?limit=1&sell_status=available` | 20:15:27 | 200 | sell_policies[0]=c6.2xlarge.2/spot/available；顶层键 count、sell_policies |
| 8 | GET `ecs.cn-north-4…/v1.1/{pid}/cloudservers/detail?name=hermes&limit=5` | 20:15:55 | 200 | 命中 `need-fss-84169368-hermes`（SHUTOFF），与 P0 基线吻合 |
| 9 | GET `vpc.cn-north-4…/v1/{pid}/quotas` | 20:15:00 | 200 | 19 类：vpc 200/40、subnet 100/41、securityGroup 300/244、securityGroupRule 5000/2123、publicIp 300/61、shareBandwidth 5/0、shareBandwidthIP 20/0、loadbalancer 50/0、vpngw 2/0 等 |
| 10 | GET `vpc.cn-north-4…/v3/{pid}/vpc/quotas` | 20:15:00 | 200 | vpc=200、security_group=300、virsubnet=-1（未上线→回退 v1）、peering=50；request_id d5ae8281… |
| 11 | GET `vpc.cn-north-4…/v3/{pid}/eip/eip-bandwidth-limits` | 20:15:25 | 200 | bandwidth：1–2000；traffic：1–300；顶层键 eip_bandwidth_limits、page_info |
| 12 | GET `vpc.cn-north-4…/v1/{pid}/vpcs?limit=2` | 20:15:53 | 200 | vpcs[0]=vpc-中转1（10.1.0.0/24，OK） |
| 13 | GET `vpc.cn-north-4…/v1/{pid}/subnets?limit=2` | 20:15:54 | 200 | subnets[0]=jiuwenswarm-subnet（172.16.1.0/24，ACTIVE；vpc_id e97d8f74…） |
| 14 | GET `vpc.cn-north-4…/v1/{pid}/security-groups?limit=2` | 20:15:54 | 200 | security_groups[0]=nacos-ecs-demo-sg |
| 15 | GET `vpc.cn-north-4…/v1/{pid}/publicips?limit=2` | 20:15:54 | 200 | publicips[0]=124.70.29.6（ACTIVE） |
| 16 | GET `ims.cn-north-4…/v1/cloudimages/quota` | 20:15:01 | 200 | `{"quotas":{"resources":[{"type":"image","used":14,"quota":200,"min":0,"max":5000}]}}` |
| 17 | GET `ims.cn-north-4…/v2/cloudimages?__imagetype=gold&__isregistered=true&limit=2` | 20:15:30 | 200 | images[0]=Huawei Cloud EulerOS 3.0 x86 64bit…（active） |
| 18 | GET `iam.myhuaweicloud.com/v3/auth/projects` | 20:15:30 | 200 | projects：cn-south-4、cn-east-4…（当前凭据可访问范围） |

> 环境说明：上述请求均经本会话 `aishell__openapi_request`（AK/SK SDK-HMAC-SHA256 签名）发出；会话华为云权限为**只读**，仅 GET。project_id 均以 `8966ec7b…71` 指代（cn-north-4）。

---

*产出边界声明：本文件是 P3 工作包的映射与设计文档；未修改任何插件代码，未写入 docs/ 之外任何目录，未发布，未触发任何云写操作。EPS/IAM 高权限通道列为外部依赖（§4），接通前对应预检项按「未知→阻断」处理。*
