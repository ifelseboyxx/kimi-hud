---
name: kimi-hud
description: Activate, preview, customize, diagnose, watch, inspect, or cleanly uninstall the kimi-hud terminal statusline and CLI toolkit in Kimi Code CLI.
---

# `kimi-hud` — Setup, Customization, Watch Pane, Diagnostics & Uninstall

Use this skill to manage `kimi-hud` in **Kimi Code CLI** (single-line TUI statusline, clickable OSC 8 snapshots, `wire.jsonl` telemetry inspector, companion watch pane, and sanitized profile migration).

## Resolve `<PLUGIN_ROOT>` First

Resolve `<PLUGIN_ROOT>` strictly relative to this `SKILL.md` file (`../..`, i.e., two directories above `skills/kimi-hud/SKILL.md`). Never hardcode a single path so official `/plugins install` (`~/.kimi-code/plugins/managed/kimi-hud`), local copies, and contributor checkouts all work cleanly.

- Installer entrypoint: `node "<PLUGIN_ROOT>/scripts/install.mjs"`
- CLI entrypoint: `node "<PLUGIN_ROOT>/dist/cli.mjs"` (or `kimi-hud` when the optional CLI shim is on `PATH`)
- HUD hot-path bundle: `<PLUGIN_ROOT>/dist/hud.mjs`

## Host Constraints & Plugin Boundary

- Kimi Code CLI executes `$KIMI_CODE_HOME/tui.toml` `[status_line].command` on line 1 of its 2-row footer (strict single-line stdout, 300ms timeout, 1s throttle); line 2 is built-in (`context: XX%`). Default presets omit `context` on line 1 to avoid duplication.
- **Official plugin vs. `tui.toml` boundary**: Installing/disabling/uninstalling `kimi-hud` via Kimi Code's `/plugins` manager updates `$KIMI_CODE_HOME/plugins/installed.json` and `plugins/managed/kimi-hud/`, and loads/unloads `/kimi-hud:*` commands and this skill — it does **not** touch `$KIMI_CODE_HOME/tui.toml` `[status_line].command`.
- Always apply `tui.toml` edits immediately inside Kimi Code CLI with `/reload-tui` (no restart required).
- Never write, refresh, log, or export `$KIMI_CODE_HOME/credentials/` (background 5h/7d/1m plan quota polling only reads `access_token` in memory for official `api.kimi.com`/`api.kimi.ai` `/usages`, and can be turned off with `configure --quota off`).

## 1. Read-Only Diagnostics First

```bash
node "<PLUGIN_ROOT>/scripts/install.mjs" doctor
node "<PLUGIN_ROOT>/dist/cli.mjs" configure --show
```

## 2. Activate, Pause, or Resume

1. **Wire `tui.toml` + optional CLI shim** (after explicit user confirmation; add `--no-shim` to skip the global `kimi-hud` command or `--bin-dir <dir>` for a custom directory; add `--force` only with consent to back up and replace an existing third-party command):
   ```bash
   node "<PLUGIN_ROOT>/scripts/install.mjs" wire
   ```
2. **Hot-reload immediately inside Kimi Code CLI**:
   ```text
   /reload-tui
   ```
3. **Pause / resume statusline only** (keeps CLI shim and `hud-config.json`):
   ```bash
   node "<PLUGIN_ROOT>/scripts/install.mjs" off
   node "<PLUGIN_ROOT>/scripts/install.mjs" on
   ```

## 3. Preview, Inspect, Watch & Configure

```bash
# Offline single-line preview
node "<PLUGIN_ROOT>/dist/cli.mjs" preview

# Full telemetry inspector, interactive -p popup, and terminal shortcut templates
node "<PLUGIN_ROOT>/dist/cli.mjs" inspect
node "<PLUGIN_ROOT>/dist/cli.mjs" -p
node "<PLUGIN_ROOT>/dist/cli.mjs" --keybindings all

# Multi-line companion watch pane + split-pane templates
node "<PLUGIN_ROOT>/dist/cli.mjs" watch --preset compact
node "<PLUGIN_ROOT>/dist/cli.mjs" watch --pane

# Interactive TUI configurator or flag-based configuration (presets: balanced | compact | minimal | perf | full)
node "<PLUGIN_ROOT>/dist/cli.mjs" configure -i
node "<PLUGIN_ROOT>/dist/cli.mjs" configure --preset balanced --currency both --rate 7.25 --quota on --quota-ttl 120
node "<PLUGIN_ROOT>/dist/cli.mjs" configure --preset full
node "<PLUGIN_ROOT>/dist/cli.mjs" refresh-quota --force

# Sanitized cross-machine profile migration (never touches credentials/)
node "<PLUGIN_ROOT>/dist/cli.mjs" export-profile --out ./kimi-profile.json
node "<PLUGIN_ROOT>/dist/cli.mjs" import-profile ./kimi-profile.json --dry-run
```

## 4. Clean 2-Step Uninstall (Detach Before Removing Plugin)

Always detach `tui.toml` **before** removing `kimi-hud` in `/plugins` so Kimi Code CLI never executes a missing `hud.mjs` path:

1. **Confirm cleanup tier**:
   - Default (`unwire`): restores prior `[status_line].command` (or removes owned entry), removes the owned `kimi-hud` CLI shim, sweeps transient `kimi_hud_*` caches, and preserves `hud-config.json`.
   - Zero-residue (`unwire --purge`): additionally deletes `hud-config.json` and any orphaned `kimi_hud_tui_backup.json` and prints a cleaned-files receipt.
2. **Step 1 — Detach & clean**:
   ```bash
   node "<PLUGIN_ROOT>/scripts/install.mjs" unwire
   # or zero-residue:
   node "<PLUGIN_ROOT>/scripts/install.mjs" unwire --purge
   ```
3. **Step 2 — Reload TUI & remove official plugin inside Kimi Code CLI**:
   ```text
   /reload-tui
   /plugins
   ```
   Then select `kimi-hud` in the interactive `/plugins` menu to remove it.
