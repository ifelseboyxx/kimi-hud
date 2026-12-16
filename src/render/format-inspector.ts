import { computeElapsedMs, formatDurationMs, resolveExecutionDurationSummary } from '../core/duration.ts';
import { nonEmptyStr } from '../core/guards.ts';
import { formatWorkspaceLabel } from '../core/paths.ts';
import { formatCostLabel } from '../core/pricing.ts';
import {
  computeMonthlyBreakdown,
  formatExtraUsageAmount,
  formatQuotaRemainingPct,
  formatResetCountdown,
  listQuotaWindows,
} from '../core/quota.ts';
import { sanitizeTerminalText, truncatePlainText } from '../core/terminal-text.ts';
import type {
  CompactionSummary,
  InspectSection,
  InspectorRenderInput,
  InspectorRenderOptions,
  QuotaSnapshot,
  WatchRenderOptions,
} from '../types.ts';
import { bold, cyan, dim, green, magenta, red, truncateAnsi, visibleWidth, yellow } from './ansi.ts';
import { formatCompactionDetails, resolveChangedFiles, resolveConflictedCount } from './statusline-segments.ts';

function fmtCompactNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function clampLine(line: string, columns: number): string {
  return columns > 0 ? truncateAnsi(line, columns) : line;
}

function renderRule(columns: number, color: boolean): string {
  const width = Math.max(1, Math.min(columns, 100));
  return dim('-'.repeat(width), color);
}

function formatQuotaInspectorValue(quota: QuotaSnapshot, color: boolean, nowMs: number): string | null {
  const windows = listQuotaWindows(quota);
  if (windows.length === 0) return null;
  const parts: string[] = [];
  let minPct = 100;
  for (const item of windows) {
    const pct = formatQuotaRemainingPct(item.window);
    const cd = formatResetCountdown(item.window.resetAtMs, nowMs);
    parts.push(`${item.label}: ${pct} left${cd !== null ? ` (${cd})` : ''}`);
    minPct = Math.min(minPct, item.window.remainingPct);
  }
  const text = parts.join(' | ');
  if (quota.stale === true) return dim(`${text} (stale)`, color);
  if (minPct <= 15) return red(text, color);
  if (minPct <= 35) return yellow(text, color);
  return green(text, color);
}

function formatCompactionInspectorPart(compaction: CompactionSummary): string {
  const detail = formatCompactionDetails(compaction.last, ' ');
  return detail !== null ? `cmp:${String(compaction.count)} (${detail})` : `cmp:${String(compaction.count)}`;
}

export function formatInspectorReport(input: InspectorRenderInput, options: InspectorRenderOptions = {}): string {
  const color = options.color ?? true;
  const columns = options.columns ?? 88;
  const currency = options.currency ?? 'both';
  const showAll = options.sections === undefined || options.sections.length === 0;
  const compactEmpty = options.compactEmpty === true;
  const wanted = new Set<InspectSection>(options.sections ?? []);
  const want = (sec: InspectSection): boolean => showAll || wanted.has(sec);

  const { session, git } = input;
  const quota = input.quota ?? null;
  const nowMs = input.nowMs ?? Date.now();
  const isIdleSession =
    session !== null &&
    session.usage.totalTokens === 0 &&
    session.toolCallCount === 0 &&
    !session.turnActive &&
    session.lastError === null;
  const lines: string[] = [];
  const wsLabel = sanitizeTerminalText(formatWorkspaceLabel(session?.workDir ?? input.cwd)) || 'workspace';
  const headerTitle =
    session !== null ? `KIMI HUD · ${sanitizeTerminalText(session.sessionId)}` : 'KIMI HUD · No Active Session';
  lines.push(bold(cyan(headerTitle, color), color));
  lines.push(renderRule(columns, color));

  if (session === null) {
    lines.push(dim(`Workspace: ${wsLabel} (no session_index.jsonl match found)`, color));
    const fallbackEffort = nonEmptyStr(input.thinkingEffort);
    if (want('context') && fallbackEffort !== undefined) {
      lines.push(`${bold('Context', color)}  think:${sanitizeTerminalText(fallbackEffort)} | dir:${wsLabel}`);
    }
  }

  if (want('context') && session !== null) {
    const model = sanitizeTerminalText(session.modelAlias ?? 'unknown');
    const effort = sanitizeTerminalText(
      nonEmptyStr(session.thinkingEffort) ?? nonEmptyStr(input.thinkingEffort) ?? 'default',
    );
    const flags: string[] = [];
    if (session.permissionMode) flags.push(sanitizeTerminalText(session.permissionMode));
    if (session.swarmMode) flags.push('swarm');
    if (session.towerMode) flags.push('tower');
    if (session.compacting) flags.push('compacting');
    const ctxTok = session.contextTokens !== null ? `${fmtCompactNum(session.contextTokens)} tok` : 'n/a';
    lines.push(
      `${bold('Context', color)}  [${cyan(model, color)}] think:${effort} | ctx:${ctxTok} | dir:${wsLabel}${flags.length > 0 ? ` | ${yellow(flags.join(' '), color)}` : ''}`,
    );
    const subParts: string[] = [];
    if (session.title !== null) {
      subParts.push(truncatePlainText(sanitizeTerminalText(session.title), Math.max(24, columns - 28)));
    } else if (isIdleSession) {
      subParts.push('Idle session (no turns recorded yet)');
    }
    if (session.agentsMdFiles.length > 0) {
      subParts.push(`AGENTS.md:${String(session.agentsMdFiles.length)}`);
    }
    if (session.compaction !== undefined && session.compaction.count > 0) {
      subParts.push(formatCompactionInspectorPart(session.compaction));
    }
    if (subParts.length > 0) {
      lines.push(`         ${dim(subParts.join(' · '), color)}`);
    }
  }

  if (want('git') && git !== null) {
    const branch = git.detached ? '@HEAD' : sanitizeTerminalText(git.branch ?? 'unborn');
    const dirtyTag = git.dirty ? yellow('dirty', color) : green('clean', color);
    const files = resolveChangedFiles(git);
    const conflicted = resolveConflictedCount(git);
    const conflictTag = conflicted > 0 ? ` ${red(`=${String(conflicted)}`, color)}` : '';
    lines.push(
      `${bold('Git', color)}      ${green(branch, color)} (${dirtyTag}${conflictTag}) | ${yellow(`${String(files)}f`, color)} (S:${String(git.stagedCount)} M:${String(git.unstagedCount)} ?:${String(git.untrackedCount)}) | ${green(`+${String(git.addedLines)}`, color)} ${red(`-${String(git.deletedLines)}`, color)} | ^${String(git.ahead)} v${String(git.behind)}`,
    );
  }

  if (want('quota') && quota !== null) {
    const quotaText = formatQuotaInspectorValue(quota, color, nowMs);
    const breakdown = computeMonthlyBreakdown(quota);
    const extra = quota.extraUsage ?? null;
    if (quotaText !== null) {
      lines.push(`${bold('Quota', color)}    ${quotaText}`);
    }
    if (breakdown !== null) {
      lines.push(
        `         ${dim(`kimi ${String(breakdown.kimiUsedPct)}% · code ${String(breakdown.codeUsedPct)}%`, color)}`,
      );
    }
    if (extra !== null) {
      const cur = sanitizeTerminalText(extra.currency);
      const bal = formatExtraUsageAmount(extra.balanceCents, cur);
      const used = formatExtraUsageAmount(extra.monthlyUsedCents, cur);
      const limitPart =
        extra.monthlyChargeLimitEnabled && extra.monthlyChargeLimitCents > 0
          ? `/${formatExtraUsageAmount(extra.monthlyChargeLimitCents, cur)}`
          : '';
      const extraText = `Extra: ${bal} left · month ${used}${limitPart}`;
      if (quotaText !== null) {
        lines.push(`         ${dim(extraText, color)}`);
      } else {
        lines.push(`${bold('Quota', color)}    ${dim(extraText, color)}`);
      }
    }
  }

  if (want('cost') && session !== null) {
    const cachePct =
      session.usage.cacheHitRate !== null ? `${String(Math.round(session.usage.cacheHitRate * 100))}%` : 'n/a';
    const cacheWritePart =
      session.usage.inputCacheCreation > 0 ? ` cw:${fmtCompactNum(session.usage.inputCacheCreation)}` : '';
    const costText =
      session.cost !== null ? yellow(formatCostLabel(session.cost, currency), color) : dim('$0.00', color);
    const tokensPart = `total:${fmtCompactNum(session.usage.totalTokens)} (in:${fmtCompactNum(session.usage.inputOther)} cache:${fmtCompactNum(session.usage.inputCacheRead)}/${cachePct}${cacheWritePart} out:${fmtCompactNum(session.usage.output)})`;
    const singleCostLine = `${bold('Cost', color)}     ${costText} | ${tokensPart}`;
    if (columns > 0 && visibleWidth(singleCostLine) > columns) {
      lines.push(`${bold('Cost', color)}     ${costText}`);
      if (visibleWidth(`         ${tokensPart}`) <= columns) {
        lines.push(`         ${tokensPart}`);
      } else if (visibleWidth(`  ${tokensPart}`) <= columns) {
        lines.push(`  ${tokensPart}`);
      } else {
        lines.push(
          `  total:${fmtCompactNum(session.usage.totalTokens)} (in:${fmtCompactNum(session.usage.inputOther)} out:${fmtCompactNum(session.usage.output)})`,
        );
        lines.push(`  cache:${fmtCompactNum(session.usage.inputCacheRead)}/${cachePct}${cacheWritePart}`);
      }
    } else {
      lines.push(singleCostLine);
    }
  }

  if (want('perf') && session !== null) {
    const ttft = session.perf.lastTtftMs !== null ? formatDurationMs(session.perf.lastTtftMs) : 'n/a';
    const avgTtft = session.perf.avgTtftMs !== null ? formatDurationMs(session.perf.avgTtftMs) : 'n/a';
    const tpsShort =
      session.perf.lastThroughputTokPerSec !== null ? `${String(session.perf.lastThroughputTokPerSec)} tok/s` : 'n/a';
    const tps =
      session.perf.lastThroughputTokPerSec !== null && session.perf.avgThroughputTokPerSec !== null
        ? `${tpsShort} (avg ${String(session.perf.avgThroughputTokPerSec)})`
        : tpsShort;
    const dur = resolveExecutionDurationSummary(session, nowMs);
    const stateTag = dur.turnActive
      ? cyan(dur.activeTurnMs !== null ? `turn:active (${formatDurationMs(dur.activeTurnMs)})` : 'turn:active', color)
      : dur.lastTurnMs !== null
        ? dim(`turn:idle (last ${formatDurationMs(dur.lastTurnMs)})`, color)
        : dim('turn:idle', color);
    const showTotalExec =
      dur.totalExecMs > 0 &&
      ((dur.turnActive && dur.totalCompletedMs > 0) ||
        (!dur.turnActive && (dur.lastTurnMs === null || dur.totalExecMs > dur.lastTurnMs)));
    const turnSuffix = !dur.turnActive && dur.completedTurnCount > 1 ? ` (${String(dur.completedTurnCount)}t)` : '';
    const execTag = showTotalExec ? ` | ${dim(`exec ${formatDurationMs(dur.totalExecMs)}${turnSuffix}`, color)}` : '';
    const fullMetricsPart = `TTFT ${ttft} (avg ${avgTtft}) | ${tps}`;
    const compactMetricsPart = `TTFT ${ttft} | ${tpsShort}`;
    const turnPart = `${stateTag}${execTag}`;
    const singlePerfLine = `${bold('Perf', color)}     ${fullMetricsPart} | ${turnPart}`;
    if (columns > 0 && visibleWidth(singlePerfLine) > columns) {
      const chosenMetrics =
        visibleWidth(`${bold('Perf', color)}     ${fullMetricsPart}`) <= columns ? fullMetricsPart : compactMetricsPart;
      lines.push(`${bold('Perf', color)}     ${chosenMetrics}`);
      const subIndent = visibleWidth(`         ${turnPart}`) <= columns ? '         ' : '  ';
      lines.push(`${subIndent}${turnPart}`);
    } else {
      lines.push(singlePerfLine);
    }
  }

  if (
    want('tools') &&
    session !== null &&
    (!compactEmpty || session.toolCallCount > 0 || session.activeTools.length > 0)
  ) {
    lines.push(bold(`Tools (${String(session.toolCallCount)})`, color));
    if (session.activeTools.length === 0 && session.recentTools.length === 0) {
      lines.push(dim('  (none)', color));
    } else {
      const formatToolRow = (glyph: string, name: string, target: string, durMs: number | null): string => {
        const cleanName = sanitizeTerminalText(name);
        const targetText = sanitizeTerminalText(target);
        const durPlain = durMs !== null ? ` (${formatDurationMs(durMs)})` : '';
        let displayTarget = targetText;
        if (columns > 0 && targetText.length > 0 && durPlain.length > 0) {
          const prefixWidth = 4 + visibleWidth(cleanName);
          const budget = columns - prefixWidth - durPlain.length - 1;
          if (budget >= 6 && visibleWidth(targetText) > budget) {
            displayTarget = truncateAnsi(targetText, budget);
          }
        }
        const targetPart = displayTarget.length > 0 ? ` ${dim(displayTarget, color)}` : '';
        const durPart = durPlain.length > 0 ? dim(durPlain, color) : '';
        return `  ${glyph} ${cleanName}${targetPart}${durPart}`;
      };
      for (const tool of session.activeTools) {
        lines.push(
          formatToolRow(cyan('▸', color), tool.name, tool.target, computeElapsedMs(tool.startedAt, null, nowMs)),
        );
      }
      for (const tool of session.recentTools.slice(-6).reverse()) {
        const glyph = tool.status === 'error' ? red('!', color) : green('✓', color);
        lines.push(formatToolRow(glyph, tool.name, tool.target, computeElapsedMs(tool.startedAt, tool.endedAt)));
      }
    }
  }

  if (want('skills') && session !== null && (!compactEmpty || session.skills.length > 0)) {
    const list =
      session.skills.length > 0
        ? session.skills.map((s) => `${sanitizeTerminalText(s.name)}(x${String(s.count)})`).join(', ')
        : '(none)';
    lines.push(`${bold('Skills', color)}   ${list}`);
  }

  if (want('mcps') && session !== null && (!compactEmpty || session.mcps.length > 0)) {
    const list =
      session.mcps.length > 0
        ? session.mcps
            .map((m) =>
              m.status === 'failed'
                ? red(`${sanitizeTerminalText(m.serverName)}[FAIL]`, color)
                : green(`${sanitizeTerminalText(m.serverName)}(${String(m.toolCount)})`, color),
            )
            .join(', ')
        : '(none)';
    lines.push(`${bold('MCPs', color)}     ${list}`);
  }

  if (want('agents') && session !== null && (!compactEmpty || session.subagents.length > 0)) {
    lines.push(bold(`Agents (${String(session.subagents.length)})`, color));
    if (session.subagents.length === 0) {
      lines.push(dim('  (none)', color));
    } else {
      for (const sub of session.subagents) {
        const glyph =
          sub.status === 'running' || sub.status === 'spawned'
            ? magenta('◐', color)
            : sub.status === 'failed'
              ? red('!', color)
              : green('✓', color);
        const isSubActive = sub.status === 'running' || sub.status === 'spawned';
        const durMs = computeElapsedMs(sub.startedAt, sub.endedAt, isSubActive ? nowMs : undefined);
        const meta =
          durMs !== null
            ? `${fmtCompactNum(sub.usage.totalTokens)} tok · ${formatDurationMs(durMs)}`
            : `${fmtCompactNum(sub.usage.totalTokens)} tok`;
        const cleanName = sanitizeTerminalText(sub.name);
        const suffixPlain = ` [${sub.status}] ${meta}`;
        let displayName = cleanName;
        if (columns > 0) {
          const budget = columns - 4 - visibleWidth(suffixPlain);
          if (budget >= 4 && visibleWidth(cleanName) > budget) {
            displayName = truncateAnsi(cleanName, budget);
          }
        }
        lines.push(`  ${glyph} ${displayName} [${sub.status}] ${dim(meta, color)}`);
      }
    }
  }

  if ((want('tools') || showAll) && session !== null && session.backgroundTasks.length > 0) {
    lines.push(bold(`Tasks (${String(session.backgroundTasks.length)})`, color));
    const orderedTasks = [...session.backgroundTasks].sort((a, b) => {
      const aRun = a.status === 'running' ? 0 : 1;
      const bRun = b.status === 'running' ? 0 : 1;
      if (aRun !== bRun) return aRun - bRun;
      const aTime = a.endedAt ?? a.startedAt ?? -1;
      const bTime = b.endedAt ?? b.startedAt ?? -1;
      return bTime - aTime || a.taskId.localeCompare(b.taskId);
    });
    for (const task of orderedTasks.slice(0, 6)) {
      const isTaskActive = task.status === 'running';
      const glyph = isTaskActive
        ? cyan('▸', color)
        : task.status === 'failed'
          ? red('!', color)
          : task.status === 'cancelled'
            ? dim('×', color)
            : green('✓', color);
      const label = sanitizeTerminalText(task.description || task.taskId);
      const statusTag = `[${task.status}]`;
      const durMs = computeElapsedMs(task.startedAt, task.endedAt, isTaskActive ? nowMs : undefined);
      const durPlain = durMs !== null ? ` (${formatDurationMs(durMs)})` : '';
      let displayLabel = label;
      if (columns > 0 && label.length > 0 && durPlain.length > 0) {
        const prefixWidth = 4 + statusTag.length + 1;
        const budget = columns - prefixWidth - durPlain.length;
        if (budget >= 6 && visibleWidth(label) > budget) {
          displayLabel = truncateAnsi(label, budget);
        }
      }
      const durPart = durPlain.length > 0 ? dim(durPlain, color) : '';
      lines.push(`  ${glyph} ${statusTag} ${displayLabel}${durPart}`);
    }
  }

  if (want('todos') && session !== null && (!compactEmpty || session.todos.total > 0)) {
    lines.push(bold(`Todos (${String(session.todos.done)}/${String(session.todos.total)})`, color));
    if (session.todos.items.length === 0) {
      lines.push(dim('  (none)', color));
    } else {
      for (const item of session.todos.items.slice(0, 8)) {
        const glyph =
          item.status === 'done'
            ? green('✓', color)
            : item.status === 'in_progress'
              ? cyan('◐', color)
              : dim('●', color);
        lines.push(`  ${glyph} ${sanitizeTerminalText(item.title)}`);
      }
    }
  }

  if (session !== null && session.lastError !== null) {
    lines.push(red(`Last Error: ${sanitizeTerminalText(session.lastError)}`, color));
  }

  if (session !== null && session.pendingApprovals.length > 0) {
    lines.push(bold(yellow(`Pending Approvals: ${String(session.pendingApprovals.length)}`, color), color));
  }

  if (options.popupHint === true) {
    lines.push(renderRule(columns, color));
    lines.push(dim('Press any key (q / Esc / Enter / Space) to close.', color));
  }

  return lines.map((line) => clampLine(line, columns)).join('\n');
}

export function formatWatchPane(input: InspectorRenderInput, options: WatchRenderOptions = {}): string {
  const columns = options.columns ?? 80;
  const preset = options.preset ?? 'full';
  const color = options.color ?? true;
  const currency = options.currency ?? 'usd';

  // Automatic narrow-pane compaction based on real TTY columns; honor explicit swarm preset down to 56 cols.
  if (columns < 56 || preset === 'minimal') {
    return formatInspectorReport(input, {
      color,
      columns,
      currency,
      compactEmpty: true,
      sections: ['context', 'quota', 'git', 'cost', 'perf'],
    });
  }
  if (preset === 'swarm') {
    return formatInspectorReport(input, {
      color,
      columns,
      currency,
      compactEmpty: true,
      sections: ['context', 'quota', 'perf', 'agents', 'tools', 'cost', 'todos'],
    });
  }
  if (preset === 'compact' || columns < 76) {
    return formatInspectorReport(input, {
      color,
      columns,
      currency,
      compactEmpty: true,
      sections: ['context', 'quota', 'git', 'cost', 'perf', 'skills', 'mcps', 'agents', 'tools', 'todos'],
    });
  }
  return formatInspectorReport(input, { color, columns, currency, compactEmpty: true });
}
