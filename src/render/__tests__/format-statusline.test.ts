import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { QuotaSnapshot, SessionMetrics } from '../../types.ts';
import { stripAnsi } from '../ansi.ts';
import { createPreviewQuota, formatStatusLine, PREVIEW_PAYLOAD } from '../format-statusline.ts';

void describe('formatStatusLine', () => {
  void it('renders a single line with model, mode, workspace, and git branch without context by default', () => {
    const line = formatStatusLine(PREVIEW_PAYLOAD, { color: false });
    assert.equal(line, '[K3] │ ⏵ auto │ kimi-hud git:(main)');
    assert.equal(line.includes('\n'), false);
    assert.equal(line.includes('\r'), false);
  });

  void it('includes compact context only when explicitly requested', () => {
    const line = formatStatusLine(PREVIEW_PAYLOAD, { color: false, includeContext: true });
    assert.equal(line, '[K3] │ ⏵ auto │ kimi-hud git:(main) │ Ctx 42%');
  });

  void it('strips ANSI escapes, control chars, and newlines from untrusted fields', () => {
    const baseline = formatStatusLine(PREVIEW_PAYLOAD, { color: false });
    assert.equal(baseline.includes('[K3]'), true);

    const poisoned = formatStatusLine(
      {
        ...PREVIEW_PAYLOAD,
        model: 'K3\x1b[31m\nINJECTED',
        gitBranch: 'feat/\u202emain\r\nsecond',
      },
      { color: false },
    );
    assert.equal(poisoned.includes('\n'), false);
    assert.equal(poisoned.includes('\r'), false);
    assert.equal(poisoned.includes('\x1b'), false);
    assert.equal(poisoned.includes('\u202e'), false);
    assert.equal(poisoned, '[K3 INJECTED] │ ⏵ auto │ kimi-hud git:(feat/main second)');
  });

  void it('emits OSC 8 snapshot link only for file:/// URLs when color is enabled', () => {
    const withFileLink = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      snapshotUrl: 'file:///tmp/kimi_hud_snapshot.md',
    });
    assert.equal(withFileLink.includes('\x1b]8;;file:///tmp/kimi_hud_snapshot.md\x1b\\'), true);
    assert.equal(stripAnsi(withFileLink), '[K3] │ ⏵ auto │ kimi-hud git:(main) │ snapshot');

    const withHttpLink = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      snapshotUrl: 'https://example.test/evil',
    });
    assert.equal(stripAnsi(withHttpLink), '[K3] │ ⏵ auto │ kimi-hud git:(main)');
  });

  void it('renders 5h and 1m quota chips (plus legacy 7d) and styles stale quota caches without SGR 2 dim', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const q = createPreviewQuota(now);
    const fresh = formatStatusLine(PREVIEW_PAYLOAD, { color: false, quota: q, nowMs: now });
    assert.ok(fresh.includes('5h 73%(2h14m) · 1m 74%(15d)'));

    const stale = formatStatusLine(PREVIEW_PAYLOAD, { color: false, quota: { ...q, stale: true }, nowMs: now });
    assert.ok(stale.includes('~5h 73%(2h14m) · 1m 74%(15d)'));

    const staleAnsi = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      colorMode: 'truecolor',
      quota: { ...q, stale: true },
      nowMs: now,
    });
    assert.equal(staleAnsi.includes('\x1b[2m'), false);

    const allThree: QuotaSnapshot = {
      ...q,
      weekly: {
        limit: 100,
        used: 30,
        remaining: 70,
        remainingPct: 70,
        resetAtMs: now + 36 * 3_600_000,
      },
    };
    const allLine = formatStatusLine(PREVIEW_PAYLOAD, { color: false, quota: allThree, nowMs: now });
    assert.ok(allLine.includes('5h 73%(2h14m) · 7d 70%(1d12h) · 1m 74%(15d)'));
  });

  void it('renders thinkingEffort inside model brackets with solid effort colors and respects payload > fallback precedence', () => {
    const fallbackLine = formatStatusLine(
      { ...PREVIEW_PAYLOAD, model: 'K3.1 Pro Highspeed 2x Usage Cost', sessionId: '' },
      { color: false, thinkingEffort: 'high' },
    );
    assert.ok(fallbackLine.includes('[K3.1 Pro Highspeed 2x Usage Cost ◕ high]'));

    const standalone = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      thinkingEffort: 'max',
      config: { preset: 'minimal', segments: ['thinking'] },
    });
    assert.equal(standalone, '✦ max');

    const stdinWins = formatStatusLine(
      { ...PREVIEW_PAYLOAD, thinkingEffort: 'xhigh' },
      { color: false, thinkingEffort: 'high' },
    );
    assert.ok(stdinWins.includes('[K3 ● xhigh]'));

    const ultra = formatStatusLine(PREVIEW_PAYLOAD, { color: false, thinkingEffort: 'ultra' });
    assert.ok(ultra.includes('[K3 ✦ ultra]'));
  });

  void it('uses crisp solid TrueColor/bright ANSI16 palette with distinct solid colors per thinking tier and zero SGR 2 dim', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const highTc = formatStatusLine(
      { ...PREVIEW_PAYLOAD, model: 'K3.1 Pro', permissionMode: 'yolo' },
      {
        color: true,
        colorMode: 'truecolor',
        thinkingEffort: 'high',
        quota: createPreviewQuota(now),
        snapshotUrl: 'file:///tmp/kimi_hud_snapshot.md',
        nowMs: now,
      },
    );
    const maxTc = formatStatusLine(
      { ...PREVIEW_PAYLOAD, model: 'K3.1 Pro', permissionMode: 'manual' },
      { color: true, colorMode: 'truecolor', thinkingEffort: 'max' },
    );
    const mediumTc = formatStatusLine(
      { ...PREVIEW_PAYLOAD, model: 'K3.1 Pro', permissionMode: 'manual' },
      { color: true, colorMode: 'truecolor', thinkingEffort: 'medium' },
    );
    const lowTc = formatStatusLine(
      { ...PREVIEW_PAYLOAD, model: 'K3.1 Pro', permissionMode: 'manual' },
      { color: true, colorMode: 'truecolor', thinkingEffort: 'low' },
    );
    const highAnsi16 = formatStatusLine(
      { ...PREVIEW_PAYLOAD, model: 'K3.1 Pro', permissionMode: 'manual' },
      { color: true, colorMode: 'ansi16', thinkingEffort: 'high' },
    );

    // Zero SGR 2 dim and zero SGR 0 full reset (closes fg with 39m so host chalk.hex(colors.text) composes cleanly).
    for (const out of [highTc, maxTc, mediumTc, lowTc, highAnsi16]) {
      assert.equal(out.includes('\x1b[2m'), false);
      assert.equal(out.includes('\x1b[0m'), false);
      assert.equal(out.includes('\x1b[48;'), false);
    }

    // Distinct solid TrueColor per thinking tier (yellow high, magenta max, cyan medium, gray low).
    assert.ok(highTc.includes('\x1b[38;2;250;204;21m◕ high\x1b[39m'));
    assert.ok(maxTc.includes('\x1b[38;2;192;132;252m✦ max\x1b[39m'));
    assert.ok(mediumTc.includes('\x1b[38;2;56;189;248m◑ medium\x1b[39m'));
    assert.ok(lowTc.includes('\x1b[38;2;148;163;184m◔ low\x1b[39m'));

    // Bright ANSI16 fallback (96/93/90) instead of dark ANSI 30-37.
    assert.ok(highAnsi16.includes('\x1b[96mK3.1 Pro\x1b[39m'));
    assert.ok(highAnsi16.includes('\x1b[93m◕ high\x1b[39m'));

    // YOLO badge and unified plain text layout match codex-hud style.
    assert.equal(
      stripAnsi(highTc),
      '[K3.1 Pro ◕ high] │ ⏵⏵ YOLO │ kimi-hud git:(main) │ 5h 73%(2h14m) · 1m 74%(15d) │ snapshot',
    );
  });

  void it('hides cmp:N at 0, renders cmp:N at >=1 across non-minimal presets, and preserves compacting in alerts', () => {
    const baseSession: SessionMetrics = {
      sessionId: 'ses-cmp-sl',
      sessionDir: null,
      workDir: PREVIEW_PAYLOAD.cwd,
      title: null,
      modelAlias: 'kimi-code/k3.1-pro',
      thinkingEffort: null,
      permissionMode: 'auto',
      usage: {
        inputOther: 1000,
        output: 200,
        inputCacheRead: 2000,
        inputCacheCreation: 0,
        totalInput: 3000,
        totalTokens: 3200,
        cacheHitRate: 2 / 3,
      },
      cost: null,
      perf: {
        lastTtftMs: null,
        avgTtftMs: null,
        lastThroughputTokPerSec: null,
        avgThroughputTokPerSec: null,
        lastTurnDurationMs: null,
        sampleCount: 0,
      },
      contextTokens: null,
      compacting: false,
      compaction: { count: 0, last: null },
      turnActive: false,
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
      wireFilesScanned: 1,
      updatedAt: null,
    };

    const zeroLine = formatStatusLine(PREVIEW_PAYLOAD, { color: false, session: baseSession });
    assert.equal(zeroLine.includes('cmp:'), false);

    const compactedSession: SessionMetrics = {
      ...baseSession,
      compacting: true,
      compaction: {
        count: 2,
        last: {
          trigger: 'manual',
          tokensBefore: 264_000,
          tokensAfter: 40_000,
          compactedMessages: 120,
          completedAt: 1000,
        },
      },
    };
    const balancedLine = formatStatusLine(PREVIEW_PAYLOAD, { color: false, session: compactedSession });
    assert.ok(balancedLine.includes('compacting'));
    assert.ok(balancedLine.includes('cmp:2'));
    assert.ok(balancedLine.indexOf('cache 67%') < balancedLine.indexOf('cmp:2'));

    const disabledLine = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      session: compactedSession,
      config: { preset: 'balanced', disabledSegments: ['compactions'] },
    });
    assert.equal(disabledLine.includes('cmp:'), false);
    assert.ok(disabledLine.includes('compacting'));

    const minimalLine = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      session: compactedSession,
      config: { preset: 'minimal' },
    });
    assert.equal(minimalLine.includes('cmp:'), false);
  });

  void it('sanitizes ANSI escapes and newlines in thinkingEffort', () => {
    const sanitized = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      thinkingEffort: 'high\x1b[31m\nBAD',
    });
    assert.equal(sanitized.includes('\n'), false);
    assert.equal(sanitized.includes('\x1b'), false);
    assert.ok(sanitized.includes('[K3 ◑ high BAD]'));
  });
});
