export interface QuotaWindowSnapshot {
  readonly limit: number;
  readonly used: number;
  readonly remaining: number;
  readonly remainingPct: number;
  readonly resetAtMs: number | null;
  readonly basis?: 'count' | 'ratio';
}

export type QuotaWindowKey = '5h' | '7d' | '1m';

export interface OrderedQuotaWindow {
  readonly key: QuotaWindowKey;
  readonly label: QuotaWindowKey;
  readonly longLabel: string;
  readonly window: QuotaWindowSnapshot;
}

export interface MonthlyQuotaBreakdown {
  readonly kimiUsedPct: number;
  readonly codeUsedPct: number;
}

export interface ExtraUsageSnapshot {
  readonly balanceCents: number;
  readonly totalCents: number;
  readonly monthlyChargeLimitEnabled: boolean;
  readonly monthlyChargeLimitCents: number;
  readonly monthlyUsedCents: number;
  readonly currency: string;
}

export interface QuotaSnapshot {
  readonly fiveHour: QuotaWindowSnapshot | null;
  readonly weekly: QuotaWindowSnapshot | null;
  readonly monthly?: QuotaWindowSnapshot | null;
  readonly monthlyCode?: QuotaWindowSnapshot | null;
  readonly extraUsage?: ExtraUsageSnapshot | null;
  readonly collectedAt: number;
  readonly source: 'api' | 'stdin';
  readonly stale?: boolean;
}

export type CompactionTrigger = 'manual' | 'auto';

export interface CompactionRecord {
  readonly trigger: CompactionTrigger | null;
  readonly tokensBefore: number | null;
  readonly tokensAfter: number | null;
  readonly compactedMessages: number | null;
  readonly completedAt: number | null;
}

export interface CompactionSummary {
  readonly count: number;
  readonly last: CompactionRecord | null;
}

export interface ActiveCompactionState {
  readonly trigger: CompactionTrigger | null;
  readonly tokensBefore: number | null;
  readonly tokensAfter: number | null;
  readonly compactedMessages: number | null;
  readonly applied: boolean;
}
