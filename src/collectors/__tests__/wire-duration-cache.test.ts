import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { resolveWireCachePath } from '../../core/paths.ts';
import { loadWireCache } from '../wire-cache.ts';
import { collectSessionMetrics } from '../wire-collector.ts';

function seedWireFixture(
  tmpDir: string,
  subName: string,
  sessionId: string,
  lines: readonly unknown[],
): { readonly kimiHome: string; readonly sessionDir: string; readonly mainWire: string } {
  const kimiHome = path.join(tmpDir, subName);
  const sessionDir = path.join(kimiHome, 'sessions', 'ws1', sessionId);
  const mainDir = path.join(sessionDir, 'agents', 'main');
  mkdirSync(mainDir, { recursive: true });
  const mainWire = path.join(mainDir, 'wire.jsonl');
  writeFileSync(
    path.join(kimiHome, 'session_index.jsonl'),
    `${JSON.stringify({ sessionId, sessionDir, workDir: '/tmp/repo' })}\n`,
    'utf8',
  );
  writeFileSync(mainWire, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, 'utf8');
  return { kimiHome, sessionDir, mainWire };
}

void describe('wire v5 cache duration invariants and task overlay', () => {
  void it('matches true cache-free cold replay across v5 resume for cancel, new turn, and late ended events', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-v5-parity-'));
    try {
      const t0 = 1_796_038_367_000;
      const part1 = [
        { type: 'turn.prompt', agentId: 'main', turnId: 7, time: t0 },
        { type: 'turn.cancel', agentId: 'main', turnId: 7, time: t0 + 4_200 },
        { type: 'turn.prompt', agentId: 'main', turnId: 8, time: t0 + 5_000 },
      ];
      const part2 = [
        { type: 'turn.ended', agentId: 'main', turnId: 7, reason: 'cancelled', durationMs: 4_205, time: t0 + 5_100 },
      ];

      const incFixture = seedWireFixture(tmpDir, 'inc-home', 'ses-par', part1);
      const first = collectSessionMetrics({ kimiHome: incFixture.kimiHome, sessionId: 'ses-par' });
      assert.equal(first?.turnActive, true);
      assert.equal(first?.perf.turnCount, 1);

      appendFileSync(incFixture.mainWire, `${part2.map((l) => JSON.stringify(l)).join('\n')}\n`, 'utf8');
      const incremental = collectSessionMetrics({ kimiHome: incFixture.kimiHome, sessionId: 'ses-par' });

      // True cold replay in a separate kimiHome with zero persisted cache.
      const coldFixture = seedWireFixture(tmpDir, 'cold-home', 'ses-par', [...part1, ...part2]);
      const coldCachePath = resolveWireCachePath(coldFixture.kimiHome, `ses-par:${coldFixture.sessionDir}`);
      assert.equal(existsSync(coldCachePath), false);
      const cold = collectSessionMetrics({
        kimiHome: coldFixture.kimiHome,
        sessionId: 'ses-par',
        allowCacheWrite: false,
      });

      assert.equal(incremental?.turnActive, true);
      assert.equal(incremental?.turnStartedAt, t0 + 5_000);
      assert.equal(incremental?.perf.totalTurnDurationMs, 4_205);
      assert.equal(incremental?.perf.turnCount, 1);
      assert.equal(cold?.turnActive, incremental?.turnActive);
      assert.equal(cold?.turnStartedAt, incremental?.turnStartedAt);
      assert.equal(cold?.perf.totalTurnDurationMs, incremental?.perf.totalTurnDurationMs);
      assert.equal(cold?.perf.turnCount, incremental?.perf.turnCount);
      assert.equal(cold?.lastTurnOutcome, incremental?.lastTurnOutcome);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('rejects fractional turnCount, contradictory accounting, and legacy v4 cache then heals via rescan', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-v5-heal-'));
    try {
      const t0 = 1_796_038_367_000;
      const fx = seedWireFixture(tmpDir, 'heal-home', 'ses-heal', [
        { type: 'turn.prompt', agentId: 'main', turnId: 0, time: t0 },
        { type: 'turn.ended', agentId: 'main', turnId: 0, durationMs: 4_000, time: t0 + 4_000 },
      ]);
      const baseline = collectSessionMetrics({ kimiHome: fx.kimiHome, sessionId: 'ses-heal' });
      const cachePath = resolveWireCachePath(fx.kimiHome, `ses-heal:${baseline!.sessionDir!}`);

      // Positive control: valid v5 cache hydrates cleanly.
      assert.notEqual(loadWireCache(cachePath, 'ses-heal', baseline!.sessionDir!), null);

      const mutateAndVerifyRejected = (mutate: (raw: Record<string, unknown>) => void): void => {
        const snapshot = JSON.parse(readFileSync(cachePath, 'utf8')) as Record<string, unknown>;
        mutate(snapshot);
        writeFileSync(cachePath, JSON.stringify(snapshot), 'utf8');
        assert.equal(loadWireCache(cachePath, 'ses-heal', baseline!.sessionDir!), null);
        const healed = collectSessionMetrics({ kimiHome: fx.kimiHome, sessionId: 'ses-heal' });
        assert.equal(healed?.perf.turnCount, 1);
        assert.equal(healed?.perf.totalTurnDurationMs, 4_000);
      };

      mutateAndVerifyRejected((raw) => {
        (raw.state as Record<string, unknown>).turnCount = 1.5;
      });
      mutateAndVerifyRejected((raw) => {
        (raw.state as Record<string, unknown>).totalTurnDurationMs = 1;
      });
      mutateAndVerifyRejected((raw) => {
        (raw.state as Record<string, unknown>).turnStartedAt = t0;
      });
      mutateAndVerifyRejected((raw) => {
        raw.version = 4;
      });
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('persists v5 cache cleanly even when wire records carry huge turnIds exceeding cache limits', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-huge-tid-'));
    try {
      const t0 = 1_796_038_367_000;
      const hugeId = 't'.repeat(1_500_000);
      const fx = seedWireFixture(tmpDir, 'tid-home', 'ses-tid', [
        { type: 'turn.prompt', agentId: 'main', turnId: hugeId, time: t0 },
        { type: 'turn.ended', agentId: 'main', turnId: hugeId, durationMs: 1_200, time: t0 + 1_200 },
      ]);
      const res = collectSessionMetrics({ kimiHome: fx.kimiHome, sessionId: 'ses-tid' });
      const cachePath = resolveWireCachePath(fx.kimiHome, `ses-tid:${res!.sessionDir!}`);
      assert.equal(existsSync(cachePath), true);
      const cached = loadWireCache(cachePath, 'ses-tid', res!.sessionDir!);
      assert.notEqual(cached, null);
      assert.equal(cached?.state.totalTurnDurationMs, 1_200);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('merges terminal tasks/*.json into running wire tasks without regressing terminal wire tasks', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-task-merge-'));
    try {
      const t0 = 1_796_038_367_000;
      const fx = seedWireFixture(tmpDir, 'task-home', 'ses-task', [
        {
          type: 'task.started',
          agentId: 'main',
          info: { taskId: 'bg-merge', description: 'build', kind: 'bash', startedAt: t0 },
          time: t0,
        },
        {
          type: 'task.terminated',
          agentId: 'main',
          info: {
            taskId: 'bg-done',
            description: 'lint',
            kind: 'bash',
            status: 'completed',
            startedAt: t0,
            endedAt: t0 + 2_000,
          },
          time: t0 + 2_000,
        },
      ]);
      const tasksDir = path.join(fx.sessionDir, 'tasks');
      mkdirSync(tasksDir, { recursive: true });
      writeFileSync(
        path.join(tasksDir, 'bg-merge.json'),
        JSON.stringify({
          taskId: 'bg-merge',
          description: 'build',
          status: 'completed',
          startedAt: t0,
          endedAt: t0 + 5_000,
        }),
        'utf8',
      );
      // Stale running file must not regress an already-completed wire task.
      writeFileSync(
        path.join(tasksDir, 'bg-done.json'),
        JSON.stringify({ taskId: 'bg-done', description: 'lint', status: 'running', startedAt: t0 }),
        'utf8',
      );

      const metrics = collectSessionMetrics({ kimiHome: fx.kimiHome, sessionId: 'ses-task' });
      const merged = metrics?.backgroundTasks.find((t) => t.taskId === 'bg-merge');
      const done = metrics?.backgroundTasks.find((t) => t.taskId === 'bg-done');
      assert.equal(merged?.status, 'completed');
      assert.equal(merged?.endedAt, t0 + 5_000);
      assert.equal(done?.status, 'completed');
      assert.equal(done?.endedAt, t0 + 2_000);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
