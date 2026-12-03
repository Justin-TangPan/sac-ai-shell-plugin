# GitHub 推送准备清单

本文件用于记录本地仓库向外推送到 GitHub 前的状态、门禁和阻塞点。只有产品验收相关工作闭环后才允许实际推送；本文件本身不代表发布。

## 远程信息

- Remote: `origin https://github.com/Justin-TangPan/sac-ai-shell-plugin.git`
- 当前工作分支: `feat/isolated-draft-preview`
- 主分支: `main`, 已跟踪 `origin/main`
- 当前 `feat/isolated-draft-preview` 尚未跟踪远端。

## 当前本地状态

截至 2026-12-03：

- 2026-12-03 已进入提交候选：PM-001/PM-005 均通过真实浏览器验收，`npm test` 159/159，`npm run build` 通过，`git diff --check` 通过。
- 候选变更包含 PM-001 隔离预览修复、PM-005 Hermes 密码迁移、测试、台账和推送清单。

这些内容尚未 commit，也尚未 push。

- 2026-12-03 复检：`git ls-remote --heads origin feat/isolated-draft-preview` 无返回，远端分支仍不存在；需要首次 `git push -u origin feat/isolated-draft-preview`。
- Goal/预算：当前 Goal 为 active，`remainingTokens=null`，无 token 预算限制。
- PM-001 和 PM-005 均已真实浏览器验收通过；PM-002/003/004 仍在待开发/未通过，不阻塞本分支推送。

## 推送前门禁

1. PM-001：真实浏览器打开隔离预览，点击“新建会话”无重复 prompt section/agent-preset 报错，已通过。
2. PM-005：真实浏览器进入 `hermes-agent`，“资源配置”和“AI 与 Skills”仅出现 `admin_password` / 实例登录密码，旧 keypair/Terraform keypair 语义不再出现，已通过。
3. 本地 `npm test`：159/159 通过。
4. 本地 `npm run build`：通过。
5. `git diff --check`：通过。
6. 提交范围仅限 PM-001/PM-005 相关源码、测试、台账和准备清单，不含已发布 catalog/Terraform。
7. 首次 push 到 `feat/isolated-draft-preview`，不直接改 `main`。

## 暂不执行

- 未通过 PM 真实验收前，不 commit DEV 改动。
- 未完成回归和差异检查前，不 push。
- 不修改或覆盖 `main`、`origin/main`、已发布 catalog/Terraform。

## 常见阻塞点

- 本地有未提交文件，推送前必须确认它们属于本任务修复范围。
- `feat/isolated-draft-preview` 没有远端跟踪时，不能用 `git push` 简写；首次应使用 `git push -u origin feat/isolated-draft-preview`。
- DEV 若只修改测试或启动器但未修复真实页面链路，不能进入 commit/push 流程。
