import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { estimateUsageCost, formatCostLabel } from '../pricing.ts';

void describe('pricing', () => {
  void it('computes USD and CNY costs for known Kimi models with cache discount', () => {
    const cost = estimateUsageCost(
      'kimi-code/k3.1-pro',
      {
        inputOther: 100_000,
        inputCacheRead: 400_000,
        inputCacheCreation: 50_000,
        output: 20_000,
        totalInput: 550_000,
        totalTokens: 570_000,
        cacheHitRate: 400_000 / 550_000,
      },
      7.2,
    );
    assert.notEqual(cost, null);
    assert.equal(cost?.knownModel, true);
    // 0.1*0.6 + 0.4*0.15 + 0.05*0.6 + 0.02*2.5 = 0.06 + 0.06 + 0.03 + 0.05 = 0.20 USD
    assert.ok(Math.abs((cost?.usd ?? 0) - 0.2) < 1e-9);
    assert.ok(Math.abs((cost?.cny ?? 0) - 1.44) < 1e-9);
    assert.equal(formatCostLabel(cost!, 'usd'), '$0.20');
    assert.equal(formatCostLabel(cost!, 'cny'), '¥1.44');
    assert.equal(formatCostLabel(cost!, 'both'), '$0.20/¥1.44');
  });

  void it('marks unknown models with approximate prefix and returns null for zero tokens', () => {
    assert.equal(
      estimateUsageCost('k3', {
        inputOther: 0,
        inputCacheRead: 0,
        inputCacheCreation: 0,
        output: 0,
        totalInput: 0,
        totalTokens: 0,
        cacheHitRate: null,
      }),
      null,
    );
    const est = estimateUsageCost('custom-model-x', {
      inputOther: 10_000,
      inputCacheRead: 0,
      inputCacheCreation: 0,
      output: 1_000,
      totalInput: 10_000,
      totalTokens: 11_000,
      cacheHitRate: 0,
    });
    assert.equal(est?.knownModel, false);
    assert.ok(formatCostLabel(est!, 'usd').startsWith('~$'));
  });
});
