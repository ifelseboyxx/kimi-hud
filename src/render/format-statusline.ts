import { DEFAULT_HUD_CONFIG, normalizeHudConfig, resolveEffectiveSegments } from '../core/hud-config.ts';
import { formatWorkspaceLabel } from '../core/paths.ts';
import { formatCostLabel } from '../core/pricing.ts';
import { formatQuotaRemainingPct, formatResetCountdown } from '../core/quota.ts';
import { sanitizeTerminalText, truncatePlainText } from '../core/terminal-text.ts';
import type {
  GitRepoStatus,
  HudConfig,
  HudSegmentId,
  KimiStatusLinePayload,
  QuotaSnapshot,
  RenderStatusLineOptions,
  SessionMetrics,
} from '../types.ts';
import { bold, cyan, dim, formatOsc8Link, green, magenta, red, truncateAnsi, visibleWidth, yellow } from './ansi.ts';

const MAX_SKILL_LABEL_LEN = 18;
const MAX_TOOL_TARGET_LABEL_LEN = 22;
const COMPACT_K_UNIT = 1_000;
const COMPACT_M_UNIT = 1_000_000;
const COMPACT_TENTHS_PER_UNIT = 10;
const COMPACT_ONE_DECIMAL_MAX_TENTHS = 99;
const COMPACT_WHOLE_MAX = 999;

interface RenderedSegment {
  readonly text: string;
  readonly priority: number;
}

export const PREVIEW_PAYLOAD: KimiStatusLinePayload = {
  model: 'K3',
  cwd: '/Users/dev/workspace/kimi-hud',
  gitBranch: 'main',
  permissionMode: 'auto',
  planMode: false,
  contextUsage: 0.42,
  contextTokens: 110_000,
  maxContextTokens: 262_144,
  sessionId: 'ses-preview-001',
  version: '2.8.1',
};

export function createPreviewQuota(nowMs: number = Date.now()): QuotaSnapshot {
  return {
    fiveHour: {
      limit: 100,
      used: 27,
      remaining: 73,
      remainingPct: 73,
      resetAtMs: nowMs + (2 * 60 + 14) * 60_000,
    },
    weekly: {
      limit: 100,
      used: 26,
      remaining: 74,
      remainingPct: 74,
      resetAtMs: nowMs + (4 * 24 + 6) * 3_600_000,
    },
    collectedAt: nowMs,
    source: 'api',
  };
}

function formatQuotaSegment(quota: QuotaSnapshot | null | undefined, color: boolean, nowMs: number): string | null {
  if (quota === null || quota === undefined) return null;
  const parts: string[] = [];
  let minPct = 100;

  if (quota.fiveHour !== null) {
    const pct = formatQuotaRemainingPct(quota.fiveHour);
    const cd = formatResetCountdown(quota.fiveHour.resetAtMs, nowMs);
    parts.push(cd !== null ? `5h ${pct}(${cd})` : `5h ${pct}`);
    minPct = Math.min(minPct, quota.fiveHour.remainingPct);
  }
  if (quota.weekly !== null) {
    const pct = formatQuotaRemainingPct(quota.weekly);
    const cd = formatResetCountdown(quota.weekly.resetAtMs, nowMs);
    parts.push(cd !== null ? `7d ${pct}(${cd})` : `7d ${pct}`);
    minPct = Math.min(minPct, quota.weekly.remainingPct);
  }
  if (parts.length === 0) return null;

  const text = parts.join(' · ');
  if (quota.stale === true) return dim(`~${text}`, color);
  if (minPct <= 15) return red(text, color);
  if (minPct <= 35) return yellow(text, color);
  return green(text, color);
}

function formatModeBadge(
  permissionMode: string,
  planMode: boolean,
  session: SessionMetrics | null | undefined,
  color: boolean,
): string | null {
  const tags: string[] = [];
  const normalized = sanitizeTerminalText(permissionMode).toLowerCase();
  if (normalized === 'yolo') {
    tags.push(bold(yellow('yolo', color), color));
  } else if (normalized === 'auto') {
    tags.push(bold(yellow('auto', color), color));
  }
  if (planMode) {
    tags.push(bold(cyan('plan', color), color));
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

function formatGitSegment(
  payloadBranch: string | null,
  git: GitRepoStatus | null | undefined,
  color: boolean,
): string | null {
  const headLabel =
    git?.detached === true
      ? '@HEAD'
      : (() => {
          const rawBranch = git !== null && git !== undefined ? git.branch : payloadBranch;
          return rawBranch !== null ? sanitizeTerminalText(rawBranch) : '';
        })();
  if (headLabel.length === 0) return null;

  const dirtyMark = git?.dirty === true ? '*' : '';
  const parts: string[] = [green(`git:(${headLabel}${dirtyMark})`, color)];

  if (git !== null && git !== undefined) {
    const addedLines = Number.isFinite(git.addedLines) ? Math.floor(git.addedLines) : 0;
    const deletedLines = Number.isFinite(git.deletedLines) ? Math.floor(git.deletedLines) : 0;
    if (addedLines > 0 || deletedLines > 0) {
      const diffParts: string[] = [];
      if (addedLines > 0) diffParts.push(green(`+${formatCompactLineCount(addedLines)}`, color));
      if (deletedLines > 0) diffParts.push(red(`-${formatCompactLineCount(deletedLines)}`, color));
      parts.push(diffParts.join(' '));
    }
    if (git.ahead > 0 || git.behind > 0) {
      const sync: string[] = [];
      if (git.ahead > 0) sync.push(`+${String(git.ahead)}^`);
      if (git.behind > 0) sync.push(`-${String(git.behind)}v`);
      parts.push(dim(sync.join(''), color));
    }
  }

  return parts.join(' ');
}

function formatContextCompact(payload: KimiStatusLinePayload, color: boolean): string | null {
  if (payload.maxContextTokens <= 0 && payload.contextUsage <= 0) return null;
  const pct =
    payload.maxContextTokens > 0
      ? Math.round((payload.contextTokens / payload.maxContextTokens) * 100)
      : payload.contextUsage <= 1
        ? Math.round(payload.contextUsage * 100)
        : Math.round(payload.contextUsage);
  const clamped = Math.max(0, Math.min(100, pct));
  const label = `Ctx ${String(clamped)}%`;
  return clamped >= 85 ? yellow(label, color) : dim(label, color);
}

function formatPerfSegment(session: SessionMetrics, color: boolean): string | null {
  const parts: string[] = [];
  if (session.perf.lastTtftMs !== null) {
    const ms = Math.round(session.perf.lastTtftMs);
    const label = ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${String(ms)}ms`;
    parts.push(`TTFT ${label}`);
  }
  if (session.perf.lastThroughputTokPerSec !== null) {
    parts.push(`${String(Math.round(session.perf.lastThroughputTokPerSec))}tok/s`);
  }
  return parts.length > 0 ? dim(parts.join(' '), color) : null;
}

function formatCacheSegment(session: SessionMetrics, color: boolean): string | null {
  if (session.usage.cacheHitRate === null) return null;
  const pct = Math.round(session.usage.cacheHitRate * 100);
  const label = `cache ${String(pct)}%`;
  return pct >= 50 ? green(label, color) : dim(label, color);
}

function formatActivitySegment(session: SessionMetrics, color: boolean): string | null {
  if (session.compacting) {
    return yellow('compacting', color);
  }
  const active = session.activeTools[session.activeTools.length - 1];
  if (active !== undefined) {
    const name = sanitizeTerminalText(active.name);
    const target = sanitizeTerminalText(active.target);
    const suffix = target.length > 0 ? `(${truncatePlainText(target, MAX_TOOL_TARGET_LABEL_LEN)})` : '';
    const extra = session.activeTools.length > 1 ? ` +${String(session.activeTools.length - 1)}` : '';
    return cyan(`▸ ${name}${suffix}${extra}`, color);
  }
  if (session.toolCallCount > 0) {
    return dim(`tools:${String(session.toolCallCount)}`, color);
  }
  return null;
}

function formatSkillsSegment(session: SessionMetrics, color: boolean): string | null {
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
  return session.turnActive ? cyan(label, color) : dim(label, color);
}

function formatMcpsSegment(
  session: SessionMetrics,
  color: boolean,
): { readonly text: string; readonly hasFailure: boolean } | null {
  const total = session.mcps.length;
  if (total === 0) return null;
  const failed = session.mcps.filter((m) => m.status === 'failed').length;
  const ready = total - failed;
  if (failed > 0) {
    return { text: bold(red(`mcp:${String(ready)}/${String(total)}!`, color), color), hasFailure: true };
  }
  return { text: dim(`mcp:${String(ready)}`, color), hasFailure: false };
}

function formatRulesSegment(session: SessionMetrics, color: boolean): string | null {
  if (session.agentsMdFiles.length === 0) return null;
  return dim(`AGENTS.md:${String(session.agentsMdFiles.length)}`, color);
}

function formatAgentsSegment(session: SessionMetrics, color: boolean): string | null {
  const total = session.subagents.length;
  if (total === 0) return null;
  const active = session.subagents.filter((s) => s.status === 'running' || s.status === 'spawned').length;
  const label = active > 0 ? `agents:${String(active)}/${String(total)}` : `agents:${String(total)}`;
  return active > 0 ? magenta(label, color) : dim(label, color);
}

function formatTodosSegment(session: SessionMetrics, color: boolean): string | null {
  if (session.todos.total === 0) return null;
  const glyph = session.todos.inProgress > 0 ? '◐' : session.todos.done === session.todos.total ? '✓' : '●';
  const label = `${glyph} todo:${String(session.todos.done)}/${String(session.todos.total)}`;
  return session.todos.inProgress > 0 ? cyan(label, color) : dim(label, color);
}

function formatAlertsSegment(session: SessionMetrics, color: boolean, includeMcpFailure: boolean): string | null {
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
  return alerts.length > 0 ? alerts.join(' ') : null;
}

function joinSegmentsWithWidthLimit(
  items: readonly RenderedSegment[],
  separator: string,
  maxWidth: number | undefined,
): string {
  const joinClean = (list: readonly RenderedSegment[]): string =>
    list
      .map((item) => item.text)
      .join(separator)
      .replace(/[\r\n]+/g, ' ');

  const initial = joinClean(items);
  if (maxWidth === undefined || visibleWidth(initial) <= maxWidth) return initial;

  const remaining = [...items];
  while (remaining.length > 1) {
    let dropIdx = -1;
    let lowestPriority = 5;
    for (let i = remaining.length - 1; i >= 0; i -= 1) {
      const candidate = remaining[i];
      if (candidate !== undefined && candidate.priority < lowestPriority) {
        lowestPriority = candidate.priority;
        dropIdx = i;
      }
    }
    if (dropIdx < 0) break;
    remaining.splice(dropIdx, 1);
    const compacted = joinClean(remaining);
    if (visibleWidth(compacted) <= maxWidth) return compacted;
  }

  return truncateAnsi(joinClean(remaining), maxWidth);
}

export function formatStatusLine(payload: KimiStatusLinePayload, options: RenderStatusLineOptions = {}): string {
  const color = options.color ?? true;
  const config: HudConfig =
    options.config !== undefined
      ? normalizeHudConfig({ ...DEFAULT_HUD_CONFIG, ...options.config })
      : DEFAULT_HUD_CONFIG;
  const effectiveSegments = resolveEffectiveSegments(config, options.includeContext);
  const segSet = new Set<HudSegmentId>(effectiveSegments);
  const session = options.session ?? null;
  const git = options.git ?? null;
  const quota = options.quota ?? payload.quota ?? null;
  const nowMs = options.nowMs ?? Date.now();

  const segments: RenderedSegment[] = [];
  const emitted = new Set<HudSegmentId>();
  const pushSeg = (text: string, priority: number): void => {
    segments.push({ text, priority });
  };

  for (const seg of effectiveSegments) {
    if (emitted.has(seg)) continue;
    emitted.add(seg);

    switch (seg) {
      case 'mode': {
        const badge = formatModeBadge(payload.permissionMode, payload.planMode, session, color);
        if (badge !== null) pushSeg(badge, 5);
        break;
      }
      case 'model': {
        const model = sanitizeTerminalText(payload.model);
        if (model.length === 0) break;
        const effort =
          segSet.has('thinking') && session?.thinkingEffort !== null && session?.thinkingEffort !== undefined
            ? sanitizeTerminalText(session.thinkingEffort)
            : '';
        if (effort.length > 0) {
          emitted.add('thinking');
          pushSeg(`${bold(cyan(`[${model}]`, color), color)} ${dim(effort, color)}`, 5);
        } else {
          pushSeg(bold(cyan(`[${model}]`, color), color), 5);
        }
        break;
      }
      case 'thinking': {
        const effort = session?.thinkingEffort ? sanitizeTerminalText(session.thinkingEffort) : '';
        if (effort.length > 0) pushSeg(dim(`think:${effort}`, color), 1);
        break;
      }
      case 'workspace': {
        const workspace = sanitizeTerminalText(formatWorkspaceLabel(payload.cwd));
        const gitChunk = segSet.has('git') ? formatGitSegment(payload.gitBranch, git, color) : null;
        if (segSet.has('git')) emitted.add('git');
        const locParts: string[] = [];
        if (workspace.length > 0) locParts.push(workspace);
        if (gitChunk !== null) locParts.push(gitChunk);
        if (locParts.length > 0) pushSeg(locParts.join(' '), 3);
        break;
      }
      case 'git': {
        const gitChunk = formatGitSegment(payload.gitBranch, git, color);
        if (gitChunk !== null) pushSeg(gitChunk, 3);
        break;
      }
      case 'cost': {
        if (session?.cost !== null && session?.cost !== undefined) {
          pushSeg(yellow(formatCostLabel(session.cost, config.costCurrency), color), 2);
        }
        break;
      }
      case 'quota': {
        const q = formatQuotaSegment(quota, color, nowMs);
        if (q !== null) pushSeg(q, 3);
        break;
      }
      case 'perf': {
        if (session !== null) {
          const perf = formatPerfSegment(session, color);
          if (perf !== null) pushSeg(perf, 1);
        }
        break;
      }
      case 'cache': {
        if (session !== null) {
          const cache = formatCacheSegment(session, color);
          if (cache !== null) pushSeg(cache, 1);
        }
        break;
      }
      case 'activity': {
        if (session !== null) {
          const act = formatActivitySegment(session, color);
          if (act !== null) pushSeg(act, session.activeTools.length > 0 || session.compacting ? 3 : 2);
        }
        break;
      }
      case 'skills': {
        if (session !== null) {
          const sk = formatSkillsSegment(session, color);
          if (sk !== null) pushSeg(sk, session.turnActive ? 3 : 2);
        }
        break;
      }
      case 'mcps': {
        if (session !== null) {
          const mcp = formatMcpsSegment(session, color);
          if (mcp !== null) pushSeg(mcp.text, mcp.hasFailure ? 5 : 1);
        }
        break;
      }
      case 'rules': {
        if (session !== null) {
          const rules = formatRulesSegment(session, color);
          if (rules !== null) pushSeg(rules, 1);
        }
        break;
      }
      case 'agents': {
        if (session !== null) {
          const ag = formatAgentsSegment(session, color);
          if (ag !== null) pushSeg(ag, 1);
        }
        break;
      }
      case 'todos': {
        if (session !== null) {
          const td = formatTodosSegment(session, color);
          if (td !== null) pushSeg(td, 1);
        }
        break;
      }
      case 'alerts': {
        if (session !== null) {
          const al = formatAlertsSegment(session, color, !segSet.has('mcps'));
          if (al !== null) pushSeg(al, 5);
        }
        break;
      }
      case 'context': {
        const ctx = formatContextCompact(payload, color);
        if (ctx !== null) pushSeg(ctx, 2);
        break;
      }
      case 'snapshot': {
        if (config.showSnapshotLink && options.snapshotUrl !== undefined) {
          const cleanUrl = sanitizeTerminalText(options.snapshotUrl);
          if (cleanUrl.startsWith('file:///')) {
            pushSeg(formatOsc8Link(magenta('snapshot', color), cleanUrl, color), 4);
          }
        }
        break;
      }
    }
  }

  const separator = dim(' | ', color);
  return joinSegmentsWithWidthLimit(segments, separator, config.maxLineWidth);
}
