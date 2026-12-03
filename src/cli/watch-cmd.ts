import { watch, type FSWatcher } from 'node:fs';
import path from 'node:path';

import { collectGitStatus } from '../collectors/git-collector.ts';
import { readCachedQuota } from '../collectors/quota-collector.ts';
import { findSessionRecordById, listRecentSessions } from '../collectors/session-index.ts';
import { readConfiguredThinkingEffort } from '../collectors/thinking-collector.ts';
import { collectSessionMetrics } from '../collectors/wire-collector.ts';
import { lstatIfPresentSync } from '../core/fs-utils.ts';
import { nonEmptyStr } from '../core/guards.ts';
import { loadHudConfigReadOnly } from '../core/hud-config-io.ts';
import { WATCH_PRESETS } from '../core/hud-config.ts';
import { resolveHudConfigPath, resolveKimiHome, resolveSessionIndexPath } from '../core/paths.ts';
import { sanitizeTerminalText } from '../core/terminal-text.ts';
import { shouldUseColor } from '../hud-pipeline.ts';
import { formatWatchPane } from '../render/format-inspector.ts';
import { formatWatchPaneTemplates } from '../render/format-templates.ts';
import type { SessionMetrics, WatchPreset } from '../types.ts';

const WATCH_PRESET_SET: ReadonlySet<string> = new Set(WATCH_PRESETS);
const PANE_TARGETS: ReadonlySet<string> = new Set(['tmux', 'wezterm', 'kitty', 'ghostty', 'all']);
const DEBOUNCE_MS = 120;
const DEFAULT_INTERVAL_MS = 1_500;
const WATCH_GIT_TIMEOUT_MS = 800;

interface ParsedWatchArgs {
  readonly preset?: WatchPreset;
  readonly sessionId?: string;
  readonly cwd?: string;
  readonly intervalMs: number;
  readonly once: boolean;
  readonly noColor: boolean;
  readonly paneTarget?: 'tmux' | 'wezterm' | 'kitty' | 'ghostty' | 'all';
  readonly error?: string;
}

function parseWatchArgs(args: readonly string[]): ParsedWatchArgs {
  let preset: WatchPreset | undefined;
  let sessionId: string | undefined;
  let cwd: string | undefined;
  let intervalMs = DEFAULT_INTERVAL_MS;
  let once = false;
  let noColor = false;
  let paneTarget: ParsedWatchArgs['paneTarget'];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === '--once') {
      once = true;
    } else if (arg === '--no-color') {
      noColor = true;
    } else if (arg === '--preset' || arg === '-p') {
      const next = args[i + 1];
      if (!next || !WATCH_PRESET_SET.has(next)) {
        return { intervalMs, once, noColor, error: `Invalid watch preset. Valid: ${WATCH_PRESETS.join(', ')}` };
      }
      preset = next as WatchPreset;
      i += 1;
    } else if (arg === '--session' || arg === '-s') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) return { intervalMs, once, noColor, error: 'Missing value for --session' };
      sessionId = next;
      i += 1;
    } else if (arg === '--cwd') {
      const next = args[i + 1];
      if (!next || next.trim().length === 0 || next.startsWith('-')) {
        return { intervalMs, once, noColor, error: 'Missing value for --cwd' };
      }
      cwd = next;
      i += 1;
    } else if (arg === '--interval') {
      const next = args[i + 1];
      const parsed = next !== undefined && /^\d+$/.test(next) ? Number.parseInt(next, 10) : Number.NaN;
      if (!Number.isFinite(parsed) || parsed < 300 || parsed > 60_000) {
        return { intervalMs, once, noColor, error: 'Invalid --interval (expected 300..60000 ms)' };
      }
      intervalMs = parsed;
      i += 1;
    } else if (arg === '--pane') {
      const next = args[i + 1];
      if (next && !next.startsWith('-')) {
        const clean = next.toLowerCase();
        if (!PANE_TARGETS.has(clean)) {
          return { intervalMs, once, noColor, error: `Invalid --pane target. Valid: ${[...PANE_TARGETS].join(', ')}` };
        }
        paneTarget = clean as ParsedWatchArgs['paneTarget'];
        i += 1;
      } else {
        paneTarget = 'all';
      }
    } else {
      return { intervalMs, once, noColor, error: `Unknown flag for watch: ${arg}` };
    }
  }

  return { preset, sessionId, cwd, intervalMs, once, noColor, paneTarget };
}

function resolveSafeMainWirePath(sessionDir: string): string | null {
  const agentsDir = path.join(sessionDir, 'agents');
  const agentsLst = lstatIfPresentSync(agentsDir);
  if (agentsLst === null || agentsLst.isSymbolicLink() || !agentsLst.isDirectory()) return null;
  const mainDir = path.join(agentsDir, 'main');
  const mainLst = lstatIfPresentSync(mainDir);
  if (mainLst === null || mainLst.isSymbolicLink() || !mainLst.isDirectory()) return null;
  return path.join(mainDir, 'wire.jsonl');
}

function collectWatchFrame(
  kimiHome: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  strictCwd: boolean,
  sessionIdOverride: string | undefined,
  preset: WatchPreset,
  color: boolean,
  columns: number,
): { readonly frame: string; readonly wireFilePath: string | null; readonly wireIno: number | null } {
  const config = loadHudConfigReadOnly(resolveHudConfigPath(kimiHome));
  const allowCacheWrite = env.KIMI_HUD_NO_CACHE_WRITE !== '1';
  let session: SessionMetrics | null = null;
  let wireFilePath: string | null = null;

  if (sessionIdOverride !== undefined) {
    const rec = findSessionRecordById(kimiHome, sessionIdOverride, false);
    if (rec !== null) {
      session = collectSessionMetrics({
        kimiHome,
        sessionId: rec.sessionId,
        sessionDir: rec.sessionDir,
        workDir: rec.workDir || cwd,
        usdToCnyRate: config.usdToCnyRate,
        allowCacheWrite,
      });
      wireFilePath = resolveSafeMainWirePath(rec.sessionDir);
    }
  } else {
    const latest = listRecentSessions(kimiHome, { cwd, strictCwd, limit: 1, allowCacheWrite: false })[0];
    if (latest !== undefined) {
      session = collectSessionMetrics({
        kimiHome,
        sessionId: latest.record.sessionId,
        sessionDir: latest.record.sessionDir,
        workDir: latest.record.workDir || cwd,
        usdToCnyRate: config.usdToCnyRate,
        allowCacheWrite,
      });
      wireFilePath = resolveSafeMainWirePath(latest.record.sessionDir);
    }
  }

  const effectiveCwd = session?.workDir ?? cwd;
  const git = collectGitStatus({
    cwd: effectiveCwd,
    kimiHome,
    ttlMs: config.gitCacheTtlMs,
    timeoutMs: WATCH_GIT_TIMEOUT_MS,
    allowCacheWrite,
  });
  const quota = readCachedQuota({
    kimiHome,
    env,
    ttlMs: config.quotaCacheTtlMs,
    allowCacheWrite,
    triggerBackgroundRefresh: config.quotaPolling && allowCacheWrite,
  });

  const wireLst = wireFilePath !== null ? lstatIfPresentSync(wireFilePath) : null;
  const wireIno = wireLst !== null && !wireLst.isSymbolicLink() && wireLst.isFile() ? wireLst.ino : null;
  const thinkingEffort =
    nonEmptyStr(session?.thinkingEffort) ??
    readConfiguredThinkingEffort({ kimiHome, modelAlias: session?.modelAlias ?? session?.cost?.model, env });

  const body = formatWatchPane(
    { session, thinkingEffort, git, quota, cwd: effectiveCwd },
    { color, columns, preset, currency: config.costCurrency },
  );
  return { frame: body, wireFilePath, wireIno };
}

function tryWatchPath(targetPath: string, onEvent: () => void): FSWatcher | null {
  try {
    const lst = lstatIfPresentSync(targetPath);
    if (lst === null || lst.isSymbolicLink()) return null;
    const watcher = watch(targetPath, { persistent: true }, () => {
      onEvent();
    });
    watcher.on('error', () => {
      // Ignore transient watcher errors; fallback interval keeps watch alive.
    });
    return watcher;
  } catch {
    return null;
  }
}

export async function runWatchCommand(args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const parsed = parseWatchArgs(args);
  if (parsed.error !== undefined) {
    process.stderr.write(`${sanitizeTerminalText(parsed.error)}\n`);
    return 1;
  }

  if (parsed.paneTarget !== undefined) {
    process.stdout.write(formatWatchPaneTemplates(parsed.paneTarget));
    return 0;
  }

  const kimiHome = resolveKimiHome(env);
  const cwd = parsed.cwd ?? process.cwd();
  const strictCwd = parsed.cwd !== undefined;
  const config = loadHudConfigReadOnly(resolveHudConfigPath(kimiHome));
  const preset = parsed.preset ?? config.watchPreset;
  const isTty = process.stdout.isTTY === true;
  const color = parsed.noColor ? false : shouldUseColor(env) && isTty;
  const getColumns = (): number => (isTty && typeof process.stdout.columns === 'number' ? process.stdout.columns : 80);

  if (parsed.once) {
    const { frame } = collectWatchFrame(kimiHome, env, cwd, strictCwd, parsed.sessionId, preset, color, getColumns());
    process.stdout.write(`${frame}\n`);
    return 0;
  }

  return new Promise((resolve) => {
    let closed = false;
    let debounceTimer: NodeJS.Timeout | null = null;
    let wireWatcher: FSWatcher | null = null;
    let watchedWireKey: string | null = null;
    let indexWatcher: FSWatcher | null = null;

    const renderNow = (): void => {
      if (closed) return;
      try {
        const { frame, wireFilePath, wireIno } = collectWatchFrame(
          kimiHome,
          env,
          cwd,
          strictCwd,
          parsed.sessionId,
          preset,
          color,
          getColumns(),
        );
        if (indexWatcher === null) {
          indexWatcher = tryWatchPath(resolveSessionIndexPath(kimiHome), scheduleRender);
        }
        const nextKey = wireFilePath !== null ? `${wireFilePath}#${String(wireIno ?? -1)}` : null;
        if (nextKey !== watchedWireKey) {
          wireWatcher?.close();
          wireWatcher = wireFilePath !== null ? tryWatchPath(wireFilePath, scheduleRender) : null;
          watchedWireKey = nextKey;
        }
        if (isTty) {
          process.stdout.write(`\x1b[2J\x1b[H${frame}\n`);
        } else {
          process.stdout.write(`${frame}\n---\n`);
        }
      } catch (err: unknown) {
        const detail = sanitizeTerminalText(err instanceof Error ? err.message : String(err));
        process.stderr.write(`watch render error: ${detail}\n`);
      }
    };

    const scheduleRender = (): void => {
      if (closed || debounceTimer !== null) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        renderNow();
      }, DEBOUNCE_MS);
    };

    const prevRaw = process.stdin.isTTY ? process.stdin.isRaw : false;
    let pollTimer: NodeJS.Timeout | null = null;
    let cursorHidden = false;
    let rawModeEnabled = false;

    const restoreTerminal = (): void => {
      if (rawModeEnabled && process.stdin.isTTY) {
        rawModeEnabled = false;
        try {
          process.stdin.setRawMode(prevRaw);
        } catch {
          // Ignore TTY restore errors.
        }
        process.stdin.pause();
      }
      if (cursorHidden && isTty) {
        cursorHidden = false;
        process.stdout.write('\x1b[?25h');
      }
    };

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      wireWatcher?.close();
      indexWatcher?.close();
      process.stdout.removeListener('resize', scheduleRender);
      process.removeListener('SIGINT', cleanup);
      process.removeListener('SIGTERM', cleanup);
      process.removeListener('SIGHUP', cleanup);
      process.removeListener('exit', restoreTerminal);
      process.stdin.removeListener('data', onStdinData);
      restoreTerminal();
      resolve(0);
    };

    const onStdinData = (buf: Buffer): void => {
      const ch = buf.toString('utf8');
      if (ch === 'q' || ch === 'Q' || ch === '\u0003' || ch === '\x1b') {
        cleanup();
      }
    };

    // Register signal & exit cleanup BEFORE altering terminal cursor or raw mode.
    process.on('SIGINT', cleanup);
    process.on('SIGTERM', cleanup);
    process.on('SIGHUP', cleanup);
    process.on('exit', restoreTerminal);

    try {
      if (isTty) {
        process.stdout.write('\x1b[?25l');
        cursorHidden = true;
      }
      if (process.stdin.isTTY) {
        try {
          process.stdin.setRawMode(true);
          rawModeEnabled = true;
          process.stdin.resume();
          process.stdin.on('data', onStdinData);
        } catch {
          // Ignore raw mode errors in pseudo-TTYs.
        }
      }

      indexWatcher = tryWatchPath(resolveSessionIndexPath(kimiHome), scheduleRender);
      pollTimer = setInterval(renderNow, parsed.intervalMs);
      process.stdout.on('resize', scheduleRender);
      renderNow();
    } catch {
      cleanup();
    }
  });
}
