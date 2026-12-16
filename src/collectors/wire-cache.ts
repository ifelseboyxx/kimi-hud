import { MAX_SAFE_TIMESTAMP_MS, MAX_SINGLE_DURATION_MS } from '../core/duration.ts';
import { lstatIfPresentSync, readFileStrictUtf8Sync, writeFileAtomicSync } from '../core/fs-utils.ts';
import { isFiniteNum, isPlainObject, stripUnsafeKeys } from '../core/guards.ts';
import { MAX_BOUNDED_ID_LEN } from '../core/wire-extractors.ts';
import type {
  ActiveCompactionState,
  CompactionRecord,
  CompactionTrigger,
  MutableTokenBucket,
  WireAccumulatorState,
} from '../types.ts';

export const WIRE_CACHE_VERSION: number = 6;
export const MAX_WIRE_CACHE_BYTES: number = 2 * 1024 * 1024;

export interface WireFileCursor {
  readonly offset: number;
  readonly ino: number;
  readonly prefixHash: string;
  readonly skipToNewline?: boolean;
}

export interface PersistedWireCache {
  readonly version: number;
  readonly sessionId: string;
  readonly sessionDir: string;
  readonly cursors: Record<string, WireFileCursor>;
  readonly state: WireAccumulatorState;
}

function isNonNegFinite(v: unknown): v is number {
  return isFiniteNum(v) && v >= 0;
}

function isNullableStr(v: unknown): v is string | null {
  return v === null || typeof v === 'string';
}

function isNonNegSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function isNullableSingleDurationMs(v: unknown): v is number | null {
  return v === null || (isNonNegSafeInt(v) && v <= MAX_SINGLE_DURATION_MS);
}

function isNullableTurnOutcome(v: unknown): boolean {
  return v === null || v === 'completed' || v === 'failed' || v === 'cancelled';
}

function isNullableCompactionTrigger(v: unknown): v is CompactionTrigger | null {
  return v === null || v === 'manual' || v === 'auto';
}

function isNullableNonNegSafeInt(v: unknown): v is number | null {
  return v === null || isNonNegSafeInt(v);
}

function parseActiveCompaction(v: unknown): ActiveCompactionState | null | undefined {
  if (v === null) return null;
  if (!isPlainObject(v)) return undefined;
  const c = stripUnsafeKeys(v);
  if (
    !isNullableCompactionTrigger(c.trigger) ||
    !isNullableNonNegSafeInt(c.tokensBefore) ||
    !isNullableNonNegSafeInt(c.tokensAfter) ||
    !isNullableNonNegSafeInt(c.compactedMessages) ||
    typeof c.applied !== 'boolean'
  ) {
    return undefined;
  }
  return {
    trigger: c.trigger,
    tokensBefore: c.tokensBefore,
    tokensAfter: c.tokensAfter,
    compactedMessages: c.compactedMessages,
    applied: c.applied,
  };
}

function parseCompactionRecord(v: unknown): CompactionRecord | null | undefined {
  if (v === null) return null;
  if (!isPlainObject(v)) return undefined;
  const c = stripUnsafeKeys(v);
  if (
    !isNullableCompactionTrigger(c.trigger) ||
    !isNullableNonNegSafeInt(c.tokensBefore) ||
    !isNullableNonNegSafeInt(c.tokensAfter) ||
    !isNullableNonNegSafeInt(c.compactedMessages) ||
    !isNullableTimestampMs(c.completedAt)
  ) {
    return undefined;
  }
  return {
    trigger: c.trigger,
    tokensBefore: c.tokensBefore,
    tokensAfter: c.tokensAfter,
    compactedMessages: c.compactedMessages,
    completedAt: c.completedAt,
  };
}

function isNullableBoundedId(v: unknown): v is string | null {
  return v === null || (typeof v === 'string' && v.length <= MAX_BOUNDED_ID_LEN);
}

function isBoundedIdArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length <= MAX_BOUNDED_ID_LEN);
}

function isNullableTimestampMs(v: unknown): v is number | null {
  return v === null || (isFiniteNum(v) && v > 0 && v <= MAX_SAFE_TIMESTAMP_MS);
}

function isNullableNonNegNum(v: unknown): v is number | null {
  return v === null || isNonNegFinite(v);
}

function isValidBucket(raw: unknown): raw is MutableTokenBucket {
  if (!isPlainObject(raw)) return false;
  return (
    isNonNegFinite(raw.inputOther) &&
    isNonNegFinite(raw.output) &&
    isNonNegFinite(raw.inputCacheRead) &&
    isNonNegFinite(raw.inputCacheCreation)
  );
}

function isValidTokenSummary(raw: unknown): boolean {
  if (!isValidBucket(raw)) return false;
  const r = raw as unknown as Record<string, unknown>;
  if (!isNonNegFinite(r.totalInput) || !isNonNegFinite(r.totalTokens)) return false;
  if (r.cacheHitRate !== null && !(isFiniteNum(r.cacheHitRate) && r.cacheHitRate >= 0 && r.cacheHitRate <= 1)) {
    return false;
  }
  return true;
}

function isValidToolEntry(raw: unknown): boolean {
  if (!isPlainObject(raw)) return false;
  return (
    typeof raw.toolCallId === 'string' &&
    typeof raw.name === 'string' &&
    typeof raw.target === 'string' &&
    (raw.status === 'running' || raw.status === 'completed' || raw.status === 'error') &&
    isNullableNonNegNum(raw.startedAt) &&
    isNullableNonNegNum(raw.endedAt) &&
    typeof raw.agentId === 'string'
  );
}

function isValidNestedMaps(c: Record<string, unknown>): boolean {
  if (
    !isPlainObject(c.agentWireUsage) ||
    !isPlainObject(c.activeTools) ||
    !isPlainObject(c.skills) ||
    !isPlainObject(c.mcps) ||
    !isPlainObject(c.subagents) ||
    !isPlainObject(c.pendingApprovals) ||
    !isPlainObject(c.backgroundTasks)
  ) {
    return false;
  }
  for (const v of Object.values(stripUnsafeKeys(c.activeTools))) {
    if (!isValidToolEntry(v)) return false;
  }
  for (const v of Object.values(stripUnsafeKeys(c.skills))) {
    if (
      !isPlainObject(v) ||
      typeof v.name !== 'string' ||
      !isNonNegFinite(v.count) ||
      !isNullableNonNegNum(v.lastActivatedAt)
    ) {
      return false;
    }
  }
  for (const v of Object.values(stripUnsafeKeys(c.mcps))) {
    if (
      !isPlainObject(v) ||
      typeof v.serverName !== 'string' ||
      (v.status !== 'ready' && v.status !== 'failed') ||
      !isNonNegFinite(v.toolCount) ||
      !isNullableStr(v.error) ||
      !isNullableNonNegNum(v.updatedAt)
    ) {
      return false;
    }
  }
  for (const v of Object.values(stripUnsafeKeys(c.subagents))) {
    if (
      !isPlainObject(v) ||
      typeof v.subagentId !== 'string' ||
      typeof v.name !== 'string' ||
      !isNullableStr(v.model) ||
      !isNullableStr(v.thinkingEffort) ||
      (v.status !== 'spawned' &&
        v.status !== 'running' &&
        v.status !== 'completed' &&
        v.status !== 'failed' &&
        v.status !== 'cancelled') ||
      !isNullableNonNegNum(v.swarmIndex) ||
      typeof v.runInBackground !== 'boolean' ||
      !isNullableStr(v.description) ||
      !isNullableStr(v.error) ||
      !isNullableNonNegNum(v.startedAt) ||
      !isNullableNonNegNum(v.endedAt) ||
      !isValidTokenSummary(v.usage)
    ) {
      return false;
    }
  }
  for (const v of Object.values(stripUnsafeKeys(c.pendingApprovals))) {
    if (
      !isPlainObject(v) ||
      typeof v.id !== 'string' ||
      typeof v.kind !== 'string' ||
      !isNullableStr(v.toolName) ||
      !isNullableStr(v.action) ||
      !isNullableNonNegNum(v.requestedAt)
    ) {
      return false;
    }
  }
  for (const v of Object.values(stripUnsafeKeys(c.backgroundTasks))) {
    if (
      !isPlainObject(v) ||
      typeof v.taskId !== 'string' ||
      typeof v.description !== 'string' ||
      typeof v.kind !== 'string' ||
      (v.status !== 'running' && v.status !== 'completed' && v.status !== 'failed' && v.status !== 'cancelled') ||
      !isNullableNonNegNum(v.startedAt) ||
      !isNullableNonNegNum(v.endedAt)
    ) {
      return false;
    }
  }
  return true;
}

export function hydrateWireCacheState(raw: unknown): WireAccumulatorState | null {
  if (!isPlainObject(raw)) return null;
  const c = stripUnsafeKeys(raw);

  if (
    !isNullableStr(c.modelAlias) ||
    !isNullableStr(c.lastUsageModel) ||
    !isNullableStr(c.thinkingEffort) ||
    !isNullableStr(c.permissionMode) ||
    typeof c.hasMainReportedUsage !== 'boolean' ||
    !isValidBucket(c.mainReportedUsage) ||
    !isValidBucket(c.mainObservedUsage) ||
    !isBoundedIdArray(c.seenObservedMessageIds) ||
    !isBoundedIdArray(c.seenPerfTtftMessageIds) ||
    !isBoundedIdArray(c.seenPerfThroughputMessageIds) ||
    !isNonNegFinite(c.ttftSumMs) ||
    !isNonNegFinite(c.ttftCount) ||
    !isNullableNonNegNum(c.lastTtftMs) ||
    !isNonNegFinite(c.throughputSum) ||
    !isNonNegFinite(c.throughputCount) ||
    !isNullableNonNegNum(c.lastThroughputTokPerSec) ||
    !isNullableSingleDurationMs(c.lastTurnDurationMs) ||
    !isNonNegSafeInt(c.totalTurnDurationMs) ||
    !isNonNegSafeInt(c.turnCount) ||
    !isNullableNonNegNum(c.contextTokens) ||
    typeof c.compacting !== 'boolean' ||
    !isNonNegSafeInt(c.compactionCount) ||
    typeof c.turnActive !== 'boolean' ||
    !isNullableTimestampMs(c.turnStartedAt) ||
    !isNullableTurnOutcome(c.lastTurnOutcome) ||
    !isNullableBoundedId(c.activeTurnId) ||
    !isNullableBoundedId(c.lastClosedTurnId) ||
    !isNullableSingleDurationMs(c.lastClosedTurnDurationMs) ||
    typeof c.lastClosedWasCancel !== 'boolean' ||
    !isNullableNonNegNum(c.retryingAttempt) ||
    !isNullableStr(c.lastError) ||
    typeof c.swarmMode !== 'boolean' ||
    typeof c.towerMode !== 'boolean' ||
    !Array.isArray(c.recentTools) ||
    !c.recentTools.every(isValidToolEntry) ||
    !Array.isArray(c.seenToolCallIds) ||
    !c.seenToolCallIds.every((x) => typeof x === 'string') ||
    !Array.isArray(c.agentsMdFiles) ||
    !c.agentsMdFiles.every((x) => typeof x === 'string') ||
    !isNonNegFinite(c.toolCallCount) ||
    !Array.isArray(c.todos) ||
    !isNullableTimestampMs(c.updatedAt) ||
    !isValidNestedMaps(c)
  ) {
    return null;
  }

  const activeCompaction = parseActiveCompaction(c.activeCompaction);
  const lastCompaction = parseCompactionRecord(c.lastCompaction);
  if (activeCompaction === undefined || lastCompaction === undefined) return null;

  // Cross-field duration accounting invariants reject contradictory persisted states.
  const totalDur = c.totalTurnDurationMs;
  const turnCount = c.turnCount;
  const lastDur = c.lastTurnDurationMs;
  const lastClosedDur = c.lastClosedTurnDurationMs;
  if (totalDur > 0 && turnCount === 0) return null;
  if (lastDur !== null && (turnCount === 0 || totalDur < lastDur)) return null;
  if (lastClosedDur !== null && (turnCount === 0 || totalDur < lastClosedDur)) return null;
  if (!c.turnActive && (c.turnStartedAt !== null || c.activeTurnId !== null)) return null;
  if (c.compacting !== (activeCompaction !== null)) return null;
  if (c.compactionCount > 0 !== (lastCompaction !== null)) return null;

  for (const todo of c.todos) {
    if (!isPlainObject(todo) || typeof todo.title !== 'string') return null;
    if (todo.status !== 'done' && todo.status !== 'in_progress' && todo.status !== 'pending') return null;
  }

  const agentWireUsage: Record<string, MutableTokenBucket> = Object.create(null) as Record<string, MutableTokenBucket>;
  for (const [k, v] of Object.entries(stripUnsafeKeys(c.agentWireUsage as Record<string, unknown>))) {
    if (!isValidBucket(v)) return null;
    agentWireUsage[k] = {
      inputOther: v.inputOther,
      output: v.output,
      inputCacheRead: v.inputCacheRead,
      inputCacheCreation: v.inputCacheCreation,
    };
  }

  return {
    ...(c as unknown as WireAccumulatorState),
    activeCompaction,
    compactionCount: c.compactionCount,
    lastCompaction,
    seenObservedMessageIds: [...(c.seenObservedMessageIds as string[])],
    seenPerfTtftMessageIds: [...(c.seenPerfTtftMessageIds as string[])],
    seenPerfThroughputMessageIds: [...(c.seenPerfThroughputMessageIds as string[])],
    mainReportedUsage: { ...c.mainReportedUsage },
    mainObservedUsage: { ...c.mainObservedUsage },
    agentWireUsage,
    activeTools: stripUnsafeKeys(c.activeTools as Record<string, unknown>) as WireAccumulatorState['activeTools'],
    skills: stripUnsafeKeys(c.skills as Record<string, unknown>) as WireAccumulatorState['skills'],
    mcps: stripUnsafeKeys(c.mcps as Record<string, unknown>) as WireAccumulatorState['mcps'],
    agentsMdFiles: [...(c.agentsMdFiles as string[])],
    subagents: stripUnsafeKeys(c.subagents as Record<string, unknown>) as WireAccumulatorState['subagents'],
    pendingApprovals: stripUnsafeKeys(
      c.pendingApprovals as Record<string, unknown>,
    ) as WireAccumulatorState['pendingApprovals'],
    backgroundTasks: stripUnsafeKeys(
      c.backgroundTasks as Record<string, unknown>,
    ) as WireAccumulatorState['backgroundTasks'],
  };
}

export function loadWireCache(cachePath: string, sessionId: string, sessionDir: string): PersistedWireCache | null {
  try {
    const lst = lstatIfPresentSync(cachePath);
    if (lst === null || lst.isSymbolicLink() || !lst.isFile()) return null;
    const raw = readFileStrictUtf8Sync(cachePath, { refuseSymlink: true, maxBytes: MAX_WIRE_CACHE_BYTES });
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;
    const clean = stripUnsafeKeys(parsed);
    if (clean.version !== WIRE_CACHE_VERSION || clean.sessionId !== sessionId || clean.sessionDir !== sessionDir) {
      return null;
    }
    if (!isPlainObject(clean.cursors)) return null;
    const hydratedState = hydrateWireCacheState(clean.state);
    if (hydratedState === null) return null;

    const cursors: Record<string, WireFileCursor> = Object.create(null) as Record<string, WireFileCursor>;
    for (const [k, v] of Object.entries(stripUnsafeKeys(clean.cursors))) {
      if (!isPlainObject(v)) return null;
      if (!isNonNegFinite(v.offset) || !isNonNegFinite(v.ino) || typeof v.prefixHash !== 'string') return null;
      if (v.skipToNewline !== undefined && typeof v.skipToNewline !== 'boolean') return null;
      cursors[k] = {
        offset: v.offset,
        ino: v.ino,
        prefixHash: v.prefixHash,
        ...(v.skipToNewline === true ? { skipToNewline: true } : {}),
      };
    }
    return { version: WIRE_CACHE_VERSION, sessionId, sessionDir, cursors, state: hydratedState };
  } catch {
    return null;
  }
}

export function saveWireCache(cachePath: string, payload: PersistedWireCache): void {
  try {
    const serialized = JSON.stringify(payload);
    if (Buffer.byteLength(serialized, 'utf8') <= MAX_WIRE_CACHE_BYTES) {
      writeFileAtomicSync(cachePath, serialized, { mode: 0o600, fsync: false });
    }
  } catch {
    // Cache persistence is best-effort only.
  }
}
