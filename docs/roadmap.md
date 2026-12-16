# Roadmap

## v0.1 — Single-Line HUD + Telemetry Inspector + Plugin Installer (Implemented)

Goal: Ship a fast, zero-dependency, offline-first `kimi-hud` that works immediately inside Kimi Code CLI despite the host's single-line footer limit.

1. **Core & Host Contract Baseline (Done)**
   - Strict TypeScript (`isolatedDeclarations`) + Oxc/Vite standalone ESM build + `pnpm verify` zero-warning gate.
   - `KimiStatusLinePayload` parser, terminal text sanitizer, single-line ANSI renderer, `hud` and `cli` entrypoints, `kimi.plugin.json` + `/kimi-hud:setup`, `/kimi-hud:status` & `/kimi-hud:uninstall` commands + `SKILL.md`.
2. **Incremental `wire.jsonl` & Session Collector (Done)**
   - Resolve session directory from `$KIMI_CODE_HOME/session_index.jsonl` (cached with symlink refusal and `$KIMI_CODE_HOME/sessions/` containment).
   - Byte-offset + inode + prefix-hash incremental scanner for `agents/main/wire.jsonl` and `agents/<subagentId>/wire.jsonl`, plus read-only `tasks/*.json` overlay.
   - Extracts `thinkingEffort`, token usage (`inputOther`, `output`, `inputCacheRead`, `inputCacheCreation`), TTFT (`llmFirstTokenLatencyMs`), throughput (`tok/s`), cache hit %, offline USD/CNY cost, active/recent tools, skills, MCPs, subagents/swarm/tower state, todos, and pending approvals.
3. **Cached Non-Locking Git Collector (Done)**
   - `git --no-optional-locks status --porcelain=v2 --branch` + tracked diff stats (`+N -M`), cached under `$KIMI_CODE_HOME/cache/` with configurable TTL and `HEAD`/`index` mtime+size validation (including git worktrees).
4. **High-Density Single-Line HUD + OSC 8 Snapshot (Done)**
   - Configurable inline segment order & presets (`balanced`, `compact`, `minimal`, `perf`, `full`) tuned for Kimi Code's right-truncated line 1 (omitting context % already shown on built-in line 2, front-protecting `alerts`, showing restrained `duration` / `tps` / `cache` / `compactions` / `quota` / `cost` by default while keeping `activity`, `skills`, `mcps`, `rules`, `agents`, `todos`, and `perf` available via `--enable` or `--preset full`), plus priority-aware `maxLineWidth` compaction.
   - Digest-gated `0o600` Markdown snapshot in `$KIMI_CODE_HOME/cache/` linked via OSC 8 `snapshot` tail.
5. **CLI Inspector & Interactive Popup (`kimi-hud` / `-p`) (Done)**
   - Active/recent session discovery (`--list`, `--session`, `--cwd`), structured `--json`, `--md`, section filters (`context`, `git`, `cost`, `perf`, `tools`, `skills`, `mcps`, `agents`, `todos`), single-key-dismiss `-p` overlay, and `--keybindings` generator (tmux / Kitty / WezTerm / Ghostty / iTerm2).
6. **Installer, `tui.toml` Wiring & Doctor (Done)**
   - Ownership-gated `wire` / `unwire` / `on` / `off` / `doctor` commands with backup, atomic writes, and strict UTF-8/TOML validation.
   - Cross-platform CLI shim (`~/.local/bin/kimi-hud`, plus no-space Windows `.cmd` shims avoiding Kimi Code's `cmd /s` quote-stripping bug `#3505`).

## v0.2 — Multi-Line Watch Pane + Interactive Configure + Profile Portability (Implemented)

1. **Companion Watch Pane (`kimi-hud watch`) (Done)**
   - Live multi-line HUD (`full` / `compact` / `swarm` / `minimal` presets) driven by `fs.watch` on active `wire.jsonl` and `session_index.jsonl` with real TTY `columns` width awareness, narrow-pane compaction, and `--once` scripting mode.
   - Ready-to-paste tmux / WezTerm / Kitty / Ghostty split-pane helper templates (`kimi-hud watch --pane`).
2. **Interactive Config Editor (`kimi-hud configure -i`) (Done)**
   - Live ANSI preview + preset/watch-preset/segment toggles + `costCurrency` (`usd` | `cny` | `both`) + `usdToCnyRate` + strict JSON validation.
3. **Sanitized Profile Migration (`export-profile` / `import-profile`) (Done)**
   - Export/import sanitized `config.toml`, `tui.toml`, `mcp.json`, `hud-config.json`, and `plugins/installed.json` while redacting secrets, preserving local secrets on merge, and never touching `credentials/`.
4. **Live 5h / 7d / 1m Plan Quota Polling & Caching (Done)**
   - Detached, lock-guarded background refresh against official allowlisted Kimi `/coding/v1/usages` (`api.kimi.com` / `api.kimi.ai`, no redirects, strictly read-only `access_token`, never refreshes OAuth) cached in `0o600` `kimi_hud_quota.json`, rendered across HUD, OSC 8 snapshot, inspector, and `watch` pane (disableable via `configure --quota off`).

## Upstream Watchlist (Deferred Until Kimi Code Support Lands)

- Multi-line native footer presets (`MoonshotAI/kimi-code#2448`, `#4162`)
- Automatic width-aware single-line compaction (`#2477`)
- Native `stdin` 5h/7d/1m plan quota fields & configurable footer line 2 (`#2435`, `#3231` — parser already ready to prefer `stdin` quota when upstream ships)
