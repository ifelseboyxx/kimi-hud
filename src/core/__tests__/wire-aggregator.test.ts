import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { applyWireRecord, createEmptyWireState, finalizeSessionMetrics } from '../wire-aggregator.ts';

void describe('wire-aggregator', () => {
  void it('aggregates thinking effort, usage, TTFT, throughput, tools, skills, MCPs, subagents, and todos', () => {
    const state = createEmptyWireState();
    const events: readonly unknown[] = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1000 },
      { type: 'config.update', agentId: 'main', modelAlias: 'kimi-code/k3.1-pro', thinkingEffort: 'high', time: 1001 },
      {
        type: 'usage.record',
        agentId: 'main',
        model: 'kimi-code/k3.1-pro',
        usage: { inputOther: 5000, output: 1000, inputCacheRead: 15000, inputCacheCreation: 5000 },
        time: 1002,
      },
      {
        type: 'context.append_loop_event',
        agentId: 'main',
        event: { type: 'tool.call', toolCallId: 'tc-1', name: 'ReadFile', args: { path: 'src/index.ts' } },
        time: 1003,
      },
      {
        type: 'context.append_loop_event',
        agentId: 'main',
        event: { type: 'tool.result', toolCallId: 'tc-1', result: { ok: true } },
        time: 1004,
      },
      {
        type: 'context.append_loop_event',
        agentId: 'main',
        event: {
          type: 'step.end',
          llmFirstTokenLatencyMs: 420,
          llmStreamDurationMs: 2000,
          usage: { inputOther: 5000, output: 1000, inputCacheRead: 15000, inputCacheCreation: 5000 },
        },
        time: 1005,
      },
      {
        type: 'context.append_message',
        agentId: 'main',
        message: { role: 'user', origin: { kind: 'skill_activation', skillName: 'tdd' } },
        time: 1006,
      },
      {
        type: 'mcp.tools_discovered',
        agentId: 'main',
        serverName: 'github',
        enabledNames: ['list_prs', 'get_issue'],
        time: 1007,
      },
      { type: 'mcp.server_failed', agentId: 'main', serverName: 'jira', error: 'timeout', time: 1008 },
      {
        type: 'subagent.spawned',
        subagentId: 'sub-1',
        subagentName: 'researcher',
        model: 'k3.1-pro',
        thinkingEffort: 'high',
        runInBackground: true,
        time: 1009,
      },
      {
        type: 'subagent.completed',
        subagentId: 'sub-1',
        usage: { inputOther: 1000, output: 500, inputCacheRead: 0, inputCacheCreation: 0 },
        time: 1010,
      },
      { type: 'swarm_mode.enter', agentId: 'main', time: 1011 },
      {
        type: 'tools.update_store',
        agentId: 'main',
        key: 'todo',
        value: [
          { title: 'Build core', status: 'done' },
          { title: 'Build collector', status: 'in_progress' },
          { title: 'Run review', status: 'pending' },
        ],
        time: 1012,
      },
      {
        type: 'interaction.request',
        agentId: 'main',
        id: 'apr-1',
        kind: 'approval',
        request: { toolName: 'Shell', action: 'run_cmd' },
        time: 1013,
      },
    ];

    for (const ev of events) applyWireRecord(state, ev);
    const metrics = finalizeSessionMetrics(state, { sessionId: 'ses-1', wireFilesScanned: 1 });

    assert.equal(metrics.thinkingEffort, 'high');
    assert.equal(metrics.modelAlias, 'kimi-code/k3.1-pro');
    assert.equal(metrics.usage.inputOther, 6000);
    assert.equal(metrics.usage.output, 1500);
    assert.equal(metrics.usage.inputCacheRead, 15000);
    assert.equal(metrics.perf.lastTtftMs, 420);
    assert.equal(metrics.perf.lastThroughputTokPerSec, 500);
    assert.equal(metrics.toolCallCount, 1);
    assert.equal(metrics.activeTools.length, 0);
    assert.equal(metrics.recentTools[0]?.name, 'ReadFile');
    assert.equal(metrics.recentTools[0]?.target, 'src/index.ts');
    assert.equal(metrics.skills[0]?.name, 'tdd');
    assert.equal(metrics.mcps.length, 2);
    assert.equal(metrics.swarmMode, true);
    assert.equal(metrics.subagents[0]?.status, 'completed');
    assert.equal(metrics.todos.done, 1);
    assert.equal(metrics.todos.inProgress, 1);
    assert.equal(metrics.todos.activeTitle, 'Build collector');
    assert.equal(metrics.pendingApprovals.length, 1);
    assert.notEqual(metrics.cost, null);
  });

  void it('does not double-count subagent usage when both subagent wire and completed summary exist', () => {
    const state = createEmptyWireState();
    applyWireRecord(state, { type: 'subagent.spawned', subagentId: 'sub-2', subagentName: 'worker', time: 1 });
    applyWireRecord(
      state,
      {
        type: 'usage.record',
        agentId: 'sub-2',
        model: 'k3.1-pro',
        usage: { inputOther: 2000, output: 300, inputCacheRead: 0, inputCacheCreation: 0 },
        time: 2,
      },
      'sub-2',
    );
    applyWireRecord(state, {
      type: 'subagent.completed',
      subagentId: 'sub-2',
      usage: { inputOther: 2000, output: 300, inputCacheRead: 0, inputCacheCreation: 0 },
      time: 3,
    });

    const metrics = finalizeSessionMetrics(state, { sessionId: 'ses-2' });
    assert.equal(metrics.usage.inputOther, 2000);
    assert.equal(metrics.usage.output, 300);
  });

  void it('isolates main turnActive and main observed usage from subagent events', () => {
    const state = createEmptyWireState();
    applyWireRecord(state, {
      type: 'context.append_loop_event',
      agentId: 'main',
      event: {
        type: 'step.end',
        messageId: 'm1',
        usage: { inputOther: 500, output: 100, inputCacheRead: 0, inputCacheCreation: 0 },
      },
      time: 1,
    });
    applyWireRecord(state, {
      type: 'context.append_message',
      agentId: 'main',
      message: {
        id: 'm1',
        role: 'assistant',
        usage: { inputOther: 500, output: 100, inputCacheRead: 0, inputCacheCreation: 0 },
      },
      time: 2,
    });
    applyWireRecord(
      state,
      {
        type: 'usage.record',
        agentId: 'sub-a',
        model: 'k3.1-pro',
        usage: { inputOther: 200, output: 50, inputCacheRead: 0, inputCacheCreation: 0 },
        time: 3,
      },
      'sub-a',
    );
    applyWireRecord(state, { type: 'turn.ended', agentId: 'main', durationMs: 100, time: 4 });
    applyWireRecord(
      state,
      { type: 'context.append_loop_event', agentId: 'sub-a', event: { type: 'step.begin' }, time: 5 },
      'sub-a',
    );

    const metrics = finalizeSessionMetrics(state, { sessionId: 'ses-iso' });
    assert.equal(metrics.turnActive, false);
    // Main observed (500/100, deduped across step.end & append_message) + sub-a reported (200/50)
    assert.equal(metrics.usage.inputOther, 700);
    assert.equal(metrics.usage.output, 150);
  });

  void it('extracts object tool display targets and structured turn.ended.error messages', () => {
    const state = createEmptyWireState();
    applyWireRecord(state, {
      type: 'context.append_loop_event',
      agentId: 'main',
      event: {
        type: 'tool.call',
        toolCallId: 'tc-disp',
        name: 'Shell',
        args: {},
        display: { kind: 'shell', command: 'pnpm verify', cwd: '/tmp/repo' },
      },
      time: 10,
    });
    applyWireRecord(state, {
      type: 'turn.ended',
      agentId: 'main',
      reason: 'error',
      durationMs: 250,
      error: { code: 'RATE_LIMIT', message: 'Too many requests', name: 'ApiError', retryable: true },
      time: 11,
    });
    const metrics = finalizeSessionMetrics(state, { sessionId: 'ses-err' });
    assert.equal(metrics.activeTools[0]?.target, 'pnpm verify');
    assert.equal(metrics.lastError, 'Too many requests');
  });

  void it('collects sorted main-agent AGENTS.md files from changeNotifier.snapshot and ignores subagent snapshots', () => {
    const state = createEmptyWireState();
    applyWireRecord(state, {
      type: 'changeNotifier.snapshot',
      agentId: 'main',
      agentsMdFiles: {
        '/repo/AGENTS.md': 'hash-b',
        '/home/.kimi-code/AGENTS.md': 'hash-a',
      },
      time: 20,
    });
    applyWireRecord(
      state,
      {
        type: 'changeNotifier.snapshot',
        agentId: 'sub-1',
        agentsMdFiles: { '/sub/AGENTS.md': 'hash-c' },
        time: 21,
      },
      'sub-1',
    );
    const metrics = finalizeSessionMetrics(state, { sessionId: 'ses-rules' });
    assert.deepEqual(metrics.agentsMdFiles, ['/home/.kimi-code/AGENTS.md', '/repo/AGENTS.md']);
  });

  void it('tracks active turnStartedAt, cumulative turn durations, and derived fallback duration', () => {
    const state = createEmptyWireState();
    const t0 = 1_796_038_367_000;
    applyWireRecord(state, { type: 'turn.prompt', agentId: 'main', turnId: 0, time: t0 + 1_000 });
    applyWireRecord(state, {
      type: 'context.append_loop_event',
      agentId: 'main',
      event: { type: 'step.begin' },
      time: t0 + 5_000,
    });
    // Subsequent step.begin inside the same turn must keep the original turnStartedAt.
    const midTurn = finalizeSessionMetrics(state, { sessionId: 'ses-dur' });
    assert.equal(midTurn.turnActive, true);
    assert.equal(midTurn.turnStartedAt, t0 + 1_000);

    // Subagent turn events must never affect main turn timing.
    applyWireRecord(state, { type: 'turn.prompt', agentId: 'sub-1', time: t0 + 6_000 }, 'sub-1');
    applyWireRecord(state, { type: 'turn.ended', agentId: 'sub-1', durationMs: 99_000, time: t0 + 7_000 }, 'sub-1');
    assert.equal(state.turnActive, true);
    assert.equal(state.turnStartedAt, t0 + 1_000);
    assert.equal(state.turnCount, 0);

    // Explicit durationMs on turn.ended is recorded and accumulated; second turn derives from time - turnStartedAt.
    applyWireRecord(state, { type: 'turn.ended', agentId: 'main', turnId: 0, durationMs: 12_400, time: t0 + 13_400 });
    applyWireRecord(state, { type: 'turn.prompt', agentId: 'main', turnId: 1, time: t0 + 20_000 });
    applyWireRecord(state, { type: 'turn.ended', agentId: 'main', turnId: 1, time: t0 + 28_500 });

    const done = finalizeSessionMetrics(state, { sessionId: 'ses-dur' });
    assert.equal(done.turnActive, false);
    assert.equal(done.turnStartedAt, null);
    assert.equal(done.lastTurnOutcome, 'completed');
    assert.equal(done.perf.lastTurnDurationMs, 8_500);
    assert.equal(done.perf.totalTurnDurationMs, 20_900);
    assert.equal(done.perf.turnCount, 2);
  });

  void it('deduplicates cancel-then-ended across mixed IDs, missing IDs, and late out-of-order ended events', () => {
    const t0 = 1_796_038_367_000;

    // Mixed IDs: prompt(id=7) -> cancel(no id) -> ended(no id) must stay 1 turn with authoritative duration.
    const mixed = createEmptyWireState();
    applyWireRecord(mixed, { type: 'turn.prompt', agentId: 'main', turnId: 7, time: t0 });
    applyWireRecord(mixed, { type: 'turn.cancel', agentId: 'main', time: t0 + 3_000 });
    applyWireRecord(mixed, { type: 'turn.ended', agentId: 'main', durationMs: 3_100, time: t0 + 3_100 });
    const mixedMetrics = finalizeSessionMetrics(mixed, { sessionId: 'ses-mixed' });
    assert.equal(mixedMetrics.perf.turnCount, 1);
    assert.equal(mixedMetrics.perf.totalTurnDurationMs, 3_100);
    assert.equal(mixedMetrics.perf.lastTurnDurationMs, 3_100);
    assert.equal(mixedMetrics.lastTurnOutcome, 'cancelled');

    // Late ended(id=7) arriving AFTER prompt(id=8) must correct turn 7 without closing active turn 8.
    const late = createEmptyWireState();
    applyWireRecord(late, { type: 'turn.prompt', agentId: 'main', turnId: 7, time: t0 });
    applyWireRecord(late, { type: 'turn.cancel', agentId: 'main', turnId: 7, time: t0 + 4_200 });
    applyWireRecord(late, { type: 'turn.prompt', agentId: 'main', turnId: 8, time: t0 + 5_000 });
    applyWireRecord(late, {
      type: 'turn.ended',
      agentId: 'main',
      turnId: 7,
      reason: 'cancelled',
      durationMs: 4_205,
      time: t0 + 5_100,
    });
    const lateMetrics = finalizeSessionMetrics(late, { sessionId: 'ses-late' });
    assert.equal(lateMetrics.turnActive, true);
    assert.equal(lateMetrics.turnStartedAt, t0 + 5_000);
    assert.equal(lateMetrics.perf.turnCount, 1);
    assert.equal(lateMetrics.perf.totalTurnDurationMs, 4_205);
  });

  void it('clears lastTurnDurationMs when a newer failed turn lacks valid duration while preserving cumulative total', () => {
    const t0 = 1_796_038_367_000;
    const state = createEmptyWireState();
    applyWireRecord(state, { type: 'turn.prompt', agentId: 'main', turnId: 1, time: t0 });
    applyWireRecord(state, { type: 'turn.ended', agentId: 'main', turnId: 1, durationMs: 4_000, time: t0 + 4_000 });
    applyWireRecord(state, { type: 'turn.prompt', agentId: 'main', turnId: 2 });
    applyWireRecord(state, { type: 'turn.ended', agentId: 'main', turnId: 2, reason: 'error' });

    const metrics = finalizeSessionMetrics(state, { sessionId: 'ses-clear-last' });
    assert.equal(metrics.lastTurnOutcome, 'failed');
    assert.equal(metrics.lastError, null);
    assert.equal(metrics.perf.lastTurnDurationMs, null);
    assert.equal(metrics.perf.totalTurnDurationMs, 4_000);
    assert.equal(metrics.perf.turnCount, 2);
  });

  void it('preserves earliest turnStartedAt across repeated start events of the same active turn', () => {
    const t0 = 1_796_038_367_000;
    const state = createEmptyWireState();
    applyWireRecord(state, { type: 'turn.prompt', agentId: 'main', turnId: 1, time: t0 });
    applyWireRecord(state, { type: 'agent.turn.started', agentId: 'main', turnId: 1 });
    applyWireRecord(state, { type: 'agent.turn.started', agentId: 'main', time: t0 + 500 });
    assert.equal(state.turnStartedAt, t0);
    assert.equal(state.activeTurnId, '1');

    applyWireRecord(state, { type: 'turn.ended', agentId: 'main', turnId: 1, time: t0 + 3_500 });
    const metrics = finalizeSessionMetrics(state, { sessionId: 'ses-start-merge' });
    assert.equal(metrics.perf.lastTurnDurationMs, 3_500);
  });

  void it('deduplicates dual-path perf samples per messageId while keeping complementary fields', () => {
    const t0 = 1_796_038_367_000;
    const state = createEmptyWireState();
    applyWireRecord(state, {
      type: 'context.append_loop_event',
      agentId: 'main',
      event: {
        type: 'step.end',
        messageId: 'm1',
        llmFirstTokenLatencyMs: 300,
        llmStreamDurationMs: 1_000,
        usage: { inputOther: 100, output: 100, inputCacheRead: 0, inputCacheCreation: 0 },
      },
      time: t0,
    });
    applyWireRecord(state, {
      type: 'context.append_message',
      agentId: 'main',
      message: {
        id: 'm1',
        role: 'assistant',
        usage: { inputOther: 100, output: 100, inputCacheRead: 0, inputCacheCreation: 0 },
        llmTiming: { llmFirstTokenLatencyMs: 300, llmStreamDurationMs: 1_000 },
      },
      time: t0 + 10,
    });
    applyWireRecord(state, {
      type: 'context.append_loop_event',
      agentId: 'main',
      event: { type: 'step.end', messageId: 'm2', llmFirstTokenLatencyMs: 500 },
      time: t0 + 100,
    });
    applyWireRecord(state, {
      type: 'context.append_message',
      agentId: 'main',
      message: {
        id: 'm2',
        role: 'assistant',
        usage: { inputOther: 100, output: 20, inputCacheRead: 0, inputCacheCreation: 0 },
        llmTiming: { llmStreamDurationMs: 1_000 },
      },
      time: t0 + 110,
    });

    const metrics = finalizeSessionMetrics(state, { sessionId: 'ses-perf-dedup' });
    assert.equal(metrics.perf.sampleCount, 2);
    assert.equal(metrics.perf.avgTtftMs, 400);
    assert.equal(metrics.perf.avgThroughputTokPerSec, 60);
  });

  void it('guards safe integer bounds, unsafe timestamps, huge turnIds, and atomic replacement near MAX_SAFE_INTEGER', () => {
    const state = createEmptyWireState();
    const t0 = 1_796_038_367_000;
    applyWireRecord(state, { type: 'turn.prompt', agentId: 'main', turnId: 1, time: t0 });
    applyWireRecord(state, { type: 'turn.ended', agentId: 'main', turnId: 1, durationMs: 1_500, time: t0 + 1_500 });
    assert.equal(state.totalTurnDurationMs, 1_500);

    applyWireRecord(state, {
      type: 'turn.ended',
      agentId: 'main',
      turnId: 2,
      durationMs: Number.MAX_VALUE,
      time: t0 + 2_000,
    });
    applyWireRecord(state, { type: 'turn.prompt', agentId: 'main', turnId: 3, time: 1e20 });
    applyWireRecord(state, { type: 'turn.ended', agentId: 'main', turnId: 3, time: 1e20 });
    applyWireRecord(state, { type: 'turn.prompt', agentId: 'main', turnId: 4, time: 1_000 });
    applyWireRecord(state, { type: 'turn.ended', agentId: 'main', turnId: 4, time: t0 + 4_000 });

    const hugeId = 'x'.repeat(200_000);
    applyWireRecord(state, { type: 'turn.prompt', agentId: 'main', turnId: hugeId, time: t0 + 5_000 });
    assert.ok((state.activeTurnId?.length ?? 0) <= 128);
    applyWireRecord(state, { type: 'turn.cancel', agentId: 'main', turnId: hugeId, time: t0 + 7_000 });
    applyWireRecord(state, {
      type: 'turn.ended',
      agentId: 'main',
      turnId: hugeId,
      durationMs: 2_500,
      time: t0 + 7_500,
    });
    assert.equal(state.totalTurnDurationMs, 4_000);
    assert.equal(state.lastTurnDurationMs, 2_500);

    const nearMax = createEmptyWireState();
    nearMax.totalTurnDurationMs = Number.MAX_SAFE_INTEGER;
    nearMax.turnCount = 2;
    nearMax.lastClosedTurnId = '9';
    nearMax.lastClosedTurnDurationMs = 100;
    nearMax.lastTurnDurationMs = 100;
    applyWireRecord(nearMax, { type: 'turn.ended', agentId: 'main', turnId: '9', durationMs: 200, time: t0 + 8_000 });
    assert.equal(nearMax.totalTurnDurationMs, Number.MAX_SAFE_INTEGER);
    assert.equal(nearMax.lastClosedTurnDurationMs, 100);
  });

  void it('falls back to llmServerDecodeMs when llmStreamDurationMs is absent on step.end', () => {
    const state = createEmptyWireState();
    applyWireRecord(state, {
      type: 'context.append_loop_event',
      agentId: 'main',
      event: {
        type: 'step.end',
        llmFirstTokenLatencyMs: 500,
        llmServerDecodeMs: 2_000,
        usage: { inputOther: 100, output: 120, inputCacheRead: 900, inputCacheCreation: 0 },
      },
      time: 1_796_038_400_000,
    });
    const metrics = finalizeSessionMetrics(state, { sessionId: 'ses-decode' });
    assert.equal(metrics.perf.lastThroughputTokPerSec, 60);
  });
});
