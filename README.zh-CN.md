[简体中文](README.zh-CN.md) · [English](README.md)

# cc-session-hud

Claude Code 的一行实时 HUD，画在输入框上方那条官方允许的区域里。它显示当前
会话在做什么——轮次、步数、输出速度、token、prompt 缓存命中率和上下文占用——
如果在配置里指向一个配额端点，右侧还能显示最多两个配额窗口。

```
⟳ 2 turns 24 steps · ⚡ 103 tok/s · ▦ 5.46M tok · cache 99% · ctx 23%      5h:58% wk:82%
```

- 终端和桌面 App 里都会绘制；输入时、回合运行时、会话空闲时都稳定存在。
- 只读官方文档化的引擎 API（`turn.start`、`turn.step`、`session.measure`、
  `$.session.usage()`、`ui.render AbovePrompt`）。不碰 DOM，不打 `app.asar`
  补丁，不做注入。
- 没配置配额端点时**完全不发网络请求**。
- 不保留自己的数据：数字每个会话重置，永远不离开你的机器。

## 安装

在终端会话的提示符里：

```
/plugin install cc-session-hud --marketplace lovesion/cc-session-hud
```

回答 `y` 添加 marketplace，然后选作用域（user 作用域会在每个会话里安装）。

在 shell 里：

```
claude plugin install cc-session-hud --marketplace lovesion/cc-session-hud
```

桌面 App 里 `/plugin` 跑不了：点输入框旁的 **+** → **Plugins** →
**Add marketplace**，输入 `lovesion/cc-session-hud`，再点 **Add plugin**。

也可以从本地目录安装：

```
claude plugin marketplace add "D:\path\to\cc-session-hud"
claude plugin install cc-session-hud@cc-session-hud
```

## 配置

所有选项都可选；一个都不配 HUD 也能用。

| 字段 | 默认 | 作用 |
| --- | --- | --- |
| `language` | `en` | 标签语言，`en` 或 `zh`。 |
| `showStats` | `true` | 在左侧绘制会话数字。 |
| `quotaUrl` | *（空）* | 返回 JSON 的 `GET` 端点。留空则完全隐藏配额部分。 |
| `quotaKey` | *（空）* | 只放在认证头里发送。`sensitive`，存在安全存储中，不写进 `settings.json`。回退到环境变量 `CC_SESSION_HUD_QUOTA_KEY`。 |
| `quotaAuthHeader` | `Authorization` | key 所在的头名。 |
| `quotaAuthPrefix` | `Bearer ` | 该头里放在 key 前面的文本；裸 key 设为空。 |
| `quotaMode` | `object` | 窗口的读取方式：`object`（`{used, cap}` → 剩余占比）、`percentRemaining` 或 `percentUsed`。 |
| `quotaLabel1` / `quotaLabel2` | `5h` / `wk` | 每个窗口前绘制的标签。 |
| `quotaPath1` / `quotaPath2` | *（空）* | 响应 JSON 里的点路径。数字段表示数组下标（`windows.0.percent`）。留空则隐藏该窗口。 |
| `quotaRefreshSeconds` | *（空）* | 配额部分的刷新间隔，秒（1–3600）。留空保持五分钟。只有本地端点会轮换账号时才需要设小。 |

用 `/config` 设置（找 `cc-session-hud` 那几行），或写进 `settings.json`：

```json
{
  "pluginConfigs": {
    "cc-session-hud": {
      "options": {
        "language": "en",
        "quotaUrl": "https://example.com/api/usage",
        "quotaMode": "object",
        "quotaPath1": "windows.fiveHour",
        "quotaPath2": "windows.weekly"
      }
    }
  }
}
```

### 配额示例

端点返回：

```json
{ "windows": { "fiveHour": { "used": 42, "cap": 100 },
               "weekly":  { "used": 18, "cap": 60  } } }
```

用 `quotaMode: "object"`、`quotaPath1: "windows.fiveHour"`、
`quotaPath2: "windows.weekly"` → `5h:58% wk:70%`。

端点直接返回算好的剩余占比：

```json
{ "limits": [{ "label": "5h", "remaining": 58 },
             { "label": "week", "remaining": 82 }] }
```

用 `quotaMode: "percentRemaining"`、`quotaPath1: "limits.0.remaining"`、
`quotaPath2: "limits.1.remaining"`。

响应还可以给账号命名，并让每个窗口自带标签。顶层的 `name` 和窗口对象上的
`label` 优先于 `quotaLabel1` / `quotaLabel2`：

```json
{ "name": "GOAT",
  "windows": { "first":  { "used": 42, "cap": 100, "label": "5h" },
               "second": { "used": 18, "cap": 60,  "label": "wk" } } }
```

→ `GOAT 5h:58% wk:70%`。这正是让轮换端点可读的关键：它每次请求可以返回不同
账号，状态条会显示当前是哪一个。配合 `quotaRefreshSeconds`，让轮换按端点的变化
节奏重绘。

### 配额部分的行为

- 第一次请求在会话打开时发出，之后每五分钟（或 `quotaRefreshSeconds`）一次，
  每个回合结束后再一次（每分钟最多一次）。只有最后一次读数会写进存储，且每分钟
  最多写一次，所以短的刷新间隔不等于每个 tick 都写盘。
- 同一端点和 key 的缓存读数会在下个会话立即画出，然后在后台刷新。
- 请求失败时保留上一次真实读数。如果从来没有成功过，状态条显示 `—`，而不是猜一个
  数字。
- key 只放在你指定的头里发送。它不会写进状态、状态条、日志行或错误信息；缓存存的
  是端点和 key 的 FNV 哈希，不是 key。

## 卸载

```
claude plugin uninstall cc-session-hud
claude plugin marketplace remove cc-session-hud
```

如果你是通过 `CLAUDE_CODE_PLUGIN_DIRS` 加载的，删掉 `~/.claude/settings.json`
里对应的目录条目。除此之外不会动任何东西。

## 排错

- **整行不见了。** 跑 `claude --debug` 搜 `cc-session-hud`。失败的 hook 会被跳过，
  链路继续，所以日志行会说明 `ui.render` 是否返回了宿主拒绝的形状。
- **配额显示 `—`。** 端点不可达、key 被拒，或路径在响应里找不到东西时，状态条显示
  `—`。`sync` 表示第一次请求还在进行。
- **上下文数字显示 `—`。** 一些网关和非订阅环境不上报上下文窗口，这里不会拿别的
  数字去猜。
- **修改插件。** 改完跑 `claude plugin validate <folder>`。引擎会拒绝在 `register`
  内部声明的闭包里使用 `$` 的 hooks 模块，也会拒绝读取名字不是字面量的状态键或
  环境变量。

## 文件

```
cc-session-hud/
├─ .claude-plugin/
│  ├─ plugin.json        # 清单和 userConfig
│  └─ marketplace.json   # 把本仓库作为 marketplace
├─ hooks/
│  ├─ hooks.json         # modules: ["./register.tsx"]
│  └─ register.tsx       # 事件、状态、AbovePrompt 状态条
├─ types/
│  └─ index.d.ts         # $.state 契约
├─ tsconfig.json
├─ LICENSE
├─ README.md
└─ README.zh-CN.md
```

## 许可

MIT。
