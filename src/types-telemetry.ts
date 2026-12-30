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

export interface ProgressAction {
  readonly kind: 'read' | 'search' | 'edit' | 'run' | 'tool' | 'think' | 'reply';
  readonly target: string;
}

export interface ProgressJobBase {
  readonly name: string;
  readonly title: string;
  readonly startedAtMs: number;
  /** Last sign of life from the agent. */
  readonly lastAtMs: number;
  readonly action: ProgressAction | null;
  readonly steps: number;
  readonly reason: string;
}

export type ProgressJob = ProgressJobBase &
  (
    | { readonly state: 'queued' | 'running'; readonly endedAtMs: null }
    | {
        readonly state: 'success' | 'failed' | 'timeout' | 'timeout_partial' | 'cancelled';
        readonly endedAtMs: number;
      }
  );

/** One Agent Progress v1 file: the jobs of a single dispatch. */
export interface ProgressFile {
  readonly pid: number;
  /** Dispatching client, or an empty string when the writer could not tell. */
  readonly caller: string;
  readonly sessionId: string | undefined;
  readonly cwd: string;
  readonly closedAtMs: number | null;
  readonly jobs: readonly ProgressJob[];
}

export interface ProgressRun extends ProgressFile {
  readonly isDispatcherAlive: boolean;
}
