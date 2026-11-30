import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { SessionMetrics } from '../../types.ts';
import {
  computeElapsedMs,
  formatDurationMs,
  MAX_SAFE_TIMESTAMP_MS,
  MAX_SINGLE_DURATION_MS,
  resolveExecutionDurationSummary,
  sanitizeDurationMs,
  sanitizeTimestampMs,
} from '../duration.ts';

void describe('duration formatting and elapsed calculation', () => {
  void it('formats durations monotonically across ms, s, m, h, and d boundaries without overflow', () => {
    assert.equal(formatDurationMs(0), '0ms');
    assert.equal(formatDurationMs(-50), '0ms');
    assert.equal(formatDurationMs(Number.NaN), '0ms');
    assert.equal(formatDurationMs(42), '42ms');
    assert.equal(formatDurationMs(999), '999ms');
    assert.equal(formatDurationMs(999.6), '1.0s');
    assert.equal(formatDurationMs(1_000), '1.0s');
    assert.equal(formatDurationMs(3_800), '3.8s');
    assert.equal(formatDurationMs(9_949), '9.9s');
    assert.equal(formatDurationMs(9_950), '10s');
    assert.equal(formatDurationMs(59_499), '59s');
    assert.equal(formatDurationMs(59_500), '1m');
    assert.equal(formatDurationMs(65_000), '1m05s');
    assert.equal(formatDurationMs(1_002_066), '16m42s');
    assert.equal(formatDurationMs(3_599_499), '59m59s');
    assert.equal(formatDurationMs(3_599_500), '1h');
    assert.equal(formatDurationMs(4_170_512), '1h09m');
    assert.equal(formatDurationMs(86_399_600), '1d');
    assert.equal(formatDurationMs(90_000_000), '1d1h');
  });

  void it('sanitizes inbound durations within safe single-turn bounds', () => {
    assert.equal(sanitizeDurationMs(4_200.4), 4_200);
    assert.equal(sanitizeDurationMs(0), 0);
    assert.equal(sanitizeDurationMs(MAX_SINGLE_DURATION_MS), MAX_SINGLE_DURATION_MS);
    assert.equal(sanitizeDurationMs(MAX_SINGLE_DURATION_MS + 1), null);
    assert.equal(sanitizeDurationMs(Number.MAX_VALUE), null);
    assert.equal(sanitizeDurationMs(Number.POSITIVE_INFINITY), null);
    assert.equal(sanitizeDurationMs(-1), null);
  });

  void it('computes completed and live elapsed time while rejecting mixed scales and oversized intervals', () => {
    const baseEpoch = 1_796_038_395_000;

    // Positive controls: same-scale epoch-ms and relative timestamps succeed.
    assert.equal(computeElapsedMs(baseEpoch, baseEpoch + 4_200), 4_200);
    assert.equal(computeElapsedMs(baseEpoch, null, baseEpoch + 14_500), 14_500);
    assert.equal(computeElapsedMs(1_000, 5_200), 4_200);
    assert.equal(computeElapsedMs(1_000, null, 2_500), 1_500);

    // Minor negative clock skew clamps to 0; large future timestamps return null.
    assert.equal(computeElapsedMs(baseEpoch, null, baseEpoch - 1_500), 0);
    assert.equal(computeElapsedMs(baseEpoch, null, baseEpoch - 10_000), null);

    // Mixed epoch vs relative scales are rejected for both active and completed intervals.
    assert.equal(computeElapsedMs(1_000, null, baseEpoch), null);
    assert.equal(computeElapsedMs(baseEpoch, null, 2_000), null);
    assert.equal(computeElapsedMs(1_000, baseEpoch), null);

    // Oversized intervals (> 1 year), unsafe endpoints (> MAX_SAFE_TIMESTAMP_MS), and invalid bounds return null.
    assert.equal(computeElapsedMs(baseEpoch, baseEpoch), 0);
    assert.equal(sanitizeTimestampMs(baseEpoch + 0.5), baseEpoch + 0.5);
    assert.equal(sanitizeTimestampMs(MAX_SAFE_TIMESTAMP_MS + 1), null);
    assert.equal(computeElapsedMs(1e20, 1e20), null);
    assert.equal(computeElapsedMs(1e20, null, 1e20), null);
    assert.equal(computeElapsedMs(baseEpoch, baseEpoch + MAX_SINGLE_DURATION_MS + 10), null);
    assert.equal(computeElapsedMs(baseEpoch, null, baseEpoch + MAX_SINGLE_DURATION_MS + 10), null);
    assert.equal(computeElapsedMs(null, baseEpoch, baseEpoch), null);
    assert.equal(computeElapsedMs(baseEpoch + 100, baseEpoch), null);
    assert.equal(computeElapsedMs(-1, null, baseEpoch), null);
    assert.equal(computeElapsedMs(baseEpoch, null), null);
  });

  void it('resolves shared execution duration summary consistently for legacy and active sessions', () => {
    const base: SessionMetrics = {
      sessionId: 'ses-legacy',
      sessionDir: null,
      workDir: null,
      title: null,
      modelAlias: null,
      thinkingEffort: null,
      permissionMode: null,
      usage: {
        inputOther: 0,
        output: 0,
        inputCacheRead: 0,
        inputCacheCreation: 0,
        totalInput: 0,
        totalTokens: 0,
        cacheHitRate: null,
      },
      cost: null,
      perf: {
        lastTtftMs: null,
        avgTtftMs: null,
        lastThroughputTokPerSec: null,
        avgThroughputTokPerSec: null,
        lastTurnDurationMs: 4_200,
        sampleCount: 0,
      },
      contextTokens: null,
      compacting: false,
      turnActive: true,
      retryingAttempt: null,
      lastError: null,
      swarmMode: false,
      towerMode: false,
      activeTools: [],
      recentTools: [],
      toolCallCount: 0,
      skills: [],
      mcps: [],
      agentsMdFiles: [],
      subagents: [],
      todos: { total: 0, done: 0, inProgress: 0, pending: 0, activeTitle: null, items: [] },
      pendingApprovals: [],
      backgroundTasks: [],
      wireFilesScanned: 0,
      updatedAt: null,
    };

    const legacySummary = resolveExecutionDurationSummary(base, 1_796_038_500_000);
    assert.equal(legacySummary.turnActive, true);
    assert.equal(legacySummary.activeTurnMs, null);
    assert.equal(legacySummary.lastTurnMs, 4_200);
    assert.equal(legacySummary.totalCompletedMs, 0);
    assert.equal(legacySummary.completedTurnCount, 0);
  });
});
