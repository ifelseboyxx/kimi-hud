import type { CompactionTrigger, WireAccumulatorState } from '../types.ts';
import { addSafeNonNegInt, isFiniteNum } from './guards.ts';

function parseOptionalNonNegInt(raw: unknown): number | null {
  if (!isFiniteNum(raw) || raw < 0) return null;
  const rounded = Math.round(raw);
  return Number.isSafeInteger(rounded) ? rounded : null;
}

function parseCompactionTrigger(raw: unknown): CompactionTrigger | null {
  if (raw === 'manual') return 'manual';
  if (raw === 'auto') return 'auto';
  return null;
}

export function applyCompactionBegin(state: WireAccumulatorState, rec: Record<string, unknown>): void {
  state.compacting = true;
  state.activeCompaction = {
    trigger: parseCompactionTrigger(rec.source),
    tokensBefore: null,
    tokensAfter: null,
    compactedMessages: null,
    applied: false,
  };
}

export function applyContextCompaction(state: WireAccumulatorState, rec: Record<string, unknown>): void {
  const active = state.activeCompaction ?? null;
  if (active === null) return;
  const tokensBefore = parseOptionalNonNegInt(rec.tokensBefore);
  const tokensAfter = parseOptionalNonNegInt(rec.tokensAfter);
  const compactedMessages = parseOptionalNonNegInt(rec.compactedCount ?? rec.count);
  state.activeCompaction = {
    trigger: active.trigger,
    tokensBefore: tokensBefore ?? active.tokensBefore,
    tokensAfter: tokensAfter ?? active.tokensAfter,
    compactedMessages: compactedMessages ?? active.compactedMessages,
    applied: true,
  };
}

export function applyCompactionComplete(state: WireAccumulatorState, time: number | null): void {
  const active = state.activeCompaction ?? null;
  if (active !== null && active.applied) {
    state.compactionCount = addSafeNonNegInt(state.compactionCount ?? 0, 1);
    state.lastCompaction = {
      trigger: active.trigger,
      tokensBefore: active.tokensBefore,
      tokensAfter: active.tokensAfter,
      compactedMessages: active.compactedMessages,
      completedAt: time,
    };
  }
  state.activeCompaction = null;
  state.compacting = false;
}

export function applyCompactionCancel(state: WireAccumulatorState): void {
  state.activeCompaction = null;
  state.compacting = false;
}

export function applyContextClear(state: WireAccumulatorState): void {
  state.compacting = false;
  state.activeCompaction = null;
  state.compactionCount = 0;
  state.lastCompaction = null;
}
