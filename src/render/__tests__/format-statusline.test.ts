import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { stripAnsi } from '../ansi.ts';
import { createPreviewQuota, formatStatusLine, PREVIEW_PAYLOAD } from '../format-statusline.ts';

void describe('formatStatusLine', () => {
  void it('renders a single line with mode, model, workspace, and git branch without context by default', () => {
    const line = formatStatusLine(PREVIEW_PAYLOAD, { color: false });
    assert.equal(line, 'auto | [K3] | kimi-hud git:(main)');
    assert.equal(line.includes('\n'), false);
    assert.equal(line.includes('\r'), false);
  });

  void it('includes compact context only when explicitly requested', () => {
    const line = formatStatusLine(PREVIEW_PAYLOAD, { color: false, includeContext: true });
    assert.equal(line, 'auto | [K3] | kimi-hud git:(main) | Ctx 42%');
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
    assert.equal(poisoned, 'auto | [K3 INJECTED] | kimi-hud git:(feat/main second)');
  });

  void it('emits OSC 8 snapshot link only for file:/// URLs when color is enabled', () => {
    const withFileLink = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      snapshotUrl: 'file:///tmp/kimi_hud_snapshot.md',
    });
    assert.equal(withFileLink.includes('\x1b]8;;file:///tmp/kimi_hud_snapshot.md\x1b\\'), true);
    assert.equal(stripAnsi(withFileLink), 'auto | [K3] | kimi-hud git:(main) | snapshot');

    const withHttpLink = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      snapshotUrl: 'https://example.test/evil',
    });
    assert.equal(stripAnsi(withHttpLink), 'auto | [K3] | kimi-hud git:(main)');
  });

  void it('renders 5h and 7d quota chips and dims stale quota caches cleanly', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const q = createPreviewQuota(now);
    const fresh = formatStatusLine(PREVIEW_PAYLOAD, { color: false, quota: q, nowMs: now });
    assert.ok(fresh.includes('5h 73%(2h14m) · 7d 74%(4d6h)'));

    const stale = formatStatusLine(PREVIEW_PAYLOAD, { color: false, quota: { ...q, stale: true }, nowMs: now });
    assert.ok(stale.includes('~5h 73%(2h14m) · 7d 74%(4d6h)'));
  });

  void it('renders thinkingEffort fallback when session is null and respects payload > fallback precedence', () => {
    const fallbackLine = formatStatusLine(
      { ...PREVIEW_PAYLOAD, model: 'K3.1 Pro Highspeed 2x Usage Cost', sessionId: '' },
      { color: false, thinkingEffort: 'high' },
    );
    assert.ok(fallbackLine.includes('[K3.1 Pro Highspeed 2x Usage Cost] high'));

    const standalone = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      thinkingEffort: 'max',
      config: { preset: 'minimal', segments: ['thinking'] },
    });
    assert.equal(standalone, 'think:max');

    const stdinWins = formatStatusLine(
      { ...PREVIEW_PAYLOAD, thinkingEffort: 'xhigh' },
      { color: false, thinkingEffort: 'high' },
    );
    assert.ok(stdinWins.includes('[K3] xhigh'));
  });

  void it('sanitizes ANSI escapes and newlines in thinkingEffort', () => {
    const sanitized = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      thinkingEffort: 'high\x1b[31m\nBAD',
    });
    assert.equal(sanitized.includes('\n'), false);
    assert.equal(sanitized.includes('\x1b'), false);
    assert.ok(sanitized.includes('[K3] high BAD'));
  });
});
