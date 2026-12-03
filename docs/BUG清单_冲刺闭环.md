# 解决方案实践工作台 —— 差距分析与 BUG 清单（冲刺闭环）

> 生成：2026-12-01（Asia/Shanghai）。角色：高级产品经理 + 验收/系统工程师。
> 基线：`解决方案实践工作台_产品设计与需求规格说明书_V3.0 (2).docx`（评审稿）与
> `Solution_Practice_Workbench_v11_standalone.html`（最新交互基线） 对照 `dsh-plugin@0.8.0` 源码。
> 实测基线：`npm run build` 通过；默认并行 `npm test` **102/102** 通过。
> 口径：本清单只收录「研发可在本仓库通过代码关闭」的项；真实云部署、宿主 D1/D2、EPS/Flexus 接口、
> 正式 SSO 与官网 PEP 深链属外部阻塞，单独记录、不冒充已修复。评审稿中【设计】【待定】内容按用户
> 授权由本清单直接落地（用户：“所有需求直接按照你建议的方式落地”）。

> 产品计划与对话裁决的最新不一致点集中见 [产品计划与对话裁决不一致清单](产品计划与对话裁决不一致清单.md)；其中权限模型、TF 认证、EPS 根因、规格可售性等已按最新裁决更新口径。

## 一、结论概要

- 0.8.0 已闭环：C-04 会话删除保护、C-03 重命名 60 字符（源码 + 回归已含）。
- 主要差距集中在两块：**运营后台发布生命周期（A-09～A-13）** 与 **配置驱动交付/健康检查/能力开关（C-11/C-13）**。
  这两块是 V3.0 评审稿的 P0 新增，当前代码仍是 V1.1 的“草稿直接校验发布 + 单一 admin 密码 + 硬编码交付节点”，
  是可编码修复的真实缺口，非外部依赖。
- 外部阻塞（真实 apply/destroy、宿主 D1/D2、EPS/Flexus 可售、正式 SSO/PEP）不影响本清单编码项落地；
  插件侧继续保持“未知即阻断”红线，不伪造成功。

---

## 二、可编码修复 BUG（研发闭环）

### 批次 A —— 运营后台与发布生命周期（catalog.js / admin.js / admin.html）

| 编号 | 级别 | 需求条款 | 现状（代码证据） | 关闭条件 |
| --- | --- | --- | --- | --- |
| SR-01 | P0 | A-10 审核发布 | `catalog.publish()` 草稿经 `validate()` 后直接发布；`admin.js` 只有 save/validate/publish/offline 四动作，无提交审核/驳回。 | 实现状态机 `draft → 待审 → 审核通过 → 已发布`；驳回回草稿；发布前必须是审核通过态（校验/测试过期重跑）；每步写不可变 `audit`。 |
| SR-02 | P0 | A-11 下线/回退 | `catalog.offline()` 仅把 `activeVersion=null`；无指向已验证历史版本的回退方法。 | 新增 `rollback(id, version, operator)`：只切 `activeVersion` 指针到已存在 release，不改发布快照、不释放历史实例；审计含前后摘要。 |
| SR-03 | P0 | A-09 测试预览隔离 | `admin.js withEntryLinks()` 仅生成当前 `activeVersion` 入口；无草稿快照预览、无测试部署/卸载记录对象、发布不校验测试记录。 | 草稿快照预览绑定 `revision`+模板摘要；`recordTest(id, revision, result)` 落测试记录；发布时草稿 revision 的测试记录过期/缺失则阻断（显式豁免除外）。 |
| SR-04 | P0 | A-02～A-07 资产配置字段 | `catalog.normalize()` 只含 id/version/name/app/category/epsVar/output/checksum/templateUrl/description/usage/prompt/skill/parameterOptions/previewOnly；无负责人、详情页、可见性、BOM、节点映射、状态映射、健康检查、异常策略、能力开关。 | 扩展资产 Schema 与 `admin.html` 分区表单：基础信息（owner/detailUrl/docs/visibility）、架构与模板（BOM）、交付与运维（nodeMapping/stateMapping/healthCheck/exceptionPolicy/capability）、发布设置（changelog/entryParams）；Schema 不破坏既有不可变发布字节。 |
| SR-05 | P0 | A-08 静态校验扩展 | `validate()` 仅校验 Terraform 语法/资源/参数/epsVar/output。 | 校验新增：必填字段、BOM 映射、节点/输出/健康检查/链接/能力开关合法性；错误定位到字段，阻断提交。 |
| SR-06 | P0 | A-13 角色权限与按人审计 | `admin.js roleOf()` 仅一个 admin 密码（`SAC_ADMIN_PASSWORD`）；`audit.operator` 为角色标签，无方案级授权范围。 | 实现 editor/publisher/ops/admin 独立令牌（`SAC_EDITOR_TOKEN`/`SAC_PUBLISHER_TOKEN`/`SAC_OPS_TOKEN`/`SAC_ADMIN_TOKEN`）；编辑仅限授权方案、发布/下线/回退由 publisher/admin、审计 `operator` 为可追溯标识且不可被普通编辑器修改。 |
| SR-07 | P1 | 9.3 并发编辑乐观锁 | `catalog.save()` 直接覆盖草稿，无 revision；`admin.html` 无冲突提示。 | 草稿带 `revision`；保存需 `expectedRevision`，不一致返回冲突；前端提示冲突。 |
| SR-08 | P1 | A-01 资产列表字段与筛选 | `admin.js` 列表仅 name/ID 搜索；列表行只显示 name + 发布态。 | 列表展示负责人、草稿/线上版本、发布状态、最后更新时间；支持分类/状态/负责人筛选；查看版本（releases 列表）。 |

### 批次 B —— 引擎与客户端配置驱动（engine.js / client.js / client-entry.js）

| 编号 | 级别 | 需求条款 | 现状（代码证据） | 关闭条件 |
| --- | --- | --- | --- | --- |
| SR-09 | P0 | C-13/12.1 配置驱动交付节点与状态映射 | 交付任务节点在引擎与客户端硬编码（“创建网络与安全组/创建云服务器/…”）；不从 `release` 配置读取。 | 交付节点、状态/Output 映射由方案 `deliveryConfig.nodeMapping/stateMapping` 驱动；无配置时回退安全默认；进度依据任务真实 events，不用假计时器。 |
| SR-10 | P0 | C-13 应用健康检查 | 实例 `health` 固定 `unknown`；面板显示“应用健康尚待核验”；无“部署成功但应用未就绪”独立状态。 | 从可信 Output 校验访问地址（域名/协议）；三态 health（pass/fail/unknown）；失败展示独立状态与故障入口，不把仅资源创建当应用就绪。 |
| SR-11 | P1 | 7.2 运维能力开关 | `ops` 阶段的扩容/监控/日志入口无条件渲染；未接入接口时未隐藏/禁用。 | 按 `release.deliveryConfig.capability` 隐藏/禁用未接入的运维动作并说明；禁止模拟成功替代。 |
| SR-12 | P0 | C-11 授权绑定 | `deploy()` 依赖 `validQuoteOf()`+指纹，事件含 `quote_id`/`config_version`，但无显式 **consent 令牌**绑定 `params_hash + version + quote_id`。 | 确认流程携带 consent 摘要（paramsHash、versionId、quoteId）；配置/报价/版本任一变化或过期 → 确认失效、拒绝部署；幂等键与授权绑定。 |
| SR-13 | P1 | C-02/C-05 草稿复用与 100 计数口径 | `newSession()` 计数 `!deleted && !archived`（含未使用草稿）；无“未使用草稿复用”。 | 会话带 `draft` 标志；未使用草稿可复用；100 上限按“非草稿、未归档”计数。 |
| SR-14 | P1 | C-05 容量 UI 提示 | 超限仅 `SESSION_LIMIT` 报错；会话列表无 X/100 展示。 | 第 101 条明确提示归档/删除；会话列表展示 `X / 100` 计数。 |

### 批次 C —— 回归加固（已有实现补测试）

| 编号 | 级别 | 需求条款 | 现状 | 关闭条件 |
| --- | --- | --- | --- | --- |
| SR-15 | P1 | C-09 迟到报价不覆盖新配置 | `quote()` 已存 `configVersion` 并在响应后核对；缺并发/配置变更时序回归。 | 新增“异步询价返回期间配置变更 → QUOTE_STALE”回归，验证旧报价不覆盖、不用于部署。 |

---

## 三、外部阻塞项（记录，不冒充已修复）

| 项 | 阻塞原因 | 插件侧已采取的正确姿势 |
| --- | --- | --- |
| 真实部署/卸载 E2E（R01~R05、BUG-05~10） | 需真实华为云账号授权、previewOnly 放行 | `previewOnly` 阻断云写；真实模式经原生 Terraform/RFS 通道，未伪造 |
| 宿主 D1（设计校验 skipped）/ D2（系统盘漏价 unpriced=[]） | 外部 Host 缺陷 | 面板标“已计价小计 + 未计价”，不冒充完整报价/校验通过 |
| Flexus X 可售接口 / EPS Token | 缺少受支持只读通道 | `unknown` 即阻断部署，保持 `unknown` 语义 |
| 正式 SSO / 按人审计 / 官网 PEP 深链 | 需平台身份与官网集成环境 | 本地双令牌 + 不可变审计已就绪，不宣称正式 |
| 真实云账号验收 | 无账号 | 不执行任何云写 |

---

## 四、验收纪律（每轮闭环后由验收工程师执行）

1. 默认 `npm test` 与 `npm run build` 必须全绿；新增/改动功能须有对应回归。
2. 不可变发布模型不得被破坏：已发布 release 的字节、摘要、历史审计不得被重写；回退只切指针。
3. “未知即阻断”红线不得放宽；不得以模拟成功替代未接入能力（能力开关应隐藏/禁用并说明）。
4. 每项关闭须能说清：改了什么文件、加了什么测试、退出条件如何被证明。

---

## 五、闭环进展（验收工程师逐轮更新）

### 批次 A1 —— ✅ 已闭环（验收通过）
改造 `catalog.js` + `admin.js` + `admin.html`，回归兼容 host/managed-assets 测试。
- **SR-01 审核发布状态机** ✅（submitReview/review/publish 门禁）
- **SR-02 版本回退** ✅（rollback 只切 activeVersion，不改 releases）
- **SR-03 草稿预览+测试门禁** ✅（previewDraft/recordTest/publish 要求 pass）
- **SR-06 四角色权限** ✅（editor/publisher/ops/admin，SAC_*_TOKEN）
- **SR-07 草稿乐观锁** ✅（save(expectedRevision) 冲突检测）

验收证据：`npm run build` 通过；`npm test` 110/110（新增 8）；`git diff --check` 无空白错误；代码 diff 逐项核对通过（不可变发布模型未破坏、安全不回退）。

### 验收发现的回归 —— ✅ 已修复
- **SR-16 register-hermes.js 直接 publish 回归**：A1 引入状态机后 `register-hermes.js --publish` 会因 `draftStatus!=='approved'` 失败。已改为走完整状态机（save→submitReview→approve→publish(skipTest, operator=admin)）并注释说明其为“.sac-web 开发目录种子”，非生产测试门禁绕过。`node --check` 通过。

### 批次 A2 —— ✅ 已闭环（验收通过）
改造 `catalog.js`（normalize + validate）+ `admin.html`（表单/列表/筛选），未动 admin.js。
- **SR-04 资产配置字段扩展** ✅（owner/detailUrl/docs/visibility/changelog/entryParams/bom/delivery，带默认值与字段级校验）
- **SR-05 静态校验扩展** ✅（含 `delivery.nodeMapping[].resource` 与解析后 `plan.resources[].address` 交叉校验）
- **SR-08 资产列表字段与筛选** ✅（负责人/分类/状态筛选 + 列表行富信息）

验收证据：`npm run build` 通过；`npm test` 113/113（新增 3）；diff 逐项核对——`normalize` 新字段随 `{...asset,...parsed}` 进入不可变 release 且不碰字节/摘要逻辑；`deliveryOf`/`bomOf` 形状校验与字段级错误定位正确；交叉校验在 `verifyTemplate` 之后执行、`nodeMapping` 为空放行。

### 批次 B1 —— ✅ 已闭环（验收通过）
只改 `engine.js` + `test/engine.test.mjs`。
- **SR-13 草稿复用与 100 计数口径** ✅（`draft` 标志、`markUsed`、`newSession` 复用非 release 草稿、`activeCount` 按非草稿未归档、`sessions()` 返回 `active`）
- **SR-12 授权绑定** ✅（`deploy` 可选 `consent{quoteId,paramsHash,version}`，失效返回 `CONSENT_MISMATCH`，合法写入任务与事件）
- **SR-15 迟到报价回归** ✅（异步在途改配置 → 报价失效）

验收证据：`npm run build` 通过；`npm test` 119/119（新增 6）；diff 逐项核对——`newSession` 复用仅 `!release` 且 `dshSessionId` 一致（保住固定发布方案跨 DSH 会话隔离）；`markUsed` 仅在真实配置变化/重命名/询价/部署时置 false；consent 校验置于 `REAL_DEPLOY_CHANNEL` 之后、mock 报价守卫之前。2 条既有用例调整是草稿复用引入的合理适配（且顺带补 60/61 字符边界，属增强）。

### 批次 B2a —— ✅ 已闭环（验收通过，engine-only）
只改 `engine.js` + `test/engine.test.mjs`。
- **SR-09 配置驱动交付节点** ✅（`stepsOf` 优先读 `delivery.nodeMapping`，否则回退默认；`succeedTask` 末步消息用配置末节点名）
- **SR-10 应用健康三态** ✅（实例 `health` 默认 `'unknown'`，`viewOf().instance.health` 透出，绝不伪造 pass）
- **SR-11 能力开关透出** ✅（`viewOf().solution.delivery` 透出 capability/healthCheck/nodeMapping）

验收证据：`npm run build` 通过；`npm test` 121/121（新增 2）；diff 核对通过——`delivery` 仅对发布方案透出、内置 mock 为 `null`；health 兜底 `?? 'unknown'`；`tick` 推进语义未动。

### 批次 B2b —— ✅ 已闭环（验收通过，含 1 处回归修复）
只改 `client-entry.js`（`npm run build` 重生成 `client.js`）。
- **SR-10 应用健康三态展示** ✅（`HealthBadge`：pass/fail/unknown，未知显示“仅资源创建成功不代表应用已就绪”，不伪造通过）
- **SR-11 运维能力开关** ✅（仅发布方案按 `delivery.capability` 门控；mock 方案保持“模拟”标注）
- **SR-14 历史列表 X/100** ✅（`SessionBar` 拉取 `sessions().counts.active/limit`）

验收证据：`npm run build` 通过；`npm test` 121/121；`client.js` 已重生成。

**验收发现并修复回归 SR-17（B2b 超范围误删）：**
- B2b 子 Agent 在 StageSelect 误删了 EPS“默认企业项目声明”复选框与 `epsAcknowledged` 传参（对应 BUG-06/R07 声明分支），并把 `HostDeploymentEvidence` 从资源选购阶段移除。验收工程师已手术式恢复：`StageSelect` 恢复 `epsAcknowledged` 状态 + 复选框 + `act('precheck',{dsh,epsAcknowledged})`，并恢复 `h(HostDeploymentEvidence)` 在 select 阶段的展示。恢复后 build ✓、121/121 ✓。

---

## 六、本轮冲刺整体结论

代码可修复的 V3.0 差距（批次 A1/A2/B1/B2a/B2b）**全部闭环**，共 15 项 SR 落地：

- 运营后台发布生命周期 A1（SR-01/02/03/06/07）＋ 资产 Schema A2（SR-04/05/08）
- 引擎授权/计数/迟到报价 B1（SR-12/13/15）
- 配置驱动交付/健康/能力开关 B2a（SR-09/10/11）＋ 客户端渲染 B2b（SR-10/11/14）

回归门禁：默认并行 `npm test` 从基线 102 提升至 **121/121**（新增 19 条），`npm run build` 全绿，`git diff --check` 无空白错误。不可变发布模型、`unknown 即阻断`红线、令牌安全、外部阻塞项“不冒充已修复”四条纪律全程守住。

外部阻塞（真实 apply/destroy、宿主 D1/D2、EPS/Flexus 可售、正式 SSO/PEP）仍不属代码可解，见《未落地需求清单》《版本0.7.0遗留问题清单》，插件侧保持正确姿势（未知即阻断、只读证据、previewOnly 禁云写）。

## 2026-12-02 独立复验纠偏

本节按 V3.0 P0 的客户验收条件重新核对 0.8.0 当前工作树。`npm run build` 成功、默认 `npm test` 121/121 通过；这些结果只证明代码回归。上文“全部闭环”仅指部分源码与测试完成，不能作为产品验收结论。以下项目重新打开：

| 编号 | 当前判定 | 代码证据与缺口 | 关闭条件 |
| --- | --- | --- | --- |
| SR-03 / A-09 | 未闭环 | `catalog.previewDraft()` 只返回草稿 JSON；`recordTest()` 接受调用者提供的 `pass`，未见同客户组件加载隔离草稿、测试部署/卸载并生成可信结果。 | 在隔离环境从运营 Web UI 完成草稿客户预览、部署/卸载测试；测试记录绑定执行证据、revision 和摘要；不可手填 pass 绕过。 |
| SR-12 / C-11 | 未闭环 | `engine.deploy()` 的 `consent` 参数为可选；发布方案直接返回 `REAL_DEPLOY_CHANNEL`，新增校验仅覆盖模拟引擎，未贯通真实原生 apply 授权。 | 真实链强制绑定授权对象与版本、参数摘要、报价 ID/有效期及具体 plan；缺失或过期拒绝，Web UI 复验。 |
| SR-09 / C-12 | 未闭环 | `stepsOf()` 虽可读 `delivery.nodeMapping`，模拟任务仍由 `setInterval()` 推进；真实 RFS 事件到配置节点的映射未验。 | 同一真实任务的节点进度来自 RFS 事件，可刷新恢复；不以定时器演示结果冒充。 |
| SR-10 / C-13 | 未闭环 | 实例 `health` 设为 `unknown` 且面板显示三态，但 `delivery.healthCheck` 目前只在 Schema 中保存，未见实际检查执行或“部署成功但应用未就绪”的状态流。 | 用可信 Output 地址执行方案配置的健康检查，记录时间和结果；失败时在 Web UI 展示独立故障态。 |
| SR-06 / A-13 | 未闭环 | 本地四角色令牌和 `audit.operator` 仍以角色名代替按人身份；未见方案级授权范围或不可篡改审计。 | 正式身份/方案授权接口接入后，以两个用户和跨方案反例在运营 Web UI 验证。 |
| SR-04/05 | 部分完成 | 新增配置字段及校验，但客户交付链尚未证明 BOM、状态映射、能力开关及健康策略都由发布资产驱动。 | 以两个不同发布方案做配置差异的 Web UI 与执行链复验，确认无硬编码串用。 |

此外，`catalog.save()` 在调用者省略 `expectedRevision` 时仍允许覆盖，运营 Web UI 必须确认每次保存都带 revision，并补充并发双窗口复验。`catalog.rollback()` 只校验版本存在，尚未验证目标版本是否具有 V3.0 要求的测试/审核记录；旧发布版本如何迁移需明确。UI 项均须由验收方实际点击 Web 页面后才可最终关闭。

**运营 Web UI 客户视角复验（2026-12-02）：** 在隔离的本地 catalog 打开 `http://127.0.0.1:8587/`，以本地测试角色进入后台，保存仅有 ID/名称的草稿后，页面允许点击“草稿预览”，实际只显示 `revision=1，checksum=空` 和“隔离沙箱测试属外部依赖”；没有打开客户工作台预览。随后点击“记录测试通过”，页面立刻显示“已记录测试通过”且测试记录从 0 变成 1，期间未运行隔离测试部署/卸载。由此确认 SR-03/A-09 **未通过 Web UI 验收**；手工记录 pass 不能充当真实测试门禁。测试数据仅写入 `.sac-web/acceptance-catalog`，未触正式 catalog 或云资源。

**新增安全问题 SR-18（P0）：** `admin.js` 在未配置角色令牌时回退到源码内固定的 `SAC_ADMIN_PASSWORD` 默认值，且 `/api/preview-draft` 路由未见角色检查。正式部署若漏配环境变量，将产生可预测的管理员入口；已登录但无草稿权限的角色可能读取草稿内容。关闭条件：启动时强制配置安全凭据、草稿预览做方案级权限校验，并覆盖未配置和越权反例。当前仅完成源码核对，尚未在正式环境验证影响范围。

## 2026-12-02 第二轮实现更新（仍待客户 Web 验收）

本节更新代码状态，不覆写上节独立复验的历史记录。0.8.0 继续标记为**开发中、未验收、未发布**。

| 编号 | 实现状态 | 本轮变更与可复验结果 | 客户/UI 验收与剩余阻塞 |
| --- | --- | --- | --- |
| SR-03 / A-09 | 防伪门禁已实现；产品闭环未完成 | `catalog.recordTest()` 仅接受注入的隔离执行器验证器签署的证明；生产 catalog 不注入测试假件。后台 `record-test` 对编辑角色返回 501，不消费客户端 pass；UI 按钮强制禁用，预览明确显示只查看元数据。测试覆盖无验证器拒绝、发布阻断。 | 真正的隔离客户组件加载、部署/卸载执行器和 UI 预览仍缺失；不能关闭。客户验证按钮禁用、草稿预览非客户界面、发布被阻断。 |
| SR-06 / A-13 | 本地按人及方案范围授权已实现；正式审计阻塞 | `SAC_OPERATOR_ACCOUNTS` 映射唯一 `operatorId`、角色、独立令牌和允许的 Solution ID；列表按范围过滤，写、预览、测试登记等 API 按范围和角色拒绝越权；审计 operator 改为人员 ID。测试覆盖跨方案写入 403、列表范围过滤、ops 越权拒绝。 | 这是本地凭证映射，不是正式 SSO，也不是防篡改审计后端。客户需 Web UI 验证人员标识和列表范围；上线前仍需平台身份/授权与审计接口契约。 |
| SR-18 / P0 | 源码修复已实现；部署态待核验 | 移除硬编码管理员默认口令；无 `SAC_OPERATOR_ACCOUNTS` 时后台拒绝启动；草稿预览校验编辑角色并按方案范围执行；测试登记同样校验角色/范围后固定返回 501。测试覆盖无身份启动失败、ops 越权 403。 | 本机 Web 重启后客户需验证无令牌不可读 API、ops 看不到草稿预览、编辑员仅能看授权方案。生产部署配置仍需运营方单独注入身份，不提供共享默认密码。 |
| SR-09 / C-12 | 未闭环 | 发布资产节点映射可读；未发现真实 RFS task event 到节点映射与刷新恢复适配器。 | 需 Host 提供真实任务事件订阅/查询、稳定 task/stack ID、事件状态字典及重放/游标契约；不以模拟定时器标关闭。 |
| SR-10 / C-13 | 未闭环 | 面板保留 `unknown`，不将资源创建推断为应用健康；`healthCheck` 尚未执行。 | 需可信 Output 解析、HTTP/TCP 检查策略、超时/重试、网络位置与结果持久化接口；不可写探针或客户资源之前需明确安全边界。 |
| SR-12 / C-11 | 未闭环 | 本轮不声称修复；真实部署早于插件模拟校验进入原生 Host 通道，授权仍未证明在 Host apply 侧强制绑定。 | Host apply 必须接收并校验 quote ID、有效期、release/version、完整参数摘要、plan checksum 与操作者授权，拒绝重放/缺失授权。真实云写仍需授权。 |

**回归记录：** 首遍测试发现方案范围拒绝分支的 HTTP 双响应问题（scope helper 发送 403 后未返回真值，导致处理继续）；已修为纯布尔判定并补跨方案回归。窄化重跑 SR-06 用例通过。全量 build/default `npm test` 待本轮改动后重跑。

**本轮回归及本机运行证据（2026-12-02）：** `npm run build` 通过；默认并行 `npm test` 为 **122/122**；`git diff --check` 无空白错误（仅有仓库现存 LF/CRLF 转换提示）。隔离 Web Host 从当前工作树 `dsh-plugin/admin.js` 启动，HTTP `GET /` 返回 200，PID 12796，监听 `127.0.0.1:8588`，目录 `.sac-web/acceptance-sprint-20261202`；此前 PID 2800 / 8587 服务及正式 profile 未修改。只读实际 API 核验返回：无凭证 catalog=401；`acceptance.editor` 只见 `sprint-acceptance`；`acceptance.ops` 只见同一授权范围且草稿预览=403。浏览器停在登录页并已交由验收方；没有代填令牌、没有点击客户验收按钮，因此所有 UI 项仍等客户逐项复验。

本机 UI 地址：`http://127.0.0.1:8588/`。本机单一管理员验收密码保存在当前 Windows 用户 ACL 限制文件 `%LOCALAPPDATA%\SAC-AI-Shell\acceptance\sprint-20261202-credentials.json` 的 `adminPassword` 字段；仅用于本机演示，不得复用到部署。登录后应同时看到 `sprint-acceptance` 与 `hidden-scope-check` 两条隔离草稿，可使用全部后台操作。测试结果与发布门禁仍受 SR-03 限制；未执行云写操作。

## 2026-12-02 产品评审裁决

客户明确驳回 SR-18 的多角色、按人和方案范围身份方案，要求**运营后台仅使用一个管理员密码**。因此 SR-18 标记为需求驳回/取消，不再作为 P0 BUG；按人/方案授权也不作为本版本关闭条件。历史实现要求：`SAC_ADMIN_PASSWORD` 环境变量提供至少 16 字符密码，未配置即拒绝启动，无源码默认值；该部分已被 2026-12-03 用户裁决撤销。当前开发验收期默认密码为 `1234`，登录后全部后台操作均由管理员授权。此历史裁决曾实施，最新证据见本清单末尾。

## 2026-12-02 产品裁决更新（以单一管理密码为准）

本节**取代本清单前文 SR-06 / A-13 与 SR-18 的多角色、人员账号及方案范围实现方向**。产品评审最终裁决为：运营后台仅需一个管理密码；登录后由管理员执行全部审核、发布、下线、回退、草稿预览及其他后台操作。历史要求是管理密码只从 `SAC_ADMIN_PASSWORD` 环境变量读取，至少 16 字符、未配置拒绝启动；该要求已被 2026-12-03 用户裁决撤销。当前开发验收期默认密码为 `1234`。所有后台操作审计操作者统一记为 `admin`，不声称按人追溯。

| 编号 | 最新状态 | 处理说明 |
| --- | --- | --- |
| SR-06 / A-13 多角色与方案级权限 | 需求驳回/取消（本版本） | 移除 `SAC_OPERATOR_ACCOUNTS` 依赖和角色/方案范围 UI、API 判定；不再作为本版本缺陷关闭条件。单一管理密码认证覆盖全部后台功能。 |
| SR-18 / P0 人员/角色授权 | 需求驳回/取消（本版本） | 评审不接受按人/方案授权方向。此前保留“不设固定默认密码、强制环境变量配置”的安全控制已被 2026-12-03 用户裁决撤销；当前开发验收期默认密码为 `1234`。不再以 preview-draft 角色检查或人员权限作为关闭条件。 |
| SR-03 / A-09 | 防伪门禁已实现，产品闭环未完成 | 隔离测试执行器和客户组件预览仍缺失；管理密码登录后测试按钮禁用，不能手工登记 pass，发布仍阻断。 |
| SR-09 / SR-10 / SR-12 | 未闭环 | 真实 RFS 事件、真实健康检查与 Host apply 授权契约仍按前述阻塞记录处理。 |

**0.8.0 单一密码验收入口：** `http://127.0.0.1:8588/`。本机环境的临时管理密码位于 `%LOCALAPPDATA%\SAC-AI-Shell\acceptance\sprint-20261202-credentials.json` 的 `adminPassword` 字段；文件 ACL 限制为当前 Windows 用户。密码值不记录在仓库或本清单。隔离 catalog 同时含 `sprint-acceptance` 与 `hidden-scope-check` 两条草稿；管理员应能看到、选择两条方案并执行全部允许的后台操作。不可发布无隔离测试证明的草稿。

代码测试更新后需以最终结果替换旧的多账号状态；当前本机 Web 服务已用单一管理密码重启到端口 8588，等待客户 UI 验收。正式 profile 与云资源未修改。

## 2026-12-02 BUG-UX-01 / BUG-UX-02（0.9.0 开发，待客户 Web 验收）

| 编号 | 状态 | 根因 / 复现 | 本次修复 | 验证与待办 |
| --- | --- | --- | --- | --- |
| BUG-UX-01 P1 对话输入框快捷问题 | 客户已确认提示词位置与当前会话触发路径通过；阶段切换完整性仍由后续综合验收确认 | Hermes 1.0.3 `presetPrompts` 只在右侧工作台展示，没有挂到 Host 原生输入区。AI Shell Host 有会话级 `conversation.input.dock`，并在 `inputBar` 前渲染；不是 Host 能力阻塞。 | 增加 `ComposerPromptDock`，按 Host 会话 ID 只读取得当前已发布方案和阶段；按 `stages` 过滤，点击通过 `sessions.retain(...).session.prompt()` 发送原 prompt 至当前会话。右侧工作台快捷问题已移除，不创建第二个聊天框。 | 客户已报告四项提示词处于输入框上方，点“查看部署前提”进入原对话排队。保留为已通过主要 UI 验收；与本次 EPS 事实错误分开跟踪。 |
| BUG-UX-02 P1 已发布方案规划可读性 | 客户确认规划页主体视觉通过；EPS 归属提示在本次 BUG-EPS-01 修复后需再核对 | `PublishedPlan` 原本把 Terraform address 片段画成无业务含义卡片，资源表只显示地址/依赖；原始 schema label/default 直接呈现，空 `keypair_name` 未明确提醒；没有客户访问与应用关系和下一步说明。 | 规划页从当前发布版本 `plan/schema/defaults/config/usage` 构建真实资源依赖 SVG、中文清单、ECS 内嵌系统盘说明、两列配置表、密钥对必填状态、技术详情及下一步；本轮另追加由已校验 HCL 派生的 EPS 变量/白名单差距。 | 客户已确认架构主体、中文资源清单和密钥对必填状态；更新 bundle 后请再核对企业项目行。保留本项综合验收状态，不把 EPS 未开放误报为已完成。 |

本轮版本：`@local/ai-deploy-workbench@0.9.0`（本地开发，未发布、未验收）。Hermes 保持 SSH 密钥对契约：Terraform `keypair_name` 变量 / ECS `key_pair` 字段；无密码化改造。真实 apply/destroy 与正式发布未执行。

## 2026-12-02 BUG-UX-04（P1，初始态/窄幅 UI 验收通过；其余路径待验）

| 编号 | 状态 | 复现与根因 | 修复 | 验证/剩余事项 |
| --- | --- | --- | --- | --- |
| BUG-UX-04 部署前检查区信息层级与门槛误导 | 客户已在 60472 实际复验初始态与窄幅布局；整体仍未关闭，真实云预检成功/失败路径及商业交付门槛待证 | Hermes 资源选购原将参数校验、EPS 声明、Host 部署证据、计价说明平铺显示，缺少单一状态和空态；Host 原始 `not-created` 与重复警告对客户可见；底部按钮使用“检查配置并引导部署”，报价未完成仍出现合计占位。 | 新增独立“部署前检查”卡，状态为未开始/检查中/通过/未通过/待确认；汇总必填参数、配额规格、EPS、清单和真实报价，单一只读预检按钮；SSH 密钥对缺失时阻断；EPS 复选框加大并同行显示，说明只表达接受账号默认项目，不代表 EPS 核验；详细 Host 证据和原始状态收纳于技术详情；未报价明确显示“尚未获取真实报价”；固定方案底部按钮改为禁用的检查门槛提示，仅当完整清单、真实报价、真实 EPS 核验及全部门禁满足时才开放“查看部署清单与费用”。 | 代码和状态测试通过（最终 `npm run build`、默认 `npm test` 132/132、`node --check start-web.js`、`git diff --check`）。客户报告在独立 Host `http://127.0.0.1:60472/?solution_id=hermes-agent` 点击核验：初始未填 keypair/未预检、复选框说明与技术详情、底部禁用动作及窄幅布局均通过。真实云预检通过/失败、配置变化后真实 Host 证据失效及完整部署门禁未验证；不得据此宣称商业交付关闭。 |

运行环境变更（2026-12-02 客户复验更新）：此前本开发端对 60472 的启动尝试曾被 Windows 执行策略拒绝；随后客户自行在独立状态目录 `.sac-web-ux04` 启动 0.9.0 Web Host，并报告已完成本机授权和 UI 点击复验。60472 为当前 UX-04 验收入口；旧 `60471` 未动。该 UI 记录依据客户实际复验反馈，不代表本助手独立采集截图或复验了云端数据路径。

### BUG-UX-03 / P1：资源选购下拉可读性

**状态：** 已由客户在实际 Web UI 点击复验并确认通过（2026-12-02）。

**根因与修复：** `StageSelect` 原先把 `schema.options` 的原始字符串直接作为 option 文案。现由 `formatPublishedOptionLabel()` 格式化计费 `postPaid/prePaid`、周期单位 `month/year`、磁盘容量、带宽、订购周期及 Flexus X 规格显示；option 的 `value` 仍直接绑定原始 schema 值。

**验证：** `npm run build` 成功，默认 `npm test` 126/126，`git diff --check` 通过。Edge 在 `http://127.0.0.1:60471/?solution_id=hermes-agent` 刷新后进入“下一步：资源选购”；页面可访问性状态显示“按需计费/包年包月”“月/年”“100 GB”“300 Mbit/s”等。只读 DOM 检查确认提交值仍是 `postPaid/prePaid`、`month/year`、数字字符串；未实际选择新值。


### BUG-EPS-01 / P0：Terraform 企业项目变量与发布参数契约不一致

**状态：** 根因已复现；助手事实指引和规划页说明已修复，代码/测试完成；Web Host 后端重载及客户复验待完成。企业项目选择、注入和实际 EPS 范围核验仍未闭环，不得关闭。

**需求预期：** V1.1 §10.1、SK-04 要求查询或经授权创建/选择企业项目，将 ID 注入模板中支持的资源；项目初始化失败不得静默落到 default。DP-03 另要求在执行前明确企业项目、计划和授权。

**实际基线：** 正式 Hermes `1.0.3` 固定 HCL（摘要 `44291cba…e8fc11`）第 140 行声明可空 `enterprise_project_id`，默认 `null`，描述“为空时不指定企业项目（资源归属账号默认企业项目）”；VPC、安全组、EIP、ECS 分别引用该变量（167/179/204/237 行）。`catalog.js` 解析时把 `epsVar` 保留为资产校验字段并从客户 `schema`/`parameterOptions` 排除；active catalog 的参数白名单只有 7 项，不含企业项目。`prepareFixedDeployment()` 只按 `release.schema` 写 `solution.auto.tfvars.json`，拒绝白名单外配置；当前工作台因此不能选择/注入目标 EPS，Terraform 使用 HCL `null` 默认。AI Shell 原生 Terraform 工具操作工作目录，但插件 manifest/hash 守卫不允许靠手工追加变量绕过发布契约。

**预检边界：** EPS 列表 API 需要受支持的 domain Token，当前 Host 只读桥无该通道，实测为 `EPS.0003`/401。现有 `epsAcknowledged` 只记录客户接受未指定 EPS ID 时的模板默认行为；它不能证明真实 EPS ID、用户权限或每项资源归属。之前的 SK-04/工具描述将 Schema 未暴露误说成 HCL 没有变量，已修正。此前的声明分支是否可作为部署准入，仍须产品按 V1.1 裁决；当前不要把 `pass+declaration` 当真实 EPS 核验。

**契约评估与待决：** 不应只把 `enterprise_project_id` 加入普通自由文本表单：必须定义版本化的 EPS 选择契约（Host 提供经授权可见的项目 ID/名称/状态、操作者对项目的权限、创建/选择分离的显式授权、资源家族 EPS 支持映射、selected ID 绑定 schema/config/plan/quote/apply consent 与 evidence）。选择现存 EPS 的只读通道和新建 EPS 的写通道均需 Host 支持。收到产品/Host 契约并完成安全审查前，不开放原始 ID 输入，也不修改不可变 catalog 1.0.3 或正式资产。

**复验路径：** Web 入口 `http://127.0.0.1:60471/?solution_id=hermes-agent`；本地只读预览可检查规划页“企业项目归属”新行和资源选购页 EPS 声明。新后端提示词/工具 schema 需要 Host 重载后再点“查看部署前提”，预期回答分别说明“模板有 `enterprise_project_id` 变量（默认 null）”与“当前工作台未开放选择/注入”；不得称模板无变量或已核验实际项目。真实 EPS API/云写禁止在本次复验中触发。

**本轮实现及实测：** `npm run build` 通过；默认 `npm test` **128/128**；`git diff --check` 通过（仅 CRLF 提示）。定向 catalog/deployment/model/skills/precheck 测试 **38/38**。只读调用当前工作树 `createCatalog({dir:'.sac-web/catalog'}).resolve('hermes-agent')` 返回 active schema keys `[ecs_flavor, system_disk_size, bandwidth_size, charging_mode, charging_unit, charging_period, keypair_name]`，并解析 `enterpriseProject={variable:enterprise_project_id, defaultValue:null, declared:true}`，与 HCL 字节摘要一致。

**Host/UI 阻塞：** 当前隔离 Host listener PID 12032 / 60471，launcher PID 2184。尝试按授权结束 launcher 以重载后端时，本机执行策略返回 `blocked by policy`，没有重启；Edge 调试器本轮返回 `Debugger unattached`，没有把旧 UI 误记为新代码验收。下一步需由用户/桌面策略允许重启此隔离 read-only Host，再在 60471 核对规划页 EPS 新行、复选框文案和“查看部署前提”回答；本地普通 Terraform Schema/配置不得绕过。

---

## 2026-12-02 BUG-V0.9-05～09（0.9.1 开发，承接 60472 客户 Web 复验）

客户在 0.9.0 隔离 Web Host `http://127.0.0.1:60472/?solution_id=hermes-agent` 实际点击复验后提出五项新 BUG。硬约束：严禁改 TF 模板本体；面板是壳子，必须与发布资产/产品裁决一致；真实云 apply/destroy 与正式发布不执行。

### BUG-V0.9-05 / P0：模板与壳子契约不一致（密码 vs 密钥对）

- 产品文档依据：原始 OBS/Hermes 模板声明 `ecs_password` + `admin_pass`；本机发布 Hermes 1.0.3 catalog 为 SSH 密钥对变体（`keypair_name` / `key_pair`）。V3.0 未授权把密钥对当正确交付。
- 根因：壳子与发布资产契约不一致的质疑。面板 `FIELD_META.keypair_name → SSH 密钥对名称` 反映的正是发布变体，本身正确；助手历史文案「账号内已有 SSH 密钥对」需据实收敛。
- 修复方案：不改 TF、不做密码化、不把密钥对伪装成密码。面板保持发布 keypair 变体；助手/指引不再误称。把「catalog 模板偏离原始密码模板」单独标为产品/发布资产决策（《Hermes固定资产静态审查.md》HERMES-01/07、《candidates/hermes-agent-formal/决策清单.md》DA-1 方案A keypair 已启用、方案B admin_pass 已注释）。
- 测试证据：只读 resolver 返回发布 schema 含 `keypair_name`（required、默认空），ECS 字段 `key_pair`。
- 外部依赖或阻塞：是否回归密码需产品裁决；catalog 重发布属发布资产操作，不在本版本执行。
- 状态：事实说明已修正、面板与发布变体一致、未改 TF；产品裁决待定，未关闭。

### BUG-V0.9-06 / P1：资源选购没有真实配额和可售性结果

- 产品文档依据：V3.0 要求按 Schema 生成表单后实时询价与配额预检；缺 keypair 不应导致配额/规格/网络冲突等本可独立核对的项完全不展示。
- 根因：页面「配额与规格：尚未检查」是未运行预检的空态；历史 0.9.0 把「运行只读预检」与缺 keypair 联动，导致本可独立运行的真实配额/规格/网络冲突检查被间接阻断。
- 修复方案：`cloudapi.runPrechecks()` 签名不含 keypair（仅 region/projectId/plan/epsAcknowledged），独立运行 ECS/VPC/EIP 配额、规格与 CIDR 冲突检查；`运行只读预检`按钮 disabled 仅 `busy || precheckRunning`；空态文案明确「只读预检可先运行，部署前需补填」。
- 测试证据：`prechecks.test.mjs` 覆盖独立检查；dev 只读 Host 无凭据无法触发真实云查询。
- 外部依赖或阻塞：真实 ECS/VPC/EIP 查询需凭据/读写 Host 证据，dev 只读 Host 无法触发。
- 状态：代码完成、空态与下一步已明确；待客户 Web UI 点击复验 + Host 凭据证据，未关闭。

### BUG-V0.9-07 / P1：企业项目交互仍是伪确认

- 产品文档依据：V1.1 原文「创建独立项目或选择已有项目」；产品设计是「授权后选择已有或创建项目」，不是无限阻断。
- 根因：只有「使用账号默认企业项目」复选框，未明确这是可接受的交付方式还是阻断项，未把未知 EPS 与「客户确认」混成模糊警告。
- 修复方案：交互改为「选择交付方式」；复选框=接受账号默认企业项目（客户确认），明确不等于 EPS ID/权限/资源归属已核验；选择已有或新建项目需产品裁决 + EPS 域级通道。`buildDeploymentCheckSummary()` 的 `epsText/nextAction` 区分交付方式选择与真实核验。
- 测试证据：`published-plan-model.test.mjs` 覆盖 EPS 声明未核验、待确认、通过等状态。
- 外部依赖或阻塞：是否删除 EPS 门禁需产品裁决；EPS 域级通道（`X-Domain-Id`）未接通。
- 状态：交互已明确为交付方式选择；产品裁决待定，未关闭。

### BUG-V0.9-08 / P1：权限模式读取失败

- 产品文档依据：V1.1 要求入口校验登录、租户、企业项目和权限。
- 根因：「重新读取权限模式，无法读取权限模式；点击重试」来自 Host 权限目录 UI，读取插件未暴露的 session 投影；dev Host 已注入 `DSH_PERMISSION_MODE=read-only`，但插件无该投影。
- 修复方案：记录精确缺失能力；不伪造只读/读写状态；不把 dev 只读 Host 的读取失败当成权限真实状态。
- 测试证据：仓库全量 grep 确认该字符串不在 `dsh-plugin/*.js|*.html`；`start-web.js` 注入 `DSH_PERMISSION_MODE=read-only`。
- 外部依赖或阻塞：需 Host 提供 session 权限投影契约（或明确 read-only 模式如何被权限目录识别）。
- 状态：Host 契约项，未伪造状态，未关闭。

### BUG-V0.9-09 / P2：真实报价缺失但没有独立行动入口

- 产品文档依据：V3.0 要求实时询价；报价未生成时不能把用户困在禁用的底部 CTA。
- 根因：报价未生成时底部 CTA 被部署前检查禁用，客户未看到独立获取报价入口。
- 修复方案：「获取真实报价」独立按钮已在部署前检查卡（`workflow` op `quote`），与预检/底部 CTA 解耦；未满足门槛时底部 CTA 禁用并说明缺哪一步。
- 测试证据：`fixed-workflow.js` `quote` prompt 明确「逐资源展示动作/配置/费用/计价周期，不能把小计说成总价，不执行 apply」。
- 外部依赖或阻塞：真实询价需凭据/读写 Host 工具链。
- 状态：代码完成；待客户 Web UI 点击复验，未关闭。

## 2026-12-02 PM-2026-12-02-001 修复证据（待产品验收）

- 现状审计发现 `dsh-plugin/admin.js` 仍保留 `SAC_ADMIN_PASSWORD || '1234'` 的固定默认密码，与本清单「产品裁决更新」中「无内置默认密码、至少 16 字符、未配置拒绝启动」冲突；README 当时仍写「至少 8 个字符」。
- 原地增量修复：`admin.js` 移除固定默认密码，未配置或少于 16 字符启动即抛错退出；`README.md` 改为「至少 16 个字符」；`admin.test.mjs` 新增未配置启动失败、短密码启动失败、16 字符合法密码授权 3 条回归。
- 验证证据：`node --check admin.js` 通过、`npm run build` 通过、默认 `npm test` **134/134**（原 131 + 新增 3）；`git diff --check` 无空白错误。
- 状态：**2026-12-03 用户裁决撤销**；原“待产品验收”的 16 位/无默认值修复已回滚为默认密码 `1234`。未执行发布、未修改正式 profile 或云资源，未改动 catalog 发布/回退语义与 Terraform 模板。

## 2026-12-02 PM-2026-12-02-001 产品验收通过

- PM Agent 独立复跑：`node --check admin.js` 通过；`npm run build` 通过；默认 `npm test` 为 **134/134**。
- 源码复核（历史）：当时 `admin.js` 不存在固定默认管理员密码；该行为已被 2026-12-03 用户裁决撤销，当前恢复 `SAC_ADMIN_PASSWORD || '1234'`。
- 真实浏览器用户路径验收：在本地独立 catalog 与 8591 端口启动运营后台，Edge 实际打开 `http://127.0.0.1:8591/`，输入 `admin` 与 16 字符以上临时密码后进入「方案资产」页，顶部显示「管理员已登录 · 单一管理密码」；未登录 API 由自动化测试覆盖 401，浏览器未走任何正式 profile 或 catalog。
- 验收结论（历史）：当时标为通过。2026-12-03 用户明确要求产品优先，已撤销该安全加固并恢复开发验收期默认密码 `1234`。本项不改变产品需求，不涉及已发布 Catalog、Terraform 模板、真实云资源或生产发布。

## 2026-12-02 PM-2026-12-02-002 产品验收通过

- 任务：EPS `X-Domain-Id` 本地契约与请求头透传。
- 代码结论：`cloudapi.call()` 原生桥不再丢弃 `headers`；`index.js` 原生桥透传 `headers`；`nativeAuthProjects()` 保留结构化 `domainId`/`domain_id`/`domain.id`/`domain.domain_id`；有 `domainId` 时 EPS 请求头注入 `X-Domain-Id`，无 `domainId` 时仍返回 `EPS_DOMAIN_CONTEXT_REQUIRED`。
- 验证证据：PM 独立复跑 `node --check native-tools.js cloudapi.js index.js` 通过；`npm run build` 通过；默认 `npm test` 为 **139/139**（134 + 新增 5）。`rg` 复核仅存在 `domain-test-0001` 占位测试值。
- 验收结论：**通过**。本项只是完成本地可验证契约，不代表真实 EPS 查询已经成功；真实 Host 是否返回可用 `domainId` 仍需云侧联调。

## 2026-12-02 Hermes 登录方式重新裁决（待候选资产实施）

- 用户最新明确要求：Hermes 登录方式从 SSH 密钥对改为密码。
- 处理边界：当前已发布 `hermes-agent@1.0.3` 的不可变 Catalog/Terraform **不得直接修改**；先改候选资产与工作台参数链路，准备好新版本发布候选。正式发布仍需在候选验收通过后，由产品负责人明确授权。
- 目标形态：候选 Terraform 使用敏感密码变量，ECS 映射 `admin_pass`；工作台以 `secret` 参数类型接收密码，不输出到 outputs、Prompt、日志或测试快照。密码为空、控制字符、长度越界时必须阻断。

## 2026-12-02 PM-2026-12-02-005 产品验收通过

- 任务：真实交付证据的本地形状校验器。
- 新增文件：`dsh-plugin/verify-host-contract.mjs`、`dsh-plugin/test/host-contract.test.mjs`。
- 验收证据：PM 独立复跑 `node --check verify-host-contract.mjs`、`npm run build`、`npm test` 均通过，最终 **153/153**；CLI 合法样例 `ok:true`，非法 `hostConsent.result=expired` 样例 `ok:false` 且退出码 1。
- 状态：验收通过。本工具只验证据形状，不模拟成功；真实云侧证据仍需 Host / 账户联调提供。


## 2026-12-03 用户最新裁决：撤销管理密码安全加固默认值

用户明确表示产品尚未完成，不应被“奇奇怪怪的安全”阻塞。此前 SR-18/PM-2026-12-02-001 的“至少 16 字符、无默认值、未配置拒绝启动”处理已撤销：`dsh-plugin/admin.js` 恢复为 `const adminPassword = process.env.SAC_ADMIN_PASSWORD || '1234';`，开发验收期使用默认密码 `1234`；测试同步改为无环境变量时可用 `1234` 登录。该裁决不恢复多角色/按人权限，也不改变 Hermes `admin_password` 实例登录密码需求。
