# Kimi Code CLI Host Contracts

Verified against `MoonshotAI/kimi-code` `main` commit `68d73d06710342af0baa6ad7a30fb00385eda424` (`apps/kimi-code` `v2.8.1`, verified `2026-11-28`); `/coding/v1/usages` (`usages.*`, `boosterWallet`) and compaction `wire.jsonl` events (`full_compaction.*`, `context.apply_compaction`, `context.clear`) additionally verified against local `@moonshot-ai/kimi-code` `v2.10.0` (`2026-12-16`). Update this document alongside code and tests whenever upstream contracts evolve.

## 1. TUI `status_line` Contract

Configured in `$KIMI_CODE_HOME/tui.toml` (default `~/.kimi-code/tui.toml`), hot-reloaded via `/reload-tui` or `/reload`:

```toml
[status_line]
command = "node ~/.kimi-code/plugins/managed/kimi-hud/dist/hud.mjs"
```

### Execution & Rendering Invariants (`apps/kimi-code/src/tui/utils/status-line-command.ts`, `footer.ts`)

- **Shell invocation**:
  - POSIX: `spawn('sh', ['-c', command], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, KIMI_CODE_STATUS_LINE: '1' }, detached: true })`.
  - Windows: `spawn(ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', command], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, KIMI_CODE_STATUS_LINE: '1' }, detached: false })`.
- **Hard limits**:
  - `STATUS_LINE_COMMAND_TIMEOUT_MS = 300`: process tree is killed via `SIGKILL` (POSIX) or `taskkill /T /F` (Windows) on overrun; command failure retains last cached line or falls back to built-in footer.
  - `STATUS_LINE_RERUN_INTERVAL_MS = 1000`: throttled to at most once per second with a trailing refresh; triggered only when `FooterComponent.render()` runs.
  - `STATUS_LINE_MAX_CAPTURE_BYTES = 65536`.
- **Strict single-line truncation**: stdout capture stops at the first `\n`, and only `(stdout.split('\n')[0] ?? '').trimEnd()` is returned. Lines 2+ are discarded.
- **Hardcoded 2-row footer**: `FooterComponent.render(width)` always returns `[truncateToWidth(line1, width), truncateToWidth(line2, width)]`. Custom command output replaces **line 1 only**; **line 2 is built-in** (`transientHint`/`warningHint` or `ctrl+o expand` on the left, `context: XX% (used/max)` on the right).
- **ANSI & OSC 8 support**:
  - `footer.ts` wraps custom output with `chalk.hex(colors.text)(customLine)`. Inner SGR color codes override it; embedded `\x1b[0m` resets back to terminal default instead of `colors.text`.
  - `packages/pi-tui/src/utils.ts` (`ansiCodeLength`, `parseOsc8Hyperlink`, `getActiveOsc8Close`) parses both CSI SGR and OSC 8 hyperlinks and auto-closes open OSC 8 links when truncating.
- **No terminal width**: `stdin` does not include `terminal_width`, stdout is piped, and POSIX `detached: true` detaches from `/dev/tty`.

### `stdin` JSON Payload (`StatusLinePayload`)

Exactly 10 fields:

```ts
interface KimiStatusLinePayload {
  model: string;
  cwd: string;
  gitBranch: string | null;
  permissionMode: string; // 'manual' | 'auto' | 'yolo'
  planMode: boolean;
  contextUsage: number; // ratio 0..1 (or percent in synthetic tests)
  contextTokens: number;
  maxContextTokens: number;
  sessionId: string;
  version: string;
}
```

Notably absent from `stdin`: `terminal_width`, `transcript_path`, `thinkingEffort`, `quota`, `cost`, `subagents`, `swarmMode`, `towerMode`, background task counts.

- **Lazy session creation**: Before the first turn (fresh startup or after `/new` / `/clear`), Kimi Code sends `sessionId: ""` with `model` set to the model's `display_name` (e.g. `"K3.1 Pro Highspeed 2x Usage Cost"`). `kimi-hud` resolves thinking effort in order: future `stdin` `thinkingEffort`/`thinkingLevel` > active session `wire.jsonl` (`profile.bind`/`config.update`/`llm.request`) > read-only `$KIMI_CODE_HOME/config.toml` (`[thinking]`, matched `[models.<alias>]` + `.overrides`, and `KIMI_MODEL_THINKING_EFFORT`). Note that Kimi Code intentionally omits session-only efforts above `default_effort` (such as `max` when `default_effort = "high"`) from `config.toml`; those appear once `wire.jsonl` writes `profile.bind`/`config.update` or once upstream `#2713`/`#2394` exposes `thinkingEffort` on `stdin`.

## 2. Local Data Layout (`$KIMI_CODE_HOME`, default `~/.kimi-code`)

```text
$KIMI_CODE_HOME
├── config.toml                       # Runtime config (providers, models, thinking, hooks, permission)
├── tui.toml                          # TUI preferences (theme, tui_mode, [status_line])
├── mcp.json                          # User-level MCP server declarations
├── session_index.jsonl               # Append-only index: { sessionId, sessionDir, workDir, projectRoot? }
├── plugins/
│   ├── installed.json                # Installed plugins & enabled state
│   └── managed/<id>/                 # Managed copies of installed plugins
├── credentials/                      # OAuth credentials (0700/0600) — read-only access_token for /usages when quotaPolling enabled; never written/refreshed/exported
└── sessions/<workspaceId>/<sessionId>/
    ├── state.json                    # title, lastPrompt, createdAt, updatedAt, forkedFrom
    ├── agents/
    │   ├── main/wire.jsonl           # Append-only main agent event journal
    │   ├── main/plans/<id>.md        # Plan mode markdown files
    │   └── <subagentId>/wire.jsonl   # Per-subagent event journal
    ├── tasks/<task_id>.json          # Background bash/agent task status & pid
    └── cron/                         # Scheduled tasks
```

## 3. `wire.jsonl` Event Schema (`packages/agent-core-v2/docs/wire-manifest.d.ts`, protocol `1.5`)

Line 1 is `{"type":"metadata","protocol_version":"1.5","min_protocol_version":"1.5","created_at":...}`. Each subsequent line is `{"type": "<event>", ...payload, "time": ...}`. Key records for `kimi-hud` collectors:

| Record `type` | Key Fields | Used For |
| :--- | :--- | :--- |
| `config.update` / `profile.bind` / `llm.request` | `modelAlias` / `model`, `thinkingEffort` / `thinkingLevel` | Track active model alias and thinking effort |
| `usage.record` | `model`, `usage: { inputOther, output, inputCacheRead?, inputCacheCreation }`, `usageScope` | Session token totals, cache hit ratio, offline cost |
| `context.append_message` / `agent.message.appended` / `turn.steer` | `message: { role, toolCalls, origin, isError, usage, llmTiming?, durationMs }` | Tool call history, skill activations (`origin === 'skill_activation'` or `origin.skillName`), fallback timing/usage |
| `context.append_loop_event` | `event: { type: 'step.begin' \| 'step.end' \| 'content.part' \| 'tool.call' \| 'tool.result', llmFirstTokenLatencyMs?, llmStreamDurationMs?, toolCallId?, name?, args?, display?, result? }` (`display` may be string or structured object) | In-flight turn phase, TTFT, streaming throughput (`tok/s`), live tool tracking |
| `token_counting.measured` / `rebased` / `truncated` / `turn_recorded` | `tokens`, `length` | Context budget & compaction tracking |
| `full_compaction.begin` / `context.apply_compaction` / `full_compaction.complete` / `full_compaction.cancel` / `context.clear` | `source` (`manual` \| `auto`), `tokensBefore`, `tokensAfter`, `compactedCount` / `count` | Main-agent active `compacting` state, session compaction count (`cmp:N`, reset on `context.clear`), and last compaction token delta / trigger (subagent records & `micro_compaction.apply` ignored) |
| `subagent.spawned` / `started` / `completed` / `failed` / `cancelled` | `subagentId`, `subagentName`, `model`, `thinkingEffort`, `swarmIndex`, `runInBackground`, `usage` | Subagent & Swarm chips + cost/token rollup |
| `swarm_mode.enter` / `exit`, `tower_mode.enter` / `exit` | `agentId` | Active Swarm / Tower mode badges |
| `mcp.tools_discovered` / `mcp.server_failed` / `mcp.server_failure_resolved` | Server & tool metadata (`serverName`, `enabledNames`, `error`) | Active / failed MCP servers |
| `changeNotifier.snapshot` | `agentsMdFiles` (map of loaded `AGENTS.md` paths -> hash) | Loaded `AGENTS.md` instruction file count & snapshot overview |
| `tools.update_store` | `key` (`todo` / `TodoList`), `value` (`Array<{ title, status }>`) | Todo progress (`done`, `in_progress`, `pending`) |
| `interaction.request` / `interaction.resolved` | Approval / question state (`id`, `kind`, `request.toolName`) | Pending confirmation badge |
| `task.started` / `task.terminated` | `info` (`taskId`, `description`, `status`, `kind`) | Running background tasks |
| `turn.prompt` / `turn.ended` / `turn.cancel` / `agent.turn.*` / `turn.step.retrying` | `reason`, `durationMs`, `error` (string or `{ code, message, name }`), `nextAttempt` | Active turn state, retries & error badges |

## 4. Plugin Manifest Contract (`kimi.plugin.json`)

Supported manifest paths: `<plugin_root>/kimi.plugin.json` (preferred) or `<plugin_root>/.kimi-plugin/plugin.json`.

- Installable directly from local path, zip URL, or GitHub URL (`/plugins install https://github.com/<owner>/<repo>`).
- Supported fields: `name`, `version`, `description`, `keywords`, `author`, `homepage`, `license`, `interface`, `skills`, `agents`, `commands`, `hooks`, `mcpServers`, `systemPrompt`, `systemPromptPath`, `sessionStart.skill`.
- Commands in `commands/*.md` register as `/<plugin-name>:<cmd>` (for `kimi-hud`: `/kimi-hud:setup`, `/kimi-hud:status`, `/kimi-hud:uninstall`).
- Skills in `skills/<name>/SKILL.md` invoke as `/skill:<plugin-name>:<name>`.
- Plugins are copied into `$KIMI_CODE_HOME/plugins/managed/<id>/` and tracked in `$KIMI_CODE_HOME/plugins/installed.json` (`{ version: 1, plugins: [{ id, root, source, enabled, ... }] }`) via TUI `/plugins` commands (`kimi` has no top-level `kimi plugin` CLI subcommand as of `v2.7`/`v2.8`; updates and removals are selected via interactive `/plugins`). Disabling or removing a plugin does **not** touch `tui.toml` `[status_line].command`; detach via `scripts/install.mjs unwire [--purge]` before removing `kimi-hud` in `/plugins`.

## 5. Quota Boundary & Upstream Issue Watchlist

- **Plan quota (5h / 7d / 1m & Extra Usage)**: Not persisted locally by Kimi Code and not yet passed in `stdin`. Kimi Code fetches `https://api.kimi.com/coding/v1/usages` (or `https://api.kimi.ai/coding/v1/usages`), returning v2.10+ ratio windows (`usages.limit_5h`, `usages.limit_7d`, `usages.limit_month_total`, `usages.limit_month_code`, each `{ used_ratio, reset_time? }`) plus optional `boosterWallet` (Extra Usage balance & monthly charge limit), alongside legacy top-level `usage` (7d weekly) and `limits[]` (`duration: 300, timeUnit: "TIME_UNIT_MINUTE"` for 5h rolling window); `config.toml` `[providers.*.oauth].key` may carry an `oauth/` prefix (e.g. `"oauth/kimi-code"`). `kimi-hud` supports both future `stdin` quota fields and default-on (disableable via `configure --quota off`) detached background polling with `0o600` caching (`kimi_hud_quota.json`), cross-process file lock, strict official HTTPS host allowlist (no redirects), read-only `access_token` (never refreshes OAuth), and exponential backoff on `401`/`429`/`5xx`.
- **Tracked upstream issues in `MoonshotAI/kimi-code`**:
  - `#2448` / `#4162` — Multi-line `status_line.command` output
  - `#2477` — Pass `terminal_width` in `StatusLinePayload`
  - `#2435` / `#3231` / `#1835` — Expose 5h/7d/1m plan quota and configurable footer line 2
  - `#2713` / `#2394` — Expose `thinkingEffort` in `StatusLinePayload`
  - `#3505` / `#2332` — Windows `cmd /s` double-quote stripping bug in `status_line.command`
  - `#3567` — Missing `windowsHide: true` spawning console windows on Windows
  - `#4882` — POSIX `sh` PATH lookup overhead per invocation

## 6. Agent Progress Files (v1)

Progress of coding agents that a dispatcher started from this project. Any tool can write these files; the HUD only reads them, and neither side needs the other. This contract is not part of Kimi Code.

- **Location**: `$AGENT_PROGRESS_DIR`, else `${XDG_STATE_HOME:-~/.local/state}/agent-progress/`. The directory is `0700`. Each dispatch owns one `0600` file named `<start time in ms>-<pid>.json`, replaced atomically. The writer removes its old files; the HUD never writes or deletes there.
- **Bounds**: each render reads the 256 newest files by name, whatever their project, skipping symlinks, non-regular files and files over 128 KiB.

```json
{
  "version": 1,
  "source": "example-runner",
  "pid": 4242,
  "caller": "kimi",
  "session_id": "5f0c7a52-0d0e-4c55-9f0e-3f6d2b8f4a11",
  "cwd": "/abs/project",
  "started_at": 1798603615.8,
  "closed_at": null,
  "jobs": [
    {
      "id": "intro", "agent": "gemini", "name": "Gemini", "title": "Rewrite intro",
      "state": "running", "started_at": 1798603615.8, "last_at": 1798603640.1, "ended_at": null,
      "action": { "kind": "run", "target": "pnpm test" }, "steps": 17, "reason": ""
    }
  ]
}
```

| Field | Meaning |
| :--- | :--- |
| `started_at`, `last_at`, `ended_at`, `closed_at` | Unix seconds, fractions allowed. `last_at` is the agent's last sign of life; `closed_at` is when the whole dispatch ended. |
| `pid`, `cwd` | the dispatcher's process and working directory (absolute) |
| `state` | `queued`, `running`, or a final `success`, `failed`, `timeout`, `timeout_partial`, `cancelled`. `ended_at` is a number exactly when the state is final. |
| `action` | `null`, or `kind` (`read`, `search`, `edit`, `run`, `tool`, `think`, `reply`) with a `target` that may be empty |
| `steps`, `reason` | tool calls so far; why the job failed or timed out. The writer redacts secrets from `target` and `reason`. |
| `caller` | the client that dispatched the run (`claude`, `codex`, `kimi`, ...), or an empty string when unknown |
| `session_id` | optional: that client's session ID (`KIMI_CODE_SESSION_ID` for Kimi Code), or an empty string when unknown |
| `source`, `id`, `agent` | written for other readers; required, but not shown by the HUD |

Display rules:

- **Project**: a run is shown when its `cwd` equals, contains or is inside the payload's `cwd`.
- **Session**: runs of another `caller` are hidden, and so are runs whose `session_id` differs from the session's. A run that leaves either one empty is not hidden by it.
- **Silence**: a running job reads `quiet` from 90 s after `last_at` and `no activity` from 300 s. Neither implies failure.
- **Interrupted**: when `closed_at` is `null` but `pid` no longer exists, unfinished jobs read `interrupted`. The run is hidden 10 minutes after its latest `last_at`.
- **Linger**: results stay for 30 s after `closed_at`.
- **Order**: the longest-running job, else the first queued, else the last finished, then `+N` for the others.
- **Versioning**: unknown fields are ignored. A file with another `version`, or with any missing, mistyped or out-of-range field, is skipped silently.

Kimi Code sets `KIMI_CODE_SESSION_ID` for the commands its `Bash` tool runs, from the same session as the payload's `sessionId` (read from the 2.10.0 bundle). Subagents run inside that session and share the ID.
