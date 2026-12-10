---
name: uninstall
description: Safely detach kimi-hud [status_line].command, remove owned CLI shim, sweep transient caches, and guide official /plugins removal
---

Cleanly uninstall `kimi-hud` in strict detach-first order so Kimi Code CLI never runs a dangling `[status_line].command` after removing the plugin:

1. **Inspect read-only first**: run `node "<PLUGIN_ROOT>/scripts/install.mjs" doctor` to check `tui.toml` ownership, CLI shim, and `hud-config.json`.
2. **Confirm cleanup tier** (skip asking only if `--purge` was already passed in `$ARGUMENTS`):
   - **Default (`unwire`)**: restores previous `[status_line].command` (or removes owned entry), removes the owned `kimi-hud` CLI shim, sweeps transient `$KIMI_CODE_HOME/cache/kimi_hud_*` caches, and **preserves `hud-config.json`** for easy reinstall.
   - **Zero-residue (`unwire --purge`)**: additionally deletes `hud-config.json` and any orphaned `kimi_hud_tui_backup.json` and prints a cleaned-files receipt.
3. **Execute Step 1 (detach & clean)**:
   ```bash
   node "<PLUGIN_ROOT>/scripts/install.mjs" unwire
   # or for zero-residue:
   node "<PLUGIN_ROOT>/scripts/install.mjs" unwire --purge
   ```
4. **Guide Step 2 (official plugin removal & live reload)**: tell the user to run inside Kimi Code CLI:
   ```text
   /reload-tui
   /plugins
   ```
   and select `kimi-hud` in the interactive `/plugins` menu to remove it. (Because Kimi Code does not manage `tui.toml [status_line].command` as a plugin component, always detach via `unwire` before removing `kimi-hud` in `/plugins`.)

Additional user input (if any): $ARGUMENTS
