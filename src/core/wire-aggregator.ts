import type {
  BackgroundTaskInfo,
  FinalizeSessionOptions,
  McpServerStatus,
  MutableTokenBucket,
  PendingApproval,
  SessionMetrics,
  SkillActivationEntry,
  SubagentStatus,
  ToolActivityEntry,
  WireAccumulatorState,
} from '../types.ts';
import { sanitizeTimestampMs } from './duration.ts';
import { isFiniteNum, isPlainObject, nonEmptyStr, stripUnsafeKeys } from './guards.ts';
import { DEFAULT_USD_TO_CNY_RATE, estimateUsageCost } from './pricing.ts';
import {
  applyCompactionBegin,
  applyCompactionCancel,
  applyCompactionComplete,
  applyContextClear,
  applyContextCompaction,
} from './wire-compaction.ts';
import {
  addBucket,
  applyMcpRecord,
  applyTaskRecord,
  emptyBucket,
  extractErrorMessage,
  extractToolTarget,
  MAX_ERROR_TEXT_LEN,
  mergeSubagentRecord,
  normalizeBoundedId,
  parseTodoList,
  parseUsageBucket,
  recordPerfSample,
  recordSkills,
  recordToolEnd,
  recordToolStart,
  toTokenSummary,
} from './wire-extractors.ts';
import { applyTurnStartRecord, applyTurnTerminalRecord } from './wire-turns.ts';

const MAX_SEEN_OBSERVED_IDS = 200;
const MAX_AGENTS_MD_FILES = 20;
const MAX_AGENTS_MD_PATH_LEN = 240;

export function createEmptyWireState(): WireAccumulatorState {
  return {
    modelAlias: null,
    lastUsageModel: null,
    thinkingEffort: null,
    permissionMode: null,
    hasMainReportedUsage: false,
    mainReportedUsage: emptyBucket(),
    mainObservedUsage: emptyBucket(),
    seenObservedMessageIds: [],
    seenPerfTtftMessageIds: [],
    seenPerfThroughputMessageIds: [],
    agentWireUsage: Object.create(null) as Record<string, MutableTokenBucket>,
    ttftSumMs: 0,
    ttftCount: 0,
    lastTtftMs: null,
    throughputSum: 0,
    throughputCount: 0,
    lastThroughputTokPerSec: null,
    lastTurnDurationMs: null,
    totalTurnDurationMs: 0,
    turnCount: 0,
    contextTokens: null,
    compacting: false,
    activeCompaction: null,
    compactionCount: 0,
    lastCompaction: null,
    turnActive: false,
    turnStartedAt: null,
    lastTurnOutcome: null,
    activeTurnId: null,
    lastClosedTurnId: null,
    lastClosedTurnDurationMs: null,
    lastClosedWasCancel: false,
    retryingAttempt: null,
    lastError: null,
    swarmMode: false,
    towerMode: false,
    activeTools: Object.create(null) as Record<string, ToolActivityEntry>,
    recentTools: [],
    seenToolCallIds: [],
    toolCallCount: 0,
    skills: Object.create(null) as Record<string, SkillActivationEntry>,
    mcps: Object.create(null) as Record<string, McpServerStatus>,
    agentsMdFiles: [],
    subagents: Object.create(null) as Record<string, SubagentStatus>,
    todos: [],
    pendingApprovals: Object.create(null) as Record<string, PendingApproval>,
    backgroundTasks: Object.create(null) as Record<string, BackgroundTaskInfo>,
    updatedAt: null,
  };
}

function addMainObservedUsage(
  state: WireAccumulatorState,
  usage: MutableTokenBucket,
  messageId: string | undefined,
): void {
  if (messageId !== undefined) {
    const bounded = normalizeBoundedId(messageId);
    if (bounded !== null) {
      if (state.seenObservedMessageIds.includes(bounded)) return;
      state.seenObservedMessageIds.push(bounded);
      if (state.seenObservedMessageIds.length > MAX_SEEN_OBSERVED_IDS) {
        state.seenObservedMessageIds.splice(0, state.seenObservedMessageIds.length - MAX_SEEN_OBSERVED_IDS);
      }
    }
  }
  addBucket(state.mainObservedUsage, usage);
}

function applyLoopEvent(state: WireAccumulatorState, rawEvent: unknown, agentId: string, time: number | null): void {
  if (!isPlainObject(rawEvent)) return;
  const ev = stripUnsafeKeys(rawEvent);
  const evType = nonEmptyStr(ev.type);
  if (evType === 'step.begin') {
    // Only main agent events mutate main turnActive/retrying state so cold & incremental scans stay identical.
    if (agentId === 'main') {
      if (!state.turnActive || (state.turnStartedAt ?? null) === null) {
        state.turnStartedAt = time ?? state.turnStartedAt ?? null;
      }
      state.turnActive = true;
      state.retryingAttempt = null;
    }
  } else if (evType === 'tool.call') {
    const id = nonEmptyStr(ev.toolCallId ?? ev.id) ?? `${agentId}:${state.toolCallCount}`;
    recordToolStart(state, id, nonEmptyStr(ev.name) ?? 'tool', extractToolTarget(ev.args, ev.display), agentId, time);
  } else if (evType === 'tool.result') {
    const id = nonEmptyStr(ev.toolCallId ?? ev.id);
    if (id === undefined) return;
    const isErr = isPlainObject(ev.result) && (ev.result.isError === true || ev.result.ok === false);
    recordToolEnd(state, id, isErr, time);
  } else if (evType === 'step.end') {
    const usage = parseUsageBucket(ev.usage);
    if (agentId === 'main') {
      const msgId = nonEmptyStr(ev.messageId);
      if (usage !== null) addMainObservedUsage(state, usage, msgId);
      recordPerfSample(
        state,
        ev.llmFirstTokenLatencyMs,
        ev.llmStreamDurationMs ?? ev.llmServerDecodeMs,
        usage?.output ?? 0,
        msgId,
      );
    }
  }
}

function applyContextMessage(
  state: WireAccumulatorState,
  rawMessage: unknown,
  agentId: string,
  time: number | null,
): void {
  if (!isPlainObject(rawMessage)) return;
  const msg = stripUnsafeKeys(rawMessage);
  recordSkills(state, msg.origin, time);

  if (Array.isArray(msg.toolCalls)) {
    for (const rawTc of msg.toolCalls) {
      if (!isPlainObject(rawTc)) continue;
      const tc = stripUnsafeKeys(rawTc);
      const id = nonEmptyStr(tc.id ?? tc.toolCallId);
      const fnObj = isPlainObject(tc.function) ? stripUnsafeKeys(tc.function) : null;
      const name = nonEmptyStr(fnObj?.name ?? tc.name);
      if (id === undefined || name === undefined) continue;
      recordToolStart(state, id, name, extractToolTarget(fnObj?.arguments ?? tc.arguments ?? tc.args), agentId, time);
    }
  }
  if (msg.role === 'tool') {
    const id = nonEmptyStr(msg.toolCallId ?? msg.tool_call_id);
    if (id !== undefined) recordToolEnd(state, id, msg.isError === true, time);
  }
  const usage = parseUsageBucket(msg.usage);
  if (agentId === 'main') {
    const msgId = nonEmptyStr(msg.id);
    if (usage !== null) addMainObservedUsage(state, usage, msgId);
    if (isPlainObject(msg.llmTiming)) {
      const timing = stripUnsafeKeys(msg.llmTiming);
      recordPerfSample(
        state,
        timing.llmFirstTokenLatencyMs,
        timing.llmStreamDurationMs ?? msg.durationMs,
        usage?.output ?? 0,
        msgId,
      );
    }
  }
}

export function applyWireRecord(state: WireAccumulatorState, rawRecord: unknown, defaultAgentId = 'main'): void {
  if (!isPlainObject(rawRecord)) return;
  const rec = stripUnsafeKeys(rawRecord);
  const type = nonEmptyStr(rec.type);
  if (type === undefined || type === 'metadata') return;

  const agentId = nonEmptyStr(rec.agentId) ?? defaultAgentId;
  const time = sanitizeTimestampMs(rec.time);
  if (time !== null && (state.updatedAt === null || time > state.updatedAt)) state.updatedAt = time;

  switch (type) {
    case 'config.update':
    case 'profile.bind':
    case 'llm.request': {
      if (agentId !== 'main') return;
      state.modelAlias = nonEmptyStr(rec.modelAlias ?? rec.model) ?? state.modelAlias;
      state.thinkingEffort = nonEmptyStr(rec.thinkingEffort ?? rec.thinkingLevel) ?? state.thinkingEffort;
      return;
    }
    case 'permission.set_mode': {
      if (agentId === 'main') state.permissionMode = nonEmptyStr(rec.mode) ?? state.permissionMode;
      return;
    }
    case 'usage.record': {
      const bucket = parseUsageBucket(rec.usage);
      if (bucket === null) return;
      if (agentId === 'main') {
        state.hasMainReportedUsage = true;
        state.lastUsageModel = nonEmptyStr(rec.model) ?? state.lastUsageModel;
        addBucket(state.mainReportedUsage, bucket);
      } else {
        const existing = state.agentWireUsage[agentId] ?? emptyBucket();
        addBucket(existing, bucket);
        state.agentWireUsage[agentId] = existing;
      }
      return;
    }
    case 'context.append_loop_event':
      applyLoopEvent(state, rec.event, agentId, time);
      return;
    case 'context.append_message':
      applyContextMessage(state, rec.message, agentId, time);
      return;
    case 'agent.message.appended': {
      if (isPlainObject(rec.message) && isPlainObject(rec.message.meta)) {
        recordSkills(state, stripUnsafeKeys(rec.message.meta).origin, time);
      }
      return;
    }
    case 'turn.steer':
      recordSkills(state, rec.origin, time);
      return;
    case 'token_counting.measured':
    case 'token_counting.rebased':
    case 'token_counting.truncated':
    case 'token_counting.turn_recorded':
      if (agentId === 'main' && isFiniteNum(rec.tokens) && rec.tokens >= 0)
        state.contextTokens = Math.round(rec.tokens);
      return;
    case 'full_compaction.begin':
      if (agentId === 'main') applyCompactionBegin(state, rec);
      return;
    case 'context.apply_compaction':
      if (agentId === 'main') applyContextCompaction(state, rec);
      return;
    case 'full_compaction.complete':
      if (agentId === 'main') applyCompactionComplete(state, time);
      return;
    case 'full_compaction.cancel':
      if (agentId === 'main') applyCompactionCancel(state);
      return;
    case 'context.clear':
      if (agentId === 'main') applyContextClear(state);
      return;
    case 'subagent.spawned':
    case 'subagent.started':
    case 'subagent.completed':
    case 'subagent.failed':
    case 'subagent.cancelled': {
      const subId = nonEmptyStr(rec.subagentId);
      const merged = subId !== undefined ? mergeSubagentRecord(state.subagents[subId], type, rec, time) : null;
      if (subId !== undefined && merged !== null) state.subagents[subId] = merged;
      return;
    }
    case 'swarm_mode.enter':
      if (agentId === 'main') state.swarmMode = true;
      return;
    case 'swarm_mode.exit':
      if (agentId === 'main') state.swarmMode = false;
      return;
    case 'tower_mode.enter':
      if (agentId === 'main') state.towerMode = true;
      return;
    case 'tower_mode.exit':
      if (agentId === 'main') state.towerMode = false;
      return;
    case 'mcp.tools_discovered':
    case 'mcp.server_failed':
    case 'mcp.server_failure_resolved':
      applyMcpRecord(state, type, rec, time);
      return;
    case 'changeNotifier.snapshot': {
      if (agentId !== 'main' || !isPlainObject(rec.agentsMdFiles)) return;
      state.agentsMdFiles = Object.keys(stripUnsafeKeys(rec.agentsMdFiles))
        .map((p) => p.trim())
        .filter((p) => p.length > 0)
        .sort()
        .slice(0, MAX_AGENTS_MD_FILES)
        .map((p) => p.slice(0, MAX_AGENTS_MD_PATH_LEN));
      return;
    }
    case 'tools.update_store': {
      if (agentId !== 'main') return;
      const key = nonEmptyStr(rec.key)?.toLowerCase();
      if (key === 'todo' || key === 'todos' || key === 'todolist') state.todos = parseTodoList(rec.value);
      return;
    }
    case 'interaction.request': {
      const reqObj = isPlainObject(rec.request) ? stripUnsafeKeys(rec.request) : null;
      const id = nonEmptyStr(rec.id) ?? nonEmptyStr(reqObj?.id);
      if (id === undefined) return;
      state.pendingApprovals[id] = {
        id,
        kind: nonEmptyStr(rec.kind) ?? 'approval',
        toolName: nonEmptyStr(reqObj?.toolName) ?? null,
        action: nonEmptyStr(reqObj?.action) ?? null,
        requestedAt: time,
      };
      return;
    }
    case 'interaction.resolved': {
      const id = nonEmptyStr(rec.id);
      if (id !== undefined) delete state.pendingApprovals[id];
      return;
    }
    case 'task.started':
    case 'task.terminated':
      applyTaskRecord(state, type, rec, time);
      return;
    case 'turn.prompt':
    case 'agent.turn.started':
      if (agentId === 'main') applyTurnStartRecord(state, rec, time);
      return;
    case 'turn.step.retrying':
      if (agentId === 'main') {
        state.retryingAttempt = isFiniteNum(rec.nextAttempt) ? rec.nextAttempt : 1;
        state.lastError =
          (extractErrorMessage(rec.error) ?? nonEmptyStr(rec.errorMessage ?? rec.errorName))?.slice(
            0,
            MAX_ERROR_TEXT_LEN,
          ) ?? state.lastError;
      }
      return;
    case 'turn.ended':
    case 'agent.turn.ended':
    case 'turn.cancel':
      if (agentId === 'main') applyTurnTerminalRecord(state, type, rec, time);
      return;
    default:
      return;
  }
}

export function finalizeSessionMetrics(state: WireAccumulatorState, options: FinalizeSessionOptions): SessionMetrics {
  const totalBucket = emptyBucket();
  addBucket(totalBucket, state.hasMainReportedUsage ? state.mainReportedUsage : state.mainObservedUsage);

  const subagentList: SubagentStatus[] = [];
  const countedAgents = new Set<string>();
  for (const sub of Object.values(state.subagents)) {
    const wireBucket = state.agentWireUsage[sub.subagentId];
    const effectiveUsage = toTokenSummary(wireBucket ?? sub.usage);
    countedAgents.add(sub.subagentId);
    addBucket(totalBucket, {
      inputOther: effectiveUsage.inputOther,
      output: effectiveUsage.output,
      inputCacheRead: effectiveUsage.inputCacheRead,
      inputCacheCreation: effectiveUsage.inputCacheCreation,
    });
    subagentList.push({ ...sub, usage: effectiveUsage });
  }
  for (const [agentId, bucket] of Object.entries(state.agentWireUsage)) {
    if (!countedAgents.has(agentId)) addBucket(totalBucket, bucket);
  }

  const usage = toTokenSummary(totalBucket);
  const pricingModel = state.lastUsageModel ?? state.modelAlias ?? options.fallbackModel ?? '';
  const cost = estimateUsageCost(pricingModel, usage, options.usdToCnyRate ?? DEFAULT_USD_TO_CNY_RATE);

  let done = 0;
  let inProgress = 0;
  let pending = 0;
  let activeTitle: string | null = null;
  for (const item of state.todos) {
    if (item.status === 'done') done += 1;
    else if (item.status === 'in_progress') {
      inProgress += 1;
      activeTitle ??= item.title;
    } else pending += 1;
  }

  return {
    sessionId: options.sessionId,
    sessionDir: options.sessionDir ?? null,
    workDir: options.workDir ?? null,
    title: options.title ?? null,
    modelAlias: state.modelAlias,
    thinkingEffort: state.thinkingEffort,
    permissionMode: state.permissionMode,
    usage,
    cost,
    perf: {
      lastTtftMs: state.lastTtftMs,
      avgTtftMs: state.ttftCount > 0 ? Math.round(state.ttftSumMs / state.ttftCount) : null,
      lastThroughputTokPerSec:
        state.lastThroughputTokPerSec !== null ? Math.round(state.lastThroughputTokPerSec * 10) / 10 : null,
      avgThroughputTokPerSec:
        state.throughputCount > 0 ? Math.round((state.throughputSum / state.throughputCount) * 10) / 10 : null,
      lastTurnDurationMs: state.lastTurnDurationMs,
      totalTurnDurationMs: state.totalTurnDurationMs ?? 0,
      turnCount: state.turnCount ?? 0,
      sampleCount: Math.max(state.ttftCount, state.throughputCount),
    },
    contextTokens: state.contextTokens,
    compacting: state.compacting,
    compaction: {
      count: state.compactionCount ?? 0,
      last: state.lastCompaction !== null && state.lastCompaction !== undefined ? { ...state.lastCompaction } : null,
    },
    turnActive: state.turnActive,
    turnStartedAt: state.turnStartedAt ?? null,
    lastTurnOutcome: state.lastTurnOutcome ?? null,
    retryingAttempt: state.retryingAttempt,
    lastError: state.lastError,
    swarmMode: state.swarmMode,
    towerMode: state.towerMode,
    activeTools: Object.values(state.activeTools),
    recentTools: [...state.recentTools],
    toolCallCount: state.toolCallCount,
    skills: Object.values(state.skills).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    mcps: Object.values(state.mcps).sort((a, b) => a.serverName.localeCompare(b.serverName)),
    agentsMdFiles: [...state.agentsMdFiles],
    subagents: subagentList,
    todos: { total: state.todos.length, done, inProgress, pending, activeTitle, items: [...state.todos] },
    pendingApprovals: Object.values(state.pendingApprovals),
    backgroundTasks: Object.values(state.backgroundTasks),
    wireFilesScanned: options.wireFilesScanned ?? 0,
    updatedAt: state.updatedAt,
  };
}
