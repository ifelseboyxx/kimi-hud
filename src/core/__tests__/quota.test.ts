import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  formatQuotaRemainingPct,
  formatResetCountdown,
  isAllowedOfficialUsagesUrl,
  parseUsagesApiResponse,
  resolveOfficialKimiUsagesUrl,
} from '../quota.ts';

void describe('quota core parser and allowlist', () => {
  void it('parses official Kimi Code /coding/v1/usages response with 5h rolling and 7d weekly windows', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const raw = {
      usage: {
        limit: '100',
        used: '26',
        remaining: '74',
        resetTime: '2026-12-02T16:00:00Z',
      },
      limits: [
        {
          window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
          detail: {
            limit: '100',
            used: '27',
            remaining: '73',
            resetTime: '2026-11-28T12:14:00Z',
          },
        },
      ],
    };

    const snap = parseUsagesApiResponse(raw, now, 'api');
    assert.notEqual(snap, null);
    assert.equal(snap?.fiveHour?.remainingPct, 73);
    assert.equal(snap?.weekly?.remainingPct, 74);
    assert.equal(formatResetCountdown(snap?.fiveHour?.resetAtMs ?? null, now), '2h14m');
    assert.equal(formatResetCountdown(snap?.weekly?.resetAtMs ?? null, now), '4d6h');
  });

  void it('preserves <1%, 0%, 99%, and 100% percentage edge fidelity', () => {
    assert.equal(
      formatQuotaRemainingPct({ limit: 1000, used: 996, remaining: 4, remainingPct: 1, resetAtMs: null }),
      '<1%',
    );
    assert.equal(
      formatQuotaRemainingPct({ limit: 1000, used: 1000, remaining: 0, remainingPct: 0, resetAtMs: null }),
      '0%',
    );
    assert.equal(
      formatQuotaRemainingPct({ limit: 1000, used: 1, remaining: 999, remainingPct: 99, resetAtMs: null }),
      '99%',
    );
    assert.equal(
      formatQuotaRemainingPct({ limit: 1000, used: 0, remaining: 1000, remainingPct: 100, resetAtMs: null }),
      '100%',
    );
  });

  void it('enforces strict official HTTPS host allowlist after verifying valid official URLs succeed', () => {
    assert.equal(
      resolveOfficialKimiUsagesUrl('https://api.kimi.com/coding/v1'),
      'https://api.kimi.com/coding/v1/usages',
    );
    assert.equal(resolveOfficialKimiUsagesUrl('https://api.kimi.ai/coding/v1'), 'https://api.kimi.ai/coding/v1/usages');
    assert.equal(isAllowedOfficialUsagesUrl('https://api.kimi.com/coding/v1/usages'), true);

    assert.equal(resolveOfficialKimiUsagesUrl('http://api.kimi.com/coding/v1'), null);
    assert.equal(resolveOfficialKimiUsagesUrl('https://evil.example/coding/v1'), null);
    assert.equal(resolveOfficialKimiUsagesUrl('https://api.kimi.com.evil.test/coding/v1'), null);
    assert.equal(resolveOfficialKimiUsagesUrl('https://user:pass@api.kimi.com/coding/v1'), null);
    assert.equal(resolveOfficialKimiUsagesUrl('https://api.kimi.com:8443/coding/v1'), null);
    assert.equal(isAllowedOfficialUsagesUrl('https://api.kimi.com/other'), false);
  });
});
