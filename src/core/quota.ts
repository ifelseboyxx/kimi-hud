import type {
  ExtraUsageSnapshot,
  MonthlyQuotaBreakdown,
  OrderedQuotaWindow,
  QuotaSnapshot,
  QuotaWindowKey,
  QuotaWindowSnapshot,
} from '../types.ts';
import { isFiniteNum, isPlainObject, nonEmptyStr, stripUnsafeKeys } from './guards.ts';
import { sanitizeTerminalText } from './terminal-text.ts';

export type { OrderedQuotaWindow, QuotaWindowKey };

export const DEFAULT_QUOTA_CACHE_TTL_MS: number = 120_000;
export const MIN_QUOTA_CACHE_TTL_MS: number = 30_000;
export const MAX_QUOTA_CACHE_TTL_MS: number = 3_600_000;
export const DEFAULT_KIMI_USAGES_URL: string = 'https://api.kimi.com/coding/v1/usages';

const ALLOWED_KIMI_HOSTS: ReadonlySet<string> = new Set(['api.kimi.com', 'api.kimi.ai']);
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const RATIO_SCALE = 1_000_000;
const FIXED_POINT_CENTS = 1_000_000;
const CURRENCY_CODE_RE = /^[A-Z]{2,8}$/;
const MAX_DISPLAY_CURRENCY_LEN = 16;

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

  const resetAtMs = parseTimestampMs(
    clean.resetTime ?? clean.reset_time ?? clean.resetsAt ?? clean.reset_at ?? clean.resetAtMs,
  );
  const basis = clean.basis === 'ratio' || clean.basis === 'count' ? clean.basis : undefined;
  return {
    limit,
    used,
    remaining,
    remainingPct: computeRemainingPct(remaining, limit),
    resetAtMs,
    ...(basis !== undefined ? { basis } : {}),
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function quantizeUsedRatio(usedRatio: number): { readonly used: number; readonly remaining: number } {
  const clamped = Math.min(1, usedRatio);
  const used = clamped >= 1 ? RATIO_SCALE : Math.min(RATIO_SCALE - 1, Math.round(clamped * RATIO_SCALE));
  return { used, remaining: RATIO_SCALE - used };
}

function parseRatioQuotaWindow(raw: unknown): QuotaWindowSnapshot | null {
  if (!isPlainObject(raw)) return null;
  const clean = stripUnsafeKeys(raw);
  const rawRatio = parseNumericField(clean.used_ratio ?? clean.usedRatio);
  if (rawRatio === null || rawRatio < 0) return null;
  const { used, remaining } = quantizeUsedRatio(rawRatio);
  const resetAtMs = parseTimestampMs(
    clean.reset_time ?? clean.resetTime ?? clean.resetsAt ?? clean.reset_at ?? clean.resetAtMs,
  );
  return {
    limit: RATIO_SCALE,
    used,
    remaining,
    remainingPct: computeRemainingPct(remaining, RATIO_SCALE),
    resetAtMs,
    basis: 'ratio',
  };
}

function parseDirectOrRatioQuotaWindow(raw: unknown): QuotaWindowSnapshot | null {
  return parseQuotaWindow(raw) ?? parseRatioQuotaWindow(raw);
}

function fixedPointToCents(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  const cents = raw / FIXED_POINT_CENTS;
  return cents > 0 && cents < 1 ? 1 : Math.round(cents);
}

function isSafeNonNegInt(n: number | null): n is number {
  return n !== null && Number.isSafeInteger(n) && n >= 0;
}

function parseNonNegCents(raw: unknown): number {
  const n = parseNumericField(raw);
  return isSafeNonNegInt(n) ? n : 0;
}

function parseCurrencyCode(raw: unknown): string | null {
  const s = nonEmptyStr(raw);
  if (s === undefined) return null;
  const upper = s.toUpperCase();
  return CURRENCY_CODE_RE.test(upper) ? upper : null;
}

function parseBoosterWallet(raw: unknown): ExtraUsageSnapshot | null {
  if (!isPlainObject(raw)) return null;
  const clean = stripUnsafeKeys(raw);
  if (!isPlainObject(clean.balance)) return null;
  const balance = stripUnsafeKeys(clean.balance);
  if (balance.type !== 'BOOSTER') return null;

  const rawAmount = parseNumericField(balance.amount);
  if (!isSafeNonNegInt(rawAmount) || rawAmount === 0) return null;
  let balanceCents = 0;
  if (balance.amountLeft !== undefined && balance.amountLeft !== null) {
    const rawLeft = parseNumericField(balance.amountLeft);
    if (!isSafeNonNegInt(rawLeft)) return null;
    balanceCents = fixedPointToCents(rawLeft);
  }
  const totalCents = fixedPointToCents(rawAmount);

  const monthlyLimit = isPlainObject(clean.monthlyChargeLimit) ? stripUnsafeKeys(clean.monthlyChargeLimit) : null;
  const monthlyUsed = isPlainObject(clean.monthlyUsed) ? stripUnsafeKeys(clean.monthlyUsed) : null;
  const monthlyChargeLimitEnabled = clean.monthlyChargeLimitEnabled === true;
  const monthlyChargeLimitCents = parseNonNegCents(monthlyLimit?.priceInCents);
  const monthlyUsedCents = parseNonNegCents(monthlyUsed?.priceInCents);
  const currency = parseCurrencyCode(monthlyLimit?.currency) ?? parseCurrencyCode(monthlyUsed?.currency) ?? 'USD';

  return {
    balanceCents,
    totalCents,
    monthlyChargeLimitEnabled,
    monthlyChargeLimitCents,
    monthlyUsedCents,
    currency,
  };
}

function parseNormalizedExtraUsage(raw: unknown): ExtraUsageSnapshot | null {
  if (!isPlainObject(raw)) return null;
  const clean = stripUnsafeKeys(raw);
  const balanceCents = parseNumericField(clean.balanceCents);
  const totalCents = parseNumericField(clean.totalCents);
  const monthlyChargeLimitCents = parseNumericField(clean.monthlyChargeLimitCents);
  const monthlyUsedCents = parseNumericField(clean.monthlyUsedCents);
  const currency = parseCurrencyCode(clean.currency);
  if (
    !isSafeNonNegInt(balanceCents) ||
    !isSafeNonNegInt(totalCents) ||
    totalCents === 0 ||
    !isSafeNonNegInt(monthlyChargeLimitCents) ||
    !isSafeNonNegInt(monthlyUsedCents) ||
    typeof clean.monthlyChargeLimitEnabled !== 'boolean' ||
    currency === null
  ) {
    return null;
  }
  return {
    balanceCents,
    totalCents,
    monthlyChargeLimitEnabled: clean.monthlyChargeLimitEnabled,
    monthlyChargeLimitCents,
    monthlyUsedCents,
    currency,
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

interface ParsedQuotaWindows {
  readonly fiveHour: QuotaWindowSnapshot | null;
  readonly weekly: QuotaWindowSnapshot | null;
  readonly monthly: QuotaWindowSnapshot | null;
  readonly monthlyCode: QuotaWindowSnapshot | null;
}

function parseNormalizedQuotaSnapshot(
  clean: Record<string, unknown>,
  extraUsage: ExtraUsageSnapshot | null,
  nowMs: number,
  source: 'api' | 'stdin',
): QuotaSnapshot | null {
  const fiveHour = parseDirectOrRatioQuotaWindow(clean.fiveHour ?? clean['5h']);
  const weekly = parseDirectOrRatioQuotaWindow(clean.weekly ?? clean['7d']);
  const monthly = parseDirectOrRatioQuotaWindow(clean.monthly ?? clean['1m'] ?? clean.monthTotal);
  const monthlyCode = parseDirectOrRatioQuotaWindow(clean.monthlyCode ?? clean.monthCode);
  if (fiveHour === null && weekly === null && monthly === null && monthlyCode === null) return null;
  return {
    fiveHour,
    weekly,
    monthly,
    monthlyCode,
    extraUsage,
    collectedAt: parseTimestampMs(clean.collectedAt) ?? nowMs,
    source,
  };
}

function parseRatioUsagesWindows(rawUsages: unknown): ParsedQuotaWindows {
  if (!isPlainObject(rawUsages)) {
    return { fiveHour: null, weekly: null, monthly: null, monthlyCode: null };
  }
  const usages = stripUnsafeKeys(rawUsages);
  return {
    fiveHour: parseRatioQuotaWindow(usages.limit_5h),
    weekly: parseRatioQuotaWindow(usages.limit_7d),
    monthly: parseRatioQuotaWindow(usages.limit_month_total),
    monthlyCode: parseRatioQuotaWindow(usages.limit_month_code),
  };
}

function parseLegacyUsagesWindows(clean: Record<string, unknown>): {
  readonly fiveHour: QuotaWindowSnapshot | null;
  readonly weekly: QuotaWindowSnapshot | null;
} {
  // Legacy Kimi Code /coding/v1/usages response: top-level `usage` (7d) + `limits[]` (5h rolling window).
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
  return { fiveHour, weekly };
}

export function parseUsagesApiResponse(
  raw: unknown,
  nowMs: number = Date.now(),
  source: 'api' | 'stdin' = 'api',
): QuotaSnapshot | null {
  if (!isPlainObject(raw)) return null;
  const clean = stripUnsafeKeys(raw);
  const extraUsage = parseNormalizedExtraUsage(clean.extraUsage) ?? parseBoosterWallet(clean.boosterWallet);

  const normalized = parseNormalizedQuotaSnapshot(clean, extraUsage, nowMs, source);
  if (normalized !== null) return normalized;

  const ratioWindows = parseRatioUsagesWindows(clean.usages);
  const legacyWindows = parseLegacyUsagesWindows(clean);
  const fiveHour = ratioWindows.fiveHour ?? legacyWindows.fiveHour;
  const weekly = ratioWindows.weekly ?? legacyWindows.weekly;
  const { monthly, monthlyCode } = ratioWindows;

  if (fiveHour === null && weekly === null && monthly === null && monthlyCode === null && extraUsage === null) {
    return null;
  }
  return {
    fiveHour,
    weekly,
    monthly,
    monthlyCode,
    extraUsage,
    collectedAt: parseTimestampMs(clean.collectedAt) ?? nowMs,
    source,
  };
}

export function listQuotaWindows(quota: QuotaSnapshot): readonly OrderedQuotaWindow[] {
  const windows: OrderedQuotaWindow[] = [];
  if (quota.fiveHour !== null) {
    windows.push({ key: '5h', label: '5h', longLabel: '5h Rolling Window', window: quota.fiveHour });
  }
  if (quota.weekly !== null) {
    windows.push({ key: '7d', label: '7d', longLabel: '7d Weekly Window', window: quota.weekly });
  }
  if (quota.monthly !== null && quota.monthly !== undefined) {
    windows.push({ key: '1m', label: '1m', longLabel: 'Monthly Window', window: quota.monthly });
  }
  return windows;
}

export function computeMonthlyBreakdown(quota: QuotaSnapshot): MonthlyQuotaBreakdown | null {
  const monthly = quota.monthly ?? null;
  const monthlyCode = quota.monthlyCode ?? null;
  if (monthly === null || monthlyCode === null) return null;
  if (monthly.limit <= 0 || monthlyCode.limit <= 0) return null;
  const codeRatio = clamp01(monthlyCode.used / monthlyCode.limit);
  const totalRatio = clamp01(monthly.used / monthly.limit);
  const kimiRatio = clamp01(Math.round((totalRatio - codeRatio) * 1e6) / 1e6);
  return {
    kimiUsedPct: Math.round(kimiRatio * 100),
    codeUsedPct: Math.round(codeRatio * 100),
  };
}

export function formatExtraUsageAmount(cents: number, currency: string): string {
  const safeCents = Number.isFinite(cents) ? Math.max(0, cents) : 0;
  const amount = (safeCents / 100).toFixed(2);
  const cur = sanitizeTerminalText(currency).slice(0, MAX_DISPLAY_CURRENCY_LEN).trim().toUpperCase();
  if (cur === 'CNY') return `¥${amount}`;
  if (cur === 'USD') return `$${amount}`;
  return cur.length > 0 ? `${amount} ${cur}` : amount;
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
  if (days >= 2) {
    return `${String(days)}d`;
  }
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
