import type { CostCurrency, HudConfig, HudPreset, HudSegmentId, WatchPreset } from '../types.ts';
import { isFiniteNum, isPlainObject, stripUnsafeKeys } from './guards.ts';
import { DEFAULT_USD_TO_CNY_RATE } from './pricing.ts';
import { DEFAULT_QUOTA_CACHE_TTL_MS, MAX_QUOTA_CACHE_TTL_MS, MIN_QUOTA_CACHE_TTL_MS } from './quota.ts';

export const HUD_PRESETS: readonly HudPreset[] = ['balanced', 'compact', 'minimal', 'perf', 'full'];
export const WATCH_PRESETS: readonly WatchPreset[] = ['full', 'compact', 'swarm', 'minimal'];
export const COST_CURRENCIES: readonly CostCurrency[] = ['usd', 'cny', 'both'];

export const ALL_HUD_SEGMENTS: readonly HudSegmentId[] = [
  'model',
  'thinking',
  'mode',
  'alerts',
  'workspace',
  'git',
  'duration',
  'tps',
  'perf',
  'cache',
  'compactions',
  'quota',
  'cost',
  'activity',
  'skills',
  'mcps',
  'rules',
  'agents',
  'todos',
  'context',
  'snapshot',
];

const HUD_PRESET_SET: ReadonlySet<string> = new Set(HUD_PRESETS);
const WATCH_PRESET_SET: ReadonlySet<string> = new Set(WATCH_PRESETS);
const CURRENCY_SET: ReadonlySet<string> = new Set(COST_CURRENCIES);
const SEGMENT_SET: ReadonlySet<string> = new Set(ALL_HUD_SEGMENTS);

// Default single-line presets omit `context` because Kimi Code CLI hardcodes context % on footer line 2,
// and keep `alerts` near the front (0 cols when healthy) so host right-edge truncation never hides blocking alerts.
export const PRESET_SEGMENTS: Readonly<Record<HudPreset, readonly HudSegmentId[]>> = {
  balanced: [
    'model',
    'thinking',
    'mode',
    'alerts',
    'workspace',
    'git',
    'duration',
    'tps',
    'cache',
    'compactions',
    'quota',
    'cost',
    'snapshot',
  ],
  compact: ['model', 'thinking', 'mode', 'alerts', 'workspace', 'git', 'duration', 'compactions', 'quota', 'snapshot'],
  minimal: ['model', 'mode', 'workspace', 'git'],
  perf: [
    'model',
    'thinking',
    'mode',
    'alerts',
    'workspace',
    'git',
    'duration',
    'perf',
    'cache',
    'compactions',
    'cost',
    'quota',
    'snapshot',
  ],
  full: [
    'model',
    'thinking',
    'mode',
    'alerts',
    'workspace',
    'git',
    'duration',
    'tps',
    'cache',
    'compactions',
    'quota',
    'cost',
    'activity',
    'skills',
    'mcps',
    'agents',
    'todos',
    'snapshot',
  ],
};

export const DEFAULT_HUD_CONFIG: HudConfig = {
  version: 1,
  preset: 'balanced',
  disabledSegments: [],
  costCurrency: 'usd',
  usdToCnyRate: DEFAULT_USD_TO_CNY_RATE,
  showSnapshotLink: true,
  gitCacheTtlMs: 3_000,
  quotaPolling: true,
  quotaCacheTtlMs: DEFAULT_QUOTA_CACHE_TTL_MS,
  watchPreset: 'full',
};

function parseSegmentList(raw: unknown): readonly HudSegmentId[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<HudSegmentId>();
  const out: HudSegmentId[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !SEGMENT_SET.has(item)) continue;
    const seg = item as HudSegmentId;
    if (seen.has(seg)) continue;
    seen.add(seg);
    out.push(seg);
  }
  return out;
}

export function normalizeHudConfig(raw: unknown): HudConfig {
  if (!isPlainObject(raw)) return DEFAULT_HUD_CONFIG;
  const clean = stripUnsafeKeys(raw);

  const preset: HudPreset =
    typeof clean.preset === 'string' && HUD_PRESET_SET.has(clean.preset)
      ? (clean.preset as HudPreset)
      : DEFAULT_HUD_CONFIG.preset;

  const segments = parseSegmentList(clean.segments);
  const disabledSegments = parseSegmentList(clean.disabledSegments) ?? [];

  const costCurrency: CostCurrency =
    typeof clean.costCurrency === 'string' && CURRENCY_SET.has(clean.costCurrency)
      ? (clean.costCurrency as CostCurrency)
      : DEFAULT_HUD_CONFIG.costCurrency;

  const usdToCnyRate =
    isFiniteNum(clean.usdToCnyRate) && clean.usdToCnyRate > 0 && clean.usdToCnyRate <= 100
      ? clean.usdToCnyRate
      : DEFAULT_HUD_CONFIG.usdToCnyRate;

  const showSnapshotLink =
    typeof clean.showSnapshotLink === 'boolean' ? clean.showSnapshotLink : DEFAULT_HUD_CONFIG.showSnapshotLink;

  const gitCacheTtlMs =
    isFiniteNum(clean.gitCacheTtlMs) && clean.gitCacheTtlMs >= 250 && clean.gitCacheTtlMs <= 60_000
      ? Math.round(clean.gitCacheTtlMs)
      : DEFAULT_HUD_CONFIG.gitCacheTtlMs;

  const quotaPolling = typeof clean.quotaPolling === 'boolean' ? clean.quotaPolling : DEFAULT_HUD_CONFIG.quotaPolling;

  const quotaCacheTtlMs =
    isFiniteNum(clean.quotaCacheTtlMs) &&
    clean.quotaCacheTtlMs >= MIN_QUOTA_CACHE_TTL_MS &&
    clean.quotaCacheTtlMs <= MAX_QUOTA_CACHE_TTL_MS
      ? Math.round(clean.quotaCacheTtlMs)
      : DEFAULT_HUD_CONFIG.quotaCacheTtlMs;

  const watchPreset: WatchPreset =
    typeof clean.watchPreset === 'string' && WATCH_PRESET_SET.has(clean.watchPreset)
      ? (clean.watchPreset as WatchPreset)
      : DEFAULT_HUD_CONFIG.watchPreset;

  const maxLineWidth =
    isFiniteNum(clean.maxLineWidth) && clean.maxLineWidth >= 40 && clean.maxLineWidth <= 1000
      ? Math.round(clean.maxLineWidth)
      : undefined;

  return {
    version: 1,
    preset,
    ...(segments !== undefined && segments.length > 0 ? { segments } : {}),
    disabledSegments,
    costCurrency,
    usdToCnyRate,
    showSnapshotLink,
    gitCacheTtlMs,
    quotaPolling,
    quotaCacheTtlMs,
    watchPreset,
    ...(maxLineWidth !== undefined ? { maxLineWidth } : {}),
  };
}

function formatInvalidFieldValue(val: unknown): string {
  try {
    return JSON.stringify(val);
  } catch {
    return typeof val;
  }
}

export function validateHudConfigStrict(raw: unknown): HudConfig {
  if (!isPlainObject(raw)) {
    throw new Error('Expected JSON object for hud-config.json');
  }
  const clean = stripUnsafeKeys(raw);

  if (clean.version !== undefined && clean.version !== 1) {
    throw new Error(`Unsupported hud-config version: ${formatInvalidFieldValue(clean.version)} (expected 1)`);
  }
  if (clean.preset !== undefined && (typeof clean.preset !== 'string' || !HUD_PRESET_SET.has(clean.preset))) {
    throw new Error(`Invalid preset in hud-config.json: ${formatInvalidFieldValue(clean.preset)}`);
  }
  if (
    clean.watchPreset !== undefined &&
    (typeof clean.watchPreset !== 'string' || !WATCH_PRESET_SET.has(clean.watchPreset))
  ) {
    throw new Error(`Invalid watchPreset in hud-config.json: ${formatInvalidFieldValue(clean.watchPreset)}`);
  }
  if (
    clean.costCurrency !== undefined &&
    (typeof clean.costCurrency !== 'string' || !CURRENCY_SET.has(clean.costCurrency))
  ) {
    throw new Error(`Invalid costCurrency in hud-config.json: ${formatInvalidFieldValue(clean.costCurrency)}`);
  }
  for (const field of ['segments', 'disabledSegments'] as const) {
    const val = clean[field];
    if (val === undefined) continue;
    if (!Array.isArray(val) || val.some((item) => typeof item !== 'string' || !SEGMENT_SET.has(item))) {
      throw new Error(`Invalid ${field} array in hud-config.json`);
    }
  }
  if (
    clean.usdToCnyRate !== undefined &&
    (!isFiniteNum(clean.usdToCnyRate) || clean.usdToCnyRate <= 0 || clean.usdToCnyRate > 100)
  ) {
    throw new Error(`Invalid usdToCnyRate in hud-config.json: ${formatInvalidFieldValue(clean.usdToCnyRate)}`);
  }
  if (clean.showSnapshotLink !== undefined && typeof clean.showSnapshotLink !== 'boolean') {
    throw new Error('Invalid showSnapshotLink in hud-config.json (expected boolean)');
  }
  if (
    clean.gitCacheTtlMs !== undefined &&
    (!isFiniteNum(clean.gitCacheTtlMs) || clean.gitCacheTtlMs < 250 || clean.gitCacheTtlMs > 60_000)
  ) {
    throw new Error(`Invalid gitCacheTtlMs in hud-config.json: ${formatInvalidFieldValue(clean.gitCacheTtlMs)}`);
  }
  if (clean.quotaPolling !== undefined && typeof clean.quotaPolling !== 'boolean') {
    throw new Error('Invalid quotaPolling in hud-config.json (expected boolean)');
  }
  if (
    clean.quotaCacheTtlMs !== undefined &&
    (!isFiniteNum(clean.quotaCacheTtlMs) ||
      clean.quotaCacheTtlMs < MIN_QUOTA_CACHE_TTL_MS ||
      clean.quotaCacheTtlMs > MAX_QUOTA_CACHE_TTL_MS)
  ) {
    throw new Error(`Invalid quotaCacheTtlMs in hud-config.json: ${formatInvalidFieldValue(clean.quotaCacheTtlMs)}`);
  }
  if (
    clean.maxLineWidth !== undefined &&
    (!isFiniteNum(clean.maxLineWidth) || clean.maxLineWidth < 40 || clean.maxLineWidth > 1000)
  ) {
    throw new Error(`Invalid maxLineWidth in hud-config.json: ${formatInvalidFieldValue(clean.maxLineWidth)}`);
  }

  return normalizeHudConfig(clean);
}

export function resolveEffectiveSegments(config: HudConfig, includeContext?: boolean): readonly HudSegmentId[] {
  const base =
    config.segments !== undefined && config.segments.length > 0 ? config.segments : PRESET_SEGMENTS[config.preset];
  const disabled = new Set<HudSegmentId>(config.disabledSegments);
  const active: HudSegmentId[] = base.filter((seg) => !disabled.has(seg));
  if (includeContext === true && !active.includes('context')) {
    const snapIdx = active.indexOf('snapshot');
    if (snapIdx >= 0) {
      active.splice(snapIdx, 0, 'context');
    } else {
      active.push('context');
    }
  }
  return active;
}
