# docs 目录索引

本目录汇总「解决方案实践工作台 / SAC（Solution as Code）」项目的文档、验收证据与历史记录。

> 产品口径唯一基线：**[product/产品设计与需求规格说明书_V3.1.md](product/产品设计与需求规格说明书_V3.1.md)**（Markdown 为可编辑源，[DOCX](product/产品设计与需求规格说明书_V3.1.docx) 为阅读版）。历史文档仅保留追溯用途，与 V3.1 冲突的内容不构成当前需求。

## 目录结构

| 目录 | 用途 | 关键文件 |
|---|---|---|
| `product/` | 产品基线（当前唯一口径） | 产品设计与需求规格说明书_V3.1、baseline.json、CHANGELOG、README |
| `requirements/` | 需求、裁决与闭环计划 | 需求闭环计划、PRD 需求映射表、未落地需求清单、V3.0 需求差异、产品计划与对话裁决不一致清单 |
| `bugs/` | BUG 与任务台账 | BUG 清单_冲刺闭环、BUG 任务台账、版本 0.7.0 遗留问题清单 |
| `versions/` | 版本变更记录与联调交接 | 0.7.0/0.8.0/0.9.0/0.9.1 开发变更记录、安装与外部联调交接 |
| `engineering/` | 工程实施、架构与接口设计 | V1.1/V1.2 实施记录、Hermes 固定资产审查、P3 预检映射、外部接口适配、V3.0 规格提取 |
| `acceptance/` | 测试与验收记录 | 测试报告、固定方案测试记录、端到端验收证据索引、用户旅程验收/回归 |
| `release/` | 发布与交付检查清单 | Hermes 密码版本发布检查清单、GitHub 推送准备清单 |
| `host-contracts/` | Host 联调契约 | 如何采集真实联调证据、真实交付最小联调契约 |
| `host-defects/` | AI Shell 宿主缺陷证据包 | 证据包（D1 设计校验误判 / D2 报价漏记） |
| `artifacts/` | 原型/验收产物 | product-v3.1 的 PDF/镜像/质量报告、PM 浏览器验收截图 |
| `history/` | 历史原型（V3.1 之前） | product-before-v3.1 的双端 HTML |
| `验收截图/` | 端到端验收截图（真实/模拟分栏） | 截图命名与归档规范见其内 README |

### 当前开发入口

| 文档 | 用途 |
|---|---|
| [开发指南.md](engineering/开发指南.md) | 从接手项目到独立完成需求，按开发任务类型讲解工作流和练习 |
| [开发文档.md](engineering/开发文档.md) | 当前实现、模块、工具、接口和运行契约参考 |
| [开发踩坑与注意事项.md](engineering/开发踩坑与注意事项.md) | 高风险区域、典型故障、红线、排查和评审清单 |
| [AI Shell 安装与项目拓扑](<engineering/AI Shell 安装与项目拓扑.md>) | 面向用户和交付人员的整体拓扑、三平台安装及接入说明 |

### 界面截图

| 页面 | 截图 |
|---|---|
| 用户首页与方案推荐 | [01-user-home.png](assets/screenshots/01-user-home.png) |
| 五阶段资源配置 | [02-resource-selection.png](assets/screenshots/02-resource-selection.png) |
| 运营端方案管理 | [03-operator-solution-list.png](assets/screenshots/03-operator-solution-list.png) |
| 运营端模板解析预览 | [04-operator-template-preview.png](assets/screenshots/04-operator-template-preview.png) |

## 阅读建议

- **了解当前范围/需求口径** → 先读 `product/`，再按 `requirements/需求闭环计划.md` 对齐。
- **追实现与缺陷闭环** → `bugs/`（台账 + 冲刺闭环清单）+ `versions/`（各版本变更）。
- **追真实验收证据** → `acceptance/验收证据索引.md`（10 场景总表）+ `验收截图/`。
- **追宿主/云接口阻塞** → `host-contracts/`、`host-defects/`、`engineering/p3-precheck-mapping.md`。

## 维护约定

- 新增文档按上述目录归类；真实云验收与模拟回归两类证据严格分栏，不得混记（见 `验收截图/README.md`）。
- 跨文件链接使用相对路径；移动文件后需同步更新引用。
