import { computeElapsedMs, formatDurationMs, resolveExecutionDurationSummary } from '../core/duration.ts';
import { nonEmptyStr } from '../core/guards.ts';
import { formatCostLabel } from '../core/pricing.ts';
import {
  computeMonthlyBreakdown,
  formatExtraUsageAmount,
  formatQuotaRemainingPct,
  formatResetCountdown,
  listQuotaWindows,
} from '../core/quota.ts';
import { sanitizeTerminalText } from '../core/terminal-text.ts';
import type { CompactionSummary, SnapshotRenderInput } from '../types.ts';
import { formatCompactionDetails, resolveChangedFiles, resolveConflictedCount } from './statusline-segments.ts';

function fmtNum(n: number): string {
  return n.toLocaleString('en-US');
}

function escapeMarkdownText(text: string): string {
  return text.replace(/([\\`*_{}[\]()#+\-!|<>])/g, '\\$1');
}

function cleanText(value: string | null | undefined, fallback = '-'): string {
  if (value === null || value === undefined) return fallback;
  const s = sanitizeTerminalText(value);
  return s.length > 0 ? escapeMarkdownText(s) : fallback;
}

function formatMarkdownCodeSpan(value: string | null | undefined, fallback = '-'): string {
  const raw = value === null || value === undefined ? '' : sanitizeTerminalText(value);
  const content = raw.length > 0 ? raw : fallback;
  let longestRun = 0;
  for (const match of content.matchAll(/`+/g)) {
    if (match[0].length > longestRun) longestRun = match[0].length;
  }
  const fence = '`'.repeat(longestRun + 1);
  const pad = content.startsWith('`') || content.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${content}${pad}${fence}`;
}

function formatCompactionSnapshotLine(compaction: CompactionSummary): string {
  const detail = formatCompactionDetails(compaction.last, ', ');
  return detail !== null
    ? `- **Compactions**: ${String(compaction.count)} (last: ${detail})`
    : `- **Compactions**: ${String(compaction.count)}`;
}

export function formatSessionSnapshotMarkdown(input: SnapshotRenderInput): string {
  const { payload, session, git } = input;
  const quota = input.quota ?? payload?.quota ?? null;
  const nowMs = input.nowMs ?? Date.now();
  const currency = input.currency ?? 'both';
  const lines: string[] = ['# Kimi HUD Session Snapshot', ''];

  const sessionId = formatMarkdownCodeSpan(session?.sessionId ?? payload?.sessionId);
  const model = formatMarkdownCodeSpan(payload?.model ?? session?.modelAlias);
  const effort = formatMarkdownCodeSpan(
    nonEmptyStr(payload?.thinkingEffort) ?? nonEmptyStr(session?.thinkingEffort) ?? nonEmptyStr(input.thinkingEffort),
    'default',
  );
  const workDir = formatMarkdownCodeSpan(payload?.cwd ?? session?.workDir);
  const title = cleanText(session?.title, '');

  lines.push('## Overview', '');
  lines.push(`- **Session ID**: ${sessionId}`);
  if (title.length > 0) lines.push(`- **Title**: ${title}`);
  lines.push(`- **Workspace**: ${workDir}`);
  lines.push(`- **Model**: ${model} (thinking: ${effort})`);
  if (session !== null && session !== undefined && session.agentsMdFiles.length > 0) {
    const rulesList = session.agentsMdFiles.map((f) => formatMarkdownCodeSpan(f)).join(', ');
    lines.push(`- **AGENTS.md (${String(session.agentsMdFiles.length)})**: ${rulesList}`);
  }
  if (session?.lastError !== null && session?.lastError !== undefined) {
    lines.push(`- **Last Error**: ${cleanText(session.lastError)}`);
  }
  if (payload !== null && payload !== undefined) {
    lines.push(
      `- **Modes**: permission=${formatMarkdownCodeSpan(payload.permissionMode)}, plan=\`${String(payload.planMode)}\`, swarm=\`${String(session?.swarmMode ?? false)}\`, tower=\`${String(session?.towerMode ?? false)}\``,
    );
    if (payload.maxContextTokens > 0) {
      const pct = Math.round((payload.contextTokens / payload.maxContextTokens) * 100);
      lines.push(
        `- **Context**: ${String(pct)}% (${fmtNum(payload.contextTokens)} / ${fmtNum(payload.maxContextTokens)} tokens)`,
      );
    }
  } else if (session?.contextTokens !== null && session?.contextTokens !== undefined) {
    lines.push(`- **Context Tokens**: ${fmtNum(session.contextTokens)}`);
  }
  if (session?.compaction !== undefined && session.compaction.count > 0) {
    lines.push(formatCompactionSnapshotLine(session.compaction));
  }

  if (quota !== null) {
    const windows = listQuotaWindows(quota);
    const breakdown = computeMonthlyBreakdown(quota);
    const extra = quota.extraUsage ?? null;
    if (windows.length > 0 || breakdown !== null || extra !== null) {
      lines.push('', '## Plan Quota', '');
      const staleTag = quota.stale === true ? ' (stale cache)' : '';
      for (const item of windows) {
        const pctLeft = formatQuotaRemainingPct(item.window);
        const cd = formatResetCountdown(item.window.resetAtMs, nowMs);
        const resetPart = cd !== null ? `, resets in ${cd}` : '';
        if (item.window.basis === 'ratio') {
          const usedPct =
            item.window.used <= 0
              ? 0
              : item.window.remaining <= 0
                ? 100
                : Math.min(99, Math.max(1, Math.round((item.window.used / item.window.limit) * 100)));
          lines.push(`- **${item.longLabel}**: ${pctLeft} left (${String(usedPct)}% used${resetPart})${staleTag}`);
        } else {
          lines.push(
            `- **${item.longLabel}**: ${pctLeft} left (${fmtNum(item.window.used)} / ${fmtNum(item.window.limit)} used${resetPart})${staleTag}`,
          );
        }
      }
      if (breakdown !== null) {
        lines.push(
          `- **Monthly Breakdown**: kimi ${String(breakdown.kimiUsedPct)}% · code ${String(breakdown.codeUsedPct)}%`,
        );
      }
      if (extra !== null) {
        const cur = cleanText(extra.currency, 'USD');
        const bal = formatExtraUsageAmount(extra.balanceCents, cur);
        const total = formatExtraUsageAmount(extra.totalCents, cur);
        const used = formatExtraUsageAmount(extra.monthlyUsedCents, cur);
        const limitPart =
          extra.monthlyChargeLimitEnabled && extra.monthlyChargeLimitCents > 0
            ? ` / ${formatExtraUsageAmount(extra.monthlyChargeLimitCents, cur)} monthly limit`
            : ' used this month';
        lines.push(`- **Extra Usage**: ${bal} / ${total} remaining (${used}${limitPart})`);
      }
    }
  }

  if (git !== null && git !== undefined) {
    lines.push('', '## Git', '');
    const branchLabel = git.detached ? '`(detached HEAD)`' : formatMarkdownCodeSpan(git.branch, '(unborn)');
    lines.push(`- **Branch**: ${branchLabel} (${git.dirty ? 'dirty' : 'clean'})`);
    const files = resolveChangedFiles(git);
    const conflicted = resolveConflictedCount(git);
    const conflictPart = conflicted > 0 ? `, conflicted=${String(conflicted)}` : '';
    lines.push(
      `- **Changes**: files=${String(files)}${conflictPart}, staged=${String(git.stagedCount)}, unstaged=${String(git.unstagedCount)}, untracked=${String(git.untrackedCount)}, diff=+${String(git.addedLines)}/-${String(git.deletedLines)}`,
    );
    if (git.ahead > 0 || git.behind > 0) {
      lines.push(`- **Upstream**: ahead ${String(git.ahead)}, behind ${String(git.behind)}`);
    }
  }

  if (session !== null && session !== undefined) {
    lines.push('', '## Usage, Cost & Performance', '');
    const cachePct =
      session.usage.cacheHitRate !== null ? `${String(Math.round(session.usage.cacheHitRate * 100))}%` : 'n/a';
    lines.push(
      `- **Tokens**: total=${fmtNum(session.usage.totalTokens)} (input=${fmtNum(session.usage.inputOther)}, cacheRead=${fmtNum(session.usage.inputCacheRead)}, cacheWrite=${fmtNum(session.usage.inputCacheCreation)}, output=${fmtNum(session.usage.output)})`,
    );
    lines.push(`- **Cache Hit Rate**: ${cachePct}`);
    if (session.cost !== null) {
      lines.push(`- **Estimated Offline Cost**: ${formatCostLabel(session.cost, currency)}`);
    }
    const ttft =
      session.perf.lastTtftMs !== null
        ? `${String(Math.round(session.perf.lastTtftMs))}ms (avg ${String(session.perf.avgTtftMs ?? '-')}ms)`
        : 'n/a';
    const tps =
      session.perf.lastThroughputTokPerSec !== null
        ? `${String(session.perf.lastThroughputTokPerSec)} tok/s (avg ${String(session.perf.avgThroughputTokPerSec ?? '-')} tok/s)`
        : 'n/a';
    lines.push(`- **TTFT**: ${ttft}`);
    lines.push(`- **Throughput**: ${tps}`);
    const dur = resolveExecutionDurationSummary(session, nowMs);
    let durationLine = 'n/a';
    if (dur.turnActive) {
      if (dur.activeTurnMs !== null) {
        durationLine =
          dur.totalCompletedMs > 0
            ? `active turn ${formatDurationMs(dur.activeTurnMs)} (session total ${formatDurationMs(dur.totalExecMs)} across ${String(dur.completedTurnCount + 1)} turns)`
            : `active turn ${formatDurationMs(dur.activeTurnMs)}`;
      } else if (dur.totalCompletedMs > 0) {
        durationLine = `active turn (prior total ${formatDurationMs(dur.totalCompletedMs)} across ${String(dur.completedTurnCount)} turns)`;
      } else {
        durationLine = 'active turn';
      }
    } else if (dur.lastTurnMs !== null) {
      durationLine =
        dur.completedTurnCount > 1 && dur.totalCompletedMs > dur.lastTurnMs
          ? `last turn ${formatDurationMs(dur.lastTurnMs)} (total ${formatDurationMs(dur.totalCompletedMs)} across ${String(dur.completedTurnCount)} turns)`
          : `last turn ${formatDurationMs(dur.lastTurnMs)}`;
    } else if (dur.totalCompletedMs > 0) {
      durationLine = `total ${formatDurationMs(dur.totalCompletedMs)} (${String(dur.completedTurnCount)} turns)`;
    }
    lines.push(`- **Execution Duration**: ${durationLine}`);

    if (session.pendingApprovals.length > 0) {
      lines.push('', '## Pending Approvals', '');
      for (const ap of session.pendingApprovals) {
        lines.push(
          `- ${formatMarkdownCodeSpan(ap.id)}: ${cleanText(ap.toolName, cleanText(ap.kind))} (${cleanText(ap.action, 'pending')})`,
        );
      }
    }

    if (session.activeTools.length > 0 || session.recentTools.length > 0) {
      lines.push('', `## Tools (${String(session.toolCallCount)} total)`, '');
      for (const tool of session.activeTools) {
        const tgt = cleanText(tool.target, '');
        const durMs = computeElapsedMs(tool.startedAt, null, nowMs);
        const durTag = durMs !== null ? ` (${formatDurationMs(durMs)})` : '';
        lines.push(`- [RUNNING] ${formatMarkdownCodeSpan(tool.name)}${tgt.length > 0 ? ` ${tgt}` : ''}${durTag}`);
      }
      for (const tool of session.recentTools.slice(-10).reverse()) {
        const tgt = cleanText(tool.target, '');
        const durMs = computeElapsedMs(tool.startedAt, tool.endedAt);
        const durTag = durMs !== null ? ` (${formatDurationMs(durMs)})` : '';
        lines.push(
          `- [${cleanText(tool.status).toUpperCase()}] ${formatMarkdownCodeSpan(tool.name)}${tgt.length > 0 ? ` ${tgt}` : ''}${durTag}`,
        );
      }
    }

    if (session.skills.length > 0) {
      lines.push('', '## Skills', '');
      for (const skill of session.skills) {
        lines.push(`- ${formatMarkdownCodeSpan(skill.name)} x${String(skill.count)}`);
      }
    }

    if (session.mcps.length > 0) {
      lines.push('', '## MCP Servers', '');
      for (const mcp of session.mcps) {
        const extra = mcp.status === 'failed' ? ` — ${cleanText(mcp.error)}` : ` (${String(mcp.toolCount)} tools)`;
        lines.push(`- ${formatMarkdownCodeSpan(mcp.serverName)}: ${cleanText(mcp.status)}${extra}`);
      }
    }

    if (session.subagents.length > 0) {
      lines.push('', '## Subagents', '');
      for (const sub of session.subagents) {
        const isSubActive = sub.status === 'running' || sub.status === 'spawned';
        const durMs = computeElapsedMs(sub.startedAt, sub.endedAt, isSubActive ? nowMs : undefined);
        const durPart = durMs !== null ? ` duration=${formatDurationMs(durMs)}` : '';
        lines.push(
          `- ${formatMarkdownCodeSpan(sub.name)} [${cleanText(sub.status)}] model=${formatMarkdownCodeSpan(sub.model)} tokens=${fmtNum(sub.usage.totalTokens)}${durPart}`,
        );
      }
    }

    if (session.todos.total > 0) {
      lines.push('', `## Todos (${String(session.todos.done)}/${String(session.todos.total)} done)`, '');
      for (const item of session.todos.items) {
        const mark = item.status === 'done' ? '[x]' : item.status === 'in_progress' ? '[-]' : '[ ]';
        lines.push(`- ${mark} ${cleanText(item.title)}`);
      }
    }

    if (session.backgroundTasks.length > 0) {
      lines.push('', '## Background Tasks', '');
      for (const task of session.backgroundTasks) {
        const durMs = computeElapsedMs(task.startedAt, task.endedAt, task.status === 'running' ? nowMs : undefined);
        const durTag = durMs !== null ? ` (${formatDurationMs(durMs)})` : '';
        lines.push(
          `- ${formatMarkdownCodeSpan(task.taskId)} [${cleanText(task.status)}] ${cleanText(task.description)}${durTag}`,
        );
      }
    }
  }

  lines.push('');
  return lines.join('\n');
}
