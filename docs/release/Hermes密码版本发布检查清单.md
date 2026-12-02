# Hermes 密码版本发布检查清单

> 状态：候选已实现，未发布。
> 目标版本：`1.0.4`；不要覆盖 `1.0.3`。

## 前置确认

- [ ] 产品明确批准：以密码登录替代 SSH 密钥对。
- [ ] 发布版本号已确认，不覆盖既有 `1.0.3`。
- [ ] 候选 Terraform 已改 `admin_password` + `admin_pass`，无 `keypair_name` / `key_pair`。
- [ ] 候选 `catalog-draft.json` 使用 `admin_password` 的 `secret` 参数。
- [ ] 插件 `secret` 参数链路已验收：不回显、不进入 outputs/日志/Prompt。

## 本地验证

- [ ] `npm run build` 通过。
- [ ] `npm test` 全量通过。
- [ ] `npm run contract:check` 通过，正向证据样例仍满足真实交付契约形状。
- [ ] `terraform fmt -check` 通过。
- [ ] `terraform validate -json` 通过，0 errors、0 warnings。
- [ ] `verify-host-contract.mjs` 的样例证据校验通过。

## 注册新版本

1. 计算候选 Terraform 文件 SHA-256。
2. 将受管模板存入 catalog assets，地址形如 `catalog://sha256/<digest>/deploying-hermes-agent_v1.tf`。
3. 生成新 catalog draft，`version` 使用已批准的新版本号。
4. 使用运营后台流程完成草稿保存、资产校验、提交审核、测试记录、发布。

## 发布门禁

- [ ] 测试记录必须由隔离执行器验证器签署，不得手工登记 pass。
- [ ] 草稿 revision、checksum 与测试记录一致。
- [ ] 已发布资产不可覆盖；新版本发布只新增 release。
- [ ] 发布后检查 `resolve("hermes-agent")` 返回新版本、`previewOnly` 目标值、schema 含 `admin_password`。

## 客户端验收

- [ ] 在真实 Web UI 打开 `/deploy?solution_id=hermes-agent`。
- [ ] 资源选购页显示「实例登录密码」密码输入框。
- [ ] 输入密码后不回显；缺失密码阻断下一步。
- [ ] 规划页/部署前检查显示「已设置（敏感值不展示）」，不显示明文。
- [ ] 预检无真实凭据时仍阻断，不把未知状态当通过。
