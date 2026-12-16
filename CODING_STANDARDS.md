# Coding Standards

Review-stage judgement standards for `kimi-hud` (complementing `pnpm verify`).

## Security & Filesystem Boundaries

- **Positive controls on blocking tests**: Every test verifying that an attack vector or invalid payload is rejected (`null`, empty output, or throw) must first assert that a valid baseline input succeeds.
- **`statIfPresentSync` vs `lstatIfPresentSync`**: Reserve `lstatIfPresentSync` for symlink-refusing security boundaries (cache writes, lock files, session files under `$KIMI_CODE_HOME/sessions/`, CLI shim inspection/unlinking).
- **Credential read-only policy**: Never write, refresh, log, or export `$KIMI_CODE_HOME/credentials/` or OAuth tokens. Background 5h/7d/1m plan quota polling (disableable via `configure --quota off`) may read only `access_token` / official `api_key` in memory for strict HTTPS allowlisted hosts (`api.kimi.com` / `api.kimi.ai`, no redirects). Profile export must never touch `credentials/` and must sanitize `providers.*.api_key`, `custom_headers`, and `mcp.json` secrets.
- **Terminal boundary sanitization**: Strip ANSI CSI/OSC/DCS/APC, C0/C1 control characters, CR/LF, and Unicode bidi controls from untrusted external strings (model names, branch names, tool targets, session titles) before rendering.

## Kimi Code Host Hygiene

- **Strict single-line contract**: `dist/hud.mjs` must never emit embedded `\r` or `\n` inside the status line payload; Kimi Code truncates stdout at the first newline.
- **No duplicate context bar on line 1**: Kimi Code hardcodes `context: XX% (used/max)` on footer line 2; default single-line HUD presets omit context percentages to avoid visual duplication.
- **Windows `cmd /s` safety**: Kimi Code spawns Windows `status_line.command` via `cmd.exe /d /s /c <command>`, which strips outer quotes when commands contain multiple quoted segments. Installers and shims on Windows must avoid quoted paths with spaces whenever possible.

## Test Granularity & Portability

- **Layout**: Unit tests live in `<dir>/__tests__/*.test.ts`; cross-module and CLI integration tests live in `tests/*.test.ts`.
- **One behavior per `it`**: Keep unit tests fast (`<= 500ms`) and isolated; always strip `GIT_*` env vars (via `scripts/lib/isolate-git-env.mts`) and isolate `KIMI_CODE_HOME` / `HOME` / `USERPROFILE` in temporary directories cleaned up in `finally`.
- **No emojis**: Avoid emojis in source, docs, scripts, and test output; use crisp Unicode/ASCII glyphs (`●`, `◐`, `✓`, `▸`, `|`, `·`) matching terminal cell-width expectations.
