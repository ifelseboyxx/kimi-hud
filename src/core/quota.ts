import type { QuotaSnapshot, QuotaWindowSnapshot } from '../types.ts';
import { isFiniteNum, isPlainObject, stripUnsafeKeys } from './guards.ts';

export const DEFAULT_QUOTA_CACHE_TTL_MS: number = 120_000;
export const MIN_QUOTA_CACHE_TTL_MS: number = 30_000;
export const MAX_QUOTA_CACHE_TTL_MS: number = 3_600_000;
export const DEFAULT_KIMI_USAGES_URL: string = 'https://api.kimi.com/coding/v1/usages';

const ALLOWED_KIMI_HOSTS: ReadonlySet<string> = new Set(['api.kimi.com', 'api.kimi.ai']);
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function parseNumericField(raw: unknown): number | null {
  if (isFiniteNum(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function parseTimestampMs(raw: unknown): number | null {
  if (isFiniteNum(raw) && raw > 0) {
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum < 1e12 ? Math.round(asNum * 1000) : Math.round(asNum);
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

export function computeRemainingPct(remaining: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  if (remaining <= 0) return 0;
  if (remaining >= limit) return 100;
  const raw = (remaining / limit) * 100;
  if (raw < 1) return 1;
  return Math.min(99, Math.round(raw));
}

export function formatQuotaRemainingPct(win: QuotaWindowSnapshot): string {
  if (win.limit <= 0 || win.remaining <= 0) return '0%';
  if (win.remaining >= win.limit) return '100%';
  const raw = (win.remaining / win.limit) * 100;
  if (raw < 1) return '<1%';
  return `${String(Math.min(99, Math.round(raw)))}%`;
}

export function parseQuotaWindow(raw: unknown): QuotaWindowSnapshot | null {
  if (!isPlainObject(raw)) return null;
  const clean = stripUnsafeKeys(raw);
  const limit = parseNumericField(clean.limit ?? clean.total ?? clean.max);
  if (limit === null || limit <= 0) return null;

  const rawUsed = parseNumericField(clean.used ?? clean.consumed);
  const rawRemaining = parseNumericField(clean.remaining ?? clean.left);
  let used: number;
  let remaining: number;
  if (rawRemaining !== null && rawUsed !== null) {
    used = Math.max(0, rawUsed);
    remaining = Math.max(0, rawRemaining);
  } else if (rawRemaining !== null) {
    remaining = Math.max(0, rawRemaining);
    used = Math.max(0, limit - remaining);
  } else if (rawUsed !== null) {
    used = Math.max(0, rawUsed);
    remaining = Math.max(0, limit - used);
  } else {
    return null;
  }

  const resetAtMs = parseTimestampMs(clean.resetTime ?? clean.resetsAt ?? clean.reset_at ?? clean.resetAtMs);
  return {
    limit,
    used,
    remaining,
    remainingPct: computeRemainingPct(remaining, limit),
    resetAtMs,
  };
}

function windowDurationMs(rawWindow: unknown): number | null {
  if (!isPlainObject(rawWindow)) return null;
  const w = stripUnsafeKeys(rawWindow);
  const duration = parseNumericField(w.duration ?? w.value);
  if (duration === null || duration <= 0) return null;
  const unit = typeof w.timeUnit === 'string' ? w.timeUnit.trim().toUpperCase() : '';
  if (unit.includes('SECOND')) return duration * 1000;
  if (unit.includes('MINUTE')) return duration * 60 * 1000;
  if (unit.includes('HOUR')) return duration * 60 * 60 * 1000;
  if (unit.includes('DAY')) return duration * 24 * 60 * 60 * 1000;
  return null;
}

export function parseUsagesApiResponse(
  raw: unknown,
  nowMs: number = Date.now(),
  source: 'api' | 'stdin' = 'api',
): QuotaSnapshot | null {
  if (!isPlainObject(raw)) return null;
  const clean = stripUnsafeKeys(raw);

  // Direct already-normalized shape (e.g. future stdin payload or cached snapshot).
  const direct5h = parseQuotaWindow(clean.fiveHour ?? clean['5h']);
  const direct7d = parseQuotaWindow(clean.weekly ?? clean['7d']);
  if (direct5h !== null || direct7d !== null) {
    return {
      fiveHour: direct5h,
      weekly: direct7d,
      collectedAt: parseTimestampMs(clean.collectedAt) ?? nowMs,
      source,
    };
  }

  // Official Kimi Code /coding/v1/usages response: top-level `usage` (7d) + `limits[]` (5h rolling window).
  let weekly = parseQuotaWindow(clean.usage);
  let fiveHour: QuotaWindowSnapshot | null = null;
  let fallbackShortest: { readonly durationMs: number; readonly window: QuotaWindowSnapshot } | null = null;

  if (Array.isArray(clean.limits)) {
    for (const item of clean.limits) {
      if (!isPlainObject(item)) continue;
      const entry = stripUnsafeKeys(item);
      const detail = parseQuotaWindow(entry.detail ?? entry);
      if (detail === null) continue;
      const durMs = windowDurationMs(entry.window);
      if (durMs !== null && Math.abs(durMs - FIVE_HOURS_MS) <= 60_000) {
        fiveHour = detail;
      } else if (durMs !== null && Math.abs(durMs - SEVEN_DAYS_MS) <= 3_600_000 && weekly === null) {
        weekly = detail;
      } else if (durMs !== null && (fallbackShortest === null || durMs < fallbackShortest.durationMs)) {
        fallbackShortest = { durationMs: durMs, window: detail };
      } else if (durMs === null && fiveHour === null) {
        fiveHour = detail;
      }
    }
  }

  if (fiveHour === null && fallbackShortest !== null && fallbackShortest.durationMs < SEVEN_DAYS_MS) {
    fiveHour = fallbackShortest.window;
  }

  if (fiveHour === null && weekly === null) return null;
  return {
    fiveHour,
    weekly,
    collectedAt: nowMs,
    source,
  };
}

export function formatResetCountdown(resetAtMs: number | null, nowMs: number = Date.now()): string | null {
  if (resetAtMs === null || !Number.isFinite(resetAtMs)) return null;
  const diffMs = resetAtMs - nowMs;
  if (diffMs <= 0) return 'now';
  const totalMinutes = Math.max(1, Math.ceil(diffMs / 60_000));
  if (totalMinutes < 60) return `${String(totalMinutes)}m`;
  const totalHours = Math.floor(totalMinutes / 60);
  const remMin = totalMinutes % 60;
  if (totalHours < 24) {
    return remMin > 0 ? `${String(totalHours)}h${String(remMin)}m` : `${String(totalHours)}h`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${String(days)}d${String(remHours)}h` : `${String(days)}d`;
}

export function resolveOfficialKimiUsagesUrl(baseUrl?: string | null): string | null {
  if (baseUrl === undefined || baseUrl === null || baseUrl.trim().length === 0) {
    return DEFAULT_KIMI_USAGES_URL;
  }
  try {
    const parsed = new URL(baseUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username.length > 0 || parsed.password.length > 0) return null;
    if (parsed.port.length > 0 && parsed.port !== '443') return null;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_KIMI_HOSTS.has(host)) return null;
    return `https://${host}/coding/v1/usages`;
  } catch {
    return null;
  }
}

export function isAllowedOfficialUsagesUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username.length > 0 || parsed.password.length > 0) return false;
    if (parsed.port.length > 0 && parsed.port !== '443') return false;
    return ALLOWED_KIMI_HOSTS.has(parsed.hostname.toLowerCase()) && parsed.pathname === '/coding/v1/usages';
  } catch {
    return false;
  }
}
