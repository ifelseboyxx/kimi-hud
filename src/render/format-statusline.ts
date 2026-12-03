import { nonEmptyStr } from '../core/guards.ts';
import { DEFAULT_HUD_CONFIG, normalizeHudConfig, resolveEffectiveSegments } from '../core/hud-config.ts';
import { formatWorkspaceLabel } from '../core/paths.ts';
import { formatCostLabel } from '../core/pricing.ts';
import { sanitizeTerminalText } from '../core/terminal-text.ts';
import type {
  HudConfig,
  HudSegmentId,
  KimiStatusLinePayload,
  QuotaSnapshot,
  RenderStatusLineOptions,
} from '../types.ts';
import { bold, cyan, dim, formatOsc8Link, magenta, truncateAnsi, visibleWidth, yellow } from './ansi.ts';
import {
  formatActivitySegment,
  formatAgentsSegment,
  formatAlertsSegment,
  formatCacheSegment,
  formatContextCompact,
  formatDurationSegment,
  formatGitSegment,
  formatMcpsSegment,
  formatModeBadge,
  formatPerfSegment,
  formatQuotaSegment,
  formatRulesSegment,
  formatSkillsSegment,
  formatTodosSegment,
  formatTpsSegment,
} from './statusline-segments.ts';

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
  const resolvedEffort =
    nonEmptyStr(payload.thinkingEffort) ??
    nonEmptyStr(session?.thinkingEffort) ??
    nonEmptyStr(options.thinkingEffort) ??
    null;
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
        const effort = segSet.has('thinking') && resolvedEffort !== null ? sanitizeTerminalText(resolvedEffort) : '';
        if (effort.length > 0) {
          emitted.add('thinking');
          pushSeg(`${bold(cyan(`[${model}]`, color), color)} ${dim(effort, color)}`, 5);
        } else {
          pushSeg(bold(cyan(`[${model}]`, color), color), 5);
        }
        break;
      }
      case 'thinking': {
        const effort = resolvedEffort !== null ? sanitizeTerminalText(resolvedEffort) : '';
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
      case 'duration': {
        if (session !== null) {
          const dur = formatDurationSegment(session, color, nowMs);
          if (dur !== null) pushSeg(dur.text, dur.priority);
        }
        break;
      }
      case 'tps': {
        if (session !== null && !segSet.has('perf')) {
          const tps = formatTpsSegment(session, color);
          if (tps !== null) pushSeg(tps, 2);
        }
        break;
      }
      case 'perf': {
        if (session !== null) {
          const perf = formatPerfSegment(session, color);
          if (perf !== null) pushSeg(perf, 2);
        }
        break;
      }
      case 'cache': {
        if (session !== null) {
          const cache = formatCacheSegment(session, color);
          if (cache !== null) pushSeg(cache, 2);
        }
        break;
      }
      case 'activity': {
        if (session !== null) {
          const act = formatActivitySegment(session, color, nowMs);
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
          const al = formatAlertsSegment(session, color, !segSet.has('mcps'), !segSet.has('activity'));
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
