import { loadHudConfigStrict, saveHudConfigStrict } from '../core/hud-config-io.ts';
import {
  ALL_HUD_SEGMENTS,
  COST_CURRENCIES,
  DEFAULT_HUD_CONFIG,
  HUD_PRESETS,
  normalizeHudConfig,
  PRESET_SEGMENTS,
  resolveEffectiveSegments,
  WATCH_PRESETS,
} from '../core/hud-config.ts';
import { resolveHudConfigPath, resolveKimiHome } from '../core/paths.ts';
import { shouldUseColor } from '../hud-pipeline.ts';
import { createPreviewQuota, formatStatusLine, PREVIEW_PAYLOAD } from '../render/format-statusline.ts';
import type {
  CostCurrency,
  GitRepoStatus,
  HudConfig,
  HudPreset,
  HudSegmentId,
  SessionMetrics,
  WatchPreset,
} from '../types.ts';

const PRESET_SET: ReadonlySet<string> = new Set(HUD_PRESETS);
const WATCH_SET: ReadonlySet<string> = new Set(WATCH_PRESETS);
const CURRENCY_SET: ReadonlySet<string> = new Set(COST_CURRENCIES);
const SEGMENT_SET: ReadonlySet<string> = new Set(ALL_HUD_SEGMENTS);

const SAMPLE_PREVIEW_SESSION: SessionMetrics = {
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
    sampleCount: 4,
  },
  contextTokens: 110_000,
  compacting: false,
  turnActive: true,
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

const SAMPLE_PREVIEW_GIT: GitRepoStatus = {
  branch: 'main',
  detached: false,
  dirty: true,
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

const INTERACTIVE_TOGGLES: readonly (readonly [string, HudSegmentId])[] = [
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
];
const INTERACTIVE_TOGGLE_MAP: ReadonlyMap<string, HudSegmentId> = new Map(INTERACTIVE_TOGGLES);

function applySegmentUpdates(
  config: HudConfig,
  enableList: readonly HudSegmentId[],
  disableList: readonly HudSegmentId[],
): HudConfig {
  const disabled = new Set<HudSegmentId>(config.disabledSegments);
  for (const seg of enableList) disabled.delete(seg);
  for (const seg of disableList) disabled.add(seg);

  const base =
    config.segments !== undefined && config.segments.length > 0 ? config.segments : PRESET_SEGMENTS[config.preset];
  const missingEnabled = enableList.filter((seg) => !base.includes(seg));
  let nextSegments = config.segments;
  if (missingEnabled.length > 0) {
    const mergedSet = new Set<HudSegmentId>([...base, ...missingEnabled]);
    const ordered: HudSegmentId[] = [];
    for (const seg of ALL_HUD_SEGMENTS) {
      if (mergedSet.has(seg)) ordered.push(seg);
    }
    nextSegments = ordered;
  }

  return normalizeHudConfig({
    ...config,
    ...(nextSegments !== undefined ? { segments: nextSegments } : {}),
    disabledSegments: [...disabled],
  });
}

function toggleSegmentActive(config: HudConfig, seg: HudSegmentId): HudConfig {
  const active = new Set<HudSegmentId>(resolveEffectiveSegments(config));
  return active.has(seg) ? applySegmentUpdates(config, [], [seg]) : applySegmentUpdates(config, [seg], []);
}

function renderInteractiveScreen(config: HudConfig, color: boolean): string {
  const preview = formatStatusLine(PREVIEW_PAYLOAD, {
    color,
    config,
    session: {
      ...SAMPLE_PREVIEW_SESSION,
      cost: {
        model: 'kimi-code/k3.1-pro',
        usd: 0.023,
        cny: 0.023 * config.usdToCnyRate,
        knownModel: true,
        estimated: true,
      },
    },
    git: SAMPLE_PREVIEW_GIT,
    quota: config.quotaPolling ? createPreviewQuota() : null,
    snapshotUrl: 'file:///tmp/kimi_hud_snapshot_preview.md',
  });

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
    '  [1-9,0,a,b] Toggle segments:',
    ...toggleRows,
    '----------------------------------------------------------------',
    '  [Enter] Save & exit    [r] Reset defaults    [q / Esc] Cancel',
    '',
  ].join('\n');
}

function runInteractiveEditor(initial: HudConfig, configPath: string, color: boolean): Promise<number> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write('Interactive mode (-i) requires a TTY. Use flags such as --preset or --currency.\n');
    return Promise.resolve(1);
  }

  return new Promise((resolve) => {
    let draft: HudConfig = initial;
    const stdin = process.stdin;
    const prevRaw = stdin.isRaw;

    const draw = (): void => {
      process.stdout.write(`\x1b[2J\x1b[H${renderInteractiveScreen(draft, color)}`);
    };

    const restoreTty = (): void => {
      stdin.removeListener('data', onData);
      process.removeListener('SIGTERM', onSignal);
      process.removeListener('SIGHUP', onSignal);
      process.removeListener('exit', restoreTty);
      try {
        stdin.setRawMode(prevRaw);
      } catch {
        // Ignore TTY restore error.
      }
      stdin.pause();
    };

    let finished = false;
    const finish = (code: number, message?: string): void => {
      if (finished) return;
      finished = true;
      restoreTty();
      if (message !== undefined) process.stdout.write(`${message}\n`);
      resolve(code);
    };

    const onSignal = (): void => {
      finish(130);
    };

    const onData = (buf: Buffer): void => {
      const key = buf.toString('utf8');
      if (key === 'q' || key === 'Q' || key === '\x1b' || key === '\u0003') {
        finish(0, 'Cancelled without saving.');
        return;
      }
      if (key === '\r' || key === '\n') {
        try {
          saveHudConfigStrict(configPath, draft);
          finish(0, `Saved HUD config to ${configPath}`);
        } catch (err: unknown) {
          finish(1, `Failed to save config: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }
      if (key === 'p' || key === 'P') {
        const nextIdx = (HUD_PRESETS.indexOf(draft.preset) + 1) % HUD_PRESETS.length;
        const { segments: _dropped, ...withoutSegments } = draft;
        draft = normalizeHudConfig({ ...withoutSegments, preset: HUD_PRESETS[nextIdx] ?? 'balanced' });
      } else if (key === 'w' || key === 'W') {
        const nextIdx = (WATCH_PRESETS.indexOf(draft.watchPreset) + 1) % WATCH_PRESETS.length;
        draft = { ...draft, watchPreset: WATCH_PRESETS[nextIdx] ?? 'full' };
      } else if (key === 'c' || key === 'C') {
        const nextIdx = (COST_CURRENCIES.indexOf(draft.costCurrency) + 1) % COST_CURRENCIES.length;
        draft = { ...draft, costCurrency: COST_CURRENCIES[nextIdx] ?? 'usd' };
      } else if (key === 'u' || key === 'U') {
        draft = { ...draft, quotaPolling: !draft.quotaPolling };
      } else if (key === 's' || key === 'S') {
        draft = { ...draft, showSnapshotLink: !draft.showSnapshotLink };
      } else if (key === 'r' || key === 'R') {
        draft = DEFAULT_HUD_CONFIG;
      } else {
        const seg = INTERACTIVE_TOGGLE_MAP.get(key.toLowerCase());
        if (seg !== undefined) draft = toggleSegmentActive(draft, seg);
      }
      draw();
    };

    try {
      stdin.setRawMode(true);
      stdin.resume();
      stdin.on('data', onData);
      process.on('SIGTERM', onSignal);
      process.on('SIGHUP', onSignal);
      process.on('exit', restoreTty);
      draw();
    } catch {
      finish(1, 'Failed to initialize interactive TTY mode.');
    }
  });
}

export async function runConfigureCommand(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const kimiHome = resolveKimiHome(env);
  const configPath = resolveHudConfigPath(kimiHome);
  const color = shouldUseColor(env);

  let interactive = false;
  let showOnly = false;
  let json = false;
  let reset = false;
  let modified = false;

  const updates: {
    preset?: HudPreset;
    watchPreset?: WatchPreset;
    costCurrency?: CostCurrency;
    usdToCnyRate?: number;
    showSnapshotLink?: boolean;
    quotaPolling?: boolean;
    quotaCacheTtlMs?: number;
    maxLineWidth?: number | null;
    enable: HudSegmentId[];
    disable: HudSegmentId[];
  } = { enable: [], disable: [] };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === '-i' || arg === '--interactive') {
      interactive = true;
    } else if (arg === '--show') {
      showOnly = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--reset') {
      reset = true;
      modified = true;
    } else if (arg === '--preset') {
      const next = args[i + 1];
      if (!next || !PRESET_SET.has(next)) {
        process.stderr.write(`Invalid --preset. Valid: ${HUD_PRESETS.join(', ')}\n`);
        return 1;
      }
      updates.preset = next as HudPreset;
      modified = true;
      i += 1;
    } else if (arg === '--watch-preset') {
      const next = args[i + 1];
      if (!next || !WATCH_SET.has(next)) {
        process.stderr.write(`Invalid --watch-preset. Valid: ${WATCH_PRESETS.join(', ')}\n`);
        return 1;
      }
      updates.watchPreset = next as WatchPreset;
      modified = true;
      i += 1;
    } else if (arg === '--currency') {
      const next = args[i + 1];
      if (!next || !CURRENCY_SET.has(next)) {
        process.stderr.write(`Invalid --currency. Valid: ${COST_CURRENCIES.join(', ')}\n`);
        return 1;
      }
      updates.costCurrency = next as CostCurrency;
      modified = true;
      i += 1;
    } else if (arg === '--rate') {
      const next = args[i + 1];
      const num = next !== undefined && /^\d+(?:\.\d+)?$/.test(next) ? Number(next) : Number.NaN;
      if (!Number.isFinite(num) || num <= 0 || num > 100) {
        process.stderr.write('Invalid --rate (expected number in (0, 100])\n');
        return 1;
      }
      updates.usdToCnyRate = num;
      modified = true;
      i += 1;
    } else if (arg === '--snapshot') {
      const next = args[i + 1]?.toLowerCase();
      if (next !== 'on' && next !== 'off') {
        process.stderr.write('Invalid --snapshot (expected on | off)\n');
        return 1;
      }
      updates.showSnapshotLink = next === 'on';
      modified = true;
      i += 1;
    } else if (arg === '--quota') {
      const next = args[i + 1]?.toLowerCase();
      if (next !== 'on' && next !== 'off') {
        process.stderr.write('Invalid --quota (expected on | off)\n');
        return 1;
      }
      updates.quotaPolling = next === 'on';
      modified = true;
      i += 1;
    } else if (arg === '--quota-ttl') {
      const next = args[i + 1];
      const sec = next !== undefined && /^\d+$/.test(next) ? Number.parseInt(next, 10) : Number.NaN;
      if (!Number.isFinite(sec) || sec < 30 || sec > 3600) {
        process.stderr.write('Invalid --quota-ttl (expected 30..3600 seconds)\n');
        return 1;
      }
      updates.quotaCacheTtlMs = sec * 1000;
      modified = true;
      i += 1;
    } else if (arg === '--enable' || arg === '--disable') {
      const next = args[i + 1]?.toLowerCase();
      if (!next || !SEGMENT_SET.has(next)) {
        process.stderr.write(`Invalid segment for ${arg}. Valid: ${ALL_HUD_SEGMENTS.join(', ')}\n`);
        return 1;
      }
      if (arg === '--enable') updates.enable.push(next as HudSegmentId);
      else updates.disable.push(next as HudSegmentId);
      modified = true;
      i += 1;
    } else if (arg === '--max-width') {
      const next = args[i + 1]?.toLowerCase();
      if (next === 'none' || next === '0') {
        updates.maxLineWidth = null;
      } else {
        const num = next !== undefined && /^\d+$/.test(next) ? Number.parseInt(next, 10) : Number.NaN;
        if (!Number.isFinite(num) || num < 40 || num > 1000) {
          process.stderr.write('Invalid --max-width (expected 40..1000 or none)\n');
          return 1;
        }
        updates.maxLineWidth = num;
      }
      modified = true;
      i += 1;
    } else {
      process.stderr.write(`Unknown flag for configure: ${arg}\n`);
      return 1;
    }
  }

  let current: HudConfig = DEFAULT_HUD_CONFIG;
  try {
    current = loadHudConfigStrict(configPath).config;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Refusing to overwrite corrupt or invalid UTF-8 config (left untouched): ${msg}\n`);
    return 1;
  }
  if (reset) {
    current = DEFAULT_HUD_CONFIG;
  }

  if (interactive) {
    return runInteractiveEditor(current, configPath, color);
  }

  if (showOnly || !modified) {
    if (json) {
      process.stdout.write(`${JSON.stringify(current, null, 2)}\n`);
    } else {
      process.stdout.write(`Config path: ${configPath}\n${JSON.stringify(current, null, 2)}\n`);
    }
    return 0;
  }

  const nextDraft: Record<string, unknown> = {
    ...current,
    ...(updates.preset !== undefined ? { preset: updates.preset } : {}),
    ...(updates.watchPreset !== undefined ? { watchPreset: updates.watchPreset } : {}),
    ...(updates.costCurrency !== undefined ? { costCurrency: updates.costCurrency } : {}),
    ...(updates.usdToCnyRate !== undefined ? { usdToCnyRate: updates.usdToCnyRate } : {}),
    ...(updates.showSnapshotLink !== undefined ? { showSnapshotLink: updates.showSnapshotLink } : {}),
    ...(updates.quotaPolling !== undefined ? { quotaPolling: updates.quotaPolling } : {}),
    ...(updates.quotaCacheTtlMs !== undefined ? { quotaCacheTtlMs: updates.quotaCacheTtlMs } : {}),
  };
  if (updates.preset !== undefined) {
    delete nextDraft.segments;
  }
  if (updates.maxLineWidth === null) {
    delete nextDraft.maxLineWidth;
  } else if (updates.maxLineWidth !== undefined) {
    nextDraft.maxLineWidth = updates.maxLineWidth;
  }

  const nextConfig = applySegmentUpdates(normalizeHudConfig(nextDraft), updates.enable, updates.disable);
  try {
    saveHudConfigStrict(configPath, nextConfig);
  } catch (err: unknown) {
    process.stderr.write(`Failed to write ${configPath}: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  if (json) {
    process.stdout.write(`${JSON.stringify(nextConfig, null, 2)}\n`);
  } else {
    process.stdout.write(`Updated ${configPath}\n`);
    const preview = formatStatusLine(PREVIEW_PAYLOAD, {
      color,
      config: nextConfig,
      session: SAMPLE_PREVIEW_SESSION,
      git: SAMPLE_PREVIEW_GIT,
      quota: nextConfig.quotaPolling ? createPreviewQuota() : null,
    });
    process.stdout.write(`Preview: ${preview}\n`);
  }
  return 0;
}
