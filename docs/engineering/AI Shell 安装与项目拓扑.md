# AI Shell 安装与解决方案实践项目拓扑

## 1. 项目整体拓扑

解决方案实践控制台由两部分组成：

```text
解决方案实践控制台
  = AI Shell（DSH + HWDevkit）
  + SAC Plugin
```

```mermaid
flowchart LR
    User[用户]
    Browser[浏览器 Web UI]

    subgraph ControlPlane[解决方案实践控制台]
        Shell[AI Shell / DSH]
        Devkit[HWDevkit]
        SAC[SAC Plugin]
    end

    subgraph SACCapabilities[SAC 业务能力]
        Catalog[方案目录]
        Engine[配置 / 报价 / 任务 / 实例]
        UI[用户工作台]
        Admin[运营后台]
    end

    subgraph Cloud[华为云]
        RFS[RFS]
        APIs[ECS / VPC / CES / IMS / EIP / Price]
        Resources[VPC / 子网 / 安全组 / EIP / ECS]
    end

    User --> Browser
    Browser --> UI
    UI --> Shell
    Admin --> Catalog
    Catalog --> SAC
    Shell --> SAC
    Devkit --> Shell
    SAC --> Engine
    SAC --> APIs
    SAC --> RFS
    RFS --> Resources
```

### 1.1 AI Shell（DSH + HWDevkit）

AI Shell 是宿主和能力执行层，负责：

- 安装和启动 DSH 客户端。
- 提供 AI 会话、模型、Agent 预设和工具调用。
- 提供凭据、权限、审批和受控执行能力。
- 通过 HWDevkit 访问华为云相关工具和接口。
- 承载 SAC Plugin 的用户端和运营端能力。

### 1.2 SAC Plugin

SAC Plugin 是本项目提供的业务插件，负责：

- 解决方案目录和推荐。
- Terraform 模板解析和变量表单。
- 资源配额、真实报价和部署前检查。
- 五阶段交付面板。
- RFS 部署、恢复、诊断和卸载。
- 实例管理、应用访问和健康状态。
- 运营端方案注册、发布、下架和回退。

### 1.3 用户看到的产品形态

用户完成 AI Shell 安装后，可以：

1. 打开 AI Shell。
2. 通过 SAC Plugin 进入“解决方案实践”。
3. 在 Web 工作台选择方案。
4. 完成配置、报价、部署和应用访问。

如果是团队托管的在线环境，也可以直接访问线上 Web 版本。

## 2. 最终用户安装前须知

安装 AI Shell 前建议确认：

- 操作系统为受支持的 Windows、macOS 或 Linux。
- 设备可以访问华为云 OBS 和业务所需网络。
- 首次安装需要允许应用运行和创建本地配置。
- 真实部署还需要设备或宿主环境具备可用的华为云登录凭据。

安装包来自官方内测分发地址。首次安装出现的系统安全提示通常来自未签名或未公证，不代表安装包一定损坏，但仍应从本文给出的官方地址下载。

## 3. Windows 安装

### 3.1 下载地址

[下载 AI Shell Windows x64 安装包](https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg/latest/ai-shell-win-x64-setup.exe)

直链：

```text
https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg/latest/ai-shell-win-x64-setup.exe
```

### 3.2 安装步骤

1. 下载安装包。
2. 双击运行。
3. 按安装向导点击“下一步”。
4. 等待安装完成并启动 AI Shell。

### 3.3 可能出现的安全提示

内测版暂无数字签名。Windows 可能提示：

- “Windows 已保护你的电脑”
- “未知发布者”

可按以下方式继续：

1. 点击“更多信息”。
2. 确认文件来源为本文给出的 AI Shell 官方地址。
3. 点击“仍要运行”。

这属于内测未签名的预期现象。不要从非官方镜像下载安装包。

### 3.4 安装后检查

- “AI Shell”出现在开始菜单或桌面。
- 应用可以正常启动。
- 设置页能够打开。
- SAC Plugin 加载后能看到“解决方案实践”入口。

## 4. macOS 安装

### 4.1 安装命令

在终端执行：

```bash
curl -fsSL https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg/install.sh | bash
```

安装脚本会自动识别芯片类型，支持 Intel 与 Apple Silicon M 系列，并默认安装到“应用程序”。

### 4.2 首次打开提示

内测版本未经过 Apple 公证。如果系统提示“无法验证开发者”：

1. 在 Finder 中右键点击 AI Shell 图标。
2. 选择“打开”。
3. 在系统确认框中再次选择“打开”。

该提示属于内测未公证的预期现象。

### 4.3 安装后检查

- “应用程序”中能看到 AI Shell。
- 应用能够从启动台打开。
- 终端和图形界面网络均可访问业务所需地址。

## 5. Linux 安装

### 5.1 安装命令

```bash
curl -fsSL https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg/install.sh | bash
```

如果安装目录需要系统权限，请按安装脚本提示处理，不要在没有检查脚本来源的情况下直接使用其他高权限参数。

### 5.2 无桌面环境说明

AI Shell 的 Web/Host 模式可以在受支持的 Linux 环境运行，但 SAC 插件的完整浏览器访问仍需要可用的 Web UI 或远程访问方式。

### 5.3 安装后检查

```bash
ls -la ~/.aishell-app
```

如果使用自定义安装目录，可按环境要求设置：

```bash
export SAC_AI_SHELL_INSTALL=/opt/aishell/linux-unpacked
```

## 6. 在线 Web 版本

无需本地安装时，可访问：

[AI Shell 线上 Web 版本](https://devstation.developer.huaweicloud.com/ai-shell)

直链：

```text
https://devstation.developer.huaweicloud.com/ai-shell
```

线上 Web 版本适合：

- 快速体验 AI Shell。
- 不方便在本地安装桌面客户端的用户。
- 已具备对应华为云登录和网络权限的场景。

线上版本的功能、插件可用性和凭据上下文由线上环境决定。SAC 插件未加载时，不会显示“解决方案实践”控制台。

## 7. AI Shell 安装后如何验证

### 7.1 客户端层面

- AI Shell 能启动。
- 能够打开设置和会话。
- 模型列表可加载。
- 会话中能发送普通消息。

### 7.2 插件层面

- 侧栏出现“解决方案实践”。
- 首页出现已发布方案卡片和推荐提示词。
- 运营后台可以单独访问。

### 7.3 云能力层面

只安装 AI Shell 不会自动完成华为云部署。还需要：

- 已登录 Huawei Cloud。
- HWDevkit 或宿主凭据服务可用。
- 当前 AI Shell 会话具有对应权限。
- RFS、ECS、VPC、CES、价格等接口可访问。

## 8. 本地快速启动 SAC 工作台

完整源码环境建议通过项目启动器启动，不直接手工启动分散进程：

```powershell
Set-Location C:\Users\Administrator\Desktop\Project\sac-ai-shell
.\start-sac-web.bat
```

默认地址：

| 服务 | 地址 |
|---|---|
| 用户工作台 | `http://127.0.0.1:5000/` |
| 运营后台 | `http://127.0.0.1:6001/` |

验证：

```powershell
(Invoke-WebRequest http://127.0.0.1:5000/).StatusCode
(Invoke-WebRequest http://127.0.0.1:6001/).StatusCode
```

预期均为 `200`。

## 9. 常见安装与接入问题

### 9.1 Windows 安装时被 SmartScreen 拦截

先确认安装包确实来自本文的官方 OBS 地址，再选择“更多信息” → “仍要运行”。

### 9.2 macOS 提示“无法验证开发者”

在 Finder 中右键应用并选择“打开”，不要从不明来源下载替代包。

### 9.3 安装后找不到 AI Shell

- Windows：检查开始菜单和默认安装目录。
- macOS：检查“应用程序”。
- Linux：检查 `~/.aishell-app` 或自定义安装目录。

### 9.4 AI Shell 启动了但没有“解决方案实践”

检查：

- SAC Plugin 是否安装或加载。
- 当前 profile 是否指向正确插件目录。
- 插件是否因为版本不兼容而未启动。
- 浏览器 Console 是否有插件加载错误。

### 9.5 能打开控制台但云操作不可用

检查：

- 是否已登录华为云。
- HWDevkit 是否可用。
- 宿主凭据是否已注入 AI Shell。
- 当前文本或产品环境是否关闭云凭据。
- RFS 和只读云 API 是否可以访问。

### 9.6 询价和配额检查失败

先区分：

- 凭据不可用 → 配置登录或 Host 凭据。
- 区域或项目不可访问 → 检查账号权限。
- 配额不足 → 查看已用量、上限和本次需求。
- 查询超时或 403 → 标记 unknown，不得当作通过。
- 模板变量缺失 → 回到 Catalog 和 Terraform 参数检查。

### 9.7 部署按钮没有响应

检查：

- 当前配置是否有效。
- 配额检查是否完成。
- 报价是否有效。
- 是否完成用户确认。
- `/api/aiwb?action=deploy` 是否发出。
- RFS 通道是否已启用。

### 9.8 RFS 部署长时间进行中

检查 Stack、Execution Plan、资源、事件和 Outputs。资源已创建但应用不可访问时，健康状态仍应保持待核验。

### 9.9 应用访问地址打不开

检查 Outputs、安全组、应用初始化、协议、端口和模板 `user_data`。不要把资源运行中直接等同于应用健康。

## 10. 安全与版权说明

- 只从官方 OBS 地址或官方线上入口获取安装包。
- 不要将从第三方获得的安装包替换官方文件。
- 不要把华为云凭据提交到仓库或分享给其他用户。
- 不要把 `.sac-web`、凭据、会话和验收截图上传到公开仓库。
- 内测签名提示不代表可以忽略对下载来源的核验。

## 11. 相关文档

- 项目总体说明：`README.md`
- 开发交接：`docs/engineering/开发指南.md`
- 实现参考：`docs/engineering/开发文档.md`
- 踩坑清单：`docs/engineering/开发踩坑与注意事项.md`
- 产品基线：`docs/product/产品设计与需求规格说明书_V3.1.md`
