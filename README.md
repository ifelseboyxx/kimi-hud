<div align="center">

<img src="assets/logo.svg" width="84" alt="kimi-hud logo">

# kimi-hud

**A live terminal HUD below your Kimi Code CLI prompt — with 5h/7d quotas, snapshots, companion watch pane & profile portability.**<br>
Thinking effort, non-locking Git diff stats, 5h/7d plan quota, offline USD/CNY cost, TTFT & throughput, active tools, subagents, todos, and clickable OSC 8 snapshots — zero build, zero runtime dependencies.

[![CI](https://github.com/ifelseboyxx/kimi-hud/actions/workflows/ci.yml/badge.svg)](https://github.com/ifelseboyxx/kimi-hud/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform: macOS · Linux · Windows](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-lightgrey.svg)
![Node ^22.20 || >=24](https://img.shields.io/badge/node-%5E22.20%20%7C%7C%20%3E%3D24-brightgreen.svg)
![Zero Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-22D3EE)
[![Stars](https://img.shields.io/github/stars/ifelseboyxx/kimi-hud)](https://github.com/ifelseboyxx/kimi-hud/stargazers)

[Install](#install) · [What you see](#what-you-see) · [Overflow inspector & watch pane](#overflow-inspector--companion-watch-pane) · [Configure](#configure) · [Uninstall](#uninstall) · [简体中文](README.zh-CN.md)

</div>

## Why

While Kimi Code CLI runs a turn, its built-in footer only shows basic hints and context percentage — you cannot see active thinking effort, real-time Git diff stats, session token spend in USD/CNY, streaming speed and TTFT, active tools, subagent/swarm progress, or pending approvals without interrupting the session or reading `wire.jsonl`.

Because Kimi Code CLI's `[status_line].command` currently replaces **line 1 only** (with a 300 ms hard timeout, 1 s throttle, and line 2 hardcoded to `context: XX%`), `kimi-hud` pairs a sub-50 ms high-density single-line HUD with live 5h/7d plan quota caching, clickable OSC 8 Markdown snapshots, an interactive `-p` popup inspector, and a real-time multi-line companion watch pane — all driven by one shared incremental `wire.jsonl` collector with zero runtime dependencies.

## What you see

Inside Kimi Code CLI, `kimi-hud` renders line 1 above Kimi Code's built-in line 2 (default presets omit `context` on line 1 to avoid duplicating line 2):

```text
 auto | [K3.1 Pro] high | kimi-hud git:(main*) +48 -12 +1^ | ~$0.185 | 5h 73%(2h14m) · 7d 74%(4d6h) | ▸ Edit(wire-collector.ts) | skill:ask-matt | mcp:2 | agents:1/2 | ◐ todo:2/4 | snapshot
 ctrl+o expand                                                                                context: 42% (110k/262k)
```

For full multi-row diagnostics side-by-side in a split pane, run `kimi-hud watch`:

```text
 KIMI HUD · ses-20261128
 ----------------------------------------------------------------------------------------
 Context  [kimi-code/k3.1-pro] think:high | ctx:110.0k tok | dir:kimi-hud | auto
 Git      main (dirty) | S:1 M:1 ?:0 | +48 -12 | ^1 v0
 Quota    5h: 73% left (2h14m) | 7d: 74% left (4d6h)
 Cost     ~$0.185 / ¥1.34 | total:148.0k (in:18.0k cache:120.0k/87% out:10.0k)
 Perf     TTFT 410ms (avg 430ms) | 86 tok/s | turn:active
 Tools (6)
   ▸ Edit wire-collector.ts
   ✓ Read format-statusline.ts
 Agents (2)
   ◐ coder [running] 24.5k tok
   ✓ reviewer [completed] 12.1k tok
 Todos (2/4)
   ◐ Verify status_line rollback guards
```

- **Identity & Mode (`mode`, `model`, `thinking`)** — permission/runtime badges (`auto`, `yolo`, `plan`, `swarm`, `tower`), active model alias, and thinking effort (`low` / `medium` / `high` / `xhigh` / `max`)
- **Workspace & Git (`workspace`, `git`)** — repo folder plus cached non-locking Git status (`git:(branch*)`, `+N -M` tracked diff lines, `+N^-Mv` ahead/behind, neutralizing repo-local hooks/filters/textconv and disabling partial-clone lazy fetches)
- **Cost, Quota & Perf (`cost`, `quota`, `perf`, `cache`)** — 100% offline USD / CNY session cost (`~` when estimated), live **5h rolling & 7d weekly plan quota** (`5h 73%(2h14m) · 7d 74%(4d6h)` with color thresholds and stale dimming, backed by async cached `/coding/v1/usages`), plus TTFT, streaming throughput (`tok/s`), and cache hit ratio
- **Live Activity, Capabilities & Snapshot (`activity`, `skills`, `mcps`, `rules`, `agents`, `todos`, `alerts`, `snapshot`)** — running tools, most-recently-activated skill (`skill:ask-matt` glowing cyan while active, calm dim when settled), connected MCP health (`mcp:2` calm, `mcp:1/2!` bold red on failure with zero duplicate alert noise), optional `AGENTS.md:N` rules count, subagent/swarm counts, todo progress, approval/retry alerts, and a digest-gated clickable OSC 8 `snapshot` link opening the local `0o600` Markdown snapshot

### Single-line presets

| Preset | Default Inline Segments | Best For |
| :--- | :--- | :--- |
| `balanced` *(default)* | `mode`, `model`, `thinking`, `workspace`, `git`, `cost`, `quota`, `activity`, `skills`, `mcps`, `agents`, `todos`, `alerts`, `snapshot` | Daily coding with full single-line signal |
| `compact` | `mode`, `model`, `thinking`, `workspace`, `git`, `cost`, `quota`, `alerts`, `snapshot` | Narrower terminals without activity/perf rows |
| `minimal` | `mode`, `model`, `workspace`, `git` | Clean minimal footer bar |
| `perf` | `mode`, `model`, `thinking`, `workspace`, `git`, `perf`, `cache`, `cost`, `quota`, `alerts`, `snapshot` | Throughput, TTFT, cache hit, cost, and quota focus |

Companion `watch` pane supports `full` *(default)*, `compact`, `swarm`, and `minimal` multi-row layouts with automatic TTY width compaction.

## Install

Requires **Node.js `^22.20.0 || >=24.0.0`** on macOS, Linux, or Windows. Zero build step required (`dist/` is tracked in the repository).

Inside **Kimi Code CLI**, install `kimi-hud` via the official plugin manager:

```text
/plugins install https://github.com/ifelseboyxx/kimi-hud
```

Then run the bundled plugin setup command inside Kimi Code CLI to inspect health and wire `~/.kimi-code/tui.toml`:

```text
/kimi-hud:setup
```

Or run the bundled installer script directly from your terminal, then hot-reload Kimi Code CLI without restarting:

```bash
# Wire [status_line].command in ~/.kimi-code/tui.toml & install the `kimi-hud` CLI command
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs wire
```

Inside Kimi Code CLI, activate immediately with:

```text
/reload-tui
```

> **Note on official plugin toggle vs. `tui.toml`:** Because Kimi Code CLI does not manage `[status_line].command` as a declarative plugin component, disabling or uninstalling `kimi-hud` inside `/plugins` only updates `~/.kimi-code/plugins/installed.json` and `plugins/managed/kimi-hud/` (unloading `/kimi-hud:*` commands and the skill) — it does **not** touch `~/.kimi-code/tui.toml`. Use `node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs off` / `on` to pause or resume the status line, and always run `unwire` before `/plugins uninstall kimi-hud`.

<details>
<summary><strong>Advanced options: <code>--no-shim</code>, custom <code>--bin-dir</code>, diagnostics, Windows shim &amp; contributor source build</strong></summary>

```bash
# Wire tui.toml only without installing the global `kimi-hud` CLI shim
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs wire --no-shim

# Install the `kimi-hud` CLI shim into a custom bin directory (or set KIMI_HUD_BIN_DIR)
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs wire --bin-dir ~/.bin

# Back up and replace an existing third-party [status_line].command
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs wire --force

# Pause / resume [status_line].command without removing the CLI shim or caches
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs off
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs on

# Run full health diagnostics (Node, plugin registry, tui.toml, hud-config, CLI shim, <300ms HUD smoke)
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs doctor
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs doctor --json

# Contributor source checkout (requires pnpm@11.1.1)
git clone https://github.com/ifelseboyxx/kimi-hud.git && cd kimi-hud
pnpm install && pnpm build
pnpm hud:wire     # wire tui.toml + install CLI shim
pnpm hud:doctor   # verify runtime & latency
```

On Windows, `wire` automatically generates a no-space `kimi-hud-status.cmd` shim (under `%LOCALAPPDATA%\kimi-hud\` or `%USERPROFILE%\.kimi-hud\bin\`) to avoid Kimi Code CLI's `cmd.exe /d /s /c` multi-quote stripping bug (`MoonshotAI/kimi-code#3505`).

</details>

## Overflow inspector & companion watch pane

When you want untruncated multi-line telemetry beyond Kimi Code's single-line status bar, `kimi-hud` provides three terminal-native views backed by the exact same incremental collector:

- **Clickable OSC 8 snapshots** — `Cmd+Click` (or terminal hyperlink open) the `snapshot` tail on line 1 to open the session's `0o600` Markdown snapshot under `~/.kimi-code/cache/`.
- **CLI inspector & interactive popup (`kimi-hud` / `-p`)** — inspect active or recent sessions, filter sections, emit JSON/Markdown, or open a single-key-dismiss overlay.
- **Live companion watch pane (`kimi-hud watch`)** — multi-line real-time HUD driven by `fs.watch` on `wire.jsonl` with real TTY `columns` width awareness and ready-to-paste terminal split commands.

```bash
# Inspect active session or filter sections (context, git, quota, cost, perf, tools, skills, mcps, agents, todos)
kimi-hud
kimi-hud inspect --section quota,tools,agents,todos
kimi-hud inspect --json
kimi-hud inspect --md
kimi-hud refresh-quota --force

# Open interactive popup overlay (single-key dismiss: q/Esc/Enter/Space or any key)
kimi-hud -p

# List recent sessions or inspect a specific session ID / working directory
kimi-hud inspect --list
kimi-hud inspect --session <session-id>

# Print ready-to-paste popup shortcut snippets (tmux, kitty, wezterm, ghostty, iterm2, or all)
kimi-hud --keybindings
kimi-hud --keybindings all

# Launch live multi-line companion watch pane or print split-pane launch templates
kimi-hud watch --preset compact
kimi-hud watch --pane
kimi-hud watch --once --cwd /path/to/repo
```

## Configure

Use **`/kimi-hud:status`** or the **`kimi-hud`** skill inside Kimi Code CLI, or run `kimi-hud` in any terminal (without the CLI shim on `PATH`, substitute `node ~/.kimi-code/plugins/managed/kimi-hud/dist/cli.mjs`):

```bash
# Preview the single-line HUD offline without starting a session
kimi-hud preview
kimi-hud preview --context --no-color

# Launch interactive TTY configurator with live ANSI preview
kimi-hud configure -i

# Inspect effective configuration
kimi-hud configure --show

# Switch single-line or watch preset, currency (usd | cny | both), and offline FX rate
kimi-hud configure --preset perf --watch-preset full
kimi-hud configure --currency both --rate 7.25

# Enable or disable individual segments
kimi-hud configure --enable context --disable perf

# Control 5h/7d plan quota polling (on by default; set off for strict 100% offline mode) and TTL (30..3600s)
kimi-hud configure --quota off
kimi-hud configure --quota on --quota-ttl 180

# Toggle OSC 8 snapshot link or clamp line width
kimi-hud configure --snapshot off --max-width 140

# Reset to built-in defaults (refuses to overwrite corrupt JSON files)
kimi-hud configure --reset
```

Settings live in `~/.kimi-code/hud-config.json` (respects `KIMI_CODE_HOME`).

<details>
<summary><strong>All configuration options</strong></summary>

| Key | Type / Values | Default | Description |
| :--- | :--- | :---: | :--- |
| `preset` | `balanced` \| `compact` \| `minimal` \| `perf` | `balanced` | Single-line statusline density preset. |
| `watchPreset` | `full` \| `compact` \| `swarm` \| `minimal` | `full` | Default multi-line layout for `kimi-hud watch`. |
| `segments` | Ordered array of `mode`, `model`, `thinking`, `workspace`, `git`, `cost`, `quota`, `perf`, `cache`, `activity`, `skills`, `mcps`, `rules`, `agents`, `todos`, `alerts`, `context`, `snapshot` | `balanced` segments | Explicit inline segment list and order (`context` omitted by default because Kimi Code renders it on line 2; `rules` shows `AGENTS.md:N` when enabled). |
| `disabledSegments` | Array of segment IDs | `[]` | Segments excluded from the active preset (`--disable` / `--enable`). |
| `costCurrency` | `usd` \| `cny` \| `both` | `usd` | 100% offline session cost currency format. |
| `usdToCnyRate` | number `0.01..100` | `7.25` | Offline USD-to-CNY conversion rate shared across HUD, OSC 8 snapshot, inspector, and watch pane. |
| `quotaPolling` | `boolean` | `true` | Background async polling of official Kimi Code 5h/7d `/coding/v1/usages` (`false` enforces strict offline mode). |
| `quotaCacheTtlMs` | integer `30000..3600000` | `120000` | Minimum interval between background quota refreshes in milliseconds (`--quota-ttl <sec>`). |
| `showSnapshotLink` | `boolean` | `true` | Emit clickable OSC 8 `snapshot` hyperlink (suppressed under `NO_COLOR` or `TERM=dumb`). |
| `gitCacheTtlMs` | integer `250..60000` | `3000` | Non-locking Git status/diff cache TTL in milliseconds. |
| `maxLineWidth` | integer `40..1000` | *(omitted)* | Optional priority-aware column clamp (drops ambient chips first while protecting alerts and the OSC 8 `snapshot` link). |

</details>

## Profile migration

Move your Kimi Code CLI preferences (`config.toml`, `tui.toml`, `mcp.json`, `hud-config.json`, and `plugins/installed.json`) across machines without leaking API keys, tokens, or arbitrary shell commands:

```bash
# Export a sanitized profile bundle (credentials/, oauth/, sessions/, session_index.jsonl are never read)
kimi-hud export-profile --out ./kimi-profile.json

# Preview changes before importing on another machine
kimi-hud import-profile ./kimi-profile.json --dry-run

# Import while preserving local secrets and local [status_line].command
kimi-hud import-profile ./kimi-profile.json
```

- **Automatic redaction** — replaces API keys, tokens, PEM private keys, custom headers, URL credentials/query secrets, and MCP `env`/`headers`/`args` secrets (including escaped TOML keys, inline tables, and multiline arrays) with `__KIMI_HUD_REDACTED__`, and strips `[status_line].command` from exported `tui.toml`.
- **Safe import** — validates the bundle and target path hierarchy (blocking symlinks and protected Kimi Code paths including case-insensitive aliases) before writing, backs up overwritten files under `~/.kimi-code/cache/` (pruning to the latest 5 backups), merges redacted fields against local secrets per table instance and field, and preserves the target machine's local `[status_line].command`.

## Uninstall

Always detach `~/.kimi-code/tui.toml` **before** removing the plugin inside Kimi Code CLI so Kimi Code never runs a deleted `hud.mjs` path. You can also run **`/kimi-hud:uninstall`** inside Kimi Code CLI.

### Recommended 2-Step Clean Uninstall

```bash
# 1. Restore previous [status_line].command, remove owned `kimi-hud` shim & sweep transient caches (preserves hud-config.json)
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs unwire
```

Then inside Kimi Code CLI:

```text
# 2. Reload the footer and uninstall the official plugin package
/reload-tui
/plugins uninstall kimi-hud
```

For **zero-residue purge** (also removes `hud-config.json` and orphaned `kimi_hud_tui_backup.json`, printing a cleaned-files receipt):

```bash
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs unwire --purge
```

### File footprint

| Location | Default (`unwire` + `/plugins uninstall`) | Zero-residue (`unwire --purge` + `/plugins uninstall`) |
| :--- | :---: | :---: |
| `~/.kimi-code/plugins/managed/kimi-hud/` & `installed.json` entry | Removed | Removed |
| Owned `[status_line].command` in `~/.kimi-code/tui.toml` | Restored / Removed | Restored / Removed |
| Owned `kimi-hud` command (`~/.local/bin/kimi-hud` or `%LOCALAPPDATA%\kimi-hud\*.cmd`) | Removed | Removed |
| Transient caches (`~/.kimi-code/cache/kimi_hud_{wire,git,quota,snapshot,session_index}*`) | Removed | Removed |
| `~/.kimi-code/hud-config.json` | Preserved | Removed |
| Orphaned `~/.kimi-code/cache/kimi_hud_tui_backup.json` | Removed if restored | Removed (unless another live `kimi-hud` owns `tui.toml`) |

<details>
<summary><strong>Recovery after out-of-order uninstall &amp; keeping the CLI shim</strong></summary>

- **Ran `/plugins uninstall kimi-hud` before `unwire`**: open `~/.kimi-code/tui.toml`, remove the `[status_line]` `command` entry, then run `/reload-tui` inside Kimi Code CLI. If an owned shim remains at `~/.local/bin/kimi-hud` (or `%LOCALAPPDATA%\kimi-hud\kimi-hud*.cmd`), remove it manually.
- **Keep the standalone `kimi-hud` CLI while detaching the status line**: run `node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs off` or `unwire --keep-shim`.

</details>

## How it works

`kimi-hud` merges Kimi Code CLI's 10-field `status_line` stdin JSON with a strictly read-only incremental `wire.jsonl` WAL scanner and cached non-locking Git collector, powering all four surfaces from one shared aggregator so counts and cost stay consistent everywhere:

```text
 Kimi Code CLI (stdin, 300ms limit) ──┐
 session_index.jsonl + wire.jsonl   ──┼──> Shared incremental collectors & aggregator ──> Single-line HUD / OSC 8 / Inspector / Watch
 Cached non-locking Git status      ──┘                                                (strictly read-only on host session dirs)
```

| Surface | Reads from | Delivered via |
| :--- | :--- | :--- |
| **Single-Line HUD** (`dist/hud.mjs`) | `status_line` stdin, `hud-config.json`, incremental `wire.jsonl`, cached Git | ANSI line 1 pinned above Kimi Code's built-in line 2 (`< 50 ms` warm) |
| **OSC 8 Snapshot** | Same live collector pass (digest-gated) | Lazy `0o600` Markdown file in `$KIMI_CODE_HOME/cache/` |
| **CLI Inspector & Popup** (`kimi-hud` / `-p`) | `session_index.jsonl`, `state.json`, `agents/*/wire.jsonl`, `tasks/*.json` | Structured terminal view, `-p` overlay, JSON, or Markdown |
| **Companion Watch Pane** (`kimi-hud watch`) | `fs.watch` on active `wire.jsonl` + `session_index.jsonl` + Git | Live width-aware multi-line HUD in a split pane |

More detail is in [docs/architecture.md](docs/architecture.md) and [docs/host-contracts.md](docs/host-contracts.md).

## Security and reliability

- **Zero synchronous network on HUD hot path & strict official allowlist** — `dist/hud.mjs` never performs synchronous network I/O (`< 50 ms` warm). Optional 5h/7d plan quota polling (on by default; set `configure --quota off` for strict offline mode) runs in a detached, lock-guarded worker contacting only hardcoded official HTTPS endpoints (`api.kimi.com` / `api.kimi.ai` `/coding/v1/usages`) with redirects disabled and exponential backoff on `401`/`429`/`5xx`; USD/CNY conversion and local Git status (`--no-optional-locks`, `GIT_NO_LAZY_FETCH=1`, neutralized hooks/filters/textconv) are 100% offline.
- **Zero runtime dependencies** — compiled into 5 standalone unhashed ESM/type files (`dist/hud.mjs`, `dist/cli.mjs`, `dist/index.mjs`, `dist/index.d.mts`, `dist/types.d.mts`) using only Node.js built-ins.
- **Strictly read-only on host session & credential boundaries** — never writes, refreshes, logs, or exports `$KIMI_CODE_HOME/credentials/`, `oauth/`, or `server.token` (`quotaPolling` reads only an existing non-expired `access_token` in memory when enabled, never touching `refresh_token`); validates `$KIMI_CODE_HOME/sessions/` roots and every lexical path segment against symlinks with single-FD `O_NOFOLLOW` WAL reads; all HUD caches and snapshots live under `$KIMI_CODE_HOME/cache/kimi_hud_*` (`0o600`).
- **Ownership-gated atomic writes & fail-closed config validation** — `tui.toml` and `hud-config.json` fail closed without overwriting on invalid UTF-8 or corrupt syntax; third-party `[status_line].command` requires `--force` (backing up first and verifying restore symmetry); managed shims carry explicit ownership headers.

## Development

```bash
pnpm install
pnpm check:fast  # lint (oxlint --type-aware --deny-warnings), format check, and typecheck
pnpm build       # emit standalone dist/{hud,cli,index}.mjs + .d.mts
pnpm verify      # full lint, format check, typecheck, build, and isolated test suite (zero warnings)
pnpm verify:fix  # auto-format with oxfmt and run pnpm verify
```

To test against an isolated Kimi Code home without touching your live setup, set `KIMI_CODE_HOME=<tmp>/.kimi-code`, `HOME=<tmp>`, and `KIMI_HUD_BIN_DIR=<tmp>/bin`.

## License

[MIT](LICENSE).

## Star History

<a href="https://star-history.com/#ifelseboyxx/kimi-hud&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ifelseboyxx/kimi-hud&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=ifelseboyxx/kimi-hud&type=Date&theme=light" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=ifelseboyxx/kimi-hud&type=Date" />
  </picture>
</a>
