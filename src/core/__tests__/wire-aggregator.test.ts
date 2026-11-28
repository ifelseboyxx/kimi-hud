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
});
