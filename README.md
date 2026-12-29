# dsh-toast

DeepSeek Harness（DSH）的 Windows / macOS 原生通知插件。

- 一轮运行结束时按平台弹出原生通知：**Windows 10/11** 用 Windows Toast，**macOS 12+** 用 `UserNotifications`。
- 完成通知带输入框和 `Reply` 按钮：输入内容作为该会话的新用户消息发回。
- 默认 DSH 在前台时不弹完成通知（`completion.suppressWhenForeground: true`）；切到后台后才提醒。
- 有待审批请求时弹原生通知，带「允许一次 / 拒绝」按钮；点击结果等价于在应用内审批卡片作答，仍走 DSH 的正式审批与审计。
- 没有常驻托盘或悬浮层：每个平台只有一个由 Host 启动的无窗口 helper 进程，随插件卸载关闭。

两个平台共用同一套 Host / Client 逻辑；`host/platform.js` 根据 `process.platform` 选择 `win32` 或 `darwin` 的后端、部署 helper 并传入相应参数。

## 安装

在 DSH 的 **Plugins** 里添加本仓库根目录，或由插件管理器调用 `install_bundle`，参数为本仓库的绝对路径。安装后启用插件行 `dsh-toast` 即生效。

### macOS 首次授权

首次启动 macOS helper 时会出现系统通知权限弹窗：

> **“DSH Mac Toast” 想要发送通知**

请点 **允许**。若已错过或拒绝，请打开 **系统设置 → 通知 → DSH Mac Toast**，开启“允许通知”，再关闭并重新打开插件行 `dsh-toast`（或重新加载插件）。

这是 macOS 的必需权限；未授权时不会显示通知。系统权限弹窗只能由用户本人在系统界面中确认，插件不会绕过或代点。

### Windows 注册

Windows helper 首次启动时仍按原实现为当前用户注册 AUMID `Local.DshToast` 及开始菜单快捷方式；卸载插件不会自动删除这些注册项（可手动删除）。

## 使用

### 完成通知

1. 等一轮结束，通知出现（macOS 在右上角 / 通知中心，Windows 在右下角）。
2. 在通知里点 `Reply`：
   - macOS：展开通知后出现 Reply 输入框；
   - Windows：toast 自带输入框和 Reply 按钮。
3. 输入并提交：
   - 会话空闲时开始新一轮；
   - 会话忙碌时默认排队（`reply.mode: queue`），可改为 `steer`；
   - 内容为空、超长或发送失败时会再弹一条简短提示通知；
   - 点击通知正文会前置 DSH 主窗口。
4. 同一会话默认撤掉旧通知，只保留最后一条可回复的完成通知（`completion.coalescePerSession`）。

### 审批通知

待审批请求出现时，标题为「需要审批：工具名」、正文为原因、按钮为「允许一次 / 拒绝」：

- 点「允许一次」→ 应用内审批卡片 outcome 为 `allowed-once`；
- 点「拒绝」→ `rejected`；
- 点通知正文 → 只前置 DSH（macOS 会回到 DSH Desktop），不提交决定；
- 关掉 / 清除通知或点击正文 → 不作答，应用内审批卡片照常等待；
- 在应用内先作答 → 通知被撤下；
- helper 或通知丢失后，只要审批仍 answerable，Client 会重新登记并重弹。

审批通知不带 Reply 输入框，不提供“记住选择 / 持久授权”；每次只能是 `allowed-once` 或 `rejected`。在 macOS 通知权限被明确拒绝（`not-authorized`）时，Host 会把该待审批请求标为 `unavailable`，Client 停止无意义重试；在系统设置里授权后重新加载插件即可恢复。

## 配置

在 `cordis.patch.yml` 的 `dsh-toast` 行中修改 `config`。所有字段均可省略，非法值回退到默认值：

```yaml
config:
  enabled: true
  completion:
    enabled: true
    notifyOn: [completed, error, max-tokens]   # 也支持 aborted / blocked / interrupted / forked
    includeSubagents: false
    includeSide: false
    maxTitleChars: 64
    maxBodyChars: 400
    coalescePerSession: true
    suppressWhenForeground: true
  reply:
    enabled: true
    mode: queue            # queue | steer
    maxChars: 4000
    placeholder: Reply to DSH
    buttonLabel: Reply
  approval:
    enabled: true
    allowLabel: 允许一次
    rejectLabel: 拒绝
    timeoutMs: 600000
    maxPending: 8
    suppressWhenForeground: false
  helper:
    autoStart: true
    aumid: Local.DshToast             # Windows AUMID
    targetBundleId: com.deepseek.dsh     # macOS：前置和前台判断的目标应用
```

- `completion.notifyOn` 默认只通知正常完成、出错和达到输出上限；根会话以外默认不弹（`subagent` / `side` / `rewind`）。
- macOS 前台抑制：DSH Desktop 的 bundle id 为 `com.deepseek.dsh` 时直接识别；若前台是浏览器，会尝试用前台窗口标题是否包含 `DeepSeek Harness` 判断。读取其他应用窗口标题可能受 macOS“屏幕录制”权限限制；拿不到标题时仅退回应用名 / bundle id 判断。
- Windows 前台抑制：由 Windows helper 调用 Win32 前台窗口检测（沿用原实现）。
- `reply.buttonLabel` / `placeholder` 在 Windows 用于 Toast XML 的输入框和按钮；在 macOS 转为 `UNTextInputNotificationAction` 的标题、按钮文字和占位文案。
- `approval.allowLabel` / `rejectLabel` 是通知按钮文案，取本插件配置；审批标题与原因文案来自当前 DSH Client 语言。
- `helper.aumid` 仅 Windows 使用；`helper.targetBundleId` 仅 macOS 使用。

## 限制与说明

- **仅 Windows 10/11 或 macOS 12+**（Linux 上插件静默不启用通知，只在日志记录 unsupported platform）。当前 macOS helper 为 Apple Silicon（arm64）构建；其他架构可用下方脚本重新构建。
- **仅 DSH 运行期间有效**：回复与审批依赖 Host / Client / helper 在线；DSH 退出时 helper 会清掉自己弹过的通知。DSH 关闭期间的轮次不会补弹。
- **审批通知需要 DSH 页面在线**：待审批对象在浏览器端；页面崩溃或尚未加载时不会弹审批通知（与应用内审批本身不可作答一致）。完成通知只依赖 Host。
- **系统通知设置会被遵守**：Windows 专注助手 / 通知设置、macOS 通知样式 / 专注模式都可能拦截横幅；本插件不绕过。macOS 通知的输入框与操作按钮由系统在展开通知后提供。
- **回复正文与审批原因不写入插件日志**：日志只记 session id、turn、reason 类型、错误码、helper 状态等。
- **不修改 `app.asar`**；DSH 升级不覆盖插件。审批对象形状不匹配时 Client 会自行停止审批通知，完成通知仍可工作。
- 本地审批桥只监听 `127.0.0.1`，带独立 token，并只允许 loopback 或 `dsh-app://app` 来源；桥只负责登记 / 查询 / 撤销，没有提交审批决定的接口。决定只能来自真实通知按钮点击。
- 卸载 / 关闭插件不会自动清除 Windows 的 AUMID / 快捷方式或 macOS 的通知权限条目；可手动移除。

## 架构与文件

```text
index.js                       Host 入口（inject: sessionController, sessionTitle, sessions）
client.js                      Client 入口：订阅 uiSession.pendingInteractions；
                               同一份浏览器代码服务 Windows / macOS
host/plugin.js                 共享 Host：完成监听、回复、审批桥、helper 看护
host/platform.js               按 process.platform 选择后端的 Windows / macOS 适配层
host/completion.js             turn/end 跟踪、摘要/标题整理
host/reply.js                  helper activation → ctx.sessionController.prompt()
host/approval-bridge.js        127.0.0.1:43117–43127 的 HTTP 桥（带 token）
host/helper-client.js          helper 子进程 + NDJSON stdio（命令与参数来自适配层）
host/config.js                 配置默认值与校验（aumid / targetBundleId）
host/logger.js                 平台对应目录下的 toast.log（1 MiB 轮转）
helper/*.cs                    Windows helper 源码（.NET Framework 4.8 + WinRT）
helper/bin/dsh-toast-helper.exe 预编译 Windows helper
helper-mac/src/*.swift         macOS Swift + UserNotifications helper 源码
helper-mac/Info.plist          macOS app bundle 元数据（bundle id: local.dsh.mac-toast）
helper-mac/bin/DshMacToast.app 预编译、ad-hoc 签名的 macOS helper（arm64）
helper-mac/AppIcon.svg         macOS app 图标源文件
helper/AppRegistration.cs 等   Windows AUMID / 开始菜单注册和 Toast XML
shared/bridge-constants.js     token、端口段、协议版本
tools/build-helper.ps1         Windows helper 构建脚本（沿用）
tools/build-mac-helper.sh      macOS helper 构建与签名脚本
tools/gen-bridge-token.mjs     重新生成 Host / Client 共用 token
tests/                         Node 单元 / 桥接 / Client 观察器 / 平台适配测试
tests/manual/s1.ps1            Windows 手测脚本
tests/manual/*.mjs             macOS helper 与完成通知 + Reply 端到端手测脚本
```

### 数据流

- **完成**：`ctx.on('session/event')` → `turn/end`（只处理实时事件）→ 平台 helper `show` → 原生通知 → 用户点 `Reply` → helper `activated{action:'reply', input}` → `ctx.sessionController.prompt({ requestId, sessionId, mode, content:[{type:'text',text}] }, signal)`。
- **审批**：Client 看到 `PendingApproval`（`kind === 'approval'`、`answerable`、`answer`）→ `POST /v1/approval` → Host → helper 弹带按钮的通知 → Client 轮询 `GET /v1/approval/:token` → 得到 `allowed-once` / `rejected` → 再次确认仍 `answerable` → `pending.answer(outcome)` → DSH Remote waterfall 结算并写 `approval/decided`。应用内先答 / 取消 / 替换时 Client 会 DELETE 撤销通知。
- **helper 生命周期**：Host 用平台适配层部署 helper；helper 的 stdout 是非敏感的 NDJSON 控制消息（ready / shown / activated / dismissed / suppressed / error），stderr 仅写错误诊断，Host 将其转入轮转日志。
- **Windows**：helper 在 `%LOCALAPPDATA%\dsh-toast\bin\dsh-toast-helper.exe` 运行；Host 传 `--aumid`。源码、AUMID 注册和 WinRT Toast XML 均沿用原实现。
- **macOS**：Host 将 `helper-mac/bin/DshMacToast.app` 复制到 `~/Library/Application Support/dsh-mac-toast/`（稳定路径，同时清除工作区文件提供器 xattr），传 `--target-bundle-id com.deepseek.dsh`；helper 用 `UNUserNotificationCenter` 显示通知，`UNTextInputNotificationAction` 提供 Reply 输入框，审批按钮走 `UNNotificationAction`。

### 日志位置

- Windows：`%LOCALAPPDATA%\dsh-toast\toast.log`
- macOS：`~/Library/Logs/dsh-mac-toast/toast.log`

### 构建与测试

Node 测试不依赖真实通知权限：

```sh
cd dsh-toast
node --test tests/*.test.mjs
```

Windows（PowerShell；在本环境请逐个运行测试，`node --test` 可能因沙箱禁止子进程而失败）：

```powershell
& .\tools\build-helper.ps1
node tests\host-logic.test.mjs
node tests\approval-bridge.test.mjs
node tests\client-observer.test.mjs
node tests\platform.test.mjs
& ([scriptblock]::Create((Get-Content -Raw '.\tests\manual\s1.ps1'))) -Seconds 300
```

macOS：

```sh
./tools/build-mac-helper.sh
./helper-mac/bin/DshMacToast.app/Contents/MacOS/DshMacToast --version
node tests/manual/helper-smoke.mjs "测试标题" "这是一条测试通知"
node tests/manual/completion-live.mjs
```

`helper-smoke.mjs` 会启动 macOS helper 并发送一条真实通知（需要通知权限）；`completion-live.mjs` 用假 Host ctx + 生产路径 helper 发送带 Reply 输入框的完成通知，验证回传请求。运行这两个手测脚本前，请先在插件管理器关闭 `dsh-toast` 行，测完再启用，避免两个 helper 实例共用同一个通知身份（macOS 同一 bundle id 的 helper 会重置通知类别）。Windows 手测脚本 `s1.ps1` 的行为与原来一致。

## 验证记录

### 2026-12-28（Windows，原实现）

- 原 Windows 实现（使用旧 AUMID）曾用 WinRT `ToastNotificationManager` 在 Windows 10 19045 真机验证成功；toast 输入框 + Reply 回调、点击正文前置 DSH 窗口、审批按钮 / 撤销 / 中文标题正文均通过。本次改名后 Host 会通过 `--aumid` 传入 `Local.DshToast`，并部署到新的数据目录。
- 原单元 / 桥接测试 10 + 1 + 2 项通过；本轮跨平台改动后，Node 测试共 19 项通过（新增平台适配 4 项，并扩充配置 / 客户端用例）。
- **本轮未在 Windows 真机复测**：本机是 macOS。Windows helper 的 C# 源码已同步改名为 `DshToast`，预编译 `helper/bin/dsh-toast-helper.exe` 未在本机重新编译（Host 仍显式传 `--aumid`，协议和功能未变）；Windows 适配层保留原部署 / `--aumid` / ready 日志契约，并由 `tests/platform.test.mjs` 覆盖参数和就绪信息。

### 2026-12-29（macOS，本次跨平台适配）

- `tools/build-mac-helper.sh` 在临时目录中编译、ad-hoc 签名并校验 arm64 helper；`--version` 输出 `dsh-mac-toast-helper 1.0.0`。
- 安装后启用 `dsh-toast` 行，Host 日志 `authorization=authorized alert=enabled`；helper 进程监听 `127.0.0.1:43117`（共用桥），`/v1/health` 返回 `helper: ready`。关闭行后 helper / 桥监听消失，再启用后恢复。
- Client boot graph 中包含 `@local/dsh-toast` 的 boot 行；Client 观察器用 Node 模拟加载器验证订阅、登记、轮询、批准、撤回，以及 `unavailable` 后停止重试。
- 真实 macOS 通知：`getDeliveredNotifications()` 能读到已提交的标题、正文与 id（`helper-smoke.mjs`）。合并版端到端完成通知中，用户在 `Reply` 输入框发送「合并版回复成功」，Host 记录到 `sessionController.prompt` 的请求内容、`queue` 模式和 session id 均正确（`completion-live.mjs`）。
- 审批通知：向合并版运行中的桥（43117）登记测试审批，真实 helper 弹出带按钮的通知；用户点击「允许一次」后桥状态由 `pending` 变为 `allowed-once`。合并前的原型阶段也实测过点击「拒绝」得到 `rejected`。测试 token 均已 DELETE 清理，未触动真实会话。
- 测试期间发现：把 helper 临时复制到 `/tmp` 时 macOS 会接受请求但不显示横幅；因此生产代码只从 Application Support 路径运行 helper，手测脚本也使用该生产路径。
- **未完成的可视化检查**：当前环境未授予 CUA 的辅助功能 / 屏幕录制权限，无法截取 Plugin Manager 页面；`locale/{en,zh}.json`、`icon.svg`、`icon.png`、macOS `.icns` 已做静态校验，实际页面渲染留待用户侧确认。

## 排障

- **macOS 没有任何通知**：先看系统设置 → 通知 → **DSH Mac Toast** 是否允许；再查 `~/Library/Logs/dsh-mac-toast/toast.log` 中的 `helper ready … authorization=`、`not-authorized`、`native notification accepted`。
- **macOS 审批通知不出现**：确认 DSH 页面在线；看日志里的 bridge 监听端口与 helper 状态；删除该审批后重新触发。
- **macOS Reply 框不见**：点击的是「完成通知」吗？审批通知不带输入框；把指针移到通知上 / 展开通知后点 `Reply`，系统会显示输入框。检查通知样式是否为“无”或被专注模式拦截。
- **Windows 通知不显示**：检查 Windows 设置 → 系统 → 通知、专注助手，以及 helper ready 日志里的 `setting=`。常见错误 `0x80073D54` / 写 HKCU 拒绝访问均与 helper 从受限令牌或受限路径启动有关；确认它从 `%LOCALAPPDATA%\dsh-toast\bin\` 运行。
- **helper 未启动**：Windows 看 `%LOCALAPPDATA%\dsh-toast\bin\dsh-toast-helper.exe` 是否存在；macOS 看 `~/Library/Application Support/dsh-mac-toast/DshMacToast.app`，可运行 `... --version`、`--print-foreground`；`codesign --verify --deep --strict ...` 应通过。
- **改了 helper 源码**：Windows 用 `tools/build-helper.ps1` 重新编译后关闭再启用插件行；macOS 用 `tools/build-mac-helper.sh`，然后关闭再启用 `dsh-toast` 行触发重新部署。
