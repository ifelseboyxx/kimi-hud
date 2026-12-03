import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseKimiStatusLinePayload, resolveColorMode, shouldUseColor } from '../hud-pipeline.ts';
import { PREVIEW_PAYLOAD } from '../render/format-statusline.ts';

void describe('parseKimiStatusLinePayload', () => {
  void it('parses a valid Kimi Code StatusLinePayload', () => {
    const parsed = parseKimiStatusLinePayload(PREVIEW_PAYLOAD);
    assert.deepEqual(parsed, PREVIEW_PAYLOAD);
  });

  void it('rejects non-object and empty payloads after confirming valid baseline succeeds', () => {
    assert.notEqual(parseKimiStatusLinePayload(PREVIEW_PAYLOAD), null);
    assert.equal(parseKimiStatusLinePayload(null), null);
    assert.equal(parseKimiStatusLinePayload(['array']), null);
    assert.equal(parseKimiStatusLinePayload({}), null);
  });

  void it('strips prototype pollution keys without throwing', () => {
    const raw = JSON.parse('{"__proto__":{"polluted":true},"model":"K3","cwd":"/tmp/app","sessionId":"s1"}') as unknown;
    const parsed = parseKimiStatusLinePayload(raw);
    assert.notEqual(parsed, null);
    assert.equal(parsed?.model, 'K3');
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });

  void it('parses optional thinkingEffort and legacy thinkingLevel from stdin payload', () => {
    const direct = parseKimiStatusLinePayload({ ...PREVIEW_PAYLOAD, thinkingEffort: ' max ' });
    assert.equal(direct?.thinkingEffort, 'max');

    const legacy = parseKimiStatusLinePayload({ ...PREVIEW_PAYLOAD, thinkingLevel: 'high' });
    assert.equal(legacy?.thinkingEffort, 'high');

    const blank = parseKimiStatusLinePayload({ ...PREVIEW_PAYLOAD, thinkingEffort: '   ' });
    assert.equal(blank?.thinkingEffort, undefined);

    const blankWithLegacy = parseKimiStatusLinePayload({
      ...PREVIEW_PAYLOAD,
      thinkingEffort: '',
      thinkingLevel: 'high',
    });
    assert.equal(blankWithLegacy?.thinkingEffort, 'high');

    const oversized = parseKimiStatusLinePayload({
      ...PREVIEW_PAYLOAD,
      thinkingEffort: 'z'.repeat(80),
    });
    assert.equal(oversized?.thinkingEffort, 'z'.repeat(32));
  });
});

void describe('shouldUseColor and resolveColorMode', () => {
  void it('disables color under NO_COLOR or TERM=dumb and detects truecolor vs ansi16', () => {
    assert.equal(shouldUseColor({ TERM: 'xterm-256color' }), true);
    assert.equal(shouldUseColor({ NO_COLOR: '1', TERM: 'xterm-256color' }), false);
    assert.equal(shouldUseColor({ TERM: 'dumb' }), false);

    assert.equal(resolveColorMode({ TERM: 'xterm-ghostty', COLORTERM: 'truecolor' }), 'truecolor');
    assert.equal(resolveColorMode({ TERM: 'xterm-256color', COLORTERM: '24bit' }), 'truecolor');
    assert.equal(resolveColorMode({ TERM: 'xterm-256color' }), 'ansi16');
    assert.equal(resolveColorMode({ NO_COLOR: '1', COLORTERM: 'truecolor' }), 'none');
    assert.equal(resolveColorMode({ TERM: 'dumb', COLORTERM: 'truecolor' }), 'none');
  });
});
