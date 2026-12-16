export const NODE_RANGE_LABEL: string = '^22.20.0 || >=24.0.0';

export const UNSAFE_OBJECT_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function stripUnsafeKeys(raw: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of Object.entries(raw)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) continue;
    clean[key] = value;
  }
  return clean;
}

export function nonEmptyStr(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function nonNegInt(value: unknown, fallback = 0): number {
  if (!isFiniteNum(value) || value < 0) return fallback;
  return Math.floor(value);
}

export function addSafeNonNegInt(base: number, delta: number): number {
  const next = base + delta;
  return Number.isSafeInteger(next) && next >= 0 ? next : base;
}

export function isSupportedNodeVersion(version: string): boolean {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match?.[1] || !match[2]) return false;
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  if (major >= 24) return true;
  return major === 22 && minor >= 20;
}
