import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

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

  void it('renders 5h and 7d quota chips and styles stale quota caches without SGR 2 dim', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const q = createPreviewQuota(now);
    const fresh = formatStatusLine(PREVIEW_PAYLOAD, { color: false, quota: q, nowMs: now });
    assert.ok(fresh.includes('5h 73%(2h14m) · 7d 74%(4d6h)'));

    const stale = formatStatusLine(PREVIEW_PAYLOAD, { color: false, quota: { ...q, stale: true }, nowMs: now });
    assert.ok(stale.includes('~5h 73%(2h14m) · 7d 74%(4d6h)'));

    const staleAnsi = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      colorMode: 'truecolor',
      quota: { ...q, stale: true },
      nowMs: now,
    });
    assert.equal(staleAnsi.includes('\x1b[2m'), false);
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
      '[K3.1 Pro ◕ high] │ ⏵⏵ YOLO │ kimi-hud git:(main) │ 5h 73%(2h14m) · 7d 74%(4d6h) │ snapshot',
    );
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
