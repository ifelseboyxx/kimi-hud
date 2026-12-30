export interface QuotaWindowSnapshot {
	readonly limit: number;
	readonly used: number;
	readonly remaining: number;
	readonly remainingPct: number;
	readonly resetAtMs: number | null;
	readonly basis?: "count" | "ratio";
}
export type QuotaWindowKey = "5h" | "7d" | "1m";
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
	readonly source: "api" | "stdin";
	readonly stale?: boolean;
}
export type CompactionTrigger = "manual" | "auto";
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
	readonly kind: "read" | "search" | "edit" | "run" | "tool" | "think" | "reply";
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
export type ProgressJob = ProgressJobBase & ({
	readonly state: "queued" | "running";
	readonly endedAtMs: null;
} | {
	readonly state: "success" | "failed" | "timeout" | "timeout_partial" | "cancelled";
	readonly endedAtMs: number;
});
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

export interface KimiStatusLinePayload {
	readonly model: string;
	readonly cwd: string;
	readonly gitBranch: string | null;
	readonly permissionMode: string;
	readonly planMode: boolean;
	readonly contextUsage: number;
	readonly contextTokens: number;
	readonly maxContextTokens: number;
	readonly sessionId: string;
	readonly version: string;
	readonly thinkingEffort?: string | null;
	readonly quota?: QuotaSnapshot | null;
}
export type HudPreset = "balanced" | "compact" | "minimal" | "perf" | "full";
export type WatchPreset = "full" | "compact" | "swarm" | "minimal";
export type CostCurrency = "usd" | "cny" | "both";
export type HudSegmentId = "mode" | "model" | "thinking" | "alerts" | "workspace" | "git" | "duration" | "tps" | "perf" | "cache" | "compactions" | "quota" | "cost" | "activity" | "skills" | "mcps" | "rules" | "agents" | "todos" | "context" | "snapshot";
export interface HudConfig {
	readonly version: 1;
	readonly preset: HudPreset;
	readonly segments?: readonly HudSegmentId[];
	readonly disabledSegments: readonly HudSegmentId[];
	readonly costCurrency: CostCurrency;
	readonly usdToCnyRate: number;
	readonly showSnapshotLink: boolean;
	readonly gitCacheTtlMs: number;
	readonly quotaPolling: boolean;
	readonly quotaCacheTtlMs: number;
	readonly watchPreset: WatchPreset;
	readonly maxLineWidth?: number;
}
export interface TokenUsageSummary {
	readonly inputOther: number;
	readonly output: number;
	readonly inputCacheRead: number;
	readonly inputCacheCreation: number;
	readonly totalInput: number;
	readonly totalTokens: number;
	readonly cacheHitRate: number | null;
}
export interface CostEstimate {
	readonly model: string;
	readonly usd: number;
	readonly cny: number;
	readonly knownModel: boolean;
	readonly estimated: boolean;
}
export type TurnOutcome = "completed" | "failed" | "cancelled";
export interface ExecutionDurationSummary {
	readonly turnActive: boolean;
	readonly activeTurnMs: number | null;
	readonly lastTurnMs: number | null;
	readonly totalCompletedMs: number;
	readonly totalExecMs: number;
	readonly completedTurnCount: number;
}
export interface PerformanceMetrics {
	readonly lastTtftMs: number | null;
	readonly avgTtftMs: number | null;
	readonly lastThroughputTokPerSec: number | null;
	readonly avgThroughputTokPerSec: number | null;
	readonly lastTurnDurationMs: number | null;
	readonly totalTurnDurationMs?: number;
	readonly turnCount?: number;
	readonly sampleCount: number;
}
export interface ToolActivityEntry {
	readonly toolCallId: string;
	readonly name: string;
	readonly target: string;
	readonly status: "running" | "completed" | "error";
	readonly startedAt: number | null;
	readonly endedAt: number | null;
	readonly agentId: string;
}
export interface SkillActivationEntry {
	readonly name: string;
	readonly count: number;
	readonly lastActivatedAt: number | null;
}
export interface McpServerStatus {
	readonly serverName: string;
	readonly status: "ready" | "failed";
	readonly toolCount: number;
	readonly error: string | null;
	readonly updatedAt: number | null;
}
export interface SubagentStatus {
	readonly subagentId: string;
	readonly name: string;
	readonly model: string | null;
	readonly thinkingEffort: string | null;
	readonly status: "spawned" | "running" | "completed" | "failed" | "cancelled";
	readonly runInBackground: boolean;
	readonly swarmIndex: number | null;
	readonly description: string | null;
	readonly usage: TokenUsageSummary;
	readonly error: string | null;
	readonly startedAt: number | null;
	readonly endedAt: number | null;
}
export interface TodoItem {
	readonly title: string;
	readonly status: "done" | "in_progress" | "pending";
}
export interface TodoSummary {
	readonly total: number;
	readonly done: number;
	readonly inProgress: number;
	readonly pending: number;
	readonly activeTitle: string | null;
	readonly items: readonly TodoItem[];
}
export interface PendingApproval {
	readonly id: string;
	readonly kind: string;
	readonly toolName: string | null;
	readonly action: string | null;
	readonly requestedAt: number | null;
}
export interface BackgroundTaskInfo {
	readonly taskId: string;
	readonly description: string;
	readonly kind: string;
	readonly status: "running" | "completed" | "failed" | "cancelled";
	readonly startedAt: number | null;
	readonly endedAt: number | null;
}
export interface SessionMetrics {
	readonly sessionId: string;
	readonly sessionDir: string | null;
	readonly workDir: string | null;
	readonly title: string | null;
	readonly modelAlias: string | null;
	readonly thinkingEffort: string | null;
	readonly permissionMode: string | null;
	readonly usage: TokenUsageSummary;
	readonly cost: CostEstimate | null;
	readonly perf: PerformanceMetrics;
	readonly contextTokens: number | null;
	readonly compacting: boolean;
	readonly compaction?: CompactionSummary;
	readonly turnActive: boolean;
	readonly turnStartedAt?: number | null;
	readonly lastTurnOutcome?: TurnOutcome | null;
	readonly retryingAttempt: number | null;
	readonly lastError: string | null;
	readonly swarmMode: boolean;
	readonly towerMode: boolean;
	readonly activeTools: readonly ToolActivityEntry[];
	readonly recentTools: readonly ToolActivityEntry[];
	readonly toolCallCount: number;
	readonly skills: readonly SkillActivationEntry[];
	readonly mcps: readonly McpServerStatus[];
	readonly agentsMdFiles: readonly string[];
	readonly subagents: readonly SubagentStatus[];
	readonly todos: TodoSummary;
	readonly pendingApprovals: readonly PendingApproval[];
	readonly backgroundTasks: readonly BackgroundTaskInfo[];
	readonly wireFilesScanned: number;
	readonly updatedAt: number | null;
}
export interface GitRepoStatus {
	readonly branch: string | null;
	readonly detached: boolean;
	readonly dirty: boolean;
	readonly changedFiles?: number;
	readonly conflictedCount?: number;
	readonly stagedCount: number;
	readonly unstagedCount: number;
	readonly untrackedCount: number;
	readonly ahead: number;
	readonly behind: number;
	readonly addedLines: number;
	readonly deletedLines: number;
	readonly repoRoot: string | null;
	readonly collectedAt: number;
}
export interface SessionIndexRecord {
	readonly sessionId: string;
	readonly sessionDir: string;
	readonly workDir: string;
	readonly projectRoot: string | null;
}
export type AnsiColorMode = "none" | "ansi16" | "truecolor";
export interface RenderStatusLineOptions {
	readonly color?: boolean;
	readonly colorMode?: AnsiColorMode;
	readonly includeContext?: boolean;
	readonly snapshotUrl?: string;
	readonly config?: Partial<HudConfig>;
	readonly session?: SessionMetrics | null;
	readonly thinkingEffort?: string | null;
	readonly git?: GitRepoStatus | null;
	readonly quota?: QuotaSnapshot | null;
	readonly agentProgress?: readonly ProgressRun[];
	readonly nowMs?: number;
}
export type InspectSection = "context" | "git" | "cost" | "quota" | "perf" | "tools" | "skills" | "mcps" | "agents" | "todos";
export type TerminalTarget = "tmux" | "kitty" | "wezterm" | "ghostty" | "iterm2" | "all";
export interface DoctorCheckResult {
	readonly id: string;
	readonly label: string;
	readonly status: "pass" | "warn" | "fail";
	readonly detail: string;
}
export interface ProfileExportFiles {
	readonly configToml?: string;
	readonly tuiToml?: string;
	readonly mcpJson?: string;
	readonly hudConfigJson?: string;
	readonly pluginsInstalledJson?: string;
}
export interface ProfileExportBundle {
	readonly schemaVersion: 1;
	readonly exportedAt: string;
	readonly files: ProfileExportFiles;
	readonly redactedFields: readonly string[];
}
export interface SessionStateSummary {
	readonly title: string | null;
	readonly cwd: string | null;
	readonly updatedAt: number | null;
	readonly createdAt: number | null;
}
export interface DiscoveredSession {
	readonly record: SessionIndexRecord;
	readonly state: SessionStateSummary;
	readonly lastModifiedMs: number;
}
export interface CollectGitOptions {
	readonly cwd: string;
	readonly kimiHome: string;
	readonly ttlMs?: number;
	readonly timeoutMs?: number;
	readonly deadlineMs?: number;
	readonly allowCacheWrite?: boolean;
	readonly nowMs?: number;
}
export interface CollectSessionOptions {
	readonly kimiHome: string;
	readonly sessionId: string;
	readonly sessionDir?: string;
	readonly workDir?: string;
	readonly fallbackModel?: string;
	readonly usdToCnyRate?: number;
	readonly allowCacheWrite?: boolean;
	readonly deadlineMs?: number;
}
export interface WriteSnapshotResult {
	readonly filePath: string;
	readonly fileUrl: string;
	readonly written: boolean;
	readonly digest: string;
}
export interface TomlStatusLineState {
	readonly command: string | null;
	readonly commandLineIndex: number | null;
	readonly commandEndLineIndex?: number | null;
	readonly sectionHeaderIndex: number | null;
	readonly sectionEndIndex: number | null;
	readonly isDottedRootKey: boolean;
	readonly isInlineTable?: boolean;
	readonly hasDottedStatusLineKeys?: boolean;
	readonly lastDottedStatusLineIndex?: number | null;
}
export interface TomlValidationResult {
	readonly valid: boolean;
	readonly error: string | null;
	readonly state: TomlStatusLineState;
}
export interface MutableTokenBucket {
	inputOther: number;
	output: number;
	inputCacheRead: number;
	inputCacheCreation: number;
}
export interface WireAccumulatorState {
	modelAlias: string | null;
	lastUsageModel: string | null;
	thinkingEffort: string | null;
	permissionMode: string | null;
	hasMainReportedUsage: boolean;
	mainReportedUsage: MutableTokenBucket;
	mainObservedUsage: MutableTokenBucket;
	seenObservedMessageIds: string[];
	seenPerfTtftMessageIds?: string[];
	seenPerfThroughputMessageIds?: string[];
	agentWireUsage: Record<string, MutableTokenBucket>;
	ttftSumMs: number;
	ttftCount: number;
	lastTtftMs: number | null;
	throughputSum: number;
	throughputCount: number;
	lastThroughputTokPerSec: number | null;
	lastTurnDurationMs: number | null;
	totalTurnDurationMs?: number;
	turnCount?: number;
	contextTokens: number | null;
	compacting: boolean;
	activeCompaction?: ActiveCompactionState | null;
	compactionCount?: number;
	lastCompaction?: CompactionRecord | null;
	turnActive: boolean;
	turnStartedAt?: number | null;
	lastTurnOutcome?: TurnOutcome | null;
	activeTurnId?: string | null;
	lastClosedTurnId?: string | null;
	lastClosedTurnDurationMs?: number | null;
	lastClosedWasCancel?: boolean;
	retryingAttempt: number | null;
	lastError: string | null;
	swarmMode: boolean;
	towerMode: boolean;
	activeTools: Record<string, ToolActivityEntry>;
	recentTools: ToolActivityEntry[];
	seenToolCallIds: string[];
	toolCallCount: number;
	skills: Record<string, SkillActivationEntry>;
	mcps: Record<string, McpServerStatus>;
	agentsMdFiles: string[];
	subagents: Record<string, SubagentStatus>;
	todos: TodoItem[];
	pendingApprovals: Record<string, PendingApproval>;
	backgroundTasks: Record<string, BackgroundTaskInfo>;
	updatedAt: number | null;
}
export interface FinalizeSessionOptions {
	readonly sessionId: string;
	readonly sessionDir?: string | null;
	readonly workDir?: string | null;
	readonly title?: string | null;
	readonly fallbackModel?: string | null;
	readonly usdToCnyRate?: number;
	readonly wireFilesScanned?: number;
}
export interface HudPipelineOptions {
	readonly env?: NodeJS.ProcessEnv;
	readonly kimiHome?: string;
	readonly color?: boolean;
	readonly colorMode?: AnsiColorMode;
	readonly allowCacheWrite?: boolean;
	readonly nowMs?: number;
}
export interface SnapshotRenderInput {
	readonly payload?: KimiStatusLinePayload | null;
	readonly session?: SessionMetrics | null;
	readonly thinkingEffort?: string | null;
	readonly git?: GitRepoStatus | null;
	readonly quota?: QuotaSnapshot | null;
	readonly currency?: CostCurrency;
	readonly nowMs?: number;
}
export interface InspectorRenderInput {
	readonly session: SessionMetrics | null;
	readonly thinkingEffort?: string | null;
	readonly git: GitRepoStatus | null;
	readonly quota?: QuotaSnapshot | null;
	readonly cwd: string;
	readonly nowMs?: number;
}
export interface InspectorRenderOptions {
	readonly color?: boolean;
	readonly columns?: number;
	readonly sections?: readonly InspectSection[];
	readonly currency?: CostCurrency;
	readonly popupHint?: boolean;
	readonly compactEmpty?: boolean;
}
export interface WatchRenderOptions {
	readonly color?: boolean;
	readonly columns?: number;
	readonly preset?: WatchPreset;
	readonly currency?: CostCurrency;
}
