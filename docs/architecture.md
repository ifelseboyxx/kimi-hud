# Architecture Overview

`kimi-hud` uses a strict downward-layered, zero-runtime-dependency architecture compiling to standalone ESM bundles (`dist/hud.mjs`, `dist/cli.mjs`, `dist/index.mjs`, plus `dist/index.d.mts` and `dist/types.d.mts`).

## Runtime Entrypoints

| Entrypoint | Bundle | Role |
| :--- | :--- | :--- |
| `src/hud-entry.ts` | `dist/hud.mjs` | Reads Kimi Code `StatusLinePayload` JSON from `stdin`, invokes the read-only collector + pure statusline pipeline, and writes exactly one ANSI line to `stdout` within the 300ms host timeout. |
| `src/cli-entry.ts` | `dist/cli.mjs` | Unified CLI (`inspect` / `snapshot` / `-p`, `preview`, `statusline`, `watch`, `configure`, `refresh-quota`, `wire` / `on` / `off` / `unwire`, `doctor`, `export-profile` / `import-profile`). |
| `src/index.ts` | `dist/index.mjs` | Public programmatic TypeScript API and declarations. |

## Layer Boundaries

```text
src/hud-entry.ts ──┐
                   ├──> src/cli/* (command orchestrators, TTY lifecycle, backup/shim wiring)
src/cli-entry.ts ──┼──> src/collectors/* (read-only $KIMI_CODE_HOME, Git, incremental wire.jsonl cache, OSC 8 snapshot)
                   └──> src/render/* (transitively pure ANSI / OSC 8 / Markdown / layout formatting; zero fs/child_process I/O)
                              │
                              └──> src/core/* (pure guards/paths/text/pricing/config/wire-aggregator/toml/sanitizer + isolated fs-utils & hud-config-io)
```

Key invariants:

- **`src/render/` stays transitively pure**: Never imports `node:fs`, `node:child_process`, or `src/collectors/*` directly or transitively (enforced by `src/render/__tests__/render-purity.test.ts`). Shared cleanly by live single-line HUD, `preview`, CLI `inspect` / `snapshot`, `watch`, and `configure -i` previews.
- **Strictly read-only on Kimi Code session directories**: Collectors read `session_index.jsonl`, `state.json`, `agents/*/wire.jsonl`, and `tasks/*.json` with symlink refusal and session-root containment without modifying host directories; all HUD caches and OSC 8 Markdown snapshots live under `$KIMI_CODE_HOME/cache/kimi_hud_*` with `0o600` permissions.
- **Dispatched agents share one slot**: `src/collectors/agent-progress.ts` reads the newest Agent Progress files on every run, uncached and bounded in count and size, and drops runs of other projects, clients and sessions. The line shows the longest-running agent and the count of the others, right after `model`, `mode` and `alerts`, because Kimi Code cuts the right edge without reporting a width. It is not a configurable segment.
- **Single-pass incremental `wire.jsonl` scanner**: Tracks byte offset + inode + prefix hash to parse only appended complete JSONL lines (holding back uncommitted partial lines), reusing the same aggregated `SessionMetrics` across the single-line HUD, OSC 8 Markdown snapshot, CLI `-p` popup, and `watch` pane.
- **Ownership-gated `tui.toml` writer**: Only modifies `[status_line].command`, preserves comments and unrelated keys, rejects invalid UTF-8 or corrupt TOML without overwriting, backs up third-party commands before `--force` overwrite, verifies ownership before `unwire`/`off`, and cleans backups only after atomic writes succeed.
