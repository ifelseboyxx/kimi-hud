import { createHash } from 'node:crypto';

import type {
  BackgroundTaskInfo,
  MutableTokenBucket,
  SubagentStatus,
  TodoItem,
  TokenUsageSummary,
  WireAccumulatorState,
} from '../types.ts';
import { sanitizeTimestampMs } from './duration.ts';
import { isFiniteNum, isPlainObject, nonEmptyStr, nonNegInt, stripUnsafeKeys } from './guards.ts';

export const MAX_TOOL_TARGET_LEN: number = 80;
export const MAX_DESCRIPTION_LEN: number = 120;
export const MAX_ERROR_TEXT_LEN: number = 160;
export const MAX_BOUNDED_ID_LEN: number = 128;
const MAX_SEEN_PERF_IDS = 200;
const MAX_RECENT_TOOLS = 30;
const MAX_SEEN_TOOL_IDS = 500;

export function emptyBucket(): MutableTokenBucket {
  return { inputOther: 0, output: 0, inputCacheRead: 0, inputCacheCreation: 0 };
}

export function toTokenSummary(bucket: MutableTokenBucket): TokenUsageSummary {
  const totalInput = bucket.inputOther + bucket.inputCacheRead + bucket.inputCacheCreation;
  const totalTokens = totalInput + bucket.output;
  const cacheHitRate = totalInput > 0 ? bucket.inputCacheRead / totalInput : null;
  return {
    inputOther: bucket.inputOther,
    output: bucket.output,
    inputCacheRead: bucket.inputCacheRead,
    inputCacheCreation: bucket.inputCacheCreation,
    totalInput,
    totalTokens,
    cacheHitRate,
  };
}

export function addBucket(target: MutableTokenBucket, delta: MutableTokenBucket): void {
  target.inputOther += delta.inputOther;
  target.output += delta.output;
  target.inputCacheRead += delta.inputCacheRead;
  target.inputCacheCreation += delta.inputCacheCreation;
}

export function parseUsageBucket(raw: unknown): MutableTokenBucket | null {
  if (!isPlainObject(raw)) return null;
  const u = stripUnsafeKeys(raw);
  const inputOther = nonNegInt(u.inputOther ?? u.input_other ?? u.inputTokens ?? u.input_tokens, 0);
  const output = nonNegInt(u.output ?? u.outputTokens ?? u.output_tokens, 0);
  const inputCacheRead = nonNegInt(u.inputCacheRead ?? u.input_cache_read ?? u.cacheReadTokens, 0);
  const inputCacheCreation = nonNegInt(u.inputCacheCreation ?? u.input_cache_creation ?? u.cacheCreationTokens, 0);
  if (inputOther === 0 && output === 0 && inputCacheRead === 0 && inputCacheCreation === 0) return null;
  return { inputOther, output, inputCacheRead, inputCacheCreation };
}

export function parseTaskStatus(
  rawStatus: unknown,
  defaultStatus: BackgroundTaskInfo['status'],
): BackgroundTaskInfo['status'] {
  const normalized = nonEmptyStr(rawStatus)?.toLowerCase();
  if (normalized === undefined) return defaultStatus;
  if (normalized === 'running' || normalized === 'in_progress' || normalized === 'started') return 'running';
  if (normalized === 'completed' || normalized === 'done' || normalized === 'succeeded') return 'completed';
  if (normalized === 'failed' || normalized === 'error') return 'failed';
  if (normalized === 'cancelled' || normalized === 'canceled' || normalized === 'killed') return 'cancelled';
  return defaultStatus;
}

export function extractErrorMessage(raw: unknown): string | undefined {
  const direct = nonEmptyStr(raw);
  if (direct !== undefined) return direct;
  if (!isPlainObject(raw)) return undefined;
  const clean = stripUnsafeKeys(raw);
  return (
    nonEmptyStr(clean.message) ??
    nonEmptyStr(clean.error) ??
    nonEmptyStr(clean.errorMessage) ??
    nonEmptyStr(clean.name) ??
    nonEmptyStr(clean.code)
  );
}

export function extractToolTarget(args: unknown, display?: unknown): string {
  if (typeof display === 'string' && display.trim().length > 0) return display.trim().slice(0, MAX_TOOL_TARGET_LEN);
  if (Array.isArray(display)) {
    for (const item of display) {
      if (typeof item === 'string' && item.trim().length > 0) return item.trim().slice(0, MAX_TOOL_TARGET_LEN);
      if (isPlainObject(item)) {
        const text = nonEmptyStr(
          item.text ?? item.label ?? item.path ?? item.filePath ?? item.file_path ?? item.command,
        );
        if (text !== undefined) return text.slice(0, MAX_TOOL_TARGET_LEN);
      }
    }
  } else if (isPlainObject(display)) {
    const cleanDisplay = stripUnsafeKeys(display);
    const displayCandidate =
      nonEmptyStr(cleanDisplay.text) ??
      nonEmptyStr(cleanDisplay.label) ??
      nonEmptyStr(cleanDisplay.path) ??
      nonEmptyStr(cleanDisplay.filePath) ??
      nonEmptyStr(cleanDisplay.file_path) ??
      nonEmptyStr(cleanDisplay.command) ??
      nonEmptyStr(cleanDisplay.cmd) ??
      nonEmptyStr(cleanDisplay.url) ??
      nonEmptyStr(cleanDisplay.pattern) ??
      nonEmptyStr(cleanDisplay.query);
    if (displayCandidate !== undefined) return displayCandidate.slice(0, MAX_TOOL_TARGET_LEN);
  }
  let parsedArgs: unknown = args;
  if (typeof args === 'string') {
    try {
      parsedArgs = JSON.parse(args);
    } catch {
      return args.trim().slice(0, MAX_TOOL_TARGET_LEN);
    }
  }
  if (!isPlainObject(parsedArgs)) return '';
  const clean = stripUnsafeKeys(parsedArgs);
  const candidate =
    nonEmptyStr(clean.path) ??
    nonEmptyStr(clean.file_path) ??
    nonEmptyStr(clean.filePath) ??
    nonEmptyStr(clean.command) ??
    nonEmptyStr(clean.cmd) ??
    nonEmptyStr(clean.pattern) ??
    nonEmptyStr(clean.query) ??
    nonEmptyStr(clean.url) ??
    nonEmptyStr(clean.description) ??
    nonEmptyStr(clean.skillName);
  return candidate !== undefined ? candidate.slice(0, MAX_TOOL_TARGET_LEN) : '';
}

export function extractSkillNamesFromOrigin(origin: unknown): readonly string[] {
  if (typeof origin === 'string') return origin === 'skill_activation' ? ['skill'] : [];
  if (!isPlainObject(origin)) return [];
  const clean = stripUnsafeKeys(origin);
  const names: string[] = [];
  const directName = nonEmptyStr(clean.skillName ?? clean.skill_name ?? clean.name);
  if (directName !== undefined && (clean.kind === 'skill_activation' || clean.skillName !== undefined)) {
    names.push(directName);
  }
  if (Array.isArray(clean.skillActivations)) {
    for (const entry of clean.skillActivations) {
      if (typeof entry === 'string' && entry.trim().length > 0) names.push(entry.trim());
      else if (isPlainObject(entry)) {
        const entryName = nonEmptyStr(entry.skillName ?? entry.name);
        if (entryName !== undefined) names.push(entryName);
      }
    }
  }
  return names;
}

export function parseTodoList(value: unknown): TodoItem[] {
  if (!Array.isArray(value)) return [];
  const items: TodoItem[] = [];
  for (const rawItem of value) {
    if (!isPlainObject(rawItem)) continue;
    const item = stripUnsafeKeys(rawItem);
    const title = nonEmptyStr(item.title ?? item.content ?? item.text);
    if (title === undefined) continue;
    const rawStatus = nonEmptyStr(item.status)?.toLowerCase() ?? 'pending';
    const status: TodoItem['status'] =
      rawStatus === 'done' || rawStatus === 'completed'
        ? 'done'
        : rawStatus === 'in_progress' || rawStatus === 'in-progress' || rawStatus === 'running'
          ? 'in_progress'
          : 'pending';
    items.push({ title, status });
  }
  return items;
}

const SUBAGENT_STATUS_MAP: Readonly<Record<string, SubagentStatus['status']>> = {
  'subagent.spawned': 'spawned',
  'subagent.started': 'running',
  'subagent.completed': 'completed',
  'subagent.failed': 'failed',
  'subagent.cancelled': 'cancelled',
};

export function mergeSubagentRecord(
  prev: SubagentStatus | undefined,
  type: string,
  rec: Record<string, unknown>,
  time: number | null,
): SubagentStatus | null {
  const subId = nonEmptyStr(rec.subagentId);
  const nextStatus = SUBAGENT_STATUS_MAP[type];
  if (subId === undefined || nextStatus === undefined) return null;
  const baseUsage = prev?.usage ?? toTokenSummary(emptyBucket());
  const parsedUsage = parseUsageBucket(rec.usage);
  const usage = parsedUsage !== null ? toTokenSummary(parsedUsage) : baseUsage;
  const isTerminal = nextStatus === 'completed' || nextStatus === 'failed' || nextStatus === 'cancelled';
  const prevTerminal =
    prev !== undefined && (prev.status === 'completed' || prev.status === 'failed' || prev.status === 'cancelled');
  const prevTime = prev?.endedAt ?? prev?.startedAt ?? null;
  const isStaleEvent =
    prev !== undefined &&
    ((prevTime !== null && time !== null && time < prevTime) || (prevTerminal && !isTerminal && time === null));
  const effectiveStatus = isStaleEvent ? prev.status : nextStatus;
  const effectiveTerminal =
    effectiveStatus === 'completed' || effectiveStatus === 'failed' || effectiveStatus === 'cancelled';

  return {
    subagentId: subId,
    name: nonEmptyStr(rec.subagentName) ?? prev?.name ?? subId,
    model: nonEmptyStr(rec.model) ?? prev?.model ?? null,
    thinkingEffort: nonEmptyStr(rec.thinkingEffort) ?? prev?.thinkingEffort ?? null,
    status: effectiveStatus,
    runInBackground: typeof rec.runInBackground === 'boolean' ? rec.runInBackground : (prev?.runInBackground ?? false),
    swarmIndex: isFiniteNum(rec.swarmIndex) ? rec.swarmIndex : (prev?.swarmIndex ?? null),
    description: nonEmptyStr(rec.description)?.slice(0, MAX_DESCRIPTION_LEN) ?? prev?.description ?? null,
    usage: isStaleEvent && baseUsage.totalTokens > 0 ? baseUsage : usage,
    error:
      effectiveStatus === 'failed'
        ? isStaleEvent
          ? prev.error
          : (extractErrorMessage(rec.error)?.slice(0, MAX_ERROR_TEXT_LEN) ?? prev?.error ?? 'failed')
        : null,
    startedAt:
      prev?.startedAt !== null && prev?.startedAt !== undefined && time !== null
        ? Math.min(prev.startedAt, time)
        : (prev?.startedAt ?? time),
    endedAt: effectiveTerminal ? (isStaleEvent ? (prev.endedAt ?? null) : (time ?? prev?.endedAt ?? null)) : null,
  };
}

function rememberBoundedId(list: string[], id: string, limit: number): boolean {
  if (list.includes(id)) return false;
  list.push(id);
  if (list.length > limit) {
    list.splice(0, list.length - limit);
  }
  return true;
}

export function normalizeBoundedId(raw: unknown): string | null {
  const str = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : (nonEmptyStr(raw) ?? null);
  if (str === null) return null;
  if (str.length <= MAX_BOUNDED_ID_LEN) return str;
  const digest = createHash('sha256').update(str).digest('hex').slice(0, 32);
  return `h:${digest}`;
}

export function recordPerfSample(
  state: WireAccumulatorState,
  ttftMs: unknown,
  streamDurationMs: unknown,
  outputTokens: number,
  messageId?: string,
): void {
  const boundedMsgId = messageId !== undefined ? normalizeBoundedId(messageId) : null;
  if (isFiniteNum(ttftMs) && ttftMs >= 0 && ttftMs <= 600_000) {
    const ttftSeen = (state.seenPerfTtftMessageIds ??= []);
    if (boundedMsgId === null || rememberBoundedId(ttftSeen, boundedMsgId, MAX_SEEN_PERF_IDS)) {
      state.lastTtftMs = ttftMs;
      state.ttftSumMs += ttftMs;
      state.ttftCount += 1;
    }
  }
  if (isFiniteNum(streamDurationMs) && streamDurationMs > 0 && outputTokens > 0) {
    const tokPerSec = outputTokens / (streamDurationMs / 1000);
    if (Number.isFinite(tokPerSec) && tokPerSec > 0 && tokPerSec < 100_000) {
      const tpsSeen = (state.seenPerfThroughputMessageIds ??= []);
      if (boundedMsgId === null || rememberBoundedId(tpsSeen, boundedMsgId, MAX_SEEN_PERF_IDS)) {
        state.lastThroughputTokPerSec = tokPerSec;
        state.throughputSum += tokPerSec;
        state.throughputCount += 1;
      }
    }
  }
}

export function recordToolStart(
  state: WireAccumulatorState,
  toolCallId: string,
  name: string,
  target: string,
  agentId: string,
  time: number | null,
): void {
  if (
    state.activeTools[toolCallId] !== undefined ||
    state.recentTools.some((t) => t.toolCallId === toolCallId) ||
    state.seenToolCallIds.includes(toolCallId)
  ) {
    const existing = state.activeTools[toolCallId];
    if (existing !== undefined && existing.target.length === 0 && target.length > 0) {
      state.activeTools[toolCallId] = { ...existing, target };
    }
    return;
  }
  state.seenToolCallIds.push(toolCallId);
  if (state.seenToolCallIds.length > MAX_SEEN_TOOL_IDS) {
    state.seenToolCallIds.splice(0, state.seenToolCallIds.length - MAX_SEEN_TOOL_IDS);
  }
  state.toolCallCount += 1;
  state.activeTools[toolCallId] = {
    toolCallId,
    name,
    target,
    status: 'running',
    startedAt: time,
    endedAt: null,
    agentId,
  };
}

export function recordToolEnd(
  state: WireAccumulatorState,
  toolCallId: string,
  isError: boolean,
  time: number | null,
): void {
  const active = state.activeTools[toolCallId];
  if (active === undefined) return;
  delete state.activeTools[toolCallId];
  state.recentTools.push({ ...active, status: isError ? 'error' : 'completed', endedAt: time });
  if (state.recentTools.length > MAX_RECENT_TOOLS) {
    state.recentTools.splice(0, state.recentTools.length - MAX_RECENT_TOOLS);
  }
}

export function recordSkills(state: WireAccumulatorState, origin: unknown, time: number | null): void {
  for (const name of extractSkillNamesFromOrigin(origin)) {
    const prev = state.skills[name];
    state.skills[name] = {
      name,
      count: (prev?.count ?? 0) + 1,
      lastActivatedAt: time ?? prev?.lastActivatedAt ?? null,
    };
  }
}

export function applyMcpRecord(
  state: WireAccumulatorState,
  type: string,
  rec: Record<string, unknown>,
  time: number | null,
): void {
  const serverName = nonEmptyStr(rec.serverName ?? rec.server);
  if (serverName === undefined) return;
  const prev = state.mcps[serverName];
  if (prev !== undefined && prev.updatedAt !== null && time !== null && time < prev.updatedAt) {
    return;
  }
  if (type === 'mcp.tools_discovered') {
    const toolCount = Array.isArray(rec.enabledNames)
      ? rec.enabledNames.length
      : Array.isArray(rec.tools)
        ? rec.tools.length
        : 0;
    state.mcps[serverName] = { serverName, status: 'ready', toolCount, error: null, updatedAt: time };
  } else if (type === 'mcp.server_failed') {
    state.mcps[serverName] = {
      serverName,
      status: 'failed',
      toolCount: prev?.toolCount ?? 0,
      error: extractErrorMessage(rec.error)?.slice(0, MAX_ERROR_TEXT_LEN) ?? 'server failed',
      updatedAt: time,
    };
  } else if (type === 'mcp.server_failure_resolved') {
    state.mcps[serverName] = {
      serverName,
      status: 'ready',
      toolCount: prev?.toolCount ?? 0,
      error: null,
      updatedAt: time,
    };
  }
}

export function applyTaskRecord(
  state: WireAccumulatorState,
  type: string,
  rec: Record<string, unknown>,
  time: number | null,
): void {
  if (!isPlainObject(rec.info)) return;
  const info = stripUnsafeKeys(rec.info);
  const taskId = nonEmptyStr(info.taskId);
  if (taskId === undefined) return;
  const prev = state.backgroundTasks[taskId];
  const safeInfoStart = sanitizeTimestampMs(info.startedAt);
  const safeInfoEnd = sanitizeTimestampMs(info.endedAt);
  const eventTime = safeInfoEnd ?? safeInfoStart ?? time;
  const prevTime = prev !== undefined ? (prev.endedAt ?? prev.startedAt) : null;
  if (prev !== undefined && prevTime !== null && eventTime !== null && eventTime < prevTime) {
    return;
  }
  const status: BackgroundTaskInfo['status'] =
    type === 'task.started' ? 'running' : parseTaskStatus(info.status, 'completed');
  if (prev !== undefined && prev.status !== 'running' && status === 'running' && eventTime === null) {
    return;
  }
  state.backgroundTasks[taskId] = {
    taskId,
    description: nonEmptyStr(info.description)?.slice(0, MAX_DESCRIPTION_LEN) ?? prev?.description ?? taskId,
    kind: nonEmptyStr(info.kind) ?? prev?.kind ?? 'task',
    status,
    startedAt: safeInfoStart ?? prev?.startedAt ?? time,
    endedAt: safeInfoEnd ?? (type === 'task.terminated' ? time : null),
  };
}
