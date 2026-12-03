import { collectGitStatus } from '../collectors/git-collector.ts';
import { readCachedQuota } from '../collectors/quota-collector.ts';
import { findSessionRecordById, listRecentSessions } from '../collectors/session-index.ts';
import { readConfiguredThinkingEffort } from '../collectors/thinking-collector.ts';
import { collectSessionMetrics } from '../collectors/wire-collector.ts';
import { nonEmptyStr } from '../core/guards.ts';
import { loadHudConfigReadOnly } from '../core/hud-config-io.ts';
import { resolveHudConfigPath, resolveKimiHome } from '../core/paths.ts';
import { sanitizeTerminalText } from '../core/terminal-text.ts';
import { shouldUseColor } from '../hud-pipeline.ts';
import { formatInspectorReport } from '../render/format-inspector.ts';
import { formatSessionSnapshotMarkdown } from '../render/format-snapshot.ts';
import { formatKeybindingTemplates } from '../render/format-templates.ts';
import type { InspectSection, SessionMetrics, TerminalTarget } from '../types.ts';

const VALID_SECTIONS: ReadonlySet<string> = new Set([
  'context',
  'git',
  'cost',
  'quota',
  'perf',
  'tools',
  'skills',
  'mcps',
  'agents',
  'todos',
]);

const VALID_TARGETS: ReadonlySet<string> = new Set(['tmux', 'kitty', 'wezterm', 'ghostty', 'iterm2', 'all']);

const CLI_GIT_TIMEOUT_MS = 1_500;

interface ParsedInspectArgs {
  readonly popup: boolean;
  readonly json: boolean;
  readonly markdown: boolean;
  readonly list: boolean;
  readonly noColor: boolean;
  readonly sessionId?: string;
  readonly cwd?: string;
  readonly sections: readonly InspectSection[];
  readonly keybindingsTarget?: TerminalTarget;
  readonly error?: string;
}

function parseInspectArgs(args: readonly string[]): ParsedInspectArgs {
  let popup = false;
  let json = false;
  let markdown = false;
  let list = false;
  let noColor = false;
  let sessionId: string | undefined;
  let cwd: string | undefined;
  let keybindingsTarget: TerminalTarget | undefined;
  const sections: InspectSection[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === '-p' || arg === '--popup') {
      popup = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--markdown' || arg === '--md') {
      markdown = true;
    } else if (arg === '--list') {
      list = true;
    } else if (arg === '--no-color') {
      noColor = true;
    } else if (arg === '--session' || arg === '-s') {
      const next = args[i + 1];
      if (!next || next.startsWith('-'))
        return { popup, json, markdown, list, noColor, sections, error: 'Missing value for --session' };
      sessionId = next;
      i += 1;
    } else if (arg === '--cwd') {
      const next = args[i + 1];
      if (!next || next.trim().length === 0 || next.startsWith('-'))
        return { popup, json, markdown, list, noColor, sections, error: 'Missing value for --cwd' };
      cwd = next;
      i += 1;
    } else if (arg === '--section' || arg === '--sections') {
      const next = args[i + 1];
      if (!next || next.startsWith('-'))
        return { popup, json, markdown, list, noColor, sections, error: 'Missing value for --section' };
      for (const part of next.split(',')) {
        const clean = part.trim().toLowerCase();
        if (clean.length === 0) continue;
        if (!VALID_SECTIONS.has(clean)) {
          return {
            popup,
            json,
            markdown,
            list,
            noColor,
            sections,
            error: `Unknown section "${clean}". Valid: ${[...VALID_SECTIONS].join(', ')}`,
          };
        }
        sections.push(clean as InspectSection);
      }
      i += 1;
    } else if (arg === '--keybindings') {
      const maybeTarget = args[i + 1];
      if (maybeTarget && !maybeTarget.startsWith('-')) {
        const clean = maybeTarget.toLowerCase();
        if (!VALID_TARGETS.has(clean)) {
          return {
            popup,
            json,
            markdown,
            list,
            noColor,
            sections,
            error: `Unknown terminal target "${clean}". Valid: ${[...VALID_TARGETS].join(', ')}`,
          };
        }
        keybindingsTarget = clean as TerminalTarget;
        i += 1;
      } else {
        keybindingsTarget = 'all';
      }
    } else {
      return { popup, json, markdown, list, noColor, sections, error: `Unknown flag for inspect: ${arg}` };
    }
  }

  return { popup, json, markdown, list, noColor, sessionId, cwd, sections, keybindingsTarget };
}

function waitForSingleKeyDismiss(): Promise<void> {
  if (!process.stdin.isTTY) return Promise.resolve();
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const prevRaw = stdin.isRaw;
    let done = false;
    const restore = (): void => {
      stdin.removeListener('data', onData);
      process.removeListener('SIGTERM', cleanup);
      process.removeListener('SIGHUP', cleanup);
      process.removeListener('exit', restore);
      if (stdin.isTTY) {
        try {
          stdin.setRawMode(prevRaw);
        } catch {
          // Ignore TTY restore failures on detach.
        }
      }
      stdin.pause();
    };
    const cleanup = (): void => {
      if (done) return;
      done = true;
      restore();
      resolve();
    };
    const onData = (): void => {
      cleanup();
    };
    try {
      stdin.setRawMode(true);
      stdin.resume();
      stdin.once('data', onData);
      process.on('SIGTERM', cleanup);
      process.on('SIGHUP', cleanup);
      process.on('exit', restore);
    } catch {
      cleanup();
    }
  });
}

export async function runInspectCommand(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const parsed = parseInspectArgs(args);
  if (parsed.error !== undefined) {
    process.stderr.write(`${sanitizeTerminalText(parsed.error)}\n`);
    return 1;
  }

  if (parsed.keybindingsTarget !== undefined) {
    process.stdout.write(formatKeybindingTemplates(parsed.keybindingsTarget));
    return 0;
  }

  const kimiHome = resolveKimiHome(env);
  const cwd = parsed.cwd ?? process.cwd();
  const config = loadHudConfigReadOnly(resolveHudConfigPath(kimiHome));
  const allowCacheWrite = env.KIMI_HUD_NO_CACHE_WRITE !== '1';
  const color = parsed.noColor ? false : shouldUseColor(env) && process.stdout.isTTY === true;

  if (parsed.list) {
    const sessions = listRecentSessions(kimiHome, {
      cwd: parsed.cwd,
      strictCwd: parsed.cwd !== undefined,
      limit: 15,
      allowCacheWrite: false,
    });
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(sessions, null, 2)}\n`);
      return 0;
    }
    if (sessions.length === 0) {
      process.stdout.write(`No sessions found under ${sanitizeTerminalText(kimiHome)}\n`);
      return 0;
    }
    for (const item of sessions) {
      const ts = item.lastModifiedMs > 0 ? new Date(item.lastModifiedMs).toISOString() : 'unknown';
      const cleanId = sanitizeTerminalText(item.record.sessionId);
      const cleanDir = sanitizeTerminalText(item.record.workDir || '-') || '-';
      const cleanTitle = item.state.title ? sanitizeTerminalText(item.state.title) : '';
      const titleSuffix = cleanTitle.length > 0 ? ` — ${cleanTitle}` : '';
      process.stdout.write(`${cleanId}  ${ts}  ${cleanDir}${titleSuffix}\n`);
    }
    return 0;
  }

  let session: SessionMetrics | null = null;
  if (parsed.sessionId !== undefined) {
    const rec = findSessionRecordById(kimiHome, parsed.sessionId, false);
    if (rec === null) {
      process.stderr.write(`Session not found: ${sanitizeTerminalText(parsed.sessionId)}\n`);
      return 1;
    }
    session = collectSessionMetrics({
      kimiHome,
      sessionId: rec.sessionId,
      sessionDir: rec.sessionDir,
      workDir: rec.workDir || cwd,
      usdToCnyRate: config.usdToCnyRate,
      allowCacheWrite,
    });
  } else {
    const recent = listRecentSessions(kimiHome, {
      cwd,
      strictCwd: parsed.cwd !== undefined,
      limit: 1,
      allowCacheWrite: false,
    });
    const latest = recent[0];
    if (latest !== undefined) {
      session = collectSessionMetrics({
        kimiHome,
        sessionId: latest.record.sessionId,
        sessionDir: latest.record.sessionDir,
        workDir: latest.record.workDir || cwd,
        usdToCnyRate: config.usdToCnyRate,
        allowCacheWrite,
      });
    }
  }

  const effectiveCwd = session?.workDir ?? cwd;
  const git = collectGitStatus({
    cwd: effectiveCwd,
    kimiHome,
    ttlMs: config.gitCacheTtlMs,
    timeoutMs: CLI_GIT_TIMEOUT_MS,
    allowCacheWrite,
  });
  const quota = readCachedQuota({
    kimiHome,
    env,
    ttlMs: config.quotaCacheTtlMs,
    allowCacheWrite,
    triggerBackgroundRefresh: config.quotaPolling && allowCacheWrite,
  });
  const thinkingEffort =
    nonEmptyStr(session?.thinkingEffort) ??
    readConfiguredThinkingEffort({ kimiHome, modelAlias: session?.modelAlias ?? session?.cost?.model, env });

  if (parsed.json) {
    process.stdout.write(`${JSON.stringify({ cwd: effectiveCwd, session, thinkingEffort, git, quota }, null, 2)}\n`);
    return 0;
  }

  if (parsed.markdown) {
    process.stdout.write(
      formatSessionSnapshotMarkdown({
        session,
        thinkingEffort,
        git,
        quota,
        currency: config.costCurrency,
      }),
    );
    return 0;
  }

  const columns = process.stdout.isTTY && typeof process.stdout.columns === 'number' ? process.stdout.columns : 88;
  const rendered = formatInspectorReport(
    { session, thinkingEffort, git, quota, cwd: effectiveCwd },
    {
      color,
      columns,
      sections: parsed.sections,
      currency: config.costCurrency,
      popupHint: parsed.popup && process.stdout.isTTY === true,
    },
  );

  if (parsed.popup && process.stdout.isTTY) {
    process.stdout.write(`\x1b[2J\x1b[H${rendered}\n`);
    await waitForSingleKeyDismiss();
    return 0;
  }

  process.stdout.write(`${rendered}\n`);
  return 0;
}
