import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { GitRepoStatus, SessionMetrics } from '../../types.ts';
import { formatOsc8Link, stripAnsi, truncateAnsi, visibleWidth } from '../ansi.ts';
import { formatInspectorReport, formatWatchPane } from '../format-inspector.ts';
import { formatSessionSnapshotMarkdown } from '../format-snapshot.ts';
import { formatStatusLine, PREVIEW_PAYLOAD } from '../format-statusline.ts';
import { formatKeybindingTemplates, formatWatchPaneTemplates } from '../format-templates.ts';

const SAMPLE_SESSION: SessionMetrics = {
  sessionId: 'ses-demo-1',
  sessionDir: '/tmp/.kimi-code/sessions/ws/ses-demo-1',
  workDir: '/Users/dev/workspace/kimi-hud',
  title: 'Implement HUD',
  modelAlias: 'kimi-code/k3.1-pro',
  thinkingEffort: 'high',
  permissionMode: 'auto',
  usage: {
    inputOther: 10_000,
    output: 2_000,
    inputCacheRead: 40_000,
    inputCacheCreation: 0,
    totalInput: 50_000,
    totalTokens: 52_000,
    cacheHitRate: 0.8,
  },
  cost: { model: 'kimi-code/k3.1-pro', usd: 0.017, cny: 0.123, knownModel: true, estimated: true },
  perf: {
    lastTtftMs: 380,
    avgTtftMs: 410,
    lastThroughputTokPerSec: 65,
    avgThroughputTokPerSec: 60,
    lastTurnDurationMs: 4200,
    totalTurnDurationMs: 4200,
    turnCount: 1,
    sampleCount: 3,
  },
  contextTokens: 110_000,
  compacting: false,
  turnActive: true,
  turnStartedAt: null,
  retryingAttempt: null,
  lastError: null,
  swarmMode: true,
  towerMode: false,
  activeTools: [
    {
      toolCallId: 'tc-9',
      name: 'ReadFile',
      target: 'src/hud-entry.ts',
      status: 'running',
      startedAt: 1000,
      endedAt: null,
      agentId: 'main',
    },
  ],
  recentTools: [],
  toolCallCount: 4,
  skills: [{ name: 'tdd', count: 2, lastActivatedAt: 900 }],
  mcps: [{ serverName: 'github', status: 'ready', toolCount: 5, error: null, updatedAt: 800 }],
  agentsMdFiles: ['/Users/dev/.kimi-code/AGENTS.md', '/Users/dev/workspace/kimi-hud/AGENTS.md'],
  subagents: [
    {
      subagentId: 'sub-1',
      name: 'reviewer',
      model: 'k3.1-pro',
      thinkingEffort: 'high',
      status: 'running',
      runInBackground: true,
      swarmIndex: 1,
      description: 'audit',
      usage: {
        inputOther: 1000,
        output: 200,
        inputCacheRead: 0,
        inputCacheCreation: 0,
        totalInput: 1000,
        totalTokens: 1200,
        cacheHitRate: 0,
      },
      error: null,
      startedAt: 950,
      endedAt: null,
    },
  ],
  todos: {
    total: 3,
    done: 1,
    inProgress: 1,
    pending: 1,
    activeTitle: 'Build renderer',
    items: [
      { title: 'Build core', status: 'done' },
      { title: 'Build renderer', status: 'in_progress' },
      { title: 'Review', status: 'pending' },
    ],
  },
  pendingApprovals: [{ id: 'ap-1', kind: 'approval', toolName: 'Shell', action: 'exec', requestedAt: 1001 }],
  backgroundTasks: [],
  wireFilesScanned: 2,
  updatedAt: 1001,
};

const SAMPLE_GIT: GitRepoStatus = {
  branch: 'feat/hud',
  detached: false,
  dirty: true,
  changedFiles: 4,
  conflictedCount: 0,
  stagedCount: 1,
  unstagedCount: 2,
  untrackedCount: 1,
  ahead: 2,
  behind: 0,
  addedLines: 42,
  deletedLines: 7,
  repoRoot: '/Users/dev/workspace/kimi-hud',
  collectedAt: 1000,
};

void describe('pure renderers', () => {
  void it('renders restrained balanced default plus full, compact, and perf presets with front-protected alerts and tps/perf dedup', () => {
    const balanced = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      session: SAMPLE_SESSION,
      git: SAMPLE_GIT,
      config: { preset: 'balanced', costCurrency: 'usd' },
    });
    assert.ok(balanced.includes('⏵ auto swarm'));
    assert.ok(balanced.includes('[K3 ◕ high]'));
    assert.ok(balanced.includes('APPROVAL(1)'));
    assert.ok(balanced.indexOf('APPROVAL(1)') < balanced.indexOf('git:(feat/hud ↑2) 4f +42 -7'));
    assert.ok(balanced.includes('65tok/s'));
    assert.ok(balanced.includes('cache 80%'));
    assert.ok(balanced.includes('$0.017'));
    assert.equal(balanced.includes('TTFT '), false);
    assert.equal(balanced.includes('▸ ReadFile'), false);
    assert.equal(balanced.includes('skill:'), false);
    assert.equal(balanced.includes('mcp:'), false);
    assert.equal(balanced.includes('agents:'), false);
    assert.equal(balanced.includes('todo:'), false);
    assert.equal(balanced.includes('AGENTS.md:'), false);
    assert.equal(balanced.includes('Ctx '), false);

    // Simulating Kimi Code CLI raw right-edge truncation: front-placed alerts survive even at 60 cols.
    const hostTruncated = truncateAnsi(balanced, 60);
    assert.ok(hostTruncated.includes('APPROVAL(1)'));

    const full = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      session: SAMPLE_SESSION,
      git: SAMPLE_GIT,
      config: { preset: 'full', costCurrency: 'usd' },
    });
    assert.ok(full.includes('⏵ auto swarm'));
    assert.ok(full.includes('[K3 ◕ high]'));
    assert.ok(full.includes('APPROVAL(1)'));
    assert.ok(full.includes('git:(feat/hud ↑2) 4f +42 -7'));
    assert.ok(full.includes('65tok/s'));
    assert.ok(full.includes('cache 80%'));
    assert.ok(full.includes('$0.017'));
    assert.ok(full.includes('▸ ReadFile(src/hud-entry.ts)'));
    assert.ok(full.includes('skill:tdd'));
    assert.ok(full.includes('mcp:1'));
    assert.ok(full.includes('agents:1/1'));
    assert.ok(full.includes('todo:1/3'));
    assert.equal(full.includes('AGENTS.md:'), false);
    assert.equal(full.includes('Ctx '), false);

    const compact = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      session: SAMPLE_SESSION,
      git: SAMPLE_GIT,
      config: { preset: 'compact', costCurrency: 'usd' },
    });
    assert.ok(compact.includes('APPROVAL(1)'));
    assert.ok(compact.includes('git:(feat/hud ↑2) 4f +42 -7'));
    assert.equal(compact.includes('tok/s'), false);
    assert.equal(compact.includes('cache '), false);
    assert.equal(compact.includes('$0.017'), false);
    assert.equal(compact.includes('ReadFile'), false);

    const perf = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      session: SAMPLE_SESSION,
      git: SAMPLE_GIT,
      config: { preset: 'perf', costCurrency: 'cny' },
    });
    assert.ok(perf.includes('TTFT 380ms 65tok/s'));
    assert.ok(perf.includes('cache 80%'));
    assert.ok(perf.includes('¥0.12'));

    // Enabling both tps and perf never prints tok/s twice.
    const bothTpsAndPerf = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      session: SAMPLE_SESSION,
      config: { preset: 'balanced', segments: ['model', 'tps', 'perf'] },
    });
    assert.equal(bothTpsAndPerf.split('65tok/s').length - 1, 1);
  });

  void it('spotlights most recent skill, deduplicates MCP failure alerts, supports rules chip, and compacts by priority', () => {
    const richSession: SessionMetrics = {
      ...SAMPLE_SESSION,
      skills: [
        { name: 'writing-for-agents', count: 3, lastActivatedAt: 500 },
        { name: 'ask-matt', count: 1, lastActivatedAt: 1200 },
      ],
      mcps: [
        { serverName: 'kimi-cu', status: 'ready', toolCount: 20, error: null, updatedAt: 900 },
        { serverName: 'jira', status: 'failed', toolCount: 0, error: 'timeout', updatedAt: 950 },
      ],
    };

    // Active turn highlights the most recently activated skill in cyan; failed MCP renders mcp:1/2! without duplicate MCP!(1).
    const activeAnsi = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      session: richSession,
      git: SAMPLE_GIT,
      config: { preset: 'balanced', segments: ['mode', 'model', 'skills', 'mcps', 'rules', 'alerts'] },
    });
    const activePlain = stripAnsi(activeAnsi);
    assert.ok(activePlain.includes('skill:ask-matt +1'));
    assert.ok(activePlain.includes('mcp:1/2!'));
    assert.ok(activePlain.includes('AGENTS.md:2'));
    assert.ok(activePlain.includes('APPROVAL(1)'));
    assert.equal(activePlain.includes('MCP!(1)'), false);
    assert.ok(activeAnsi.includes('\x1b[96mskill:ask-matt +1\x1b[39m'));

    // Settled idle turn renders the skill chip in crisp gray (never SGR 2 dim); positive control when mcps is disabled: alerts still surfaces MCP!(1).
    const settledAnsi = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      session: { ...richSession, turnActive: false },
      git: SAMPLE_GIT,
      config: { preset: 'compact', segments: ['model', 'skills', 'alerts'] },
    });
    assert.ok(settledAnsi.includes('\x1b[90mskill:ask-matt +1\x1b[39m'));
    assert.equal(settledAnsi.includes('\x1b[2m'), false);
    assert.ok(stripAnsi(settledAnsi).includes('MCP!(1)'));

    // When activity is omitted (default balanced), alerts surfaces compacting; when activity is enabled (full), no duplicate.
    const compactingBalanced = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      session: { ...richSession, compacting: true, compaction: { count: 2, last: null } },
      git: SAMPLE_GIT,
      config: { preset: 'balanced' },
    });
    assert.ok(compactingBalanced.includes('compacting'));
    assert.ok(compactingBalanced.includes('cmp:2'));
    assert.ok(compactingBalanced.includes('MCP!(1)'));
    assert.ok(compactingBalanced.indexOf('compacting') < compactingBalanced.indexOf('git:(feat/hud ↑2) 4f'));

    const compactingFull = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      session: { ...richSession, compacting: true, compaction: { count: 2, last: null } },
      git: SAMPLE_GIT,
      config: { preset: 'full' },
    });
    assert.equal(compactingFull.split('compacting').length - 1, 1);
    assert.ok(compactingFull.includes('cmp:2'));

    // Priority-aware maxLineWidth drops low-priority chips first while protecting APPROVAL(1) and OSC 8 snapshot.
    const clamped = formatStatusLine(PREVIEW_PAYLOAD, {
      color: true,
      session: SAMPLE_SESSION,
      git: SAMPLE_GIT,
      snapshotUrl: 'file:///tmp/kimi_hud_snapshot.md',
      config: { preset: 'balanced', maxLineWidth: 68 },
    });
    assert.ok(visibleWidth(clamped) <= 68);
    assert.ok(stripAnsi(clamped).includes('APPROVAL(1)'));
    assert.ok(stripAnsi(clamped).includes('snapshot'));
    assert.ok(clamped.includes('\x1b]8;;file:///tmp/kimi_hud_snapshot.md\x1b\\'));
  });

  void it('truncates ANSI and OSC 8 hyperlinks safely while stripping non-SGR CSI even on short strings', () => {
    const link = formatOsc8Link('very-long-snapshot-link-label', 'file:///tmp/snap.md', true);
    const truncated = truncateAnsi(link, 12);
    assert.ok(visibleWidth(truncated) <= 12);
    assert.ok(truncated.includes('\x1b]8;;\x1b\\'));
    assert.equal(stripAnsi(truncated).endsWith('...'), true);

    const shortWithCsi = truncateAnsi('a\x1b[2Jb', 10);
    assert.equal(shortWithCsi, 'ab');

    const poisonedLink = formatOsc8Link('snap', 'file:///tmp/a\x1b\\evil\x07', true);
    assert.equal(poisonedLink.includes('\x07'), false);
    assert.equal(stripAnsi(poisonedLink), 'snap');
  });

  void it('prefers detached HEAD over stale payload branch and preserves backticks in markdown code spans', () => {
    const detachedLine = formatStatusLine(
      { ...PREVIEW_PAYLOAD, gitBranch: 'old-branch' },
      { color: false, git: { ...SAMPLE_GIT, branch: null, detached: true } },
    );
    assert.ok(detachedLine.includes('git:(@HEAD ↑2) 4f'));
    assert.equal(detachedLine.includes('old-branch'), false);

    const mdBacktick = formatSessionSnapshotMarkdown({
      payload: { ...PREVIEW_PAYLOAD, cwd: '/work/a`b' },
      session: null,
      git: null,
    });
    assert.ok(mdBacktick.includes('``/work/a`b``'));
  });

  void it('renders markdown snapshot and section-filtered ANSI inspector and narrow watch panes', () => {
    const md = formatSessionSnapshotMarkdown({
      payload: PREVIEW_PAYLOAD,
      session: { ...SAMPLE_SESSION, title: 'Demo ![img](http://evil/x) `code`' },
      git: SAMPLE_GIT,
      currency: 'both',
    });
    assert.ok(md.includes('# Kimi HUD Session Snapshot'));
    assert.ok(md.includes('**AGENTS.md (2)**'));
    assert.ok(md.includes('## Pending Approvals'));
    assert.ok(md.includes('`ReadFile`'));
    assert.equal(md.includes('![img](http://evil/x)'), false);

    const compactWatchRich = formatWatchPane(
      { session: SAMPLE_SESSION, git: SAMPLE_GIT, cwd: PREVIEW_PAYLOAD.cwd },
      { color: false, columns: 88, preset: 'compact' },
    );
    assert.ok(compactWatchRich.includes('AGENTS.md:2'));
    assert.ok(compactWatchRich.includes('Skills   tdd(x2)'));
    assert.ok(compactWatchRich.includes('MCPs     github(5)'));

    const toolsOnly = formatInspectorReport(
      { session: SAMPLE_SESSION, git: SAMPLE_GIT, cwd: PREVIEW_PAYLOAD.cwd },
      { color: false, sections: ['tools', 'todos'], columns: 80 },
    );
    assert.ok(toolsOnly.includes('Tools (4)'));
    assert.ok(toolsOnly.includes('Todos (1/3)'));
    assert.equal(toolsOnly.includes('Skills'), false);

    const swarmWatch = formatWatchPane(
      { session: SAMPLE_SESSION, git: SAMPLE_GIT, cwd: PREVIEW_PAYLOAD.cwd },
      { color: false, columns: 70, preset: 'swarm' },
    );
    assert.ok(swarmWatch.includes('Agents (1)'));

    const narrowWatch = formatWatchPane(
      { session: SAMPLE_SESSION, git: SAMPLE_GIT, cwd: PREVIEW_PAYLOAD.cwd },
      { color: false, columns: 48, preset: 'full' },
    );
    for (const line of narrowWatch.split('\n')) {
      assert.ok(visibleWidth(line) <= 48);
    }
    assert.equal(narrowWatch.includes('Skills'), false);

    // Idle 0-turn session shows an explicit hint in inspect and collapses empty sections in watch.
    const idleSession: SessionMetrics = {
      ...SAMPLE_SESSION,
      title: null,
      usage: {
        inputOther: 0,
        output: 0,
        inputCacheRead: 0,
        inputCacheCreation: 0,
        totalInput: 0,
        totalTokens: 0,
        cacheHitRate: null,
      },
      cost: null,
      turnActive: false,
      activeTools: [],
      recentTools: [],
      toolCallCount: 0,
      skills: [],
      mcps: [],
      agentsMdFiles: [],
      subagents: [],
      todos: { total: 0, done: 0, inProgress: 0, pending: 0, activeTitle: null, items: [] },
      pendingApprovals: [],
    };
    const idleInspect = formatInspectorReport(
      { session: idleSession, git: SAMPLE_GIT, cwd: PREVIEW_PAYLOAD.cwd },
      { color: false },
    );
    assert.ok(idleInspect.includes('Idle session (no turns recorded yet)'));
    const idleWatch = formatWatchPane(
      { session: idleSession, git: SAMPLE_GIT, cwd: PREVIEW_PAYLOAD.cwd },
      { color: false, preset: 'compact' },
    );
    assert.ok(idleWatch.includes('Idle session (no turns recorded yet)'));
    assert.equal(idleWatch.includes('Tools (0)'), false);
    assert.equal(idleWatch.includes('Skills'), false);
    assert.equal(idleWatch.includes('MCPs'), false);
    assert.equal(idleWatch.includes('Todos (0/0)'), false);

    // Structured lastError renders cleanly in both inspector and Markdown snapshot.
    const errSession: SessionMetrics = { ...idleSession, lastError: 'Rate limit exceeded' };
    const errInspect = formatInspectorReport(
      { session: errSession, git: SAMPLE_GIT, cwd: PREVIEW_PAYLOAD.cwd },
      { color: false },
    );
    assert.ok(errInspect.includes('Last Error: Rate limit exceeded'));
    const errMd = formatSessionSnapshotMarkdown({ session: errSession, git: SAMPLE_GIT });
    assert.ok(errMd.includes('**Last Error**: Rate limit exceeded'));
  });

  void it('compacts large git diff line counts on statusline across k and M thresholds', () => {
    const renderGit = (addedLines: number, deletedLines: number): string =>
      formatStatusLine(PREVIEW_PAYLOAD, {
        color: false,
        git: { ...SAMPLE_GIT, ahead: 0, behind: 0, addedLines, deletedLines },
        config: { preset: 'minimal', segments: ['git'] },
      });

    assert.equal(renderGit(999, 12), 'git:(feat/hud) 4f +999 -12');
    assert.equal(renderGit(1_000, 3_549), 'git:(feat/hud) 4f +1.0k -3.5k');
    assert.equal(renderGit(9_949, 9_950), 'git:(feat/hud) 4f +9.9k -10k');
    assert.equal(renderGit(20_249, 13_445), 'git:(feat/hud) 4f +20k -13k');
    assert.equal(renderGit(999_499, 999_500), 'git:(feat/hud) 4f +999k -1.0M');
    assert.equal(renderGit(1_240_000, 9_949_999), 'git:(feat/hud) 4f +1.2M -9.9M');
    assert.equal(renderGit(9_950_000, 12_345_678), 'git:(feat/hud) 4f +10M -12M');
    assert.equal(renderGit(999.9, 0), 'git:(feat/hud) 4f +999');
    assert.equal(renderGit(0, 0), 'git:(feat/hud) 4f');
    assert.equal(renderGit(Number.POSITIVE_INFINITY, Number.NaN), 'git:(feat/hud) 4f');

    const conflicted = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      git: { ...SAMPLE_GIT, conflictedCount: 2 },
      config: { preset: 'minimal', segments: ['git'] },
    });
    assert.equal(conflicted, 'git:(feat/hud =2 ↑2) 4f +42 -7');

    const narrow = formatStatusLine(PREVIEW_PAYLOAD, {
      color: false,
      git: { ...SAMPLE_GIT, conflictedCount: 2 },
      config: { preset: 'minimal', segments: ['git'], maxLineWidth: 90 },
    });
    assert.equal(narrow, 'git:(feat/hud =2) 4f');
  });

  void it('keeps exact git diff line counts in inspector and markdown snapshot', () => {
    const largeGit: GitRepoStatus = { ...SAMPLE_GIT, addedLines: 20_249, deletedLines: 13_445 };

    const inspect = formatInspectorReport(
      { session: SAMPLE_SESSION, git: largeGit, cwd: PREVIEW_PAYLOAD.cwd },
      { color: false, sections: ['git'] },
    );
    assert.ok(inspect.includes('+20249 -13445'));

    const md = formatSessionSnapshotMarkdown({
      payload: PREVIEW_PAYLOAD,
      session: SAMPLE_SESSION,
      git: largeGit,
    });
    assert.ok(md.includes('diff=+20249/-13445'));
  });

  void it('renders fallback thinkingEffort in snapshot and inspector when session thinkingEffort is missing', () => {
    const mdNoSession = formatSessionSnapshotMarkdown({
      payload: { ...PREVIEW_PAYLOAD, model: 'K3.1 Pro Highspeed 2x Usage Cost', sessionId: '' },
      session: null,
      git: null,
      thinkingEffort: 'high',
    });
    assert.ok(mdNoSession.includes('`K3.1 Pro Highspeed 2x Usage Cost` (thinking: `high`)'));

    const mdStdinWins = formatSessionSnapshotMarkdown({
      payload: { ...PREVIEW_PAYLOAD, thinkingEffort: 'max' },
      session: SAMPLE_SESSION,
      git: null,
      thinkingEffort: 'low',
    });
    assert.ok(mdStdinWins.includes('(thinking: `max`)'));

    const inspectFallback = formatInspectorReport(
      {
        session: { ...SAMPLE_SESSION, thinkingEffort: null },
        git: null,
        cwd: PREVIEW_PAYLOAD.cwd,
        thinkingEffort: 'high',
      },
      { color: false, sections: ['context'] },
    );
    assert.ok(inspectFallback.includes('think:high'));

    const inspectNoSession = formatInspectorReport(
      { session: null, git: null, cwd: PREVIEW_PAYLOAD.cwd, thinkingEffort: 'high\x1b[31m\nBAD' },
      { color: false, sections: ['context'] },
    );
    assert.ok(inspectNoSession.includes('think:high BAD'));
    assert.equal(inspectNoSession.includes('\x1b'), false);
  });

  void it('renders keybinding and watch pane templates for supported terminals', () => {
    assert.ok(formatKeybindingTemplates('tmux').includes('display-popup'));
    assert.ok(formatKeybindingTemplates('all').includes('WezTerm'));
    assert.ok(formatWatchPaneTemplates('kitty').includes('kimi-hud watch'));
  });
});
