import type { ExecutionDurationSummary, SessionMetrics } from '../types.ts';

const EPOCH_MS_THRESHOLD = 100_000_000_000;
const CLOCK_SKEW_TOLERANCE_MS = 5_000;
const MS_PER_SECOND = 1_000;
const TENTHS_PER_SECOND = 10;
const ONE_DECIMAL_MAX_TENTHS = 99;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3_600;
const HOURS_PER_DAY = 24;

export const MAX_SINGLE_DURATION_MS: number = 365 * HOURS_PER_DAY * SECONDS_PER_HOUR * MS_PER_SECOND;
export const MAX_SAFE_TIMESTAMP_MS: number = 8_640_000_000_000_000;

export function sanitizeTimestampMs(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw > MAX_SAFE_TIMESTAMP_MS) return null;
  return raw;
}

export function sanitizeDurationMs(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return null;
  const rounded = Math.round(raw);
  if (!Number.isSafeInteger(rounded) || rounded > MAX_SINGLE_DURATION_MS) return null;
  return rounded;
}

export function computeElapsedMs(startedAt: number | null, endedAt: number | null, nowMs?: number): number | null {
  const safeStart = sanitizeTimestampMs(startedAt);
  if (safeStart === null) return null;
  if (endedAt !== null) {
    const safeEnd = sanitizeTimestampMs(endedAt);
    if (safeEnd === null || safeEnd < safeStart) return null;
    if (safeStart < EPOCH_MS_THRESHOLD !== safeEnd < EPOCH_MS_THRESHOLD) return null;
    return sanitizeDurationMs(safeEnd - safeStart);
  }
  const safeNow = sanitizeTimestampMs(nowMs);
  if (safeNow === null) return null;
  if (safeStart < EPOCH_MS_THRESHOLD !== safeNow < EPOCH_MS_THRESHOLD) return null;
  if (safeNow < safeStart) {
    return safeStart - safeNow <= CLOCK_SKEW_TOLERANCE_MS ? 0 : null;
  }
  return sanitizeDurationMs(safeNow - safeStart);
}

export function resolveExecutionDurationSummary(session: SessionMetrics, nowMs: number): ExecutionDurationSummary {
  const activeTurnMs = session.turnActive ? computeElapsedMs(session.turnStartedAt ?? null, null, nowMs) : null;
  const lastTurnMs = sanitizeDurationMs(session.perf.lastTurnDurationMs);
  const rawTotal = session.perf.totalTurnDurationMs;
  const totalCompletedMs =
    typeof rawTotal === 'number' && Number.isSafeInteger(rawTotal) && rawTotal >= 0 ? rawTotal : 0;
  const rawCount = session.perf.turnCount;
  const completedTurnCount =
    typeof rawCount === 'number' && Number.isSafeInteger(rawCount) && rawCount >= 0 ? rawCount : 0;
  const sum = totalCompletedMs + (activeTurnMs ?? 0);
  const totalExecMs = Number.isSafeInteger(sum) ? sum : totalCompletedMs;
  return {
    turnActive: session.turnActive,
    activeTurnMs,
    lastTurnMs,
    totalCompletedMs,
    totalExecMs,
    completedTurnCount,
  };
}

export function formatDurationMs(durationMs: number): string {
  const safeMs = Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs) : 0;
  if (safeMs < MS_PER_SECOND) return `${String(safeMs)}ms`;

  const tenthsSec = Math.round(safeMs / (MS_PER_SECOND / TENTHS_PER_SECOND));
  if (tenthsSec <= ONE_DECIMAL_MAX_TENTHS) {
    return `${(tenthsSec / TENTHS_PER_SECOND).toFixed(1)}s`;
  }

  const totalSeconds = Math.round(safeMs / MS_PER_SECOND);
  if (totalSeconds < SECONDS_PER_MINUTE) {
    return `${String(totalSeconds)}s`;
  }

  if (totalSeconds < SECONDS_PER_HOUR) {
    const minutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE);
    const remSeconds = totalSeconds % SECONDS_PER_MINUTE;
    return remSeconds > 0 ? `${String(minutes)}m${String(remSeconds).padStart(2, '0')}s` : `${String(minutes)}m`;
  }

  const totalMinutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE);
  const totalHours = Math.floor(totalMinutes / SECONDS_PER_MINUTE);
  if (totalHours < HOURS_PER_DAY) {
    const remMinutes = totalMinutes % SECONDS_PER_MINUTE;
    return remMinutes > 0 ? `${String(totalHours)}h${String(remMinutes).padStart(2, '0')}m` : `${String(totalHours)}h`;
  }

  const days = Math.floor(totalHours / HOURS_PER_DAY);
  const remHours = totalHours % HOURS_PER_DAY;
  return remHours > 0 ? `${String(days)}d${String(remHours)}h` : `${String(days)}d`;
}
