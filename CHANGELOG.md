# Changelog

All notable changes to `kimi-hud` live here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.5.0] - 2026-12-30

### Added

- Show coding agents that this session dispatched (for example Codex or Gemini runs) right after the model and alerts, under every preset: the longest-running agent with its task, elapsed time and state, and how many others there are. Works with any tool that writes Agent Progress v1 files (`docs/host-contracts.md` §6). Nothing changes when there are none.

## [0.4.1] - 2026-12-16

### Changed

- Add asynchronous Git collection (`collectGitStatusAsync`, `runGitReadOnlyAsync`) and `runHudPipelineAsync` for the HUD stdin hot path (`dist/hud.mjs`), overlapping `git status` with speculative unstaged `git diff --numstat` and running staged/unstaged diffs in parallel with bounded stdout, `AbortSignal` cancellation, and unref'd termination so slow Windows child handles cannot delay exit.
- Launch async Git subprocesses before synchronous quota, `wire.jsonl`, and `config.toml` reads in `runHudPipelineAsync` so Git process startup overlaps local telemetry I/O, and raise the HUD Git collection budget from `120ms` to `150ms`.
- Fast-path plain standalone ASCII `[filter "<name>"]` and `[diff "<name>"]` Git config headers in `src/collectors/git-env.ts` without spawning a `git config` probe subprocess, while keeping `[include]` / `[includeIf]`, complex headers, inline keys, and backslash continuation lines fail-closed on the probe.

### Fixed

- Finish static checks and bundling before spawning `node --test` workers in `scripts/verify.mts`, pass `--template=` in `tests/hud-cli-smoke.test.ts`, and stabilize the async/sync pipeline parity test so `windows-latest` CI does not starve Git smoke tests.

## [0.4.0] - 2026-12-16

### Added

- Support Kimi Code v2.10+ `/coding/v1/usages` ratio windows (`limit_5h`, `limit_7d`, `limit_month_total`, `limit_month_code`) and Extra Usage (`boosterWallet`), keeping backward compatibility with legacy top-level `usage` and `limits[]`.
- Render `1m` remaining quota on the single-line HUD and expose monthly `kimi` vs `code` breakdown plus Extra Usage balance and monthly spend/limit in `inspect`, `watch`, and OSC 8 Markdown snapshots.
- Track main-session full compactions (`full_compaction.begin` -> `context.apply_compaction` -> `full_compaction.complete`, reset on `context.clear`, ignoring cancelled/unapplied cycles, subagents, and `micro_compaction.apply`) and add the `compactions` HUD segment (`cmp:N`, hidden at `0`, enabled in `balanced`, `compact`, `perf`, and `full` presets with interactive hotkey `g`).
- Bump the incremental `wire.jsonl` cache schema to v6 with fail-closed validation of compaction invariants and automatic full-rescan recovery from v5 caches.

### Changed

- Format quota reset countdowns `>= 48h` (`days >= 2`) as whole days (such as `15d`) while keeping hour precision below 48 hours (`1d12h`, `3h32m`).
- Delegate top-level `stdin` quota detection directly to `parseUsagesApiResponse`, enforce safe-integer and currency-code bounds on Extra Usage fields, and surface `code` / `Extra` fallback summaries in `kimi-hud refresh-quota` when standard windows are absent.
- Update README preview output, SVG banner (`assets/preview.svg`), and preview fixtures to reflect `cmp:N` and v2.10 `5h` / `1m` quota formatting.

## [0.3.1] - 2026-12-10

### Fixed

- Stop forcing `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1` in `buildCleanGitEnv()`. Clean repos with globally ignored files (such as `.npmrc` via global `core.excludesfile`) no longer show false dirty counts like `1f +2`, and user settings like `safe.directory` and `core.autocrlf` now take effect.
- Pass through `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`, and `GIT_CONFIG_NOSYSTEM` while continuing to strip all other `GIT_*` env vars, and add `--no-pager` and `diff --no-color` to Git calls.
- Scan global and system Git config files in `src/collectors/git-env.ts` (handling UTF-8 BOMs, inline multi-section headers, and `[include]` directives) before neutralizing filter and diff drivers, and set `filter.<name>.required=false` so Git LFS configs do not make `git diff --numstat` exit 128.
- Isolate host Git configs in the test loader and add regression tests covering global/system `core.excludesfile`, `core.fsmonitor`, `color.diff=always`, and filter driver neutralization.

## [0.3.0] - 2026-12-03

### Added

- Track deduplicated `changedFiles` and `conflictedCount` via `--untracked-files=all`, and count lines in untracked text files within strict bounds (obeys `.gitignore`, skips symlinks, binaries, and oversized files, and stops at the collector deadline without caching partial counts).

### Changed

- Rework single-line Git status to `git:(branch =N ↑A↓B) Nf +X -Y`, placing conflict counts (`=N`) and upstream sync inside parentheses and changed file count (`Nf`) plus compact line totals (`+1.2k -3.5k`) outside; falls back to `git:(branch =N) Nf` when `maxLineWidth < 100`.
- Bump the Git cache schema to v2 and show file and conflict counts in Markdown snapshots and `kimi-hud inspect`.

## [0.2.2] - 2026-12-03

### Changed

- Replace SGR 2 dim (`\x1b[2m`) and muted ANSI 30-37 colors with solid TrueColor (auto-detected from `COLORTERM=truecolor`/`24bit`) and bright ANSI16 (`90-97`) fallback, closing each foreground sequence with `\x1b[39m` so Kimi Code's outer theme does not bleed across segments.
- Switch the single-line layout to `[Model <glyph> <effort>] │ mode │ workspace git:(branch*) │ ...` with `│` separators and per-tier thinking glyphs (`✦` magenta `max`/`ultra`, `●` white `xhigh`, `◕` yellow `high`, `◑` cyan `medium`/`on`, `◔`/`○` gray `low`/`off`).
- Update mode badges (`⏵⏵ YOLO`, `⏵ auto`, `‖ plan`), colored `git:(branch*)` with `↑`/`↓` sync arrows, and high-contrast 5h/7d quota, duration, perf, and cache chips.

## [0.2.1] - 2026-12-03

### Fixed

- Resolve thinking effort in priority order: `stdin` (`thinkingEffort`/`thinkingLevel`) -> active `wire.jsonl` (`profile.bind` / `config.update` / `llm.request`) -> read-only `$KIMI_CODE_HOME/config.toml` (`[thinking]`, matched `[models.<alias>]` and `.overrides`, `capabilities`, `support_efforts`, `default_effort`) -> `KIMI_MODEL_THINKING_EFFORT`. Fresh sessions (`sessionId: ""`) and sessions missing `profile.bind` now show thinking effort across the HUD, OSC 8 snapshots, `kimi-hud inspect` (ANSI / `--md` / `--json`), and `kimi-hud watch`.
- Fall back to `session.cost.model` when `wire.jsonl` records `usage.record` without `profile.bind`.
- Cap single-line TOML array parsing at 64KB, scanned TOML lines at 8192, and effort strings at 32 chars, respect the HUD hot-path `deadlineMs` budget, and open `config.toml` with `refuseSymlink: true`.

## [0.2.0] - 2026-11-30

### Added

- Add `duration` telemetry: live ticking turn timer (`◐ 1m24s`) while running, settled outcome and time (`✓ 31s`, `! 1h09m`, `× 18s`) when idle, active-tool elapsed time (`>= 1s`), and cumulative turn plus per-tool, per-subagent, and background-task timings in `inspect`, `watch`, and OSC 8 snapshots.
- Add compact `tps` (`57tok/s`) and `cache` hit rate (`cache 87%`, green at `>= 50%`) to the default `balanced` preset, deduplicated automatically when `perf` (`TTFT 3.7s 57tok/s`) is enabled; add `llmServerDecodeMs` throughput fallback and `configure -i` toggles (`[d] duration`, `[e] cache`, `[f] tps`).
- Add `--preset full` for ultrawide terminals that want activity, skill, MCP, subagent, and todo chips inline.

### Changed

- Trim the default `balanced` preset (`mode | [model] thinking | alerts | workspace git | duration | tps | cache | quota | cost | snapshot`, ~109-140 cols) to fit Kimi Code's right-truncated footer without repeating TUI tool logs or line-2 context %. Detailed chips remain available via `snapshot`, `inspect`, `watch`, `--enable`, or `--preset full`.
- Place `alerts` right after `[model] thinking` (0 columns when healthy) so `APPROVAL(N)`, `retry#N`, `MCP!(N)`, and `compacting` survive right-edge truncation without duplicating `mcps` or `activity`.
- Version the incremental `wire.jsonl` cache schema, enforce monotonic turn-lifecycle transitions (`turn.prompt` / `turn.ended` / retry / cancellation), bucket automatic snapshot writes to 15s intervals, and verify `dist/index.d.mts` during builds.

## [0.1.1] - 2026-11-30

### Changed

- Compact large Git diff line counts on the single-line statusline: `>= 1k` formats as `1.0k`-`9.9k`, `>= 10k` as integer `k` (`+20k -13k`), and million-scale diffs as `M`, keeping exact counts in `kimi-hud inspect` and Markdown snapshots.
- Ignore non-finite (`Infinity`/`NaN`) numbers and normalize fractional diff counts before formatting in `formatStatusLine`.

## [0.1.0] - 2026-11-28

### Added

- **Single-line HUD (`dist/hud.mjs`)**: standalone, zero-runtime-dependency ANSI statusline with 4 presets (`balanced`, `compact`, `minimal`, `perf`), thinking effort, non-locking cached Git status and diff stats, offline USD/CNY cost, background-cached 5h/7d plan quota (`/coding/v1/usages`, toggleable via `configure --quota off`), active tools, skills, MCP health, `AGENTS.md` rules, subagents/swarm, todos, `maxLineWidth` compaction, and clickable OSC 8 `snapshot` links.
- **Inspector, popup, and watch pane (`dist/cli.mjs`)**: read-only incremental `wire.jsonl` collector (`v4` cache, symlink refusal, and session-root containment) backing `kimi-hud inspect` (`--json`, `--md`, `--section`, `--session`, `--list`), single-key-dismiss `-p` popups with `--keybindings` templates, and `fs.watch`-driven `kimi-hud watch` (`full`, `compact`, `swarm`, `minimal`).
- **Configuration, profiles, and installer (`scripts/install.mjs`, `kimi.plugin.json`)**: 2-column `kimi-hud configure -i` TUI with live preview, secret-scrubbed `export-profile` / `import-profile`, `/kimi-hud:setup`, `/kimi-hud:status`, and `/kimi-hud:uninstall` commands plus the `kimi-hud` skill, ownership-checked `wire` / `on` / `off` / `unwire [--purge]` and read-only `doctor`, and space-free Windows `.cmd` shims with 8.3 short-path support.

[Unreleased]: https://github.com/ifelseboyxx/kimi-hud/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/ifelseboyxx/kimi-hud/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/ifelseboyxx/kimi-hud/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/ifelseboyxx/kimi-hud/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/ifelseboyxx/kimi-hud/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/ifelseboyxx/kimi-hud/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/ifelseboyxx/kimi-hud/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/ifelseboyxx/kimi-hud/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/ifelseboyxx/kimi-hud/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/ifelseboyxx/kimi-hud/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/ifelseboyxx/kimi-hud/releases/tag/v0.1.0
