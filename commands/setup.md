---
name: setup
description: Check health, wire kimi-hud [status_line].command in ~/.kimi-code/tui.toml, and install the optional CLI shim
---

Set up `kimi-hud` from the active `<PLUGIN_ROOT>` (resolved relative to this plugin directory — typically `~/.kimi-code/plugins/managed/kimi-hud` after `/plugins install https://github.com/ifelseboyxx/kimi-hud`):

1. **Inspect read-only first**: run `node "<PLUGIN_ROOT>/scripts/install.mjs" doctor` and summarize Node.js compatibility, plugin registry status (`plugins/installed.json`), `tui.toml` `[status_line].command` ownership, `hud-config.json`, CLI shim, and HUD smoke latency (`< 300ms`).
2. **Explain before mutating**: if `[status_line].command` is not yet owned by `kimi-hud`, state clearly what `node "<PLUGIN_ROOT>/scripts/install.mjs" wire` writes (atomic `tui.toml` update + optional CLI shim; pass `--no-shim` to skip the global `kimi-hud` command, or `--bin-dir <dir>` for a custom bin directory). If a third-party command already exists, explain that `--force` backs it up before replacing and wait for explicit confirmation.
3. **Wire after confirmation**: run `node "<PLUGIN_ROOT>/scripts/install.mjs" wire` (or `on` / `off` / `unwire` as requested).
4. **Activate without restarting**: remind the user to run `/reload-tui` inside Kimi Code CLI so the new status line takes effect immediately, and mention `kimi-hud configure -i` and `kimi-hud watch --pane`.

Additional user input (if any): $ARGUMENTS
