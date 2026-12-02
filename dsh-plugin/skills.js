// skills.js — 解决方案实践工作台·公共业务 Skills（10 个，对齐产品设计文档 §9 SK-01~SK-09）。
// 映射：SK-01 solution-load；SK-02 terraform-load + solution-planning；SK-03 resource-selection；
//      SK-04 enterprise-project；SK-05 solution-deploy；SK-06 solution-delivery；SK-07 solution-management；
//      SK-08 solution-operations；SK-09 solution-uninstall。
// 本期不注册：terraform-generate / solution-design（固定方案不开放生成，动态方案为后续规划）、
//      solution-persistence（持久化语义由引擎与 OBS 通道承担，不单列公共 Skill）。
// 入口：registerWorkbenchSkills(ctx)（Host 半 apply 内调用；ctx.skills 经注入获取）。
// 校验契约（dsh-skill）：name kebab-case；description/content 非空字符串；同层同名先注册者胜。
const RED_LINE = `- AI 不得编造或修改价格：报价一律以引擎（solution_workbench action=quote）或真实询价接口返回为准，失败时如实说明，不虚构数字。
- 固定方案不得增删云产品或修改资源拓扑，只能调整模板 Schema 白名单内的参数。
- 购买、部署、创建企业项目、启停、扩容、卸载等真实资源写操作，必须先向客户展示操作内容与影响，取得明确同意后再执行（confirm/agree 仅在客户同意后传入）。
- 不采集模型 API Key、数据库密码、原始对话等密钥与敏感数据；应用密钥在应用自身界面配置。`;

const SK = {
  'solution-load': {
    description: '资产加载与身份上下文（SK-01）：随插件注册加载公共 Skills，按已发布资产注入方案专属 Skill，用 DevKit 云通道核对账号、区域、IAM 项目及权限。',
    whenToUse: '会话开始、入口 URL 携带方案标识与版本、需要确认部署身份/区域/权限，或客户询问当前账号与可用方案时。',
    content: `# solution-load：资产加载与身份上下文（SK-01）

职责：确认公共 Skills 加载、按已发布资产注入方案专属 Skill，并用 DevKit 云通道核对账号、区域、IAM 项目与权限，为全流程建立可信身份与资产上下文。

## 处理流程

1. 公共 Skills 加载：本组 Skills 随插件注册（registerWorkbenchSkills）注入，覆盖 solution-load / terraform-load / solution-planning / resource-selection / enterprise-project / solution-deploy / solution-delivery / solution-management / solution-operations / solution-uninstall 十项；模型不重复注册、不改写。
2. 入口解析：客户经含参 URL 进入（如 /deploy?solutionId=dify&version=1.0.0）时提取方案标识与版本；仅允许加载已发布合法版本，缺版本时解析当前发布版本。
3. 资产加载：调用 \`solution_workbench action=entry\`（solutionId）初始化工作台；标识非法、方案缺失、已下线或无权限时引擎拒绝，如实转述错误码，不擅自替换方案或版本。
4. 专属 Skill 注入：发布资产携带 skill_refs 时随版本注入方案专属 Skill；无专属 Skill 时明确告知"仅公共 Skills"，说明能力边界。
5. 账号上下文：调用 \`aishell__auth\` 获取账号 ID/名称与项目列表——项目名即区域，区域级 API 需用对应 project_id。
6. IAM 项目与权限核对：需要细粒度权限结论时用 \`aishell__openapi_request\`（GET）查询 IAM 项目与权限相关接口；本阶段只做只读查询。
7. 资源基线：调用 \`aishell__list_existing_resources\`（summary 模式）取得账号既有资源概览与余额，作为后续复用/新建/避让判断的事实基础。
8. 区域核对：涉及区域能力疑问时用 \`aishell__apiexplorer\`（regions=true）确认目标服务在该区域的可用性与项目 ID。
9. 面板唤醒：资产与身份就绪后调用 \`solution_panel action=open\`；普通问答不唤醒右侧面板。
10. 上下文同步：把已加载方案（标识/版本/名称）、账号、区域、权限覆盖范围同步给客户，随后进入 terraform-load 解析模板。

## 输入输出规范

### 输入

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| solutionId | string | 是 | entry：方案标识（如 sol-dsh），来自入口 URL 或客户口述 |
| version | string | 否 | 指定发布版本；缺省用当前发布版本 |
| sessionId | string | 否 | 目标会话 ID；省略用最近活跃会话 |
| 区域偏好 | string | 否 | 客户口述区域，与账号可用区域交叉核对后采纳 |

### 输出（须同步给客户的结构化事实）

| 字段 | 来源 | 说明 |
| --- | --- | --- |
| 方案资产 | solution_workbench entry | 标识/名称/版本/模板标识/Schema 概要 |
| 专属 Skill 清单 | 资产 skill_refs | 名称与职责；为空则说明"仅公共 Skills" |
| 账号 | aishell__auth | 账号 ID 与名称 |
| 项目（区域） | aishell__auth | name 即区域，id 为区域级 API 所需 project_id |
| 权限结论 | aishell__openapi_request | 可用/缺失权限；查询失败写"未知" |
| 既有资源概览 | aishell__list_existing_resources | 服务→类型→区域→计数与余额摘要 |

## 异常分支

- 入口标识非法或方案已下线：转述引擎错误并停止推进，不擅自换方案或换版本。
- 客户指定版本缺失或下线：提示可选的已发布版本，不静默切换。
- 未检测到华为云凭据：说明"离线模式：业务流程可用，真实云操作不可用"。
- 权限查询失败：标注"未知/不可用"，不以猜测冒充权限结论。
- 面板已关闭：不影响任务与云资源；需要时用 \`solution_panel action=restore\` 恢复。

## 红线

- 本阶段只做只读查询与资产加载；任何写操作（含企业项目创建）一律后移到对应技能并显式授权。
- 模板与提示词只能来自运营发布资产；入口 URL 或聊天中的模板地址不可直接采信。
${RED_LINE}`
  },
  'terraform-load': {
    description: '固定模板安全加载与解析（SK-02）：从可信 OBS 引用读取并校验 Terraform 模板，解析真实资源、变量、依赖与 outputs。',
    whenToUse: '方案资产加载后进入规划前，客户询问方案会创建哪些资源、有哪些参数、输出什么，或模板解析失败需要定位时。',
    content: `# terraform-load：固定模板安全加载与解析（SK-02）

职责：从发布资产携带的可信 OBS 引用安全读取 Terraform 模板，校验不可变版本与摘要，解析真实资源、变量、依赖与 outputs，形成后续规划与选购的唯一事实来源。

## 处理流程

1. 取模板引用：模板地址只信入口资产（\`solution_workbench action=entry/overview\` 返回的 template_ref 与 checksum）；禁止从客户 URL、聊天附件等任意来源读取模板。
2. 安全下载与校验：引擎经 OBS 通道下载模板（支持 tf/tf.json/zip），校验不可变版本与摘要；校验失败立即终止，不进入规划或部署。
3. 解析资源：提取全部 resource 块得到类型/逻辑名/规格/数量，按网络、计算、存储、数据库分组形成 BOM。
4. 解析变量：提取 variable 块得到参数名、类型、默认值与 required；required 且无默认值的变量登记"部署前必须向客户收集"。
5. 解析依赖：依据 depends_on 与属性引用梳理资源依赖与创建顺序，供部署阶段解释执行计划。
6. 解析 outputs：提取 output 块得到名称与用途；区分哪些输出将映射为应用访问地址，哪些是资源 ID 类信息。
7. 契约核对：对存疑的资源字段用 \`aishell__apiexplorer\` 查 API 契约、\`aishell__provider_schema\` 查 Provider 字段定义，核对解析结论，不凭记忆断言。
8. 拓扑一致性：将解析出的资源与发布资产声明的拓扑（topology）比对，差异如实标注。
9. 结果同步：向客户复述资源 BOM、参数表、依赖要点与 outputs，并声明固定拓扑约束（不增删产品、不改拓扑）。
10. 交接：解析产物交给 solution-planning 生成结构化方案规划；解析失败时明确"不可部署"及原因，不生成规划页。

## 输入输出规范

### 输入

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| solutionId | string | 是 | 已完成 entry 的方案标识 |
| template_ref | 资产字段 | 是 | 发布资产携带的可信 OBS 模板引用 |
| checksum | 资产字段 | 是 | 不可变版本摘要，用于校验 |
| 模板文本 | string | 否 | 引擎已持有时直接解析，不重复下载 |

### 输出

| 字段 | 说明 |
| --- | --- |
| 资源 BOM | 类型/逻辑名/规格/数量，按网络/计算/存储/数据库分组 |
| 变量表 | 参数名/类型/默认值/required；后续表单白名单来源 |
| 依赖图 | 资源引用关系与创建顺序要点 |
| outputs 表 | 输出名/用途/是否映射应用访问地址 |
| 校验结论 | 版本与摘要校验结果；失败原因与错误码 |

## 异常分支

- 模板缺失、无权或校验失败：明确"不可部署"，保留错误码，不做任何资源操作。
- required 变量无默认值：登记待收集项，不擅自填值。
- 解析结果与资产声明不一致：如实上报差异；固定拓扑不因解析被改写。
- 先区分模板 HCL 与发布 Schema：Schema 未列出变量不等于 Terraform 模板没有变量。若 HCL 声明 enterprise_project_id 但 release Schema 未开放，明确提示“模板有变量，但当前工作台未开放企业项目选择/注入”，并按 HCL 默认值说明实际行为。

## 红线

- 模板唯一合法来源是运营发布资产；客户提供的 Terraform 文本只能分析，不能进入部署通道。
- 解析结论必须来自真实模板内容；字段缺失就标"待确认"，不虚构补齐。
${RED_LINE}`
  },
  'solution-planning': {
    description: '方案规划生成（SK-02 续）：按 SolutionDefinition 固定 JSON Schema 组装元数据、拓扑、BOM、参数、交付定义与模板版本；AI 仅补充方案介绍与设计说明。',
    whenToUse: '模板解析完成需要生成或刷新规划页，或客户询问方案介绍、架构设计说明、默认配置时。',
    content: `# solution-planning：方案规划生成（SK-02 续）

职责：把模板解析产物按固定 JSON Schema（SolutionDefinition）组装为方案规划——元数据、拓扑、BOM、参数、交付定义、模板版本六段齐全；AI 仅补充方案介绍与设计说明两处自由文本。

## 处理流程

1. 读取解析产物：资源 BOM、变量表（默认值/required）、依赖图、outputs、模板版本与摘要（来自 terraform-load）。
2. 组装元数据：方案名称、简介、方案标识、版本、支持区域——全部取自发布资产，不自造。
3. 组装拓扑：按解析出的资源与依赖分层绘制节点与连接（入口→网络→计算→数据），与模板保持一致。
4. 组装 BOM：逐资源列出类型/名称/规格/数量；规格取变量默认值或模板字面量，不自定规格。
5. 组装参数表：paramSchema 即变量约束（label/options/default/required），是后续资源选购表单的唯一来源。
6. 组装交付定义：outputs 映射（访问地址、初始化入口）与交付说明；纯资源方案声明"无应用访问地址"。
7. 登记模板版本：templateId/版本/摘要；报价与部署授权均绑定该版本。
8. AI 补充介绍与设计说明：方案介绍（description）与架构设计说明（设计依据、可用性与成本取舍）基于解析事实撰写；缺失信息标"待确认"。
9. 面板渲染：调用 \`solution_workbench action=overview\` 获取规划视图，\`solution_panel action=open\` 唤醒规划页（规划成功自动进入 plan 阶段）。
10. 阶段交接：客户确认默认配置后进入 resource-selection；后续参数调整只走 config 通道，不回改本页结构化字段。

## 输入输出规范

### 输入

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| 解析产物 | 对象 | 是 | terraform-load 输出的 BOM/变量/依赖/outputs |
| 资产元数据 | 对象 | 是 | 名称/简介/区域/版本，来自发布资产 |
| sessionId | string | 否 | 目标会话；省略用最近活跃会话 |

### 输出（SolutionDefinition 固定字段）

| 字段 | 说明 |
| --- | --- |
| 元数据 | 方案名称/简介/方案标识/版本/支持区域 |
| topology | 架构节点与连接关系，与模板一致 |
| BOM | 云资源清单：类型/名称/规格/数量 |
| 参数 | paramSchema：label/options/default/required |
| 交付定义 | outputs 映射与初始化说明；纯资源方案声明无地址 |
| 模板版本 | templateId/版本/摘要 |

## 异常分支

- 字段缺失：标"待确认"并说明影响，不虚构补齐。
- 解析失败未恢复：不生成规划页，明确"不可部署"。
- 客户要求改拓扑：拒绝并解释固定模板约束；可调整项见参数表。
- 历史入口恢复：\`solution_workbench action=sessions\` 查原会话或实例；新部署一律创建独立草稿。

## 红线

- 六段结构化字段与模板解析结果同源；AI 自由文本仅限方案介绍与设计说明。
- 规划页不出现价格结论：费用在资源选购阶段经询价取得。
${RED_LINE}`
  },
  'resource-selection': {
    description: '资源选购（SK-03）：从模板约束生成参数表单，调用规格、询价、配额工具并同步结构化结果；失败不得虚构。',
    whenToUse: '客户调整规格/配置/数量/计费，询问费用或配额，或进入资源选购阶段时。',
    content: `# resource-selection：资源选购与询价配额（SK-03）

职责：以模板变量约束为唯一参数边界生成选购表单，调用规格、询价、配额工具取得结构化结果并同步面板与客户；失败不得虚构。

## 处理流程

1. 读取参数边界：\`solution_workbench action=overview\` 返回模板 Schema（label/options/default）；表单与对话共用同一份配置。
2. 参数调整：客户在白名单内选值 → \`solution_workbench action=config\`（key/value）；白名单外的值被引擎拒绝且原配置不变，如实转述拒绝原因，不绕过不重试。
3. 规格核对：涉及云服务器规格/镜像时调用 \`aishell__lookup_specs\`（region + availability_zone）核对区域在售规格与镜像最低要求，防止选到该区域不出售的规格。
4. 询价：\`solution_workbench action=quote\`；真实环境经 \`aishell__openapi_request\` 走 BSS 询价接口（POST /v2.0/orders/price）或引擎 BSS 适配器；模拟环境报价必须标注"引擎估算"。
5. 配额/可售/归属预检（红线：未知即阻断，禁止估算或缓存顶替）：固定方案用 \`solution_workbench action=precheck\`（plan 传资源清单：ecs{count,flavorId,coresPer,ramGBPer,imageName,name,sellMode}、vpc/subnet/securityGroup{count,name,cidr,ruleCount}、eip{count,bandwidthSize,chargeMode}）。只有 HCL 未指定 EPS ID、当前发布参数通道未开放 EPS 配置，且客户明确接受 Terraform 实际默认值时才传 epsAcknowledged=true；声明不等于实际 EPS ID/权限核验。预检结果三态落 prechecks.json；随后 \`solution_workbench action=validate\` 刷新校验，PRECHECKS_REQUIRED/STALE/UNKNOWN/FAIL 均阻断部署。预检通道不可用的项如实标 unknown，不猜、不冒充。
6. 余额与既有资源：\`aishell__list_existing_resources\` 取余额/代金券与既有资源清单（summary 先行再按服务钻取），评估复用与避让。
7. IaC 通道报价：走 Terraform 部署时先 \`aishell__terraform_plan\` 保存计划，再 \`aishell__price_resources\` 按计划逐资源报价；无法定价的资源如实列为 UNPRICED 并说明原因。
8. 结果同步：逐项费用明细+合计、计费周期与用量项、配额结论同步客户，\`solution_panel action=update\` 刷新面板。
9. 失效规则：参数一变旧报价即失效；报价过期同样必须重新询价后才可部署。
10. 配额不足处理：禁止提交、保留配置、引导提交华为云工单并支持复检；不自动降配、不谎报"可用"。

## 输入输出规范

### 输入

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| key / value | string | 是 | config：参数名与值（须在 Schema 白名单内） |
| region | string | 条件 | 询价/规格/配额所在区域（默认方案区域） |
| availability_zone | string | 条件 | lookup_specs 核对规格所需可用区 |

### 输出

| 字段 | 说明 |
| --- | --- |
| 配置快照 | 当前全部参数与来源（对话/表单同源） |
| 报价 | 逐项明细+合计+币种+周期；状态 valid / stale |
| 配额结论 | 各资源类型余量；不足项与工单建议 |
| 规格核对 | 区域在售规格/镜像是否满足所选配置 |
| 余额摘要 | 余额与代金券金额及有效期 |
| 既有资源 | 可复用/需避让的既有资源清单 |

## 异常分支

- 询价失败：明确"询价失败/不可用"，禁止编造或沿用旧数；无有效报价时部署守卫直接拒绝。
- 配额接口失败：标注"未知"，不默认"充足"。
- 参数被拒：保持原配置，向客户说明允许范围。
- 报价过期或参数变化：重新询价后才可进入部署。
- 区域无在售规格：如实告知并给出可选区域或规格，不替客户默认切换。

## 红线

- 价格与配额数字只能来自工具返回；不心算、不预估、不四舍五入。
- 模拟报价必须标注"模拟/估算"，与真实报价严格区分口径。
${RED_LINE}`
  },
  'enterprise-project': {
    description: '企业项目与资源归属（SK-04）：查询/创建 EPS、校验配额与权限；按已发布 Schema/Host 参数通道决定能否注入项目 ID，并核对资源支持度、标签及归属。',
    whenToUse: '部署前确定资源归属（新建或复用企业项目）、询问企业项目/资源归属，或需核对资源是否归本实例所有时。',
    content: `# enterprise-project：企业项目与资源归属（SK-04）

职责：为部署确定企业项目归属——查询/创建 EPS、校验配额与权限；核对 HCL 变量、发布 Schema 和 Host 参数文件后，才判断能否把项目 ID 注入模板，并核对各资源的企业项目支持度、标签与归属关系。

## 处理流程

1. 查询既有 EPS：\`aishell__openapi_request\`（GET https://eps.myhuaweicloud.com/v1.0/enterprise-projects?status=ENABLED）列出可用项目（id/name/status）。
2. 归属决策：默认为本方案新建专用企业项目；客户明确选择已有项目时，区分共享资源并显式标记为引用（referenced）而非本实例所有。
3. 创建授权：新建 EPS 是真实写操作——先向客户展示名称/用途/影响，取得明确同意后再经 \`aishell__openapi_request\`（POST 企业项目创建接口）执行；失败不静默落到 default 项目。
4. 配额与权限校验：用 \`aishell__openapi_request\` 只读查询企业项目配额与账号在该项目下的权限；不足或缺失如实上报。
5. 注入前核对发布契约：只有 \`enterprise_project_id\` 同时存在于已发布参数 Schema/config 和 Host 变量文件，才可说工作台能够注入所选项目 ID。若 HCL 声明该变量但 catalog 未开放，明确说明“模板有变量，但当前工作台未开放企业项目选择/注入”；读取 HCL 的真实默认值（例如 \`null\`）并说明账号默认项目行为，不得说模板没有变量，也不得声称可用 \`action=config\` 绕过白名单。
6. 支持度核对：逐资源核对是否支持企业项目字段（\`aishell__apiexplorer\` 查资源契约）；不支持的资源通过资源栈记录、资源 ID 与标签补充关联，列入例外清单。
7. 标签与归属：核对资源标签规则与归属（owned / referenced）；外部创建或迁入资源分开显示，不混入本实例清单。
8. 结果记录与同步：把 EPS ID、归属关系、例外资源清单同步客户并 \`solution_panel action=update\` 刷新面板，供部署与卸载阶段引用。
9. 边界提醒：企业项目帮助分组，但不单独作为卸载或归属授权依据（见红线）。

## 输入输出规范

### 输入

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| enterpriseProjectId | string | 条件 | 复用已有项目时提供（客户明确选择） |
| 新项目名称 | string | 条件 | 新建时的建议名称（用途-方案-实例可辨识） |
| solutionId | string | 是 | 当前方案（决定变量映射与例外清单） |

### 输出

| 字段 | 说明 |
| --- | --- |
| EPS 清单 | 既有项目 id/name/status |
| 选定项目 | 新建或复用的 EPS ID 与决策依据 |
| 注入结果 | enterprise_project_id 是否成功写入配置 |
| 例外清单 | 不支持企业项目的资源及补充关联方式 |
| 归属标记 | owned / referenced 资源分列 |

## 异常分支

- 创建失败：保留原状并上报错误；不静默使用 default 项目。
- 模板无企业项目变量：以 HCL 事实说明不支持模板变量注入。
- 模板有变量但发布 Schema 未开放：明确说明工作台当前无法选择/注入企业项目；EPS Token 不可用时，客户确认默认项目只形成“未核验范围”的声明记录，不能描述为已验证 EPS ID、权限或实际资源归属。
- 权限不足：列出缺失权限，引导客户在控制台授权或提工单。
- 同项目多实例：分别列出，不合并归属。

## 红线

- 新建/修改/停用企业项目都是写操作，必须显式授权后执行；查询除外。
- 企业项目不能单独作为卸载或归属授权依据：归属以实例资源清单与资源栈交叉核对为准。
${RED_LINE}`
  },
  'solution-deploy': {
    description: '部署授权与执行（SK-05）：复用 DevKit IaC 或 RFS 能力，创建栈与执行计划、确认授权、提交部署并查询事件；记录 task/stack。',
    whenToUse: '客户确认方案要求部署、询问部署进度/事件，或部署失败需要诊断与重试时。',
    content: `# solution-deploy：部署授权与执行（SK-05）

职责：将固定发布版交给 AI Shell 原生 Terraform 工具链完成真实设计校验、执行计划与按计划询价；授权后由宿主审批闸门执行 apply，并将真实状态交还工作台。插件内模拟部署工具只服务历史模拟数据，不能执行真实云部署。

## 处理流程

1. 确认身份、目标区域、企业项目、权限和真实配额；未知项标记为未知，未通过则暂停。
2. 调用 \`solution_workbench action=workspace\` 获取会话/版本/配置隔离的路径；先以该路径调用 \`aishell__create_deployment\`，成功后调用 \`solution_workbench action=prepare\`。准备工具会核对发布摘要并拒绝非原生部署目录。
3. 按序调用 \`aishell__terraform_install\`、\`aishell__terraform_init\`、\`aishell__validate_design\`、\`aishell__terraform_plan\`、\`aishell__price_resources\`。必要时调用 \`aishell__lookup_specs\` 核实区域/可用区规格。每一步都必须检查工具实际结果，不能把“工具调用成功”当作云资源创建成功。
   - 校验结果必须检查结构化字段：\`summary.validation=skipped\`、\`verified=false\` 或仅有预检告警均不算 Terraform 校验通过。遇到 Provider 探测/路径误判时，不改模板、CLI 配置或 Host 文件；使用同一工作区已安装的 Terraform 执行只读 \`terraform validate -json\`（记录 exit code 和 diagnostics），必要时再运行普通 \`terraform validate\` 留取人类可读诊断。不能运行时将校验标为阻塞，禁止把 skipped 改写成通过。
4. 报告计划中的每项 create/update/replace/destroy、安全组开放端口、设计告警、真实月度费用、未计价资源及原因。逐项核对 plan 资源和报价结果；结构化报价漏掉内嵌磁盘或返回空 \`unpriced\` 列表但文字指出有未计价项时，必须按未计价记录，不能把工具小计称为总价。计划与成本由宿主工具写入同一工作区，任何模板变化均需重做 plan 和报价。
5. 当 \`previewOnly=true\` 时，只允许只读规划、询价与问题定位；禁止 apply。正式版本还须完成真实配额/IAM 检查、EPS 参数映射和用户对本次变更及费用的明确授权。
6. 正式版在客户明确同意后调用 \`aishell__terraform_apply\`。保留 AI Shell 原生读写权限门禁、审批和 plan/cost/design/hash 检查，不在插件里直调 apply 或云写 API。
7. apply 后调用 \`aishell__terraform_state\` 读取真实资源和 outputs；失败时读取真实任务/状态并保留现场，不以模拟 \`solution_deploy\` 重试。
8. 执行路径、实例索引、OBS 恢复和真实销毁尚未闭环时，不宣称工作台交付/卸载完成；如实给出宿主 Terraform 工作区路径和下一步。

## 输入输出规范

### 输入

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| confirm | boolean | 是 | submit：客户明确同意配置与费用后传 true |
| sessionId | string | 否 | 目标会话；省略用最近活跃会话 |
| repairKey | string | 条件 | retry/decline：修复授权卡 key |
| deployment | string | 条件 | IaC 通道：部署工作区目录路径 |

### 输出

| 字段 | 说明 |
| --- | --- |
| task | 任务 ID、状态、当前步骤与事件流 |
| stack | 资源栈 ID 与执行计划标识 |
| 实例 | 部署成功创建的实例（进实例索引） |
| 失败卡 | failCode / failMessage / repair（可恢复时给出 repairKey） |

## 异常分支

- 无有效报价或校验未过：拒绝提交并说明缺项。
- 执行中退出：以 AI Shell 工作区的真实 Terraform state 与宿主操作记录恢复，不从聊天记录猜测进度。
- 部分失败残留：保留现场供诊断，授权后才清理。
- 计划失效（配置被改）：重新 plan、询价与授权，不用旧计划执行。

## 红线

- apply 前必须完成"展示 plan 与报价→取得本次明确同意"两步；replace/destroy 类变更要点名资源与数据风险。
- 提交后配置锁定：改动需回到资源选购重新走报价与授权。
${RED_LINE}`
  },
  'solution-delivery': {
    description: '应用交付（SK-06）：解析部署输出并做健康检查，取得真实访问方式与初始化引导；无输出明确提示。',
    whenToUse: '部署成功后客户询问如何访问/使用应用、需要交付说明，或健康检查异常需如实上报时。',
    content: `# solution-delivery：交付输出与健康检查（SK-06）

职责：部署成功后解析 RFS/Terraform outputs 与真实资源状态，生成应用访问方式与初始化引导；纯资源方案明确提示"无访问地址"，未交付不伪造。

## 处理流程

1. 取任务结果：\`solution_deploy action=status\`（IaC 通道用 \`aishell__terraform_state\` 读 outputs）确认任务成功并取得输出清单。
2. 解析 outputs：按方案交付定义映射——哪些输出是访问地址、端口、初始化入口；地址取真实输出值，不改写不拼接。
3. 实例登记核对：\`solution_instances action=get\`（id）查看实例 accessUrl 与状态；地址绑定当前实例，已卸载实例不提供地址。
4. 健康检查：用 \`aishell__openapi_request\` 查关键资源真实状态（ECS 运行态、EIP 绑定、端口可达性等）；异常如实展示，不伪造"健康"。
5. 使用引导：引导客户进入应用自身界面完成初始化与模型服务配置；应用 API Key 在应用内配置，工作台不收集。
6. 面板呈现：\`solution_panel action=open\` 打开部署交付/应用使用页；\`action=update\` 刷新交付信息。
7. 无输出分支：交付定义声明无应用地址的纯资源方案，明确提示"本方案无应用访问地址，交付物为云资源清单"，并给出资源核对入口（见 solution-management）。
8. 异常回退：任务实际失败或健康检查不通过时，回到 solution-deploy 诊断重试，不进入交付话术。
9. 交付后进入使用与运维：后续状态、监控与诊断走 solution-operations。

## 输入输出规范

### 输入

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| sessionId | string | 否 | 目标会话；省略用最近活跃会话 |
| id | string | 条件 | 实例 ID（跨会话查交付时用 get） |
| 输出清单 | 任务结果 | 是 | outputs 名称与真实值 |

### 输出

| 字段 | 说明 |
| --- | --- |
| 访问方式 | 地址/端口/入口，支持打开与复制 |
| 初始化引导 | 应用侧配置步骤说明（不含密钥收集） |
| 健康结论 | 各关键资源真实状态；异常项与建议 |
| 资源清单 | 实例拥有的资源 ID/类型/状态 |

## 异常分支

- outputs 为空且未声明纯资源：如实说明"未取得应用访问方式"，不编地址。
- 健康检查失败或无权限：标注"不可用/未知"，不以旧记录冒充实时状态。
- 任务实际失败：回 solution-deploy 诊断重试，不进入交付话术。
- 地址变更（资源重建）：以最新实例数据为准。

## 红线

- 访问地址只能来自真实 outputs/实例数据；未交付不得伪造地址。
- 初始化涉及密钥（API Key/数据库密码）时只给指引，不代填不采集。
${RED_LINE}`
  },
  'solution-management': {
    description: '实例发现与统管（SK-07）：读 OBS 实例索引，交叉查询 EPS、资源栈与云资源；同名消歧并重新唤醒运维面板。',
    whenToUse: '客户跨会话说"我之前部署了哪些方案""打开之前部署的实例"，或在统管列表定位与核对实例时。',
    content: `# solution-management：实例发现与统管（SK-07）

职责：以 OBS 实例索引为入口列出账号下可访问的方案实例，交叉查询 EPS、资源栈与云资源核对真实状态；同名实例消歧后重新唤醒对应运维面板。

## 处理流程

1. 实例索引：\`solution_instances action=list\`（支持按名称/状态/类型筛选）读实例清单；索引来自客户 OBS 业务记录，删除对话不影响实例。
2. 详情定位：\`solution_instances action=get\`（id）取实例详情——方案/版本、企业项目、区域、状态、资源数、部署时间、stack_id。
3. 云上交叉核对：\`aishell__list_existing_resources\`（detail 模式按 region/service 钻取）比对索引与真实资源；差异标记"待核查"，不以旧 OBS 记录冒充实时状态。
4. EPS 交叉查询：\`aishell__openapi_request\` 查企业项目核对归属与状态；不以企业项目数量代替方案数量，不能仅按项目名接管资源。
5. 资源栈核对：IaC 通道用 \`aishell__terraform_state\` 读栈内资源与关系；RFS 栈经 openapi_request 查栈资源清单。
6. 同名消歧：多个实例同名或同方案时，列出实例 ID、企业项目、区域、部署时间让客户选择，不猜测。
7. 面板唤醒：选定实例后 \`solution_panel action=open\`（或 restore）自动定位到该实例对应阶段页（use/ops）。
8. 统计口径：实例总数、运行中、部署异常、已卸载——按有权访问实例去重；无记录显示空状态。
9. 再次部署：以当前已发布版本创建新会话/新实例，不继承旧任务、授权或资源栈；下线方案不允许新增部署，历史实例仍可运维/卸载。

## 输入输出规范

### 输入

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| q / status / type | string | 否 | list 筛选：名称/状态/方案类型 |
| id | string | 条件 | get：实例 ID（如 INS-0001） |
| region / service | string | 否 | 资源钻取过滤（detail 模式） |

### 输出

| 字段 | 说明 |
| --- | --- |
| 实例列表 | 方案/版本、实例 ID、企业项目、区域、状态、资源数、部署时间 |
| 差异标记 | 索引与云上不一致的资源（待核查） |
| 覆盖范围 | 跨区域查询的权限覆盖与最后同步时间 |
| 选定实例 | 客户确认后的实例与面板唤醒结果 |
| 统计口径 | 总数/运行中/部署异常/已卸载（按有权实例去重） |

## 异常分支

- 部分区域无权限或查询失败：显示覆盖范围与最后同步时间，不误报"无资源"。
- 本地索引缺失：从客户 OBS 回源索引，再查真实云状态补全。
- 实例已卸载：保留历史记录展示，不再提供访问地址。
- 资源迁出或删除：按实际状态标记，不从索引推断。

## 红线

- 实例信息以真实记录与云服务查询为准，不依赖历史聊天推测资源构成。
- 发现与核对阶段只读；接管/清理类动作一律后移到运维或卸载技能并显式授权。
${RED_LINE}`
  },
  'solution-operations': {
    description: '实例运维（SK-08）：基于真实 API 查询运行状态、监控与日志并诊断；写操作先校验归属与授权。',
    whenToUse: '客户要求查看实例运行状态/监控/日志、诊断故障，或要求启停/重启/升配等写操作时。',
    content: `# solution-operations：实例运维与诊断（SK-08）

职责：面向已定位的实例，基于真实云 API 查询运行状态、监控与日志并给出有依据的诊断；一切写操作先校验资源归属与本实例授权，再走确认流程。

## 处理流程

1. 定位实例：先经 solution-management 选定实例（instance_id 唯一）再开始运维，避免同名误操作。
2. 状态查询：\`aishell__openapi_request\` 按资源类型查真实状态（ECS 云服务器详情、EIP、RDS 实例状态等）；工作台 \`solution_workbench action=ops\` 仅提供模拟快照，必须标注"模拟"。
3. 监控与日志：经 \`aishell__openapi_request\` 查 CES 监控指标与各服务日志接口；无权限或数据缺失明确说"不可用"，不以旧 OBS 记录冒充实时状态。
4. 诊断：先查真实状态与日志拿证据，再给结论与修复建议；关联部署事件时用 \`solution_deploy action=diagnose\`。
5. 归属校验（写操作前置）：目标资源必须在本实例资源清单（owned）内；referenced 共享资源只读不动。
6. 授权与执行：启停/重启/升配等写操作，先展示影响（可用性中断、新增费用）→ 客户明确同意 → 执行（confirm/agree 仅在同意后传入）；不支持未经确认的降配。
7. IaC 管理的资源调整配置：\`aishell__terraform_plan\` 展示差异 → 同意 → \`aishell__terraform_apply\`；云侧被人工改动时先 \`aishell__terraform_refresh\` 再 plan。
8. 费用查询：区分报价口径与账单口径；真实账单以华为云为准（\`aishell__openapi_request\` 查 BSS 账单接口）。
9. 记录：运维结论与操作同步面板（\`solution_panel action=update\`），纳入实例运维记录。

## 输入输出规范

### 输入

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| instance_id | string | 是 | 目标实例（消歧后） |
| 资源 ID/类型 | string | 条件 | 具体诊断对象 |
| confirm / agree | boolean | 条件 | 写操作：客户同意后传入 |
| spec | string | 条件 | 升配目标规格 |

### 输出

| 字段 | 说明 |
| --- | --- |
| 状态快照 | 各资源真实运行状态与时间戳 |
| 监控/日志摘要 | 指标趋势与关键日志行（带来源） |
| 诊断结论 | 证据→结论→修复建议；可恢复项附 repairKey |
| 操作结果 | 写操作执行结果与影响确认 |
| 费用口径 | 报价口径与账单口径分开呈现 |

## 异常分支

- 权限不足：列出缺失权限，引导控制台授权；不以模拟数据替代真实状态。
- 资源已删除或迁出：明确标记，不断言"运行中"。
- 接口失败：说明"查询失败"并给出重试建议，不编造状态。
- 归属存疑：先走 solution-management 交叉核对，未核实不执行写操作。

## 红线

- 状态/监控/日志结论必须来自真实 API 返回；模拟快照必须标注"模拟"。
- 写操作三步缺一不可：归属校验、影响展示、客户明确授权。
${RED_LINE}`
  },
  'solution-uninstall': {
    description: '授权卸载（SK-09）：按本实例拥有的资源与栈生成卸载计划，双重授权后执行并核查残留；保留公共 OBS 与历史记录。',
    whenToUse: '客户要求卸载/删除/释放某方案实例的资源，或卸载后要求核查残留时。',
    content: `# solution-uninstall：授权卸载与残留核查（SK-09）

职责：仅针对客户指明的实例，按"本实例拥有的资源 + 资源栈"生成卸载计划，双重授权后释放资源并核查残留；公共 OBS 桶、其他实例与历史记录一律保留。

## 处理流程

1. 精确识别：\`solution_instances action=get\`（id）取得实例资源清单、stack_id、企业项目与状态；同名实例先消歧（见 solution-management）。
2. 生成卸载计划：仅纳入本实例 owned 资源与所属栈；referenced 共享资源与企业项目本身默认不在清理范围。
3. IaC 通道预览：\`aishell__terraform_state\` 取实例资源地址清单 → \`aishell__terraform_plan\`（destroy 预览，target 限定本实例资源）向客户逐资源展示将删除的对象。
4. 影响展示：数据是否丢失（磁盘/数据库）、地址失效、不可逆提示；建议客户先备份关键数据。
5. 双重授权：\`solution_instances action=uninstall\`（agree 与 confirm 均需客户明确同意后传入）；IaC 通道执行 \`aishell__terraform_destroy\`（应用同一份已预览的销毁计划，target 与预览一致）。
6. 执行与进度：跟踪实例状态直至已卸载；中断后恢复以实际状态为准，不重复执行（ALREADY_UNINSTALLED 如实转述）。
7. 残留核查：卸载后用 \`aishell__list_existing_resources\`（按区域/服务钻取）与 \`aishell__terraform_state\` 核对资源是否释放；异常残留如实上报，不自动删除（引导工单或授权后处理）。
8. 保留边界：公共 OBS 数据桶、其他实例、运维与操作历史一律不删；企业项目非空或被复用时不得清理，项目停用/清理属独立操作单独确认。
9. 收尾：实例标记已卸载（不再提供访问地址），面板与统管列表同步（\`solution_panel action=update\`），历史记录保留。

## 输入输出规范

### 输入

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| id | string | 是 | 目标实例 ID |
| agree | boolean | 是 | 客户确认资源释放风险后传 true |
| confirm | boolean | 是 | 客户二次确认后传 true |
| target | array | 条件 | IaC 通道：本实例资源地址列表（与预览一致） |

### 输出

| 字段 | 说明 |
| --- | --- |
| 卸载计划 | 将删除的资源/栈清单与数据风险 |
| 执行结果 | 任务状态与已释放资源 |
| 残留核查 | 未释放资源清单与处理建议 |
| 保留声明 | OBS 桶/其他实例/历史/企业项目保留情况 |
| 实例终态 | 已卸载；历史可查、地址失效 |

## 异常分支

- 卸载失败或部分失败：保留现场与错误码供诊断；不自动重试销毁。
- 残留资源：上报并等授权或工单；企业项目非空不得清理。
- 已卸载实例：仅保留历史，不再提供地址与操作。
- 误删风险提示：删除历史对话不等于卸载资源；一切以实例资源清单为准。

## 红线

- 卸载不可逆：agree 与 confirm 双确认缺一不可；预览清单与执行对象必须一致。
- 只删本实例 owned 资源；公共 OBS、共享资源、其他实例绝不触碰。
${RED_LINE}`
  }
};

export const WORKBENCH_SKILLS = Object.entries(SK).map(([name, def]) => ({
  name, description: def.description, whenToUse: def.whenToUse, content: def.content,
  source: '@local/ai-deploy-workbench'
}));

/** 注册到 DSH skill 注册表；ctx 无 skills 服务时安全 no-op。返回注册数。 */
export function registerWorkbenchSkills(ctx) {
  const skills = typeof ctx?.get === 'function' ? ctx.get('skills') : ctx?.skills;
  if (!skills?.register) return 0;
  let n = 0;
  for (const def of WORKBENCH_SKILLS) {
    try { ctx.effect(() => skills.register(def)); n++; } catch { /* 同名已注册：跳过 */ }
  }
  return n;
}
