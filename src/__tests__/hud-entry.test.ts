import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseKimiStatusLinePayload, shouldUseColor } from '../hud-pipeline.ts';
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
});

void describe('shouldUseColor', () => {
  void it('disables color under NO_COLOR or TERM=dumb', () => {
    assert.equal(shouldUseColor({ TERM: 'xterm-256color' }), true);
    assert.equal(shouldUseColor({ NO_COLOR: '1', TERM: 'xterm-256color' }), false);
    assert.equal(shouldUseColor({ TERM: 'dumb' }), false);
  });
});
