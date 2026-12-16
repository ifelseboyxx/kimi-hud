---
name: status
description: Run kimi-hud doctor, preview single-line HUD, and inspect active session telemetry
---

Run `node "<PLUGIN_ROOT>/scripts/install.mjs" doctor` and `node "<PLUGIN_ROOT>/dist/cli.mjs" inspect` (or `kimi-hud doctor` / `kimi-hud inspect` if the CLI shim is on `PATH`) to report:

- Official plugin registration and enabled state in `$KIMI_CODE_HOME/plugins/installed.json`
- Whether `[status_line].command` in `$KIMI_CODE_HOME/tui.toml` is owned by `kimi-hud`
- Node.js runtime compatibility, standalone bundle health, `hud-config.json` validity, and HUD smoke latency (`< 300ms`)
- Active session telemetry summary (thinking effort, 5h/7d/1m plan quota, compaction count, tokens, offline USD/CNY cost, TTFT/throughput, active tools, subagents/swarm, todos, pending approvals)
- Any warnings or Windows `cmd /s` quoted-path hazards detected

Additional user input (if any): $ARGUMENTS
