import { collectAgentProgress } from './collectors/agent-progress.ts';
import { collectGitStatus, collectGitStatusAsync } from './collectors/git-collector.ts';
import { readCachedQuota } from './collectors/quota-collector.ts';
import { writeSnapshotIfChanged } from './collectors/snapshot-writer.ts';
import { readConfiguredThinkingEffort } from './collectors/thinking-collector.ts';
import { collectSessionMetrics } from './collectors/wire-collector.ts';
import { isFiniteNum, isPlainObject, nonEmptyStr, stripUnsafeKeys } from './core/guards.ts';
import { loadHudConfigReadOnly } from './core/hud-config-io.ts';
import { resolveEffectiveSegments } from './core/hud-config.ts';
import { resolveHudConfigPath, resolveKimiHome } from './core/paths.ts';
import { parseUsagesApiResponse } from './core/quota.ts';
import { formatSessionSnapshotMarkdown } from './render/format-snapshot.ts';
import { formatStatusLine } from './render/format-statusline.ts';
import type {
  AnsiColorMode,
  CollectGitOptions,
  GitRepoStatus,
  HudConfig,
  HudPipelineOptions,
  HudSegmentId,
  KimiStatusLinePayload,
  QuotaSnapshot,
  RenderStatusLineOptions,
  SessionMetrics,
} from './types.ts';

const HUD_TOTAL_BUDGET_MS = 180;
const HUD_GIT_TIMEOUT_MS = 150;
const HUD_SNAPSHOT_RESERVE_MS = 25;
const HUD_SNAPSHOT_GRACE_MS = 40;
const HUD_SNAPSHOT_TIME_BUCKET_MS = 15_000;
const MAX_STDIN_BYTES = 128 * 1024;
const MAX_THINKING_EFFORT_LEN = 32;

const SESSION_SEGMENTS: ReadonlySet<HudSegmentId> = new Set([
  'mode',
  'thinking',
  'cost',
  'duration',
  'tps',
  'perf',
  'cache',
  'compactions',
  'activity',
  'skills',
  'mcps',
  'rules',
  'agents',
  'todos',
  'alerts',
  'snapshot',
]);

export function shouldUseColor(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR.length > 0) return false;
  if ((env.TERM ?? '').trim().toLowerCase() === 'dumb') return false;
  return true;
}

function detectTrueColor(env: NodeJS.ProcessEnv): boolean {
  const colorterm = (env.COLORTERM ?? '').trim().toLowerCase();
  return colorterm.includes('truecolor') || colorterm.includes('24bit');
}

export function resolveColorMode(env: NodeJS.ProcessEnv = process.env): AnsiColorMode {
  if (!shouldUseColor(env)) return 'none';
  return detectTrueColor(env) ? 'truecolor' : 'ansi16';
}

export function parseKimiStatusLinePayload(raw: unknown): KimiStatusLinePayload | null {
  if (!isPlainObject(raw)) return null;
  const clean = stripUnsafeKeys(raw);

  const model = typeof clean.model === 'string' ? clean.model : '';
  const cwd = typeof clean.cwd === 'string' ? clean.cwd : '';
  const sessionId = typeof clean.sessionId === 'string' ? clean.sessionId : '';
  if (model.trim().length === 0 && cwd.trim().length === 0 && sessionId.trim().length === 0) {
    return null;
  }

  const gitBranch = nonEmptyStr(clean.gitBranch) ?? null;
  const permissionMode = typeof clean.permissionMode === 'string' ? clean.permissionMode : 'manual';
  const planMode = clean.planMode === true;
  const contextUsage = isFiniteNum(clean.contextUsage) && clean.contextUsage >= 0 ? clean.contextUsage : 0;
  const contextTokens = isFiniteNum(clean.contextTokens) && clean.contextTokens >= 0 ? clean.contextTokens : 0;
  const maxContextTokens =
    isFiniteNum(clean.maxContextTokens) && clean.maxContextTokens >= 0 ? clean.maxContextTokens : 0;
  const version = typeof clean.version === 'string' ? clean.version : '';
  const rawThinkingEffort = nonEmptyStr(clean.thinkingEffort) ?? nonEmptyStr(clean.thinkingLevel);
  const thinkingEffort =
    rawThinkingEffort !== undefined ? rawThinkingEffort.slice(0, MAX_THINKING_EFFORT_LEN) : undefined;
  const quota = parseUsagesApiResponse(clean.quota !== undefined ? clean.quota : clean, Date.now(), 'stdin');

  return {
    model,
    cwd,
    gitBranch,
    permissionMode,
    planMode,
    contextUsage,
    contextTokens,
    maxContextTokens,
    sessionId,
    version,
    ...(thinkingEffort !== undefined ? { thinkingEffort } : {}),
    ...(quota !== null ? { quota } : {}),
  };
}

export function renderStatusLine(payload: KimiStatusLinePayload, options?: RenderStatusLineOptions): string {
  const colorMode: AnsiColorMode = options?.color === false ? 'none' : (options?.colorMode ?? resolveColorMode());
  return formatStatusLine(payload, { ...options, color: colorMode !== 'none', colorMode });
}

interface PreparedHudContext {
  readonly payload: KimiStatusLinePayload;
  readonly env: NodeJS.ProcessEnv;
  readonly kimiHome: string;
  readonly colorMode: AnsiColorMode;
  readonly color: boolean;
  readonly allowCacheWrite: boolean;
  readonly config: HudConfig;
  readonly needsSession: boolean;
  readonly needsGit: boolean;
  readonly needsQuota: boolean;
  readonly needsSnapshot: boolean;
  readonly needsThinking: boolean;
}

interface CollectedHudTelemetry {
  readonly quota: QuotaSnapshot | null;
  readonly session: SessionMetrics | null;
  readonly thinkingEffort: string | null;
}

function prepareHudContext(payload: KimiStatusLinePayload, options: HudPipelineOptions): PreparedHudContext {
  const env = options.env ?? process.env;
  const colorMode: AnsiColorMode =
    options.color === false
      ? 'none'
      : (options.colorMode ??
        (options.color === true ? (detectTrueColor(env) ? 'truecolor' : 'ansi16') : resolveColorMode(env)));
  const color = colorMode !== 'none';
  const kimiHome = options.kimiHome ?? resolveKimiHome(env);
  const allowCacheWrite = options.allowCacheWrite ?? true;

  const config = loadHudConfigReadOnly(resolveHudConfigPath(kimiHome));
  const effectiveSegments = resolveEffectiveSegments(config);
  const segSet = new Set<HudSegmentId>(effectiveSegments);

  const needsSession =
    payload.sessionId.trim().length > 0 &&
    effectiveSegments.some((seg) => SESSION_SEGMENTS.has(seg) && !(seg === 'mode' && config.preset === 'minimal'));
  const needsGit = payload.cwd.trim().length > 0 && segSet.has('git');
  const needsQuota = segSet.has('quota');
  const needsSnapshot = color && config.showSnapshotLink && allowCacheWrite && segSet.has('snapshot');
  const needsThinking = segSet.has('thinking') || needsSnapshot;

  return {
    payload,
    env,
    kimiHome,
    colorMode,
    color,
    allowCacheWrite,
    config,
    needsSession,
    needsGit,
    needsQuota,
    needsSnapshot,
    needsThinking,
  };
}

function collectHudTelemetry(ctx: PreparedHudContext, deadlineMs: number): CollectedHudTelemetry {
  const quota = ctx.needsQuota
    ? (ctx.payload.quota ??
      readCachedQuota({
        kimiHome: ctx.kimiHome,
        env: ctx.env,
        ttlMs: ctx.config.quotaCacheTtlMs,
        allowCacheWrite: ctx.allowCacheWrite,
        triggerBackgroundRefresh: ctx.config.quotaPolling && ctx.allowCacheWrite,
      }))
    : null;

  const session = ctx.needsSession
    ? collectSessionMetrics({
        kimiHome: ctx.kimiHome,
        sessionId: ctx.payload.sessionId,
        workDir: ctx.payload.cwd || undefined,
        fallbackModel: ctx.payload.model,
        usdToCnyRate: ctx.config.usdToCnyRate,
        allowCacheWrite: ctx.allowCacheWrite,
        deadlineMs,
      })
    : null;

  const thinkingEffort =
    nonEmptyStr(ctx.payload.thinkingEffort) ??
    nonEmptyStr(session?.thinkingEffort) ??
    (ctx.needsThinking && Date.now() < deadlineMs
      ? readConfiguredThinkingEffort({
          kimiHome: ctx.kimiHome,
          model: ctx.payload.model,
          modelAlias: session?.modelAlias ?? session?.cost?.model,
          env: ctx.env,
        })
      : null);

  return { quota, session, thinkingEffort };
}

function buildGitCollectOptions(ctx: PreparedHudContext, deadlineMs: number): CollectGitOptions {
  const gitDeadlineMs = Math.min(deadlineMs - HUD_SNAPSHOT_RESERVE_MS, Date.now() + HUD_GIT_TIMEOUT_MS);
  return {
    cwd: ctx.payload.cwd,
    kimiHome: ctx.kimiHome,
    ttlMs: ctx.config.gitCacheTtlMs,
    timeoutMs: HUD_GIT_TIMEOUT_MS,
    deadlineMs: gitDeadlineMs,
    allowCacheWrite: ctx.allowCacheWrite,
  };
}

function finalizeHudExecution(
  ctx: PreparedHudContext,
  telemetry: CollectedHudTelemetry,
  git: GitRepoStatus | null,
  options: HudPipelineOptions,
  deadlineMs: number,
): string {
  const renderNowMs = options.nowMs ?? Date.now();
  let snapshotUrl: string | undefined;
  if (
    ctx.needsSnapshot &&
    Date.now() < deadlineMs + HUD_SNAPSHOT_GRACE_MS &&
    (telemetry.session !== null || git !== null || telemetry.quota !== null)
  ) {
    const snapshotKey = ctx.payload.sessionId.trim() || ctx.payload.cwd.trim() || 'default';
    const snapshotNowMs = Math.floor(renderNowMs / HUD_SNAPSHOT_TIME_BUCKET_MS) * HUD_SNAPSHOT_TIME_BUCKET_MS;
    const markdown = formatSessionSnapshotMarkdown({
      payload: ctx.payload,
      session: telemetry.session,
      thinkingEffort: telemetry.thinkingEffort,
      git,
      quota: telemetry.quota,
      currency: ctx.config.costCurrency,
      nowMs: snapshotNowMs,
    });
    snapshotUrl = writeSnapshotIfChanged(ctx.kimiHome, snapshotKey, markdown)?.fileUrl;
  }

  return formatStatusLine(ctx.payload, {
    color: ctx.color,
    colorMode: ctx.colorMode,
    config: ctx.config,
    session: telemetry.session,
    thinkingEffort: telemetry.thinkingEffort,
    git,
    quota: telemetry.quota,
    agentProgress: collectAgentProgress(ctx.payload.cwd, ctx.payload.sessionId.trim(), ctx.env),
    snapshotUrl,
    nowMs: renderNowMs,
  });
}

export function runHudPipeline(payload: KimiStatusLinePayload, options: HudPipelineOptions = {}): string {
  const deadlineMs = Date.now() + HUD_TOTAL_BUDGET_MS;
  const ctx = prepareHudContext(payload, options);
  const telemetry = collectHudTelemetry(ctx, deadlineMs);
  const git = ctx.needsGit ? collectGitStatus(buildGitCollectOptions(ctx, deadlineMs)) : null;
  return finalizeHudExecution(ctx, telemetry, git, options, deadlineMs);
}

export async function runHudPipelineAsync(
  payload: KimiStatusLinePayload,
  options: HudPipelineOptions = {},
): Promise<string> {
  const deadlineMs = Date.now() + HUD_TOTAL_BUDGET_MS;
  const ctx = prepareHudContext(payload, options);
  // Launch async git subprocesses before sync telemetry reads so OS process spawn overlaps wire/quota/config I/O.
  const gitPromise = ctx.needsGit
    ? collectGitStatusAsync(buildGitCollectOptions(ctx, deadlineMs))
    : Promise.resolve(null);
  const telemetry = collectHudTelemetry(ctx, deadlineMs);
  const git = await gitPromise;
  return finalizeHudExecution(ctx, telemetry, git, options, deadlineMs);
}

function readBoundedStdin(): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let overflowed = false;
    process.stdin.on('data', (chunk: Buffer | string) => {
      if (overflowed) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.length;
      if (totalBytes > MAX_STDIN_BYTES) {
        overflowed = true;
        chunks.length = 0;
        process.stdin.pause();
        resolve('');
        return;
      }
      chunks.push(buf);
    });
    process.stdin.on('end', () => {
      if (!overflowed) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    process.stdin.on('error', () => {
      if (!overflowed) resolve('');
    });
  });
}

export async function runHudFromStdin(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const raw = await readBoundedStdin();
  const trimmed = raw.trim();
  if (trimmed.length === 0) return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return;
  }

  const payload = parseKimiStatusLinePayload(parsed);
  if (payload === null) return;

  const allowCacheWrite = env.KIMI_HUD_NO_CACHE_WRITE !== '1';
  const line = await runHudPipelineAsync(payload, { env, allowCacheWrite });
  if (line.length > 0) {
    process.stdout.write(`${line}\n`);
  }
}
