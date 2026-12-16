import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TSC_JS = path.join(ROOT_DIR, 'node_modules', 'typescript', 'bin', 'tsc');

void describe('dist declaration integrity', () => {
  void it('declares every runtime value export from dist/index.mjs and typechecks under strict tsc', () => {
    const bundled = readFileSync(path.join(ROOT_DIR, 'dist', 'index.mjs'), 'utf8');
    const decl = readFileSync(path.join(ROOT_DIR, 'dist', 'index.d.mts'), 'utf8');
    const exportMatch = /export\s*\{([^}]*)\}\s*;?\s*$/.exec(bundled);
    assert.notEqual(exportMatch, null);
    const runtimeExports = (exportMatch?.[1] ?? '')
      .split(',')
      .map((entry) => entry.trim().split(/\s+/).at(-1) ?? '')
      .filter((name) => name.length > 0);
    const declaredExports = new Set(
      [...decl.matchAll(/\bexport declare (?:function|const) (\w+)/g)].map((m) => m[1] ?? ''),
    );
    const missing = runtimeExports.filter((name) => !declaredExports.has(name));
    assert.deepEqual(missing, []);

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-dts-'));
    try {
      const probePath = path.join(tmpDir, 'probe.ts');
      const indexDtsImport = path.join(ROOT_DIR, 'dist', 'index.mjs').replace(/\\/g, '/');
      writeFileSync(
        probePath,
        [
          `import type { ActiveCompactionState, CompactionRecord, CompactionSummary, CompactionTrigger, ExecutionDurationSummary, ExtraUsageSnapshot, HudConfig, HudSegmentId, MonthlyQuotaBreakdown, OrderedQuotaWindow, ProfileExportBundle, QuotaSnapshot, QuotaWindowKey, SessionMetrics } from '${indexDtsImport}';`,
          `import { collectSessionMetrics, computeMonthlyBreakdown, detectWindowsCmdQuoteHazard, formatExtraUsageAmount, formatStatusLine, isKimiHudStatusLineCommand, listQuotaWindows, mergeRedactedConfigToml, mergeRedactedJsonConfig, parseUsagesApiResponse, PREVIEW_PAYLOAD, REDACTED_SENTINEL, resolveExecutionDurationSummary, runHudPipeline, validateProfileExportBundle } from '${indexDtsImport}';`,
          'const cmpSeg: HudSegmentId = "compactions";',
          'const cfg: Partial<HudConfig> = { preset: "balanced", disabledSegments: [cmpSeg] };',
          'const line: string = formatStatusLine(PREVIEW_PAYLOAD, { config: cfg });',
          'const metrics: SessionMetrics | null = collectSessionMetrics({ kimiHome: "/tmp", sessionId: "s" });',
          'const out: string = runHudPipeline(PREVIEW_PAYLOAD);',
          'const owned: boolean = isKimiHudStatusLineCommand("kimi-hud statusline");',
          'const hazard: string | null = detectWindowsCmdQuoteHazard("kimi-hud statusline");',
          'const sentinel: string = REDACTED_SENTINEL;',
          'const mergedToml: string = mergeRedactedConfigToml("", null);',
          'const mergedJson: string = mergeRedactedJsonConfig("{}", null);',
          'const bundle: ProfileExportBundle = validateProfileExportBundle({ schemaVersion: 1, exportedAt: "2026-01-01T00:00:00Z", files: {} });',
          'const quota: QuotaSnapshot | null = parseUsagesApiResponse({ usages: { limit_month_total: { used_ratio: 0.25 } } });',
          'const qWindows: readonly OrderedQuotaWindow[] = quota !== null ? listQuotaWindows(quota) : [];',
          'const qKey: QuotaWindowKey = qWindows[0]?.key ?? "1m";',
          'const qBreakdown: MonthlyQuotaBreakdown | null = quota !== null ? computeMonthlyBreakdown(quota) : null;',
          'const qExtra: ExtraUsageSnapshot | null = quota?.extraUsage ?? null;',
          'const extraLabel: string = formatExtraUsageAmount(500, "USD");',
          'const cmpTrigger: CompactionTrigger = "manual";',
          'const cmpRec: CompactionRecord = { trigger: cmpTrigger, tokensBefore: 1000, tokensAfter: 200, compactedMessages: 5, completedAt: 1000 };',
          'const cmpSummary: CompactionSummary = { count: 1, last: cmpRec };',
          'const activeCmp: ActiveCompactionState = { trigger: "auto", tokensBefore: null, tokensAfter: null, compactedMessages: null, applied: false };',
          'const legacySession: SessionMetrics = { sessionId: "s", sessionDir: null, workDir: null, title: null, modelAlias: null, thinkingEffort: null, permissionMode: null, usage: { inputOther: 0, output: 0, inputCacheRead: 0, inputCacheCreation: 0, totalInput: 0, totalTokens: 0, cacheHitRate: null }, cost: null, perf: { lastTtftMs: null, avgTtftMs: null, lastThroughputTokPerSec: null, avgThroughputTokPerSec: null, lastTurnDurationMs: 1200, sampleCount: 0 }, contextTokens: null, compacting: false, compaction: cmpSummary, turnActive: false, retryingAttempt: null, lastError: null, swarmMode: false, towerMode: false, activeTools: [], recentTools: [], toolCallCount: 0, skills: [], mcps: [], agentsMdFiles: [], subagents: [], todos: { total: 0, done: 0, inProgress: 0, pending: 0, activeTitle: null, items: [] }, pendingApprovals: [], backgroundTasks: [], wireFilesScanned: 0, updatedAt: null };',
          'const durSummary: ExecutionDurationSummary = resolveExecutionDurationSummary(legacySession, 1796038500000);',
          'const legacyOut: string = formatStatusLine(PREVIEW_PAYLOAD, { session: legacySession });',
          'void line; void metrics; void out; void owned; void hazard; void sentinel; void mergedToml; void mergedJson; void bundle; void qKey; void qBreakdown; void qExtra; void extraLabel; void activeCmp; void durSummary; void legacyOut;',
        ].join('\n'),
        'utf8',
      );
      // Verify dist/index.d.mts itself resolves every exported/imported type without --skipLibCheck.
      execFileSync(
        process.execPath,
        [
          TSC_JS,
          '--noEmit',
          '--strict',
          '--module',
          'NodeNext',
          '--moduleResolution',
          'NodeNext',
          '--skipLibCheck',
          'false',
          path.join(ROOT_DIR, 'dist', 'index.d.mts'),
        ],
        { cwd: ROOT_DIR, encoding: 'utf8', stdio: 'pipe', windowsHide: true },
      );
      execFileSync(
        process.execPath,
        [
          TSC_JS,
          '--noEmit',
          '--strict',
          '--module',
          'NodeNext',
          '--moduleResolution',
          'NodeNext',
          '--skipLibCheck',
          probePath,
        ],
        { cwd: ROOT_DIR, encoding: 'utf8', stdio: 'pipe', windowsHide: true },
      );
      assert.ok(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
