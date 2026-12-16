import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  computeMonthlyBreakdown,
  formatExtraUsageAmount,
  formatQuotaRemainingPct,
  formatResetCountdown,
  isAllowedOfficialUsagesUrl,
  listQuotaWindows,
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
    assert.equal(formatResetCountdown(snap?.weekly?.resetAtMs ?? null, now), '4d');
    assert.equal(snap?.monthly, null);
    assert.equal(snap?.monthlyCode, null);
    assert.equal(snap?.extraUsage, null);
  });

  void it('parses Kimi Code v2.10+ usages ratio windows, monthly breakdown, and USD boosterWallet', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const raw = {
      usages: {
        limit_5h: { used_ratio: 0.27, reset_time: '2026-11-28T12:14:00Z' },
        limit_7d: { used_ratio: '0.10', reset_time: '2026-11-29T22:00:00Z' },
        limit_month_total: { used_ratio: 0.26, reset_time: '2026-12-13T10:00:00Z' },
        limit_month_code: { used_ratio: 0.2, reset_time: '2026-12-13T10:00:00Z' },
      },
      boosterWallet: {
        balance: { type: 'BOOSTER', amount: 500_000_000, amountLeft: 250_000_000 },
        monthlyChargeLimitEnabled: true,
        monthlyChargeLimit: { priceInCents: 2000, currency: 'USD' },
        monthlyUsed: { priceInCents: 150, currency: 'USD' },
      },
    };

    const snap = parseUsagesApiResponse(raw, now, 'api');
    assert.notEqual(snap, null);
    assert.equal(snap?.fiveHour?.basis, 'ratio');
    assert.equal(snap?.fiveHour?.remainingPct, 73);
    assert.equal(snap?.weekly?.basis, 'ratio');
    assert.equal(snap?.weekly?.remainingPct, 90);
    assert.equal(snap?.monthly?.basis, 'ratio');
    assert.equal(snap?.monthly?.remainingPct, 74);
    assert.equal(snap?.monthlyCode?.basis, 'ratio');
    assert.equal(snap?.monthlyCode?.remainingPct, 80);

    const ordered = listQuotaWindows(snap!);
    assert.deepEqual(
      ordered.map((w) => [w.key, w.longLabel]),
      [
        ['5h', '5h Rolling Window'],
        ['7d', '7d Weekly Window'],
        ['1m', 'Monthly Window'],
      ],
    );

    assert.deepEqual(computeMonthlyBreakdown(snap!), { kimiUsedPct: 6, codeUsedPct: 20 });
    assert.deepEqual(snap?.extraUsage, {
      balanceCents: 250,
      totalCents: 500,
      monthlyChargeLimitEnabled: true,
      monthlyChargeLimitCents: 2000,
      monthlyUsedCents: 150,
      currency: 'USD',
    });
  });

  void it('parses CNY boosterWallet with sub-cent amountLeft floor and omitted monthly limit', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const cnySnap = parseUsagesApiResponse(
      {
        usages: { limit_month_total: { used_ratio: 0.5 } },
        boosterWallet: {
          balance: { type: 'BOOSTER', amount: 1_000_000_000, amountLeft: 400_000 },
          monthlyChargeLimitEnabled: false,
          monthlyUsed: { priceInCents: 1250, currency: 'CNY' },
        },
      },
      now,
      'api',
    );
    assert.equal(cnySnap?.extraUsage?.balanceCents, 1);
    assert.equal(cnySnap?.extraUsage?.totalCents, 1000);
    assert.equal(cnySnap?.extraUsage?.currency, 'CNY');
    assert.equal(cnySnap?.extraUsage?.monthlyUsedCents, 1250);
    assert.equal(cnySnap?.extraUsage?.monthlyChargeLimitEnabled, false);
  });

  void it('formats Extra Usage amounts and strips terminal escape sequences from currency labels', () => {
    assert.equal(formatExtraUsageAmount(1250, 'CNY'), '¥12.50');
    assert.equal(formatExtraUsageAmount(500, 'USD'), '$5.00');
    assert.equal(formatExtraUsageAmount(1250, 'EUR'), '12.50 EUR');
    assert.equal(formatExtraUsageAmount(500, 'USD\u001b]0;pwn\u0007\n\u202e'), '$5.00');
    assert.equal(formatExtraUsageAmount(500, '\u001b[31mABC\u001b[0m\nX'), '5.00 ABC X');
    assert.ok(formatExtraUsageAmount(500, 'VERYLONGCURRENCYCODE12345').length <= '5.00 '.length + 16);
  });

  void it('sanitizes invalid boosterWallet currency to USD and rejects poisoned cached extraUsage currency', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const validCached = parseUsagesApiResponse(
      {
        extraUsage: {
          balanceCents: 100,
          totalCents: 200,
          monthlyChargeLimitEnabled: false,
          monthlyChargeLimitCents: 0,
          monthlyUsedCents: 50,
          currency: 'USD',
        },
      },
      now,
      'api',
    );
    assert.equal(validCached?.extraUsage?.currency, 'USD');

    const poisonedWallet = parseUsagesApiResponse(
      {
        boosterWallet: {
          balance: { type: 'BOOSTER', amount: 200_000_000, amountLeft: 100_000_000 },
          monthlyChargeLimitEnabled: false,
          monthlyUsed: { priceInCents: 50, currency: 'USD\u001b]52;c;QQ==\u0007\n' },
        },
      },
      now,
      'api',
    );
    assert.equal(poisonedWallet?.extraUsage?.currency, 'USD');

    const poisonedCachedExtra = parseUsagesApiResponse(
      {
        extraUsage: {
          balanceCents: 100,
          totalCents: 200,
          monthlyChargeLimitEnabled: false,
          monthlyChargeLimitCents: 0,
          monthlyUsedCents: 50,
          currency: '\u001b]0;pwn\u0007',
        },
      },
      now,
      'api',
    );
    assert.equal(poisonedCachedExtra, null);
  });

  void it('rejects unsafe or non-integer cents in cached extraUsage and boosterWallet monthly fields', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const validExtra = {
      balanceCents: 250,
      totalCents: 500,
      monthlyChargeLimitEnabled: true,
      monthlyChargeLimitCents: 2000,
      monthlyUsedCents: 150,
      currency: 'USD',
    };
    assert.equal(parseUsagesApiResponse({ extraUsage: validExtra }, now, 'api')?.extraUsage?.totalCents, 500);

    assert.equal(parseUsagesApiResponse({ extraUsage: { ...validExtra, balanceCents: 1e30 } }, now, 'api'), null);
    assert.equal(parseUsagesApiResponse({ extraUsage: { ...validExtra, totalCents: 1e30 } }, now, 'api'), null);
    assert.equal(
      parseUsagesApiResponse({ extraUsage: { ...validExtra, monthlyChargeLimitCents: 1e30 } }, now, 'api'),
      null,
    );
    assert.equal(parseUsagesApiResponse({ extraUsage: { ...validExtra, monthlyUsedCents: 1e30 } }, now, 'api'), null);
    assert.equal(parseUsagesApiResponse({ extraUsage: { ...validExtra, balanceCents: 12.5 } }, now, 'api'), null);

    const unsafeWalletMonthly = parseUsagesApiResponse(
      {
        boosterWallet: {
          balance: { type: 'BOOSTER', amount: 500_000_000, amountLeft: 250_000_000 },
          monthlyChargeLimitEnabled: true,
          monthlyChargeLimit: { priceInCents: 1e30, currency: 'USD' },
          monthlyUsed: { priceInCents: 12.5, currency: 'USD' },
        },
      },
      now,
      'api',
    );
    assert.equal(unsafeWalletMonthly?.extraUsage?.monthlyChargeLimitCents, 0);
    assert.equal(unsafeWalletMonthly?.extraUsage?.monthlyUsedCents, 0);
  });

  void it('rejects boosterWallet when amountLeft is present and invalid while allowing omitted, null, or zero', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const validBalance = (amountLeft: unknown): Record<string, unknown> => ({
      boosterWallet: { balance: { type: 'BOOSTER', amount: 500_000_000, amountLeft } },
    });

    assert.equal(parseUsagesApiResponse(validBalance(250_000_000), now, 'api')?.extraUsage?.balanceCents, 250);
    assert.equal(parseUsagesApiResponse(validBalance(0), now, 'api')?.extraUsage?.balanceCents, 0);
    assert.equal(parseUsagesApiResponse(validBalance(null), now, 'api')?.extraUsage?.balanceCents, 0);
    assert.equal(
      parseUsagesApiResponse({ boosterWallet: { balance: { type: 'BOOSTER', amount: 500_000_000 } } }, now, 'api')
        ?.extraUsage?.balanceCents,
      0,
    );

    assert.equal(parseUsagesApiResponse(validBalance(-1), now, 'api'), null);
    assert.equal(parseUsagesApiResponse(validBalance(12.5), now, 'api'), null);
    assert.equal(parseUsagesApiResponse(validBalance(1e30), now, 'api'), null);
    assert.equal(parseUsagesApiResponse(validBalance('corrupt'), now, 'api'), null);
  });

  void it('parses monthlyCode-only usages payload without fabricating monthly total', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const monthlyCodeOnly = parseUsagesApiResponse({ usages: { limit_month_code: { used_ratio: 0.25 } } }, now, 'api');
    assert.equal(monthlyCodeOnly?.monthlyCode?.remainingPct, 75);
    assert.equal(monthlyCodeOnly?.monthly, null);
  });

  void it('prefers v2.10 usages over legacy usage/limits while filling missing windows and supporting direct aliases', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const mixed = parseUsagesApiResponse(
      {
        usages: {
          limit_5h: { used_ratio: 0.4 },
          limit_month_total: { used_ratio: 0.3 },
        },
        usage: { limit: 100, used: 25, remaining: 75 },
        limits: [
          {
            window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
            detail: { limit: 100, used: 90, remaining: 10 },
          },
        ],
      },
      now,
      'api',
    );
    assert.equal(mixed?.fiveHour?.remainingPct, 60);
    assert.equal(mixed?.fiveHour?.basis, 'ratio');
    assert.equal(mixed?.weekly?.remainingPct, 75);
    assert.equal(mixed?.monthly?.remainingPct, 70);

    const direct = parseUsagesApiResponse(
      {
        '5h': { used_ratio: 0.2 },
        '1m': { used_ratio: 0.35 },
        monthCode: { used_ratio: 0.45 },
        boosterWallet: { balance: { type: 'BOOSTER', amount: 200_000_000 } },
      },
      now,
      'stdin',
    );
    assert.equal(direct?.fiveHour?.remainingPct, 80);
    assert.equal(direct?.monthly?.remainingPct, 65);
    assert.equal(direct?.extraUsage?.balanceCents, 0);
    assert.equal(direct?.extraUsage?.currency, 'USD');
    assert.deepEqual(computeMonthlyBreakdown(direct!), { kimiUsedPct: 0, codeUsedPct: 45 });
  });

  void it('preserves <1% ratio boundary, countdown thresholds (<60m, <24h, <48h, >=48h), and rejects malformed payloads', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');

    const nearExhausted = parseUsagesApiResponse({ usages: { limit_5h: { used_ratio: 0.9999999 } } }, now, 'api');
    assert.notEqual(nearExhausted?.fiveHour, null);
    assert.equal(nearExhausted?.fiveHour?.remaining, 1);
    assert.equal(formatQuotaRemainingPct(nearExhausted!.fiveHour!), '<1%');

    const exhausted = parseUsagesApiResponse({ usages: { limit_5h: { used_ratio: 1 } } }, now, 'api');
    assert.equal(formatQuotaRemainingPct(exhausted!.fiveHour!), '0%');
    const clampedOver = parseUsagesApiResponse({ usages: { limit_5h: { used_ratio: 1.5 } } }, now, 'api');
    assert.equal(formatQuotaRemainingPct(clampedOver!.fiveHour!), '0%');

    assert.equal(formatResetCountdown(now + 45 * 60_000, now), '45m');
    assert.equal(formatResetCountdown(now + (3 * 60 + 32) * 60_000, now), '3h32m');
    assert.equal(formatResetCountdown(now + 3 * 3_600_000, now), '3h');
    assert.equal(formatResetCountdown(now + 24 * 3_600_000, now), '1d');
    assert.equal(formatResetCountdown(now + 36 * 3_600_000, now), '1d12h');
    assert.equal(formatResetCountdown(now + 48 * 3_600_000, now), '2d');
    assert.equal(formatResetCountdown(now + 15 * 24 * 3_600_000, now), '15d');

    assert.equal(parseUsagesApiResponse({ usages: { limit_5h: { used_ratio: -0.1 } } }, now, 'api'), null);
    assert.equal(parseUsagesApiResponse({ usages: { limit_5h: { used_ratio: Number.NaN } } }, now, 'api'), null);
    assert.equal(
      parseUsagesApiResponse({ usages: { limit_5h: { used_ratio: Number.POSITIVE_INFINITY } } }, now, 'api'),
      null,
    );
    assert.equal(
      parseUsagesApiResponse({ boosterWallet: { balance: { type: 'OTHER', amount: 100_000_000 } } }, now, 'api'),
      null,
    );
    assert.equal(
      parseUsagesApiResponse({ boosterWallet: { balance: { type: 'BOOSTER', amount: 0 } } }, now, 'api'),
      null,
    );
    assert.equal(
      parseUsagesApiResponse({ boosterWallet: { balance: { type: 'BOOSTER', amount: 12.5 } } }, now, 'api'),
      null,
    );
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
