import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { BackgroundTaskInfo, GitRepoStatus, SessionMetrics } from '../../types.ts';
import { stripAnsi, visibleWidth } from '../ansi.ts';
import { formatInspectorReport, formatWatchPane } from '../format-inspector.ts';
import { formatSessionSnapshotMarkdown } from '../format-snapshot.ts';
import { createPreviewQuota, formatStatusLine, PREVIEW_PAYLOAD } from '../format-statusline.ts';

const NOW_MS = 1_796_038_500_000;

const SAMPLE_GIT: GitRepoStatus = {
  branch: 'feat/hud',
  detached: false,
  dirty: true,
  stagedCount: 1,
  unstagedCount: 2,
  untrackedCount: 1,
  ahead: 2,
  behind: 0,
  addedLines: 42,
  deletedLines: 7,
  repoRoot: '/Users/dev/workspace/kimi-hud',
  collectedAt: NOW_MS,
};

function makeActiveSession(overrides: Partial<SessionMetrics> = {}): SessionMetrics {
  return {
    sessionId: 'ses-dur-1',
    sessionDir: '/tmp/.kimi-code/sessions/ws/ses-dur-1',
    workDir: '/Users/dev/workspace/kimi-hud',
    title: 'Duration Telemetry',
    modelAlias: 'kimi-code/k3.1-pro',
    thinkingEffort: 'high',
    permissionMode: 'auto',
    usage: {
      inputOther: 10_000,
      output: 2_000,
      inputCacheRead: 40_000,
      inputCacheCreation: 2_500,
      totalInput: 52_500,
      totalTokens: 54_500,
      cacheHitRate: 40_000 / 52_500,
    },
    cost: { model: 'kimi-code/k3.1-pro', usd: 0.017, cny: 0.123, knownModel: true, estimated: true },
    perf: {
      lastTtftMs: 380,
      avgTtftMs: 410,
      lastThroughputTokPerSec: 65,
      avgThroughputTokPerSec: 60,
      lastTurnDurationMs: 31_000,
      totalTurnDurationMs: 1_033_000,
      turnCount: 2,
      sampleCount: 3,
    },
    contextTokens: 110_000,
    compacting: false,
    turnActive: true,
    turnStartedAt: NOW_MS - 84_000,
    lastTurnOutcome: 'completed',
    retryingAttempt: null,
    lastError: null,
    swarmMode: false,
    towerMode: false,
    activeTools: [
      {
        toolCallId: 'tc-live',
        name: 'Bash',
        target: 'pnpm test',
        status: 'running',
        startedAt: NOW_MS - 12_000,
        endedAt: null,
        agentId: 'main',
      },
    ],
    recentTools: [
      {
        toolCallId: 'tc-done',
        name: 'ReadFile',
        target: 'src/index.ts',
        status: 'completed',
        startedAt: NOW_MS - 15_000,
        endedAt: NOW_MS - 14_580,
        agentId: 'main',
      },
    ],
    toolCallCount: 2,
    skills: [],
    mcps: [],
    agentsMdFiles: [],
    subagents: [
      {
        subagentId: 'sub-run',
        name: 'reviewer',
        model: 'k3.1-pro',
        thinkingEffort: 'high',
        status: 'running',
        runInBackground: true,
        swarmIndex: 1,
        description: 'audit',
        usage: {
          inputOther: 1_000,
          output: 200,
          inputCacheRead: 0,
          inputCacheCreation: 0,
          totalInput: 1_000,
          totalTokens: 1_200,
          cacheHitRate: 0,
        },
        error: null,
        startedAt: NOW_MS - 42_000,
        endedAt: null,
      },
    ],
    todos: { total: 0, done: 0, inProgress: 0, pending: 0, activeTitle: null, items: [] },
    pendingApprovals: [],
    backgroundTasks: [
      {
        taskId: 'bg-1',
        description: 'pnpm verify',
        kind: 'bash',
        status: 'running',
        startedAt: NOW_MS - 18_000,
        endedAt: null,
      },
    ],
    wireFilesScanned: 2,
    updatedAt: NOW_MS,
    ...overrides,
  };
}

void describe('execution duration, TPS, and cache rendering', () => {
  void it('renders active turn elapsed time in balanced, keeps line budget restrained, and renders active tool elapsed >= 1s in full', () => {
    const active = makeActiveSession();
    const liveAnsi = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      session: active,
      git: SAMPLE_GIT,
      quota: createPreviewQuota(NOW_MS),
      snapshotUrl: 'file:///tmp/kimi_hud_snapshot.md',
      nowMs: NOW_MS,
      config: { preset: 'balanced' },
    });
    const livePlain = stripAnsi(liveAnsi);
    assert.ok(liveAnsi.includes('\x1b[96m◐ 1m24s\x1b[39m'));
    assert.ok(livePlain.includes('65tok/s'));
    assert.ok(livePlain.includes('cache 76%'));
    assert.equal(livePlain.includes('▸ Bash(pnpm test)'), false);
    assert.ok(visibleWidth(liveAnsi) <= 145, `balanced width exceeded 145 cols: ${String(visibleWidth(liveAnsi))}`);

    const fullAnsi = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      session: active,
      git: SAMPLE_GIT,
      nowMs: NOW_MS,
      config: { preset: 'full' },
    });
    assert.ok(fullAnsi.includes('\x1b[96m◐ 1m24s\x1b[39m'));
    assert.ok(stripAnsi(fullAnsi).includes('▸ Bash(pnpm test) 12s'));

    const missingStart = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      session: makeActiveSession({ turnActive: true, turnStartedAt: null }),
      nowMs: NOW_MS,
      config: { preset: 'compact' },
    });
    assert.ok(missingStart.includes('\x1b[96m◐ active\x1b[39m'));
    assert.equal(stripAnsi(missingStart).includes('✓ 31s'), false);
  });

  void it('renders idle completed, failed (with or without error text), cancelled, and unknown-duration failed outcomes', () => {
    const active = makeActiveSession();
    const idleOk = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      session: makeActiveSession({ turnActive: false, turnStartedAt: null, lastTurnOutcome: 'completed' }),
      nowMs: NOW_MS,
      config: { preset: 'compact' },
    });
    assert.ok(idleOk.includes('\x1b[90m✓\x1b[39m \x1b[97m31s\x1b[39m'));

    const idleFailedNoText = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      session: makeActiveSession({
        turnActive: false,
        turnStartedAt: null,
        lastError: null,
        lastTurnOutcome: 'failed',
        perf: { ...active.perf, lastTurnDurationMs: 4_170_512 },
      }),
      nowMs: NOW_MS,
      config: { preset: 'compact' },
    });
    assert.ok(idleFailedNoText.includes('\x1b[93m! 1h09m\x1b[39m'));

    const idleCancelled = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      session: makeActiveSession({ turnActive: false, turnStartedAt: null, lastTurnOutcome: 'cancelled' }),
      nowMs: NOW_MS,
      config: { preset: 'compact' },
    });
    assert.ok(idleCancelled.includes('\x1b[90m× 31s\x1b[39m'));

    // Newer failed turn with null lastTurnDurationMs must not attribute prior total as ✓ or ! on statusline.
    const failedUnknownDur = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      session: makeActiveSession({
        turnActive: false,
        turnStartedAt: null,
        lastTurnOutcome: 'failed',
        perf: { ...active.perf, lastTurnDurationMs: null, totalTurnDurationMs: 4_000 },
      }),
      nowMs: NOW_MS,
      config: { preset: 'compact' },
    });
    assert.equal(failedUnknownDur.includes('4.0s'), false);
  });

  void it('omits statusline duration chip when disabled via disabledSegments', () => {
    const disabled = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      session: makeActiveSession(),
      nowMs: NOW_MS,
      config: { preset: 'balanced', disabledSegments: ['duration'] },
    });
    assert.equal(disabled.includes('1m24s'), false);
  });

  void it('preserves turn duration, agents, tasks, and million-scale cache write across 55/56/72/76/80 watch widths and swarm preset', () => {
    const heavySession = makeActiveSession({
      usage: {
        inputOther: 1_250_000,
        output: 500_000,
        inputCacheRead: 10_500_000,
        inputCacheCreation: 10_100_000,
        totalInput: 21_850_000,
        totalTokens: 22_350_000,
        cacheHitRate: 10_500_000 / 21_850_000,
      },
    });

    for (const cols of [55, 56]) {
      const narrow = formatWatchPane(
        { session: heavySession, git: SAMPLE_GIT, cwd: PREVIEW_PAYLOAD.cwd, nowMs: NOW_MS },
        { color: false, columns: cols, preset: 'full' },
      );
      assert.ok(narrow.includes('cw:10.10M'), `missing cw at ${String(cols)} cols`);
      assert.ok(narrow.includes('turn:active (1m24s)'), `missing active turn at ${String(cols)} cols`);
      assert.ok(narrow.includes('exec 18m37s'), `missing exec at ${String(cols)} cols`);
      for (const line of narrow.split('\n')) {
        assert.ok(visibleWidth(line) <= cols, `line exceeded ${String(cols)} cols: ${line}`);
      }
    }

    for (const cols of [72, 76, 80, 88]) {
      const watch = formatWatchPane(
        { session: heavySession, git: SAMPLE_GIT, cwd: PREVIEW_PAYLOAD.cwd, nowMs: NOW_MS },
        { color: false, columns: cols, preset: 'full' },
      );
      assert.ok(watch.includes('cw:10.10M'), `missing cw at ${String(cols)} cols`);
      assert.ok(watch.includes('turn:active (1m24s)'), `missing active turn at ${String(cols)} cols`);
      assert.ok(watch.includes('exec 18m37s'), `missing exec total at ${String(cols)} cols`);
      assert.ok(watch.includes('reviewer [running] 1.2k tok · 42s'), `missing agent duration at ${String(cols)} cols`);
      assert.ok(watch.includes('Tasks (1)'), `missing tasks at ${String(cols)} cols`);
      assert.ok(watch.includes('pnpm verify (18s)'), `missing task duration at ${String(cols)} cols`);
      for (const line of watch.split('\n')) {
        assert.ok(visibleWidth(line) <= cols, `line exceeded ${String(cols)} cols: ${line}`);
      }
    }

    const swarm80 = formatWatchPane(
      { session: heavySession, git: SAMPLE_GIT, cwd: PREVIEW_PAYLOAD.cwd, nowMs: NOW_MS },
      { color: false, columns: 80, preset: 'swarm' },
    );
    assert.ok(swarm80.includes('turn:active (1m24s)'));
    assert.ok(swarm80.includes('reviewer [running] 1.2k tok · 42s'));
  });

  void it('prioritizes running background tasks above older completed tasks in inspector and watch', () => {
    const tasks: BackgroundTaskInfo[] = Array.from({ length: 6 }, (_, i) => ({
      taskId: `done-${String(i)}`,
      description: `old job ${String(i)}`,
      kind: 'bash',
      status: 'completed',
      startedAt: NOW_MS - 60_000 - i * 1_000,
      endedAt: NOW_MS - 50_000 - i * 1_000,
    }));
    tasks.push({
      taskId: 'run-7',
      description: 'live build',
      kind: 'bash',
      status: 'running',
      startedAt: NOW_MS - 9_000,
      endedAt: null,
    });

    const out = formatWatchPane(
      {
        session: makeActiveSession({ backgroundTasks: tasks }),
        git: SAMPLE_GIT,
        cwd: PREVIEW_PAYLOAD.cwd,
        nowMs: NOW_MS,
      },
      { color: false, columns: 80, preset: 'full' },
    );
    assert.ok(out.includes('Tasks (7)'));
    assert.ok(out.includes('▸ [running] live build (9.0s)'));
  });

  void it('preserves trailing duration suffixes when tool targets or CJK subagent names exceed width', () => {
    const out = formatInspectorReport(
      {
        session: makeActiveSession({
          recentTools: [
            {
              toolCallId: 'tc-long',
              name: 'Bash',
              target: 'node "/Users/dev/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs" doctor --json',
              status: 'completed',
              startedAt: NOW_MS - 3_400,
              endedAt: NOW_MS - 1_200,
              agentId: 'main',
            },
          ],
          subagents: [
            {
              ...makeActiveSession().subagents[0]!,
              name: '深度代码安全审查与边界验证专项子代理超长名称示例',
            },
          ],
        }),
        git: SAMPLE_GIT,
        cwd: PREVIEW_PAYLOAD.cwd,
        nowMs: NOW_MS,
      },
      { color: false, columns: 64, sections: ['tools', 'agents'] },
    );
    assert.ok(out.includes('(2.2s)'));
    assert.ok(out.includes('[running] 1.2k tok · 42s'));
    for (const line of out.split('\n')) {
      assert.ok(visibleWidth(line) <= 64, `line exceeded 64 cols: ${line}`);
    }
  });

  void it('keeps inspector and markdown aligned for missing turnStartedAt and freezes terminal objects missing endedAt', () => {
    const session = makeActiveSession({
      turnActive: true,
      turnStartedAt: null,
      subagents: [
        {
          ...makeActiveSession().subagents[0]!,
          status: 'completed',
          startedAt: NOW_MS - 100_000,
          endedAt: null,
        },
      ],
      backgroundTasks: [
        {
          taskId: 'bg-done',
          description: 'finished job',
          kind: 'bash',
          status: 'completed',
          startedAt: NOW_MS - 100_000,
          endedAt: null,
        },
      ],
    });

    const inspectT1 = formatInspectorReport(
      { session, git: SAMPLE_GIT, cwd: PREVIEW_PAYLOAD.cwd, nowMs: NOW_MS },
      { color: false, columns: 100 },
    );
    const inspectT2 = formatInspectorReport(
      { session, git: SAMPLE_GIT, cwd: PREVIEW_PAYLOAD.cwd, nowMs: NOW_MS + 60_000 },
      { color: false, columns: 100 },
    );
    assert.ok(inspectT1.includes('▸ Bash pnpm test (12s)'));
    assert.ok(inspectT2.includes('▸ Bash pnpm test (1m12s)'));
    assert.ok(inspectT2.includes('✓ reviewer [completed] 1.2k tok\n'));
    assert.ok(inspectT2.includes('✓ [completed] finished job\n'));
    assert.equal(inspectT2.includes('2m40s'), false);

    const mdT1 = formatSessionSnapshotMarkdown({ payload: PREVIEW_PAYLOAD, session, git: SAMPLE_GIT, nowMs: NOW_MS });
    const mdT2 = formatSessionSnapshotMarkdown({
      payload: PREVIEW_PAYLOAD,
      session,
      git: SAMPLE_GIT,
      nowMs: NOW_MS + 60_000,
    });
    assert.ok(mdT1.includes('- [RUNNING] `Bash` pnpm test (12s)'));
    assert.ok(mdT2.includes('- [RUNNING] `Bash` pnpm test (1m12s)'));
    assert.ok(mdT1.includes('- **Execution Duration**: active turn (prior total 17m13s across 2 turns)'));
    assert.ok(mdT2.includes('- **Execution Duration**: active turn (prior total 17m13s across 2 turns)'));
    assert.equal(mdT2.includes('duration='), false);
    assert.equal(mdT2.includes('finished job ('), false);
  });

  void it('renders idle multi-turn totals and live markdown snapshot details cleanly', () => {
    const active = makeActiveSession();
    const inspectIdle = formatInspectorReport(
      {
        session: makeActiveSession({ turnActive: false, turnStartedAt: null }),
        git: SAMPLE_GIT,
        cwd: PREVIEW_PAYLOAD.cwd,
        nowMs: NOW_MS,
      },
      { color: false, columns: 100, sections: ['perf'] },
    );
    assert.ok(inspectIdle.includes('turn:idle (last 31s) | exec 17m13s (2t)'));

    const md = formatSessionSnapshotMarkdown({
      payload: PREVIEW_PAYLOAD,
      session: active,
      git: SAMPLE_GIT,
      nowMs: NOW_MS,
    });
    assert.ok(md.includes('- **Execution Duration**: active turn 1m24s (session total 18m37s across 3 turns)'));
    assert.ok(md.includes('- [RUNNING] `Bash` pnpm test (12s)'));
    assert.ok(md.includes('- [COMPLETED] `ReadFile` src/index.ts (420ms)'));
    assert.ok(md.includes('duration=42s'));
    assert.ok(md.includes('- `bg-1` [running] pnpm verify (18s)'));
  });
});
