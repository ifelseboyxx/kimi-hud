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
import { formatAgentProgressSegment } from './agent-progress-segment.ts';
import {
  blue,
  bold,
  formatOsc8Link,
  gray,
  magenta,
  resolveRenderColorMode,
  truncateAnsi,
  visibleWidth,
  yellow,
} from './ansi.ts';
import {
  formatActivitySegment,
  formatAgentsSegment,
  formatAlertsSegment,
  formatCacheSegment,
  formatCompactionsSegment,
  formatContextCompact,
  formatDurationSegment,
  formatGitSegment,
  formatMcpsSegment,
  formatModeBadge,
  formatModelSegment,
  formatPerfSegment,
  formatQuotaSegment,
  formatRulesSegment,
  formatSkillsSegment,
  formatThinkingEffortToken,
  formatTodosSegment,
  formatTpsSegment,
} from './statusline-segments.ts';

/** Kimi Code cuts the line at its right edge without reporting a width, so dispatched agents follow these. */
const LEADING_SEGMENTS: ReadonlySet<HudSegmentId> = new Set(['model', 'thinking', 'mode', 'alerts']);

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
      limit: 1_000_000,
      used: 270_000,
      remaining: 730_000,
      remainingPct: 73,
      resetAtMs: nowMs + (2 * 60 + 14) * 60_000,
      basis: 'ratio',
    },
    weekly: null,
    monthly: {
      limit: 1_000_000,
      used: 260_000,
      remaining: 740_000,
      remainingPct: 74,
      resetAtMs: nowMs + 15 * 24 * 3_600_000,
      basis: 'ratio',
    },
    monthlyCode: {
      limit: 1_000_000,
      used: 200_000,
      remaining: 800_000,
      remainingPct: 80,
      resetAtMs: nowMs + 15 * 24 * 3_600_000,
      basis: 'ratio',
    },
    extraUsage: null,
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
  const colorMode = resolveRenderColorMode(options.color, options.colorMode);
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

  let pendingProgress = formatAgentProgressSegment(options.agentProgress ?? [], colorMode, nowMs);
  const placeProgress = (): void => {
    if (pendingProgress !== null) pushSeg(pendingProgress, 5);
    pendingProgress = null;
  };

  for (const seg of effectiveSegments) {
    if (emitted.has(seg)) continue;
    emitted.add(seg);
    if (!LEADING_SEGMENTS.has(seg)) placeProgress();

    switch (seg) {
      case 'mode': {
        const badge = formatModeBadge(payload.permissionMode, payload.planMode, session, colorMode);
        if (badge !== null) pushSeg(badge, 5);
        break;
      }
      case 'model': {
        const model = sanitizeTerminalText(payload.model);
        if (model.length === 0) break;
        const effort = segSet.has('thinking') && resolvedEffort !== null ? sanitizeTerminalText(resolvedEffort) : '';
        if (effort.length > 0) emitted.add('thinking');
        pushSeg(formatModelSegment(model, effort, colorMode), 5);
        break;
      }
      case 'thinking': {
        const effort = resolvedEffort !== null ? sanitizeTerminalText(resolvedEffort) : '';
        if (effort.length > 0) pushSeg(formatThinkingEffortToken(effort, colorMode), 1);
        break;
      }
      case 'workspace': {
        const compactGit = config.maxLineWidth !== undefined && config.maxLineWidth < 100;
        const workspace = sanitizeTerminalText(formatWorkspaceLabel(payload.cwd));
        const gitChunk = segSet.has('git') ? formatGitSegment(payload.gitBranch, git, colorMode, compactGit) : null;
        if (segSet.has('git')) emitted.add('git');
        const locParts: string[] = [];
        if (workspace.length > 0) locParts.push(bold(blue(workspace, colorMode), colorMode));
        if (gitChunk !== null) locParts.push(gitChunk);
        if (locParts.length > 0) pushSeg(locParts.join(' '), 3);
        break;
      }
      case 'git': {
        const compactGit = config.maxLineWidth !== undefined && config.maxLineWidth < 100;
        const gitChunk = formatGitSegment(payload.gitBranch, git, colorMode, compactGit);
        if (gitChunk !== null) pushSeg(gitChunk, 3);
        break;
      }
      case 'cost': {
        if (session?.cost !== null && session?.cost !== undefined) {
          pushSeg(yellow(formatCostLabel(session.cost, config.costCurrency), colorMode), 2);
        }
        break;
      }
      case 'quota': {
        const q = formatQuotaSegment(quota, colorMode, nowMs);
        if (q !== null) pushSeg(q, 3);
        break;
      }
      case 'duration': {
        if (session !== null) {
          const dur = formatDurationSegment(session, colorMode, nowMs);
          if (dur !== null) pushSeg(dur.text, dur.priority);
        }
        break;
      }
      case 'tps': {
        if (session !== null && !segSet.has('perf')) {
          const tps = formatTpsSegment(session, colorMode);
          if (tps !== null) pushSeg(tps, 2);
        }
        break;
      }
      case 'perf': {
        if (session !== null) {
          const perf = formatPerfSegment(session, colorMode);
          if (perf !== null) pushSeg(perf, 2);
        }
        break;
      }
      case 'cache': {
        if (session !== null) {
          const cache = formatCacheSegment(session, colorMode);
          if (cache !== null) pushSeg(cache, 2);
        }
        break;
      }
      case 'compactions': {
        if (session !== null) {
          const cmp = formatCompactionsSegment(session, colorMode);
          if (cmp !== null) pushSeg(cmp, 2);
        }
        break;
      }
      case 'activity': {
        if (session !== null) {
          const act = formatActivitySegment(session, colorMode, nowMs);
          if (act !== null) pushSeg(act, session.activeTools.length > 0 || session.compacting ? 3 : 2);
        }
        break;
      }
      case 'skills': {
        if (session !== null) {
          const sk = formatSkillsSegment(session, colorMode);
          if (sk !== null) pushSeg(sk, session.turnActive ? 3 : 2);
        }
        break;
      }
      case 'mcps': {
        if (session !== null) {
          const mcp = formatMcpsSegment(session, colorMode);
          if (mcp !== null) pushSeg(mcp.text, mcp.hasFailure ? 5 : 1);
        }
        break;
      }
      case 'rules': {
        if (session !== null) {
          const rules = formatRulesSegment(session, colorMode);
          if (rules !== null) pushSeg(rules, 1);
        }
        break;
      }
      case 'agents': {
        if (session !== null) {
          const ag = formatAgentsSegment(session, colorMode);
          if (ag !== null) pushSeg(ag, 1);
        }
        break;
      }
      case 'todos': {
        if (session !== null) {
          const td = formatTodosSegment(session, colorMode);
          if (td !== null) pushSeg(td, 1);
        }
        break;
      }
      case 'alerts': {
        if (session !== null) {
          const al = formatAlertsSegment(session, colorMode, !segSet.has('mcps'), !segSet.has('activity'));
          if (al !== null) pushSeg(al, 5);
        }
        break;
      }
      case 'context': {
        const ctx = formatContextCompact(payload, colorMode);
        if (ctx !== null) pushSeg(ctx, 2);
        break;
      }
      case 'snapshot': {
        if (config.showSnapshotLink && options.snapshotUrl !== undefined) {
          const cleanUrl = sanitizeTerminalText(options.snapshotUrl);
          if (cleanUrl.startsWith('file:///')) {
            pushSeg(formatOsc8Link(magenta('snapshot', colorMode), cleanUrl, colorMode), 4);
          }
        }
        break;
      }
    }
  }

  placeProgress();

  const separator = ` ${gray('│', colorMode)} `;
  return joinSegmentsWithWidthLimit(segments, separator, config.maxLineWidth);
}
