# @local/dsh-win-toast

Windows 原生 toast 通知 for DeepSeek Harness（DSH Desktop，0.4.x）。

- 一轮运行结束时弹 **Windows 原生 toast**：标题是会话标题，正文是最终回复摘要；带输入框和 `Reply` 按钮，输入的内容作为该会话的新用户消息发回。
- **DSH 在前台时不弹完成 toast**（`completion.suppressWhenForeground`，默认开启）：前台窗口属于 DeepSeek Harness（含标题带 `DeepSeek Harness` 的 DSH 网页界面）时只显示应用内结果，切到后台或最小化后才弹完成提醒。
- 出现待审批请求时弹原生 toast：带「允许一次 / 拒绝」按钮，点击结果等价于在应用内审批卡片作答，仍走 DSH 的正式审批与审计。
- 没有可见的伴侣窗口、托盘图标或悬浮层；只有一个无窗口的 helper 后台进程，由 Host 半启动并在插件卸载时关闭。

## 安装

安装：在 DSH 的 **Plugins** 里添加本仓库根目录，或由插件管理器调用 `install_bundle`（参数为本仓库的绝对路径）。

安装后启用行 `win-toast` 即生效，不需要重启 DSH。关闭这一行即可停用（应用内审批和未读提醒不受影响）。

## 使用

1. **完成回复**：等一轮结束，右下角出现 toast。在 toast 的输入框里输入内容并点击 `Reply`：
   - 会话空闲时开始新一轮；
   - 会话忙碌时默认排队（`reply.mode: queue`），可改为 `steer`；
   - 发送失败（会话已删、过长等）会再弹一条简短提示 toast。
   - 点击 toast 的正文会前置 DSH 主窗口（最小化则还原，隐藏到托盘则重新显示）。
2. **审批**：有待审批请求时，除了应用内卡片，右下角还会出现一个 toast。点击「允许一次 / 拒绝」等同于在应用内点击同样按钮；在应用内先作答会撤掉 toast；X 掉 toast 不会作答，应用内卡片照常等待。

## 配置（`cordis.patch.yml` 中 `win-toast` 行的 `config`）

```yaml
config:
  enabled: true
  completion:
    enabled: true
    notifyOn: [completed, error, max-tokens]   # 可加 aborted / blocked
    includeSubagents: false
    includeSide: false
    maxTitleChars: 64
    maxBodyChars: 400
    coalescePerSession: true
    suppressWhenForeground: true    # DSH 在前台时不弹完成 toast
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
    suppressWhenForeground: false   # 审批 toast 默认总是弹；设为 true 可同样抑制
  helper:
    autoStart: true
    aumid: Local.DshWinToast
```

所有字段可省略，使用上述默认值；非法的值会回退到默认值。

## 限制与说明

- **仅 Windows**（Windows 10 19045 与 Windows 11；本机实测为 Windows 10 19045）。
- **仅 DSH 运行期间**：toast 的回复与审批需要 Host 与 helper 在线；DSH 退出时会撤掉自己弹过的 toast。DSH 关闭期间的轮次不会补弹。
- **审批 toast 需要 DSH 页面在线**：待审批对象存在于浏览器端（隐藏到托盘仍在）。页面崩溃或尚未加载时不会弹审批 toast（与 DSH 应用内审批本身不能被作答的现状一致）。完成提醒只依赖 Host。
- 默认只通知根会话的轮次；`subagent`、`side`、`rewind` 会话默认不弹。
- 审批 toast 不带文本输入框；不提供「记住选择 / 持久允许」。审批只支持一次性允许/拒绝。
- **会被 Windows 专注助手 / 通知设置拦截**：系统层面关闭通知时 toast 不会出现，本插件不绕过。
- 回复文本与审批原因正文永远不写入本插件日志；日志只记 id、类型、错误码，以及 helper / prompt 的失败消息。
- 审批 toast 的按钮文案取自本插件配置 `approval.allowLabel / rejectLabel`（默认中文）；标题与原因文案跟随浏览器界面语言（`navigator.language`）。完成 toast 的 `placeholder / buttonLabel` 取自 `reply` 配置。
- 不修改 `app.asar`；DSH 升级不覆盖本插件，但 DSH 升级后需要重新验证 `PendingApproval` 形状（Client 有特征探测，不匹配时只停用审批 toast）。

## 架构与文件

```
index.js                     Host 入口（inject: sessionController, sessionTitle）
client.js                    Client 入口：订阅 uiSession.pendingInteractions
host/plugin.js               完成监听、回复、审批桥、helper 看护
host/completion.js           turn/end 跟踪、摘要/标题整理
host/reply.js                helper activation → ctx.sessionController.prompt()
host/approval-bridge.js      127.0.0.1:43117–43127 的 HTTP 桥（带 token）
host/helper-client.js        helper 子进程 + NDJSON stdio
host/config.js               配置默认值与校验
host/logger.js               %LOCALAPPDATA%\dsh-win-toast\toast.log（1 MiB 轮转）
helper/*.cs                  .NET Framework 4.8 + WinRT helper 源码
helper/bin/dsh-toast-helper.exe  预编译 helper（Roslyn / 本机 .NET Framework）
shared/bridge-constants.js   token、端口段、协议版本
tools/build-helper.ps1       用本机 Roslyn + Windows SDK 重新编译 helper
tools/gen-bridge-token.mjs   重新生成 Host/Client 共用的 token
tests/                       单元/桥接/客户端观察器测试与手测脚本
```

### helper 的部署与注册

- Host 启动时把 `helper/bin/dsh-toast-helper.exe` 和 `icon.png` 复制到 `%LOCALAPPDATA%\dsh-win-toast\`（`bin\` 下运行，图标在根下）。**必须从 LOCALAPPDATA 运行**：从 workspace 路径启动的可执行文件在本环境会拿到受限令牌（拒绝写注册表和开始菜单）。
- helper 以自有 AUMID `Local.DshWinToast` 注册（每个用户一次，写在 HKCU 与开始菜单）：
  - `HKCU\Software\Classes\AppUserModelId\Local.DshWinToast` → `DisplayName=DeepSeek Harness`、`IconUri=…\dsh-win-toast\icon.png`
  - 开始菜单快捷方式 `DeepSeek Harness Toast.lnk` → 指向 `…\dsh-win-toast\bin\dsh-toast-helper.exe`，带 `System.AppUserModel.ID=Local.DshWinToast`
- toast 的头部名称/图标来自上述注册；卸载插件不会自动删除快捷方式和注册表项（可手动删除）。
- 通过 `set_plugin` 重载行不会因为只改动了 exe 而重新部署；改了 helper 源码后请先 rebuild，再把行 `enabled` 关→开（或重启 DSH）。
- 改了 Host/Client JS 后（workspace 链接目录不在 DSH 的 HMR 监视内），同样把 `win-toast` 行 `enabled` 关→开让它重新装载。

### 数据流

- 完成：`ctx.on('session/event')` → `turn/end`（只处理实时事件）→ `helper show` → WinRT toast → 用户点 Reply → helper `activated{action:'reply', input}` → `ctx.sessionController.prompt({ requestId, sessionId, mode, content:[{type:'text',text}] }, signal)`。
- 审批：Client 看到 `PendingApproval` → `POST /v1/approval` → Host → helper 弹 toast → Client 轮询 `GET /v1/approval/:token` → 得到 `allowed-once`/`rejected` → 再次确认对象仍 `answerable` → `pending.answer(outcome)` → 内置 Remote waterfall 结算并写 `approval/decided`。Host 的 HTTP 桥**没有**提交审批决定的接口；决定只能来自 helper 收到真实按钮点击。应用内先答 / 取消 / 替换时 Client 会 DELETE 撤销 toast。

### 构建与测试

```powershell
# 重新编译 helper（本机 dotnet SDK 的 Roslyn + Windows SDK WinMD + .NET Framework 4.8）
& .\tools\build-helper.ps1

# 测试（在当前环境请直接逐个运行，`node --test` 会因沙箱禁止子进程而失败）
node tests\host-logic.test.mjs
node tests\approval-bridge.test.mjs
node tests\client-observer.test.mjs
```

手测 S1（会真实弹一条带输入框的测试 toast，需要有人点击）：

```powershell
& ([scriptblock]::Create((Get-Content -Raw '.\tests\manual\s1.ps1'))) -Seconds 300
```

### 排障

- 日志：`%LOCALAPPDATA%\dsh-win-toast\toast.log`
- 运行进程：`Get-Process dsh-toast-helper`（host 启动的实例，以及手测时的临时实例）
- 常见问题：
  - `该进程没有程序包标识符 (0x80073D54)`：helper 从受限令牌/受限路径启动，或 AUMID/快捷方式未注册。确认是从 `%LOCALAPPDATA%\dsh-win-toast\bin\` 运行的。
  - `拒绝访问` 写 HKCU/开始菜单：同上（受限令牌）。打包的 helper 必须部署到 LOCALAPPDATA。
  - toast 不显示：检查 Windows 设置 → 系统 → 通知，以及专注助手；确认 `ToastNotifier.Setting` 为 Enabled（helper ready 日志里有 `setting`）。
  - 审批 toast 不出现：确认 DSH 页面在线、`PendingApproval` 仍为原形状（`kind==='approval'`、`answerable`、`answer`），并查看 Host 日志里的 bridge/helper 状态。
  - 点击 toast 只触发 `default`：确认 toast XML 的 `<action arguments="action=reply">` 与 `<input id="reply">` 绑定；helper 必须按 `Windows.UI.Notifications.ToastActivatedEventArgs` 读取 `Arguments` / `UserInput`（UWP 的 `Windows.ApplicationModel.Activation.ToastNotificationActivatedEventArgs` 不是本场景的类型）。

## 验证记录（2026-12-28）

- 单元/桥接测试：`host-logic` 9 项通过，`approval-bridge` 1 项通过，`client-observer` 2 项通过（Client 用真实 bridge + 假 `PendingApproval`，验证注册、轮询、`answer('allowed-once')`、撤销）。
- 真实 Windows 10 toast（手测）：`ToastNotificationManager` 以 `Local.DshWinToast` 显示成功，`Setting=Enabled`；`ToastNotification.Activated` 的实参类型为 `Windows.UI.Notifications.ToastActivatedEventArgs`；输入框 + Reply 按钮回调得到 `action=reply`、`input=<用户输入>`（已验证）。
- 点击 toast 正文（`action=default`）会由 helper 用 Win32 将 `DeepSeek Harness` 主窗口前置；已单独验证聚焦函数可把 Unity 前台切换为 DSH 窗口。
- Host 审批桥 → helper → Windows 通知历史（中文标题与正文、`允许一次 / 拒绝` 按钮）已验证；撤销后通知历史清空。helper stdin 必须显式 UTF-8 解码（中文内容曾触发 JSON 解析错误，已修复）。
- 真实 DSH 安装：`install_bundle` 返回 `applied`，Host 侧 `helper ready pid=… aumid=Local.DshWinToast setting=Enabled`，桥监听 `127.0.0.1:43117`。
- **尚未验证**：真实 DSH 审批请求 → toast → 点击「允许一次/拒绝」的完整 UI 链路（本会话被用户设为 `never` 审批策略，不会产生审批提示）；`client.js` 在真实 DSH 页面中的加载/运行（只在 Node 模拟加载器中验证了逻辑）。完成 toast 的 `Reply → sessionController.prompt` 真实投递待在真实会话上确认。
