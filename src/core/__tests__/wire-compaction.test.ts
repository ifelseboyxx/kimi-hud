import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { applyWireRecord, createEmptyWireState, finalizeSessionMetrics } from '../wire-aggregator.ts';

void describe('wire-compaction tracking', () => {
  void it('tracks manual begin -> apply_compaction -> complete and ignores duplicate complete', () => {
    const state = createEmptyWireState();
    const t0 = 1_796_038_400_000;
    applyWireRecord(state, { type: 'full_compaction.begin', agentId: 'main', source: 'manual', time: t0 });
    assert.equal(state.compacting, true);
    applyWireRecord(state, {
      type: 'context.apply_compaction',
      agentId: 'main',
      tokensBefore: 264_000,
      tokensAfter: 40_000,
      compactedCount: 120,
      time: t0 + 500,
    });
    applyWireRecord(state, { type: 'full_compaction.complete', agentId: 'main', time: t0 + 600 });
    applyWireRecord(state, { type: 'full_compaction.complete', agentId: 'main', time: t0 + 700 });

    const metrics = finalizeSessionMetrics(state, { sessionId: 'ses-manual' });
    assert.equal(metrics.compacting, false);
    assert.deepEqual(metrics.compaction, {
      count: 1,
      last: {
        trigger: 'manual',
        tokensBefore: 264_000,
        tokensAfter: 40_000,
        compactedMessages: 120,
        completedAt: t0 + 600,
      },
    });
  });

  void it('tracks auto trigger, ignores cancelled compactions, subagents, and micro_compaction.apply', () => {
    const state = createEmptyWireState();
    const t0 = 1_796_038_400_000;

    applyWireRecord(state, { type: 'full_compaction.begin', agentId: 'main', source: 'auto', time: t0 });
    applyWireRecord(state, {
      type: 'context.apply_compaction',
      agentId: 'main',
      tokensBefore: 220_000,
      tokensAfter: 55_000,
      count: 64,
      time: t0 + 100,
    });
    applyWireRecord(state, { type: 'full_compaction.complete', agentId: 'main', time: t0 + 200 });

    applyWireRecord(state, { type: 'full_compaction.begin', agentId: 'main', source: 'auto', time: t0 + 300 });
    assert.equal(state.compacting, true);
    applyWireRecord(state, { type: 'full_compaction.cancel', agentId: 'main', time: t0 + 400 });
    assert.equal(state.compacting, false);

    applyWireRecord(
      state,
      { type: 'full_compaction.begin', agentId: 'sub-1', source: 'auto', time: t0 + 500 },
      'sub-1',
    );
    applyWireRecord(
      state,
      {
        type: 'context.apply_compaction',
        agentId: 'sub-1',
        tokensBefore: 90_000,
        tokensAfter: 10_000,
        count: 10,
        time: t0 + 550,
      },
      'sub-1',
    );
    applyWireRecord(state, { type: 'full_compaction.complete', agentId: 'sub-1', time: t0 + 600 }, 'sub-1');
    applyWireRecord(state, { type: 'micro_compaction.apply', agentId: 'main', count: 5, time: t0 + 650 });

    const metrics = finalizeSessionMetrics(state, { sessionId: 'ses-auto' });
    assert.equal(metrics.compacting, false);
    assert.deepEqual(metrics.compaction, {
      count: 1,
      last: {
        trigger: 'auto',
        tokensBefore: 220_000,
        tokensAfter: 55_000,
        compactedMessages: 64,
        completedAt: t0 + 200,
      },
    });
  });

  void it('ignores standalone context.apply_compaction without an active begin', () => {
    const state = createEmptyWireState();
    const t0 = 1_796_038_400_000;
    applyWireRecord(state, {
      type: 'context.apply_compaction',
      agentId: 'main',
      tokensBefore: 180_000,
      tokensAfter: 32_000,
      count: 42,
      time: t0,
    });
    applyWireRecord(state, { type: 'full_compaction.cancel', agentId: 'main', time: t0 + 50 });
    assert.deepEqual(finalizeSessionMetrics(state, { sessionId: 'ses-standalone' }).compaction, {
      count: 0,
      last: null,
    });
  });

  void it('clears compacting on begin -> complete without apply_compaction and does not increment count', () => {
    const state = createEmptyWireState();
    const t0 = 1_796_038_400_000;
    applyWireRecord(state, { type: 'full_compaction.begin', agentId: 'main', source: 'auto', time: t0 });
    assert.equal(state.compacting, true);
    applyWireRecord(state, { type: 'full_compaction.complete', agentId: 'main', time: t0 + 100 });
    assert.equal(state.compacting, false);
    assert.deepEqual(finalizeSessionMetrics(state, { sessionId: 'ses-unapplied' }).compaction, {
      count: 0,
      last: null,
    });
  });

  void it('ignores stray apply_compaction before a valid begin -> apply -> complete cycle', () => {
    const state = createEmptyWireState();
    const t0 = 1_796_038_400_000;
    applyWireRecord(state, {
      type: 'context.apply_compaction',
      agentId: 'main',
      tokensBefore: 150_000,
      tokensAfter: 30_000,
      count: 20,
      time: t0,
    });
    applyWireRecord(state, { type: 'full_compaction.begin', agentId: 'main', source: 'manual', time: t0 + 50 });
    applyWireRecord(state, {
      type: 'context.apply_compaction',
      agentId: 'main',
      tokensBefore: 180_000,
      tokensAfter: 32_000,
      count: 42,
      time: t0 + 150,
    });
    applyWireRecord(state, { type: 'full_compaction.complete', agentId: 'main', time: t0 + 250 });
    assert.deepEqual(finalizeSessionMetrics(state, { sessionId: 'ses-stray' }).compaction, {
      count: 1,
      last: {
        trigger: 'manual',
        tokensBefore: 180_000,
        tokensAfter: 32_000,
        compactedMessages: 42,
        completedAt: t0 + 250,
      },
    });
  });

  void it('resets compaction count, lastCompaction, and compacting state on context.clear', () => {
    const state = createEmptyWireState();
    const t0 = 1_796_038_400_000;
    applyWireRecord(state, { type: 'full_compaction.begin', agentId: 'main', source: 'manual', time: t0 });
    applyWireRecord(state, {
      type: 'context.apply_compaction',
      agentId: 'main',
      tokensBefore: 180_000,
      tokensAfter: 32_000,
      count: 42,
      time: t0 + 100,
    });
    applyWireRecord(state, { type: 'full_compaction.complete', agentId: 'main', time: t0 + 200 });
    assert.equal(finalizeSessionMetrics(state, { sessionId: 'ses-clear' }).compaction?.count, 1);

    applyWireRecord(state, { type: 'context.clear', agentId: 'main', time: t0 + 500 });
    const cleared = finalizeSessionMetrics(state, { sessionId: 'ses-clear' });
    assert.equal(cleared.compacting, false);
    assert.deepEqual(cleared.compaction, { count: 0, last: null });
  });
});
