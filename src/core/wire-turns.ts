import type { TurnOutcome, WireAccumulatorState } from '../types.ts';
import { computeElapsedMs, sanitizeDurationMs } from './duration.ts';
import { nonEmptyStr } from './guards.ts';
import { extractErrorMessage, MAX_ERROR_TEXT_LEN, normalizeBoundedId } from './wire-extractors.ts';

export function normalizeTurnId(raw: unknown): string | null {
  return normalizeBoundedId(raw);
}

function resolveTurnOutcome(type: string, rec: Record<string, unknown>, hasErrorMessage: boolean): TurnOutcome {
  const reason = nonEmptyStr(rec.reason)?.toLowerCase();
  const outcome = nonEmptyStr(rec.outcome)?.toLowerCase();
  if (hasErrorMessage || reason === 'error' || reason === 'failed' || outcome === 'error' || outcome === 'failed') {
    return 'failed';
  }
  if (
    type === 'turn.cancel' ||
    reason === 'cancelled' ||
    reason === 'canceled' ||
    outcome === 'cancelled' ||
    outcome === 'canceled'
  ) {
    return 'cancelled';
  }
  return 'completed';
}

function addSafeNonNegInt(base: number, delta: number): number {
  const next = base + delta;
  return Number.isSafeInteger(next) && next >= 0 ? next : base;
}

export function applyTurnStartRecord(
  state: WireAccumulatorState,
  rec: Record<string, unknown>,
  time: number | null,
): void {
  const recTurnId = normalizeTurnId(rec.turnId);
  const activeId = state.activeTurnId ?? null;
  const isSameActiveTurn = state.turnActive && (recTurnId === null || activeId === null || recTurnId === activeId);

  if (isSameActiveTurn) {
    const prevStart = state.turnStartedAt ?? null;
    if (prevStart === null) {
      state.turnStartedAt = time;
    } else if (time !== null && computeElapsedMs(time, prevStart) !== null) {
      state.turnStartedAt = time;
    }
    state.activeTurnId = activeId ?? recTurnId;
  } else {
    state.turnStartedAt = time;
    state.activeTurnId = recTurnId;
    state.lastError = null;
  }
  state.turnActive = true;
  state.lastClosedWasCancel = false;
  state.retryingAttempt = null;
}

function applyClosedTurnCorrection(
  state: WireAccumulatorState,
  type: string,
  explicitDuration: number | null,
  outcome: TurnOutcome,
  err: string | undefined,
): void {
  if (explicitDuration !== null) {
    const prevTotal = state.totalTurnDurationMs ?? 0;
    const prevClosed = state.lastClosedTurnDurationMs ?? 0;
    const adjustedBase = prevTotal - prevClosed;
    const nextTotal = adjustedBase + explicitDuration;
    if (adjustedBase >= 0 && Number.isSafeInteger(nextTotal) && nextTotal >= 0) {
      state.totalTurnDurationMs = nextTotal;
      state.lastTurnDurationMs = explicitDuration;
      state.lastClosedTurnDurationMs = explicitDuration;
    }
  }
  if (type !== 'turn.cancel') state.lastClosedWasCancel = false;
  if (outcome !== 'completed' || state.lastTurnOutcome !== 'cancelled') {
    state.lastTurnOutcome = outcome;
  }
  if (err !== undefined) state.lastError = err.slice(0, MAX_ERROR_TEXT_LEN);
  else if (outcome === 'completed') state.lastError = null;
}

export function applyTurnTerminalRecord(
  state: WireAccumulatorState,
  type: string,
  rec: Record<string, unknown>,
  time: number | null,
): void {
  const wasActive = state.turnActive;
  const recTurnId = normalizeTurnId(rec.turnId);
  const activeId = state.activeTurnId ?? null;
  const lastClosedId = state.lastClosedTurnId ?? null;
  const explicitDuration = sanitizeDurationMs(rec.durationMs);
  const err = extractErrorMessage(rec.error);
  const outcome = resolveTurnOutcome(type, rec, err !== undefined);

  // Late terminal event for a previously closed turnId must only correct that closed turn without killing a newer active turn.
  const isLateKnownClosedTurn = recTurnId !== null && recTurnId === lastClosedId && recTurnId !== activeId;
  const isFollowUpAfterCancel =
    !wasActive &&
    state.lastClosedWasCancel === true &&
    type !== 'turn.cancel' &&
    (recTurnId === null || recTurnId === lastClosedId);

  if (isLateKnownClosedTurn || isFollowUpAfterCancel) {
    applyClosedTurnCorrection(state, type, explicitDuration, outcome, err);
    return;
  }

  const effectiveTurnId = recTurnId ?? activeId;
  const derivedDuration = explicitDuration === null ? computeElapsedMs(state.turnStartedAt ?? null, time) : null;
  const turnDurationMs = explicitDuration ?? derivedDuration;
  const prevTotal = state.totalTurnDurationMs ?? 0;
  const prevCount = state.turnCount ?? 0;

  if (wasActive || turnDurationMs !== null) {
    const nextTotal = turnDurationMs !== null ? addSafeNonNegInt(prevTotal, turnDurationMs) : prevTotal;
    const nextCount = addSafeNonNegInt(prevCount, 1);
    const appliedDuration =
      turnDurationMs !== null && nextTotal !== prevTotal ? turnDurationMs : turnDurationMs === 0 ? 0 : null;
    state.totalTurnDurationMs = nextTotal;
    state.lastTurnDurationMs = appliedDuration;
    state.turnCount = nextCount;
    state.lastClosedTurnId = effectiveTurnId;
    state.lastClosedTurnDurationMs = appliedDuration;
    state.lastClosedWasCancel = type === 'turn.cancel';
  }

  state.turnActive = false;
  state.turnStartedAt = null;
  state.activeTurnId = null;
  state.retryingAttempt = null;
  state.lastTurnOutcome = outcome;
  if (err !== undefined) state.lastError = err.slice(0, MAX_ERROR_TEXT_LEN);
  else if (outcome === 'completed') state.lastError = null;
}
