import { computeElapsedMs, formatDurationMs, resolveExecutionDurationSummary } from '../core/duration.ts';
import { formatQuotaRemainingPct, formatResetCountdown, listQuotaWindows } from '../core/quota.ts';
import { sanitizeTerminalText, truncatePlainText } from '../core/terminal-text.ts';
import type {
  CompactionRecord,
  GitRepoStatus,
  KimiStatusLinePayload,
  QuotaSnapshot,
  SessionMetrics,
} from '../types.ts';
import { bold, type ColorInput, cyan, gray, green, magenta, red, white, yellow } from './ansi.ts';

const MAX_SKILL_LABEL_LEN = 18;
const MAX_TOOL_TARGET_LABEL_LEN = 22;
const MIN_TOOL_ELAPSED_DISPLAY_MS = 1_000;
const COMPACT_K_UNIT = 1_000;
const COMPACT_M_UNIT = 1_000_000;
const COMPACT_TENTHS_PER_UNIT = 10;
const COMPACT_ONE_DECIMAL_MAX_TENTHS = 99;
const COMPACT_WHOLE_MAX = 999;
const FAST_TPS_THRESHOLD = 80;
const SLOW_TPS_THRESHOLD = 30;
const WARN_TTFT_MS = 3_000;
const BAD_TTFT_MS = 8_000;

function resolveEffortTierGlyph(effort: string): string {
  const low = effort.toLowerCase();
  if (low === 'max' || low === 'ultra') return '✦';
  if (low === 'xhigh') return '●';
  if (low === 'high') return '◕';
  if (low === 'medium' || low === 'on') return '◑';
  if (low === 'low') return '◔';
  if (low === 'off' || low === 'none') return '○';
  return '◑';
}

function colorEffortToken(effort: string, token: string, color: ColorInput): string {
  const low = effort.toLowerCase();
  if (low === 'max' || low === 'ultra') return magenta(token, color);
  if (low === 'xhigh') return white(token, color);
  if (low === 'high') return yellow(token, color);
  if (low === 'medium' || low === 'on') return cyan(token, color);
  if (low === 'low' || low === 'off' || low === 'none') return gray(token, color);
  return cyan(token, color);
}

export function formatThinkingEffortToken(effort: string, color: ColorInput): string {
  const glyph = resolveEffortTierGlyph(effort);
  return colorEffortToken(effort, `${glyph} ${effort}`, color);
}

export function formatModelSegment(model: string, effort: string, color: ColorInput): string {
  const nameToken = bold(cyan(model, color), color);
  if (effort.length > 0) {
    return `${gray('[', color)}${nameToken} ${formatThinkingEffortToken(effort, color)}${gray(']', color)}`;
  }
  return `${gray('[', color)}${nameToken}${gray(']', color)}`;
}

function colorQuotaPct(text: string, remainingPct: number, color: ColorInput): string {
  if (remainingPct <= 15) return red(text, color);
  if (remainingPct <= 35) return yellow(text, color);
  return green(text, color);
}

export function formatQuotaSegment(
  quota: QuotaSnapshot | null | undefined,
  color: ColorInput,
  nowMs: number,
): string | null {
  if (quota === null || quota === undefined) return null;
  const windows = listQuotaWindows(quota);
  if (windows.length === 0) return null;

  const plainParts: string[] = [];
  const styledParts: string[] = [];
  for (const item of windows) {
    const pct = formatQuotaRemainingPct(item.window);
    const cd = formatResetCountdown(item.window.resetAtMs, nowMs);
    plainParts.push(cd !== null ? `${item.label} ${pct}(${cd})` : `${item.label} ${pct}`);
    const pctStyled = colorQuotaPct(pct, item.window.remainingPct, color);
    const cdStyled = cd !== null ? gray(`(${cd})`, color) : '';
    styledParts.push(`${white(item.label, color)} ${pctStyled}${cdStyled}`);
  }

  if (quota.stale === true) return gray(`~${plainParts.join(' · ')}`, color);
  return styledParts.join(` ${gray('·', color)} `);
}

export function formatCompactTokenCount(count: number): string {
  if (!Number.isFinite(count) || count < 0) return '0';
  const rounded = Math.round(count);
  if (rounded < COMPACT_K_UNIT) return String(rounded);
  if (rounded < 10_000) {
    return `${(rounded / COMPACT_K_UNIT).toFixed(1).replace(/\.0$/, '')}k`;
  }
  if (rounded < COMPACT_M_UNIT) {
    return `${String(Math.round(rounded / COMPACT_K_UNIT))}k`;
  }
  return `${(rounded / COMPACT_M_UNIT).toFixed(1).replace(/\.0$/, '')}M`;
}

export function formatCompactionDetails(last: CompactionRecord | null, separator: string): string | null {
  if (last === null) return null;
  const details: string[] = [];
  if (last.tokensBefore !== null && last.tokensAfter !== null) {
    details.push(`${formatCompactTokenCount(last.tokensBefore)} -> ${formatCompactTokenCount(last.tokensAfter)}`);
  } else if (last.tokensAfter !== null) {
    details.push(`-> ${formatCompactTokenCount(last.tokensAfter)}`);
  } else if (last.tokensBefore !== null) {
    details.push(`${formatCompactTokenCount(last.tokensBefore)} ->`);
  }
  if (last.trigger !== null) {
    details.push(last.trigger);
  }
  return details.length > 0 ? details.join(separator) : null;
}

export function formatModeBadge(
  permissionMode: string,
  planMode: boolean,
  session: SessionMetrics | null | undefined,
  color: ColorInput,
): string | null {
  const tags: string[] = [];
  const normalized = sanitizeTerminalText(permissionMode).toLowerCase();
  if (normalized === 'yolo') {
    tags.push(bold(red('⏵⏵ YOLO', color), color));
  } else if (normalized === 'auto') {
    tags.push(bold(yellow('⏵ auto', color), color));
  }
  if (planMode) {
    tags.push(bold(cyan('‖ plan', color), color));
  }
  if (session?.swarmMode === true) {
    tags.push(bold(magenta('swarm', color), color));
  }
  if (session?.towerMode === true) {
    tags.push(bold(cyan('tower', color), color));
  }
  return tags.length > 0 ? tags.join(' ') : null;
}

function formatCompactLineCount(count: number): string {
  if (count < COMPACT_K_UNIT) return String(count);

  const tenthsK = Math.round(count / (COMPACT_K_UNIT / COMPACT_TENTHS_PER_UNIT));
  if (tenthsK <= COMPACT_ONE_DECIMAL_MAX_TENTHS) {
    return `${(tenthsK / COMPACT_TENTHS_PER_UNIT).toFixed(1)}k`;
  }

  const wholeK = Math.round(count / COMPACT_K_UNIT);
  if (wholeK <= COMPACT_WHOLE_MAX) {
    return `${String(wholeK)}k`;
  }

  const tenthsM = Math.round(count / (COMPACT_M_UNIT / COMPACT_TENTHS_PER_UNIT));
  if (tenthsM <= COMPACT_ONE_DECIMAL_MAX_TENTHS) {
    return `${(tenthsM / COMPACT_TENTHS_PER_UNIT).toFixed(1)}M`;
  }

  return `${String(Math.round(count / COMPACT_M_UNIT))}M`;
}

export function resolveChangedFiles(git: GitRepoStatus): number {
  if (git.changedFiles !== undefined && Number.isFinite(git.changedFiles) && git.changedFiles >= 0) {
    return Math.floor(git.changedFiles);
  }
  return Math.max(git.stagedCount, git.unstagedCount) + git.untrackedCount;
}

export function resolveConflictedCount(git: GitRepoStatus): number {
  if (git.conflictedCount !== undefined && Number.isFinite(git.conflictedCount) && git.conflictedCount > 0) {
    return Math.floor(git.conflictedCount);
  }
  return 0;
}

export function formatGitSegment(
  payloadBranch: string | null,
  git: GitRepoStatus | null | undefined,
  color: ColorInput,
  compact = false,
): string | null {
  const headLabel =
    git?.detached === true
      ? '@HEAD'
      : (() => {
          const rawBranch = git !== null && git !== undefined ? git.branch : payloadBranch;
          return rawBranch !== null ? sanitizeTerminalText(rawBranch) : '';
        })();
  if (headLabel.length === 0) return null;

  const changedFiles = git !== null && git !== undefined ? resolveChangedFiles(git) : 0;
  const conflicted = git !== null && git !== undefined ? resolveConflictedCount(git) : 0;
  const innerParts: string[] = [];
  if (conflicted > 0) innerParts.push(red(`=${String(conflicted)}`, color));
  if (!compact && git !== null && git !== undefined && (git.ahead > 0 || git.behind > 0)) {
    const sync: string[] = [];
    if (git.ahead > 0) sync.push(cyan(`↑${String(git.ahead)}`, color));
    if (git.behind > 0) sync.push(magenta(`↓${String(git.behind)}`, color));
    innerParts.push(sync.join(''));
  }
  const innerSuffix =
    innerParts.length > 0
      ? ` ${innerParts.join(' ')}`
      : changedFiles === 0 && git?.dirty === true
        ? yellow('*', color)
        : '';

  const parts: string[] = [`${cyan('git:(', color)}${green(headLabel, color)}${innerSuffix}${cyan(')', color)}`];

  if (git !== null && git !== undefined) {
    if (changedFiles > 0) {
      parts.push(yellow(`${String(changedFiles)}f`, color));
    }
    if (!compact) {
      const addedLines = Number.isFinite(git.addedLines) ? Math.floor(git.addedLines) : 0;
      const deletedLines = Number.isFinite(git.deletedLines) ? Math.floor(git.deletedLines) : 0;
      if (addedLines > 0 || deletedLines > 0) {
        const diffParts: string[] = [];
        if (addedLines > 0) diffParts.push(green(`+${formatCompactLineCount(addedLines)}`, color));
        if (deletedLines > 0) diffParts.push(red(`-${formatCompactLineCount(deletedLines)}`, color));
        parts.push(diffParts.join(' '));
      }
    }
  }

  return parts.join(' ');
}

export function formatContextCompact(payload: KimiStatusLinePayload, color: ColorInput): string | null {
  if (payload.maxContextTokens <= 0 && payload.contextUsage <= 0) return null;
  const pct =
    payload.maxContextTokens > 0
      ? Math.round((payload.contextTokens / payload.maxContextTokens) * 100)
      : payload.contextUsage <= 1
        ? Math.round(payload.contextUsage * 100)
        : Math.round(payload.contextUsage);
  const clamped = Math.max(0, Math.min(100, pct));
  const pctText = `${String(clamped)}%`;
  const pctStyled = clamped >= 85 ? red(pctText, color) : clamped >= 65 ? yellow(pctText, color) : cyan(pctText, color);
  return `${gray('Ctx', color)} ${pctStyled}`;
}

export function formatDurationSegment(
  session: SessionMetrics,
  color: ColorInput,
  nowMs: number,
): { readonly text: string; readonly priority: number } | null {
  const summary = resolveExecutionDurationSummary(session, nowMs);
  if (summary.turnActive) {
    if (summary.activeTurnMs !== null) {
      return { text: cyan(`◐ ${formatDurationMs(summary.activeTurnMs)}`, color), priority: 3 };
    }
    return { text: cyan('◐ active', color), priority: 2 };
  }

  const outcome = session.lastTurnOutcome ?? (session.lastError !== null ? 'failed' : 'completed');
  if (summary.lastTurnMs !== null) {
    const label = formatDurationMs(summary.lastTurnMs);
    if (outcome === 'failed') return { text: yellow(`! ${label}`, color), priority: 2 };
    if (outcome === 'cancelled') return { text: gray(`× ${label}`, color), priority: 2 };
    return { text: `${gray('✓', color)} ${white(label, color)}`, priority: 2 };
  }

  if (outcome === 'completed' && summary.totalCompletedMs > 0) {
    return { text: `${gray('✓', color)} ${white(formatDurationMs(summary.totalCompletedMs), color)}`, priority: 2 };
  }
  return null;
}

function colorTps(tokPerSec: number, color: ColorInput): string {
  const label = `${String(Math.round(tokPerSec))}tok/s`;
  if (tokPerSec >= FAST_TPS_THRESHOLD) return green(label, color);
  if (tokPerSec < SLOW_TPS_THRESHOLD) return yellow(label, color);
  return cyan(label, color);
}

export function formatTpsSegment(session: SessionMetrics, color: ColorInput): string | null {
  if (session.perf.lastThroughputTokPerSec === null) return null;
  return colorTps(session.perf.lastThroughputTokPerSec, color);
}

export function formatPerfSegment(session: SessionMetrics, color: ColorInput): string | null {
  const parts: string[] = [];
  if (session.perf.lastTtftMs !== null) {
    const ms = Math.round(session.perf.lastTtftMs);
    const label = ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${String(ms)}ms`;
    const valStyled =
      ms > BAD_TTFT_MS ? red(label, color) : ms > WARN_TTFT_MS ? yellow(label, color) : white(label, color);
    parts.push(`${gray('TTFT', color)} ${valStyled}`);
  }
  if (session.perf.lastThroughputTokPerSec !== null) {
    parts.push(colorTps(session.perf.lastThroughputTokPerSec, color));
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

export function formatCacheSegment(session: SessionMetrics, color: ColorInput): string | null {
  if (session.usage.cacheHitRate === null) return null;
  const pct = Math.round(session.usage.cacheHitRate * 100);
  const pctText = `${String(pct)}%`;
  const pctStyled = pct >= 50 ? green(pctText, color) : yellow(pctText, color);
  return `${gray('cache', color)} ${pctStyled}`;
}

export function formatCompactionsSegment(session: SessionMetrics, color: ColorInput): string | null {
  const count = session.compaction?.count ?? 0;
  if (count <= 0) return null;
  return `${gray('cmp:', color)}${yellow(String(count), color)}`;
}

export function formatActivitySegment(session: SessionMetrics, color: ColorInput, nowMs: number): string | null {
  if (session.compacting) {
    return yellow('compacting', color);
  }
  const active = session.activeTools[session.activeTools.length - 1];
  if (active !== undefined) {
    const name = sanitizeTerminalText(active.name);
    const target = sanitizeTerminalText(active.target);
    const suffix = target.length > 0 ? `(${truncatePlainText(target, MAX_TOOL_TARGET_LABEL_LEN)})` : '';
    const elapsedMs = computeElapsedMs(active.startedAt, null, nowMs);
    const elapsedTag =
      elapsedMs !== null && elapsedMs >= MIN_TOOL_ELAPSED_DISPLAY_MS ? ` ${formatDurationMs(elapsedMs)}` : '';
    const extra = session.activeTools.length > 1 ? ` +${String(session.activeTools.length - 1)}` : '';
    return cyan(`▸ ${name}${suffix}${elapsedTag}${extra}`, color);
  }
  if (session.toolCallCount > 0) {
    return gray(`tools:${String(session.toolCallCount)}`, color);
  }
  return null;
}

export function formatSkillsSegment(session: SessionMetrics, color: ColorInput): string | null {
  if (session.skills.length === 0) return null;
  let latest = session.skills[0];
  for (let i = 1; i < session.skills.length; i += 1) {
    const candidate = session.skills[i];
    if (candidate === undefined || latest === undefined) continue;
    const cTime = candidate.lastActivatedAt ?? -1;
    const lTime = latest.lastActivatedAt ?? -1;
    if (
      cTime > lTime ||
      (cTime === lTime &&
        (candidate.count > latest.count ||
          (candidate.count === latest.count && candidate.name.localeCompare(latest.name) < 0)))
    ) {
      latest = candidate;
    }
  }
  if (latest === undefined) return null;
  const name = truncatePlainText(sanitizeTerminalText(latest.name), MAX_SKILL_LABEL_LEN);
  if (name.length === 0) return null;
  const extra = session.skills.length > 1 ? ` +${String(session.skills.length - 1)}` : '';
  const label = `skill:${name}${extra}`;
  return session.turnActive ? cyan(label, color) : gray(label, color);
}

export function formatMcpsSegment(
  session: SessionMetrics,
  color: ColorInput,
): { readonly text: string; readonly hasFailure: boolean } | null {
  const total = session.mcps.length;
  if (total === 0) return null;
  const failed = session.mcps.filter((m) => m.status === 'failed').length;
  const ready = total - failed;
  if (failed > 0) {
    return { text: bold(red(`mcp:${String(ready)}/${String(total)}!`, color), color), hasFailure: true };
  }
  return { text: gray(`mcp:${String(ready)}`, color), hasFailure: false };
}

export function formatRulesSegment(session: SessionMetrics, color: ColorInput): string | null {
  if (session.agentsMdFiles.length === 0) return null;
  return gray(`AGENTS.md:${String(session.agentsMdFiles.length)}`, color);
}

export function formatAgentsSegment(session: SessionMetrics, color: ColorInput): string | null {
  const total = session.subagents.length;
  if (total === 0) return null;
  const active = session.subagents.filter((s) => s.status === 'running' || s.status === 'spawned').length;
  const label = active > 0 ? `agents:${String(active)}/${String(total)}` : `agents:${String(total)}`;
  return active > 0 ? magenta(label, color) : gray(label, color);
}

export function formatTodosSegment(session: SessionMetrics, color: ColorInput): string | null {
  if (session.todos.total === 0) return null;
  const glyph = session.todos.inProgress > 0 ? '◐' : session.todos.done === session.todos.total ? '✓' : '●';
  const label = `${glyph} todo:${String(session.todos.done)}/${String(session.todos.total)}`;
  return session.todos.inProgress > 0 ? cyan(label, color) : gray(label, color);
}

export function formatAlertsSegment(
  session: SessionMetrics,
  color: ColorInput,
  includeMcpFailure: boolean,
  includeCompacting = false,
): string | null {
  const alerts: string[] = [];
  if (session.pendingApprovals.length > 0) {
    alerts.push(bold(yellow(`APPROVAL(${String(session.pendingApprovals.length)})`, color), color));
  }
  if (includeMcpFailure) {
    const failedMcps = session.mcps.filter((m) => m.status === 'failed').length;
    if (failedMcps > 0) {
      alerts.push(bold(red(`MCP!(${String(failedMcps)})`, color), color));
    }
  }
  if (session.retryingAttempt !== null) {
    alerts.push(yellow(`retry#${String(session.retryingAttempt)}`, color));
  }
  if (includeCompacting && session.compacting) {
    alerts.push(yellow('compacting', color));
  }
  return alerts.length > 0 ? alerts.join(' ') : null;
}
