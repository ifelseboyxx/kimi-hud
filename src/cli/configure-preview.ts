import { HUD_PRESETS, resolveEffectiveSegments, WATCH_PRESETS } from '../core/hud-config.ts';
import { createPreviewQuota, formatStatusLine, PREVIEW_PAYLOAD } from '../render/format-statusline.ts';
import type { AnsiColorMode, GitRepoStatus, HudConfig, HudSegmentId, SessionMetrics } from '../types.ts';

export const SAMPLE_PREVIEW_SESSION: SessionMetrics = {
  sessionId: 'ses-preview-001',
  sessionDir: null,
  workDir: PREVIEW_PAYLOAD.cwd,
  title: 'Configure Preview',
  modelAlias: 'kimi-code/k3.1-pro',
  thinkingEffort: 'high',
  permissionMode: 'auto',
  usage: {
    inputOther: 12_000,
    output: 3_000,
    inputCacheRead: 48_000,
    inputCacheCreation: 2_000,
    totalInput: 62_000,
    totalTokens: 65_000,
    cacheHitRate: 48_000 / 62_000,
  },
  cost: { model: 'kimi-code/k3.1-pro', usd: 0.023, cny: 0.167, knownModel: true, estimated: true },
  perf: {
    lastTtftMs: 410,
    avgTtftMs: 430,
    lastThroughputTokPerSec: 68,
    avgThroughputTokPerSec: 64,
    lastTurnDurationMs: 3_800,
    totalTurnDurationMs: 45_200,
    turnCount: 3,
    sampleCount: 4,
  },
  contextTokens: 110_000,
  compacting: false,
  compaction: {
    count: 2,
    last: {
      trigger: 'manual',
      tokensBefore: 264_000,
      tokensAfter: 40_000,
      compactedMessages: 120,
      completedAt: 1000,
    },
  },
  turnActive: true,
  turnStartedAt: null,
  retryingAttempt: null,
  lastError: null,
  swarmMode: false,
  towerMode: false,
  activeTools: [],
  recentTools: [],
  toolCallCount: 6,
  skills: [{ name: 'ask-matt', count: 1, lastActivatedAt: 1000 }],
  mcps: [
    { serverName: 'kimi-cu', status: 'ready', toolCount: 20, error: null, updatedAt: 900 },
    { serverName: 'plugin-kimi-cu:mac', status: 'ready', toolCount: 10, error: null, updatedAt: 900 },
  ],
  agentsMdFiles: ['~/.kimi-code/AGENTS.md', '/Users/dev/workspace/kimi-hud/AGENTS.md'],
  subagents: [],
  todos: { total: 3, done: 1, inProgress: 1, pending: 1, activeTitle: 'Verify preview', items: [] },
  pendingApprovals: [],
  backgroundTasks: [],
  wireFilesScanned: 1,
  updatedAt: null,
};

export const SAMPLE_PREVIEW_GIT: GitRepoStatus = {
  branch: 'main',
  detached: false,
  dirty: true,
  changedFiles: 2,
  conflictedCount: 0,
  stagedCount: 1,
  unstagedCount: 1,
  untrackedCount: 0,
  ahead: 1,
  behind: 0,
  addedLines: 24,
  deletedLines: 5,
  repoRoot: PREVIEW_PAYLOAD.cwd,
  collectedAt: 0,
};

export const INTERACTIVE_TOGGLES: readonly (readonly [string, HudSegmentId])[] = [
  ['1', 'thinking'],
  ['2', 'git'],
  ['3', 'cost'],
  ['4', 'quota'],
  ['5', 'perf'],
  ['6', 'activity'],
  ['7', 'skills'],
  ['8', 'mcps'],
  ['9', 'rules'],
  ['0', 'agents'],
  ['a', 'todos'],
  ['b', 'context'],
  ['d', 'duration'],
  ['e', 'cache'],
  ['f', 'tps'],
  ['g', 'compactions'],
];
export const INTERACTIVE_TOGGLE_MAP: ReadonlyMap<string, HudSegmentId> = new Map(INTERACTIVE_TOGGLES);

export function renderConfigurePreviewLine(
  config: HudConfig,
  color: boolean,
  includeSnapshotUrl = false,
  colorMode?: AnsiColorMode,
): string {
  const nowMs = Date.now();
  return formatStatusLine(PREVIEW_PAYLOAD, {
    color,
    ...(colorMode !== undefined ? { colorMode } : {}),
    config,
    session: {
      ...SAMPLE_PREVIEW_SESSION,
      turnStartedAt: nowMs - 14_000,
      cost: {
        model: 'kimi-code/k3.1-pro',
        usd: 0.023,
        cny: 0.023 * config.usdToCnyRate,
        knownModel: true,
        estimated: true,
      },
    },
    git: SAMPLE_PREVIEW_GIT,
    quota: config.quotaPolling ? createPreviewQuota(nowMs) : null,
    ...(includeSnapshotUrl ? { snapshotUrl: 'file:///tmp/kimi_hud_snapshot_preview.md' } : {}),
    nowMs,
  });
}

export function renderInteractiveScreen(config: HudConfig, color: boolean, colorMode?: AnsiColorMode): string {
  const preview = renderConfigurePreviewLine(config, color, true, colorMode);
  const active = new Set<HudSegmentId>(resolveEffectiveSegments(config));
  const half = Math.ceil(INTERACTIVE_TOGGLES.length / 2);
  const toggleRows: string[] = [];
  for (let i = 0; i < half; i += 1) {
    const left = INTERACTIVE_TOGGLES[i];
    const right = INTERACTIVE_TOGGLES[i + half];
    const fmt = (entry: readonly [string, HudSegmentId] | undefined): string =>
      entry !== undefined ? `${entry[0]}) [${active.has(entry[1]) ? 'x' : ' '}] ${entry[1]}` : '';
    toggleRows.push(`  ${fmt(left).padEnd(20)}${fmt(right)}`);
  }

  return [
    'KIMI HUD Interactive Configurator',
    '----------------------------------------------------------------',
    `Preview: ${preview}`,
    '----------------------------------------------------------------',
    `  [p] Preset:        ${config.preset} (${HUD_PRESETS.join(' / ')})`,
    `  [w] Watch preset:  ${config.watchPreset} (${WATCH_PRESETS.join(' / ')})`,
    `  [c] Cost currency: ${config.costCurrency} (rate: ${String(config.usdToCnyRate)} CNY/USD)`,
    `  [u] Quota polling: ${config.quotaPolling ? 'on' : 'off'} (TTL ${String(Math.round(config.quotaCacheTtlMs / 1000))}s)`,
    `  [s] Snapshot link: ${config.showSnapshotLink ? 'on' : 'off'}`,
    '  [1-9,0,a,b,d,e,f,g] Toggle segments:',
    ...toggleRows,
    '----------------------------------------------------------------',
    '  [Enter] Save & exit    [r] Reset defaults    [q / Esc] Cancel',
    '',
  ].join('\n');
}
