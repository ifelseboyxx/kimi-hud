import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { QuotaSnapshot, SessionMetrics } from '../../types.ts';
import { formatInspectorReport, formatWatchPane } from '../format-inspector.ts';
import { formatSessionSnapshotMarkdown } from '../format-snapshot.ts';
import { PREVIEW_PAYLOAD } from '../format-statusline.ts';

function makeSession(overrides: Partial<SessionMetrics> = {}): SessionMetrics {
  return {
    sessionId: 'ses-qc-1',
    sessionDir: null,
    workDir: PREVIEW_PAYLOAD.cwd,
    title: null,
    modelAlias: 'kimi-code/k3.1-pro',
    thinkingEffort: 'high',
    permissionMode: 'auto',
    usage: {
      inputOther: 10_000,
      output: 2_000,
      inputCacheRead: 40_000,
      inputCacheCreation: 0,
      totalInput: 50_000,
      totalTokens: 52_000,
      cacheHitRate: 0.8,
    },
    cost: null,
    perf: {
      lastTtftMs: 400,
      avgTtftMs: 400,
      lastThroughputTokPerSec: 70,
      avgThroughputTokPerSec: 70,
      lastTurnDurationMs: 2_000,
      totalTurnDurationMs: 2_000,
      turnCount: 1,
      sampleCount: 1,
    },
    contextTokens: 110_000,
    compacting: false,
    compaction: {
      count: 2,
      last: {
        trigger: 'manual',
        tokensBefore: 264_000,
        tokensAfter: 40_000,
        compactedMessages: 120,
        completedAt: 1_796_038_400_000,
      },
    },
    turnActive: false,
    retryingAttempt: null,
    lastError: null,
    swarmMode: false,
    towerMode: false,
    activeTools: [],
    recentTools: [],
    toolCallCount: 1,
    skills: [],
    mcps: [],
    agentsMdFiles: [],
    subagents: [],
    todos: { total: 0, done: 0, inProgress: 0, pending: 0, activeTitle: null, items: [] },
    pendingApprovals: [],
    backgroundTasks: [],
    wireFilesScanned: 1,
    updatedAt: 1_796_038_400_000,
    ...overrides,
  };
}

void describe('inspector, watch, and snapshot monthly quota & compaction rendering', () => {
  void it('renders monthly quota breakdown, Extra Usage, and compaction details in inspector and watch', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const quota: QuotaSnapshot = {
      fiveHour: {
        limit: 1_000_000,
        used: 270_000,
        remaining: 730_000,
        remainingPct: 73,
        resetAtMs: now + (2 * 60 + 14) * 60_000,
        basis: 'ratio',
      },
      weekly: null,
      monthly: {
        limit: 1_000_000,
        used: 260_000,
        remaining: 740_000,
        remainingPct: 74,
        resetAtMs: now + 15 * 24 * 3_600_000,
        basis: 'ratio',
      },
      monthlyCode: {
        limit: 1_000_000,
        used: 200_000,
        remaining: 800_000,
        remainingPct: 80,
        resetAtMs: now + 15 * 24 * 3_600_000,
        basis: 'ratio',
      },
      extraUsage: {
        balanceCents: 250,
        totalCents: 500,
        monthlyChargeLimitEnabled: true,
        monthlyChargeLimitCents: 2000,
        monthlyUsedCents: 150,
        currency: 'USD',
      },
      collectedAt: now,
      source: 'api',
    };

    const report = formatInspectorReport(
      { session: makeSession(), git: null, quota, cwd: PREVIEW_PAYLOAD.cwd, nowMs: now },
      { color: false, sections: ['context', 'quota'] },
    );
    assert.ok(report.includes('cmp:2 (264k -> 40k manual)'));
    assert.ok(report.includes('Quota    5h: 73% left (2h14m) | 1m: 74% left (15d)'));
    assert.ok(report.includes('kimi 6% · code 20%'));
    assert.ok(report.includes('Extra: $2.50 left · month $1.50/$20.00'));

    const watchOut = formatWatchPane(
      { session: makeSession(), git: null, quota, cwd: PREVIEW_PAYLOAD.cwd, nowMs: now },
      { color: false, columns: 88, preset: 'full' },
    );
    assert.ok(watchOut.includes('cmp:2 (264k -> 40k manual)'));
    assert.ok(watchOut.includes('kimi 6% · code 20%'));
    assert.ok(watchOut.includes('Extra: $2.50 left · month $1.50/$20.00'));

    const bareReport = formatInspectorReport(
      { session: makeSession({ compaction: { count: 3, last: null } }), git: null, cwd: PREVIEW_PAYLOAD.cwd },
      { color: false, sections: ['context'] },
    );
    assert.ok(bareReport.includes('cmp:3'));
    assert.equal(bareReport.includes('cmp:3 ('), false);

    const zeroReport = formatInspectorReport(
      { session: makeSession({ compaction: { count: 0, last: null } }), git: null, cwd: PREVIEW_PAYLOAD.cwd },
      { color: false, sections: ['context'] },
    );
    assert.equal(zeroReport.includes('cmp:'), false);
  });

  void it('renders Plan Quota ratio/count windows, monthly breakdown, Extra Usage, and Compactions in Markdown snapshot', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const quota: QuotaSnapshot = {
      fiveHour: {
        limit: 1_000_000,
        used: 270_000,
        remaining: 730_000,
        remainingPct: 73,
        resetAtMs: now + (2 * 60 + 14) * 60_000,
        basis: 'ratio',
      },
      weekly: {
        limit: 100,
        used: 26,
        remaining: 74,
        remainingPct: 74,
        resetAtMs: now + 4 * 24 * 3_600_000,
      },
      monthly: {
        limit: 1_000_000,
        used: 260_000,
        remaining: 740_000,
        remainingPct: 74,
        resetAtMs: now + 15 * 24 * 3_600_000,
        basis: 'ratio',
      },
      monthlyCode: {
        limit: 1_000_000,
        used: 200_000,
        remaining: 800_000,
        remainingPct: 80,
        resetAtMs: now + 15 * 24 * 3_600_000,
        basis: 'ratio',
      },
      extraUsage: {
        balanceCents: 1250,
        totalCents: 2000,
        monthlyChargeLimitEnabled: false,
        monthlyChargeLimitCents: 0,
        monthlyUsedCents: 750,
        currency: 'CNY',
      },
      collectedAt: now,
      source: 'api',
    };

    const md = formatSessionSnapshotMarkdown({
      payload: PREVIEW_PAYLOAD,
      session: makeSession(),
      git: null,
      quota,
      nowMs: now,
    });
    assert.ok(md.includes('- **Compactions**: 2 (last: 264k -> 40k, manual)'));
    assert.ok(md.includes('## Plan Quota\n'));
    assert.ok(md.includes('- **5h Rolling Window**: 73% left (27% used, resets in 2h14m)'));
    assert.ok(md.includes('- **7d Weekly Window**: 74% left (26 / 100 used, resets in 4d)'));
    assert.ok(md.includes('- **Monthly Window**: 74% left (26% used, resets in 15d)'));
    assert.ok(md.includes('- **Monthly Breakdown**: kimi 6% · code 20%'));
    assert.ok(md.includes('- **Extra Usage**: ¥12.50 / ¥20.00 remaining (¥7.50 used this month)'));

    const mdZero = formatSessionSnapshotMarkdown({
      payload: PREVIEW_PAYLOAD,
      session: makeSession({ compaction: { count: 0, last: null } }),
      git: null,
      nowMs: now,
    });
    assert.equal(mdZero.includes('**Compactions**'), false);
  });

  void it('keeps sub-1% ratio usage consistent and omits zero-cap Extra Usage limits', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const quota: QuotaSnapshot = {
      fiveHour: null,
      weekly: null,
      monthly: {
        limit: 1_000_000,
        used: 999_999,
        remaining: 1,
        remainingPct: 1,
        resetAtMs: now + 3 * 24 * 3_600_000,
        basis: 'ratio',
      },
      extraUsage: {
        balanceCents: 500,
        totalCents: 1000,
        monthlyChargeLimitEnabled: true,
        monthlyChargeLimitCents: 0,
        monthlyUsedCents: 120,
        currency: 'USD',
      },
      collectedAt: now,
      source: 'api',
    };

    const md = formatSessionSnapshotMarkdown({ payload: PREVIEW_PAYLOAD, session: null, git: null, quota, nowMs: now });
    assert.ok(md.includes('- **Monthly Window**: <1% left (99% used, resets in 3d)'));
    assert.ok(md.includes('- **Extra Usage**: $5.00 / $10.00 remaining ($1.20 used this month)'));

    const report = formatInspectorReport(
      { session: null, git: null, quota, cwd: PREVIEW_PAYLOAD.cwd, nowMs: now },
      { color: false, sections: ['quota'] },
    );
    assert.ok(report.includes('Extra: $5.00 left · month $1.20'));
    assert.equal(report.includes('/$0.00'), false);
  });
});
