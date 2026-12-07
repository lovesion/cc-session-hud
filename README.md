[English](README.md) · [简体中文](README.zh-CN.md)

# cc-session-hud

A live, one-line HUD for Claude Code, drawn in the documented band directly
above the prompt input. It shows what the current session is doing — turns,
steps, output speed, tokens, prompt-cache hit rate and context fill — and, if
you point it at an endpoint, up to two quota windows at the right edge.

```
⟳ 2 turns 24 steps · ⚡ 103 tok/s · ▦ 5.46M tok · cache 99% · ctx 23%      5h:58% wk:82%
```

- Drawn on the terminal and in the desktop app; it stays put while you type,
  while a turn runs and while the session idles.
- Reads only documented engine APIs (`turn.start`, `turn.step`,
  `session.measure`, `$.session.usage()`, `ui.render AbovePrompt`). No DOM, no
  `app.asar` patching, no injection.
- With no quota endpoint configured it makes **no network requests at all**.
- Keeps no data of its own: figures reset each session and never leave your
  machine.

## Install

At the prompt of a terminal session:

```
/plugin install cc-session-hud --marketplace lovesion/cc-session-hud
```

Answer `y` to add the marketplace, then pick a scope (user scope installs it in
every session).

From a shell:

```
claude plugin install cc-session-hud --marketplace lovesion/cc-session-hud
```

In the desktop app, where `/plugin` does not run: click **+** next to the
prompt box → **Plugins** → **Add marketplace** and enter `lovesion/cc-session-hud`, then
**Add plugin**.

The plugin also installs from a local folder:

```
claude plugin marketplace add "D:\path\to\cc-session-hud"
claude plugin install cc-session-hud@cc-session-hud
```

## Configure

Every option is optional; the HUD works with none of them.

| Field | Default | What it does |
| --- | --- | --- |
| `language` | `en` | Label language, `en` or `zh`. |
| `showStats` | `true` | Draw the session figures on the left. |
| `quotaUrl` | *(empty)* | A `GET` endpoint returning JSON. Empty hides the quota side entirely. |
| `quotaKey` | *(empty)* | Sent in the auth header only. `sensitive`, so it lives in secure storage, never in `settings.json`. Falls back to the `CC_SESSION_HUD_QUOTA_KEY` environment variable. |
| `quotaAuthHeader` | `Authorization` | Header name for the key. |
| `quotaAuthPrefix` | `Bearer ` | Text put before the key in that header; set empty for a raw key. |
| `quotaMode` | `object` | How a window is read: `object` (`{used, cap}` → share left), `percentRemaining`, or `percentUsed`. |
| `quotaLabel1` / `quotaLabel2` | `5h` / `wk` | Labels drawn before each window. |
| `quotaPath1` / `quotaPath2` | *(empty)* | Dot paths into the response JSON. A numeric segment indexes an array (`windows.0.percent`). Empty hides that window. |
| `quotaRefreshSeconds` | *(empty)* | How often the quota side is redrawn, in seconds (1 to 3600). Empty keeps five minutes. Use a low value only for a local endpoint that rotates which account it shows. |

Set them with `/config` (find the `cc-session-hud` rows) or in `settings.json`:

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

### Quota examples

An endpoint that answers:

```json
{ "windows": { "fiveHour": { "used": 42, "cap": 100 },
               "weekly":  { "used": 18, "cap": 60  } } }
```

Use `quotaMode: "object"`, `quotaPath1: "windows.fiveHour"`,
`quotaPath2: "windows.weekly"` → `5h:58% wk:70%`.

An endpoint that answers already-computed remaining shares:

```json
{ "limits": [{ "label": "5h", "remaining": 58 },
             { "label": "week", "remaining": 82 }] }
```

Use `quotaMode: "percentRemaining"`, `quotaPath1: "limits.0.remaining"`,
`quotaPath2: "limits.1.remaining"`.

A response may name the account and label its own windows. A top-level `name`
and a `label` on each window object take precedence over `quotaLabel1` and
`quotaLabel2`:

```json
{ "name": "GOAT",
  "windows": { "first":  { "used": 42, "cap": 100, "label": "5h" },
               "second": { "used": 18, "cap": 60,  "label": "wk" } } }
```

→ `GOAT 5h:58% wk:70%`. This is what makes a rotating endpoint readable: it can
return a different account on every fetch, and the band says which one it is.
Pair it with `quotaRefreshSeconds` so the rotation is redrawn at the pace the
endpoint changes.

### How the quota side behaves

- The first fetch starts when the session opens, then every five minutes (or
  `quotaRefreshSeconds`), and again after each turn (at most once per minute).
  Only the last reading is written to the store, at most once a minute, so a
  short refresh interval does not mean a write every tick.
- A cached reading from the same endpoint and key is drawn at once on the next
  session, then refreshed in the background.
- A failed request keeps the last real reading. With no reading ever, the band
  shows `—` rather than a guessed number.
- The key is only sent in the header you named. It is never written to state,
  the band, a log line or an error message; the cache stores an FNV hash of
  endpoint + key, not the key.

## Uninstall

```
claude plugin uninstall cc-session-hud
claude plugin marketplace remove cc-session-hud
```

Remove the plugin's folder entry under `CLAUDE_CODE_PLUGIN_DIRS` in
`~/.claude/settings.json` if you loaded it that way. Nothing outside those
settings is touched.

## Troubleshooting

- **The line is missing.** Run `claude --debug` and search for
  `cc-session-hud`. A failed hook is skipped and the chain continues, so the
  log line says whether `ui.render` returned a shape the host refused.
- **The quota side shows `—`.** The band reads `—` when the endpoint is
  unreachable, the key is rejected, or the paths name nothing in the response.
  `sync` means the first fetch is still running.
- **The context figure shows `—`.** Some gateways and non-subscription setups
  do not report a context window; nothing is guessed in its place.
- **Editing the plugin.** Run `claude plugin validate <folder>` after changes.
  The engine refuses a hooks module that passes `$` to a closure declared
  inside `register`, or reads a state key or environment variable whose name it
  cannot see as a literal.

## Files

```
cc-session-hud/
├─ .claude-plugin/
│  ├─ plugin.json        # manifest and userConfig
│  └─ marketplace.json   # this repo as a marketplace
├─ hooks/
│  ├─ hooks.json         # modules: ["./register.tsx"]
│  └─ register.tsx       # events, state, the AbovePrompt band
├─ types/
│  └─ index.d.ts         # the $.state contract
├─ tsconfig.json
├─ LICENSE
└─ README.md
```

## License

MIT.
