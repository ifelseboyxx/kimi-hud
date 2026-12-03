import { collectGitStatus } from './collectors/git-collector.ts';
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
  HudPipelineOptions,
  HudSegmentId,
  KimiStatusLinePayload,
  RenderStatusLineOptions,
} from './types.ts';

const HUD_TOTAL_BUDGET_MS = 180;
const HUD_GIT_TIMEOUT_MS = 120;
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
  const quota =
    clean.quota !== undefined
      ? parseUsagesApiResponse(clean.quota, Date.now(), 'stdin')
      : clean.usage !== undefined || clean.limits !== undefined
        ? parseUsagesApiResponse(clean, Date.now(), 'stdin')
        : null;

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

export function runHudPipeline(payload: KimiStatusLinePayload, options: HudPipelineOptions = {}): string {
  const deadlineMs = Date.now() + HUD_TOTAL_BUDGET_MS;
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

  const quota = needsQuota
    ? (payload.quota ??
      readCachedQuota({
        kimiHome,
        env,
        ttlMs: config.quotaCacheTtlMs,
        allowCacheWrite,
        triggerBackgroundRefresh: config.quotaPolling && allowCacheWrite,
      }))
    : null;

  const session = needsSession
    ? collectSessionMetrics({
        kimiHome,
        sessionId: payload.sessionId,
        workDir: payload.cwd || undefined,
        fallbackModel: payload.model,
        usdToCnyRate: config.usdToCnyRate,
        allowCacheWrite,
        deadlineMs,
      })
    : null;

  const thinkingEffort =
    nonEmptyStr(payload.thinkingEffort) ??
    nonEmptyStr(session?.thinkingEffort) ??
    (needsThinking && Date.now() < deadlineMs
      ? readConfiguredThinkingEffort({
          kimiHome,
          model: payload.model,
          modelAlias: session?.modelAlias ?? session?.cost?.model,
          env,
        })
      : null);

  const gitDeadlineMs = Math.min(deadlineMs - HUD_SNAPSHOT_RESERVE_MS, Date.now() + HUD_GIT_TIMEOUT_MS);
  const git = needsGit
    ? collectGitStatus({
        cwd: payload.cwd,
        kimiHome,
        ttlMs: config.gitCacheTtlMs,
        timeoutMs: HUD_GIT_TIMEOUT_MS,
        deadlineMs: gitDeadlineMs,
        allowCacheWrite,
      })
    : null;

  const renderNowMs = options.nowMs ?? Date.now();
  let snapshotUrl: string | undefined;
  if (
    needsSnapshot &&
    Date.now() < deadlineMs + HUD_SNAPSHOT_GRACE_MS &&
    (session !== null || git !== null || quota !== null)
  ) {
    const snapshotKey = payload.sessionId.trim() || payload.cwd.trim() || 'default';
    const snapshotNowMs = Math.floor(renderNowMs / HUD_SNAPSHOT_TIME_BUCKET_MS) * HUD_SNAPSHOT_TIME_BUCKET_MS;
    const markdown = formatSessionSnapshotMarkdown({
      payload,
      session,
      thinkingEffort,
      git,
      quota,
      currency: config.costCurrency,
      nowMs: snapshotNowMs,
    });
    snapshotUrl = writeSnapshotIfChanged(kimiHome, snapshotKey, markdown)?.fileUrl;
  }

  return formatStatusLine(payload, {
    color,
    colorMode,
    config,
    session,
    thinkingEffort,
    git,
    quota,
    snapshotUrl,
    nowMs: renderNowMs,
  });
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
  const line = runHudPipeline(payload, { env, allowCacheWrite });
  if (line.length > 0) {
    process.stdout.write(`${line}\n`);
  }
}
