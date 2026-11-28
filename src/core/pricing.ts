import type { CostCurrency, CostEstimate, TokenUsageSummary } from '../types.ts';

export const DEFAULT_USD_TO_CNY_RATE: number = 7.25;

export interface ModelRatePerMillion {
  readonly inputUsd: number;
  readonly cacheReadUsd: number;
  readonly cacheWriteUsd: number;
  readonly outputUsd: number;
}

interface PricingRule {
  readonly pattern: RegExp;
  readonly rate: ModelRatePerMillion;
}

// Offline reference rates (USD per 1M tokens) for Moonshot / Kimi Code model families.
const PRICING_RULES: readonly PricingRule[] = [
  {
    pattern: /k3\.1-pro-highspeed/i,
    rate: { inputUsd: 1.2, cacheReadUsd: 0.3, cacheWriteUsd: 1.2, outputUsd: 5.0 },
  },
  {
    pattern: /k3\.1-pro|k3\.1/i,
    rate: { inputUsd: 0.6, cacheReadUsd: 0.15, cacheWriteUsd: 0.6, outputUsd: 2.5 },
  },
  {
    pattern: /k3-256k|k3-highspeed/i,
    rate: { inputUsd: 0.8, cacheReadUsd: 0.2, cacheWriteUsd: 0.8, outputUsd: 3.0 },
  },
  {
    pattern: /(?:^|[/:_-])k3(?:$|[/:_\s-])/i,
    rate: { inputUsd: 0.6, cacheReadUsd: 0.15, cacheWriteUsd: 0.6, outputUsd: 2.5 },
  },
  {
    pattern: /kimi-for-coding-highspeed|k2\.7.*highspeed/i,
    rate: { inputUsd: 1.2, cacheReadUsd: 0.3, cacheWriteUsd: 1.2, outputUsd: 5.0 },
  },
  {
    pattern: /kimi-for-coding|k2\.8|k2\.7|k2\.5|kimi-k2/i,
    rate: { inputUsd: 0.6, cacheReadUsd: 0.15, cacheWriteUsd: 0.6, outputUsd: 2.5 },
  },
  {
    pattern: /moonshot-v1-128k/i,
    rate: { inputUsd: 0.85, cacheReadUsd: 0.2, cacheWriteUsd: 0.85, outputUsd: 0.85 },
  },
  {
    pattern: /moonshot-v1-32k/i,
    rate: { inputUsd: 0.35, cacheReadUsd: 0.1, cacheWriteUsd: 0.35, outputUsd: 0.35 },
  },
  {
    pattern: /moonshot-v1-8k/i,
    rate: { inputUsd: 0.17, cacheReadUsd: 0.05, cacheWriteUsd: 0.17, outputUsd: 0.17 },
  },
];

const FALLBACK_RATE: ModelRatePerMillion = {
  inputUsd: 0.6,
  cacheReadUsd: 0.15,
  cacheWriteUsd: 0.6,
  outputUsd: 2.5,
};

export function resolveModelRate(model: string): { readonly rate: ModelRatePerMillion; readonly known: boolean } {
  const normalized = model.trim();
  for (const rule of PRICING_RULES) {
    if (rule.pattern.test(normalized)) {
      return { rate: rule.rate, known: true };
    }
  }
  return { rate: FALLBACK_RATE, known: false };
}

export function estimateUsageCost(
  model: string,
  usage: TokenUsageSummary,
  usdToCnyRate: number = DEFAULT_USD_TO_CNY_RATE,
): CostEstimate | null {
  if (usage.totalTokens <= 0) return null;
  const safeRate = Number.isFinite(usdToCnyRate) && usdToCnyRate > 0 ? usdToCnyRate : DEFAULT_USD_TO_CNY_RATE;
  const { rate, known } = resolveModelRate(model);
  const perMillion = 1_000_000;
  const usd =
    (usage.inputOther * rate.inputUsd +
      usage.inputCacheRead * rate.cacheReadUsd +
      usage.inputCacheCreation * rate.cacheWriteUsd +
      usage.output * rate.outputUsd) /
    perMillion;
  const cny = usd * safeRate;
  return {
    model: model.trim() || 'unknown',
    usd,
    cny,
    knownModel: known,
    estimated: true,
  };
}

function formatAmount(amount: number): string {
  if (amount < 0.005) return amount.toFixed(4);
  if (amount < 0.1) return amount.toFixed(3);
  return amount.toFixed(2);
}

export function formatCostLabel(cost: CostEstimate, currency: CostCurrency = 'usd'): string {
  const prefix = cost.knownModel ? '' : '~';
  if (currency === 'cny') {
    return `${prefix}¥${formatAmount(cost.cny)}`;
  }
  if (currency === 'both') {
    return `${prefix}$${formatAmount(cost.usd)}/¥${formatAmount(cost.cny)}`;
  }
  return `${prefix}$${formatAmount(cost.usd)}`;
}
