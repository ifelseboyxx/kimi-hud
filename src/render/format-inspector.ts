import { formatWorkspaceLabel } from '../core/paths.ts';
import { formatCostLabel } from '../core/pricing.ts';
import { formatQuotaRemainingPct, formatResetCountdown } from '../core/quota.ts';
import { sanitizeTerminalText, truncatePlainText } from '../core/terminal-text.ts';
import type {
  InspectSection,
  InspectorRenderInput,
  InspectorRenderOptions,
  QuotaSnapshot,
  WatchRenderOptions,
} from '../types.ts';
import { bold, cyan, dim, green, magenta, red, truncateAnsi, yellow } from './ansi.ts';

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
  const parts: string[] = [];
  let minPct = 100;
  if (quota.fiveHour !== null) {
    const pct = formatQuotaRemainingPct(quota.fiveHour);
    const cd = formatResetCountdown(quota.fiveHour.resetAtMs, nowMs);
    parts.push(`5h: ${pct} left${cd !== null ? ` (${cd})` : ''}`);
    minPct = Math.min(minPct, quota.fiveHour.remainingPct);
  }
  if (quota.weekly !== null) {
    const pct = formatQuotaRemainingPct(quota.weekly);
    const cd = formatResetCountdown(quota.weekly.resetAtMs, nowMs);
    parts.push(`7d: ${pct} left${cd !== null ? ` (${cd})` : ''}`);
    minPct = Math.min(minPct, quota.weekly.remainingPct);
  }
  if (parts.length === 0) return null;
  const text = parts.join(' | ');
  if (quota.stale === true) return dim(`${text} (stale)`, color);
  if (minPct <= 15) return red(text, color);
  if (minPct <= 35) return yellow(text, color);
  return green(text, color);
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
  }

  if (want('context') && session !== null) {
    const model = sanitizeTerminalText(session.modelAlias ?? 'unknown');
    const effort = sanitizeTerminalText(session.thinkingEffort ?? 'default');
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
    if (subParts.length > 0) {
      lines.push(`         ${dim(subParts.join(' · '), color)}`);
    }
  }

  if (want('git') && git !== null) {
    const branch = git.detached ? '@HEAD' : sanitizeTerminalText(git.branch ?? 'unborn');
    const dirtyTag = git.dirty ? yellow('dirty', color) : green('clean', color);
    lines.push(
      `${bold('Git', color)}      ${green(branch, color)} (${dirtyTag}) | S:${String(git.stagedCount)} M:${String(git.unstagedCount)} ?:${String(git.untrackedCount)} | ${green(`+${String(git.addedLines)}`, color)} ${red(`-${String(git.deletedLines)}`, color)} | ^${String(git.ahead)} v${String(git.behind)}`,
    );
  }

  if (want('quota') && quota !== null) {
    const quotaText = formatQuotaInspectorValue(quota, color, nowMs);
    if (quotaText !== null) {
      lines.push(`${bold('Quota', color)}    ${quotaText}`);
    }
  }

  if (want('cost') && session !== null) {
    const cachePct =
      session.usage.cacheHitRate !== null ? `${String(Math.round(session.usage.cacheHitRate * 100))}%` : 'n/a';
    const costText =
      session.cost !== null ? yellow(formatCostLabel(session.cost, currency), color) : dim('$0.00', color);
    lines.push(
      `${bold('Cost', color)}     ${costText} | total:${fmtCompactNum(session.usage.totalTokens)} (in:${fmtCompactNum(session.usage.inputOther)} cache:${fmtCompactNum(session.usage.inputCacheRead)}/${cachePct} out:${fmtCompactNum(session.usage.output)})`,
    );
  }

  if (want('perf') && session !== null) {
    const ttft = session.perf.lastTtftMs !== null ? `${String(Math.round(session.perf.lastTtftMs))}ms` : 'n/a';
    const avgTtft = session.perf.avgTtftMs !== null ? `${String(session.perf.avgTtftMs)}ms` : 'n/a';
    const tps =
      session.perf.lastThroughputTokPerSec !== null ? `${String(session.perf.lastThroughputTokPerSec)} tok/s` : 'n/a';
    const stateTag = session.turnActive ? cyan('turn:active', color) : dim('turn:idle', color);
    lines.push(`${bold('Perf', color)}     TTFT ${ttft} (avg ${avgTtft}) | ${tps} | ${stateTag}`);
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
      for (const tool of session.activeTools) {
        lines.push(
          `  ${cyan('▸', color)} ${sanitizeTerminalText(tool.name)} ${dim(sanitizeTerminalText(tool.target), color)}`,
        );
      }
      for (const tool of session.recentTools.slice(-6).reverse()) {
        const glyph = tool.status === 'error' ? red('!', color) : green('✓', color);
        lines.push(`  ${glyph} ${sanitizeTerminalText(tool.name)} ${dim(sanitizeTerminalText(tool.target), color)}`);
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
        lines.push(
          `  ${glyph} ${sanitizeTerminalText(sub.name)} [${sub.status}] ${dim(`${fmtCompactNum(sub.usage.totalTokens)} tok`, color)}`,
        );
      }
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
      sections: ['context', 'quota', 'git', 'cost'],
    });
  }
  if (preset === 'swarm') {
    return formatInspectorReport(input, {
      color,
      columns,
      currency,
      compactEmpty: true,
      sections: ['context', 'quota', 'agents', 'tools', 'cost', 'todos'],
    });
  }
  if (preset === 'compact' || columns < 76) {
    return formatInspectorReport(input, {
      color,
      columns,
      currency,
      compactEmpty: true,
      sections: ['context', 'quota', 'git', 'cost', 'perf', 'skills', 'mcps', 'tools', 'todos'],
    });
  }
  return formatInspectorReport(input, { color, columns, currency, compactEmpty: true });
}
