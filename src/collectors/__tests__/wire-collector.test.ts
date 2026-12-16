import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { resolveWireCachePath } from '../../core/paths.ts';
import { loadWireCache } from '../wire-cache.ts';
import { collectSessionMetrics } from '../wire-collector.ts';

void describe('wire-collector incremental scanning', () => {
  void it('scans incrementally across appends, handles partial lines, and rescans cleanly on truncation', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-wire-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const sessionDir = path.join(kimiHome, 'sessions', 'ws1', 'ses-inc');
      const mainDir = path.join(sessionDir, 'agents', 'main');
      const subDir = path.join(sessionDir, 'agents', 'sub-1');
      mkdirSync(mainDir, { recursive: true });
      mkdirSync(subDir, { recursive: true });

      const mainWire = path.join(mainDir, 'wire.jsonl');
      const subWire = path.join(subDir, 'wire.jsonl');
      writeFileSync(
        path.join(kimiHome, 'session_index.jsonl'),
        `${JSON.stringify({ sessionId: 'ses-inc', sessionDir, workDir: '/tmp/repo' })}\n`,
        'utf8',
      );

      writeFileSync(
        mainWire,
        [
          JSON.stringify({ type: 'metadata', protocol_version: '1.5', created_at: 100 }),
          JSON.stringify({
            type: 'config.update',
            agentId: 'main',
            modelAlias: 'kimi-code/k3.1-pro',
            thinkingEffort: 'high',
            time: 101,
          }),
          JSON.stringify({
            type: 'usage.record',
            agentId: 'main',
            model: 'kimi-code/k3.1-pro',
            usage: { inputOther: 1000, output: 200, inputCacheRead: 500, inputCacheCreation: 0 },
            time: 102,
          }),
        ].join('\n') + '\n',
        'utf8',
      );

      writeFileSync(
        subWire,
        `${JSON.stringify({
          type: 'usage.record',
          agentId: 'sub-1',
          model: 'kimi-code/k3.1-pro',
          usage: { inputOther: 300, output: 100, inputCacheRead: 0, inputCacheCreation: 0 },
          time: 103,
        })}\n`,
        'utf8',
      );

      const first = collectSessionMetrics({ kimiHome, sessionId: 'ses-inc' });
      assert.notEqual(first, null);
      assert.equal(first?.usage.inputOther, 1300);
      assert.equal(first?.usage.output, 300);
      assert.equal(first?.wireFilesScanned, 2);

      // Write a partial JSON line without newline — should not corrupt or advance past it.
      const partialLine = JSON.stringify({
        type: 'usage.record',
        agentId: 'main',
        model: 'kimi-code/k3.1-pro',
        usage: { inputOther: 400, output: 50, inputCacheRead: 0, inputCacheCreation: 0 },
        time: 104,
      });
      appendFileSync(mainWire, partialLine.slice(0, 30), 'utf8');
      const mid = collectSessionMetrics({ kimiHome, sessionId: 'ses-inc' });
      assert.equal(mid?.usage.inputOther, 1300);

      // Finish flushing the line with trailing newline — incremental scan picks it up once.
      appendFileSync(mainWire, `${partialLine.slice(30)}\n`, 'utf8');
      const second = collectSessionMetrics({ kimiHome, sessionId: 'ses-inc' });
      assert.equal(second?.usage.inputOther, 1700);
      assert.equal(second?.usage.output, 350);

      // Truncate/overwrite wire.jsonl — detector triggers full rescan with fresh numbers.
      writeFileSync(
        mainWire,
        `${JSON.stringify({
          type: 'usage.record',
          agentId: 'main',
          model: 'kimi-code/k3.1-pro',
          usage: { inputOther: 50, output: 10, inputCacheRead: 0, inputCacheCreation: 0 },
          time: 200,
        })}\n`,
        'utf8',
      );
      const third = collectSessionMetrics({ kimiHome, sessionId: 'ses-inc' });
      assert.equal(third?.usage.inputOther, 350);
      assert.equal(third?.usage.output, 110);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('skips symlinked wire.jsonl after verifying regular wire file works', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-wiresym-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const sessionDir = path.join(kimiHome, 'sessions', 'ws1', 'ses-sym');
      const mainDir = path.join(sessionDir, 'agents', 'main');
      mkdirSync(mainDir, { recursive: true });
      const outsideFile = path.join(tmpDir, 'outside.jsonl');
      const wireLine = `${JSON.stringify({
        type: 'usage.record',
        agentId: 'main',
        model: 'k3',
        usage: { inputOther: 99, output: 1, inputCacheRead: 0, inputCacheCreation: 0 },
        time: 10,
      })}\n`;
      writeFileSync(outsideFile, wireLine, 'utf8');
      const mainWire = path.join(mainDir, 'wire.jsonl');
      writeFileSync(mainWire, wireLine, 'utf8');
      writeFileSync(
        path.join(kimiHome, 'session_index.jsonl'),
        `${JSON.stringify({ sessionId: 'ses-sym', sessionDir, workDir: '/tmp/repo' })}\n`,
        'utf8',
      );

      // Positive control: regular wire.jsonl is scanned.
      const good = collectSessionMetrics({ kimiHome, sessionId: 'ses-sym', allowCacheWrite: false });
      assert.equal(good?.wireFilesScanned, 1);
      assert.equal(good?.usage.inputOther, 99);

      // Replace wire.jsonl with symlink -> must be ignored.
      rmSync(mainWire);
      symlinkSync(outsideFile, mainWire);
      const blocked = collectSessionMetrics({ kimiHome, sessionId: 'ses-sym', allowCacheWrite: false });
      assert.equal(blocked?.wireFilesScanned, 0);
      assert.equal(blocked?.usage.totalTokens, 0);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('recovers cleanly via full rescan when persisted wire cache has malformed scalar/array fields', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-badcache-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const sessionDir = path.join(kimiHome, 'sessions', 'ws1', 'ses-badc');
      const mainDir = path.join(sessionDir, 'agents', 'main');
      mkdirSync(mainDir, { recursive: true });
      writeFileSync(
        path.join(kimiHome, 'session_index.jsonl'),
        `${JSON.stringify({ sessionId: 'ses-badc', sessionDir, workDir: '/tmp/repo' })}\n`,
        'utf8',
      );
      writeFileSync(
        path.join(mainDir, 'wire.jsonl'),
        `${JSON.stringify({
          type: 'usage.record',
          agentId: 'main',
          model: 'kimi-code/k3.1-pro',
          usage: { inputOther: 500, output: 100, inputCacheRead: 0, inputCacheCreation: 0 },
          time: 10,
        })}\n`,
        'utf8',
      );

      // Baseline creates valid cache.
      const ok = collectSessionMetrics({ kimiHome, sessionId: 'ses-badc' });
      assert.equal(ok?.usage.inputOther, 500);

      // Corrupt cache with invalid scalar and null todos while preserving matching version/cursors.
      const cacheDir = path.join(kimiHome, 'cache');
      const cacheName = readdirSync(cacheDir).find((f) => f.startsWith('kimi_hud_wire_'));
      assert.notEqual(cacheName, undefined);
      const cacheFile = path.join(cacheDir, cacheName!);
      const rawCache = JSON.parse(readFileSync(cacheFile, 'utf8')) as Record<string, unknown>;
      const st = rawCache.state as Record<string, unknown>;
      st.ttftSumMs = 'not-a-number';
      st.todos = null;
      st.subagents = { broken: null };
      writeFileSync(cacheFile, JSON.stringify(rawCache), 'utf8');

      const healed = collectSessionMetrics({ kimiHome, sessionId: 'ses-badc' });
      assert.notEqual(healed, null);
      assert.equal(healed?.usage.inputOther, 500);
      assert.equal(healed?.perf.avgTtftMs, null);

      // Subagent cache with null derived totalTokens must fail cache validation and rescan cleanly.
      writeFileSync(
        path.join(mainDir, 'wire.jsonl'),
        [
          JSON.stringify({
            type: 'subagent.spawned',
            agentId: 'main',
            subagentId: 'sub-a',
            subagentName: 'worker',
            time: 10,
          }),
          JSON.stringify({
            type: 'subagent.completed',
            agentId: 'main',
            subagentId: 'sub-a',
            usage: { inputOther: 120, output: 30, inputCacheRead: 0, inputCacheCreation: 0 },
            time: 11,
          }),
        ].join('\n') + '\n',
        'utf8',
      );
      const withSub = collectSessionMetrics({ kimiHome, sessionId: 'ses-badc' });
      assert.equal(withSub?.subagents[0]?.usage.totalTokens, 150);

      // Positive control: persisted wire cache with subagents hydrates cleanly on subsequent load.
      const hydrated = loadWireCache(
        resolveWireCachePath(kimiHome, `ses-badc:${withSub!.sessionDir!}`),
        'ses-badc',
        withSub!.sessionDir!,
      );
      assert.notEqual(hydrated, null);
      assert.equal(hydrated?.state.subagents['sub-a']?.usage.totalTokens, 150);

      const subCache = JSON.parse(readFileSync(cacheFile, 'utf8')) as {
        state: { subagents: Record<string, { usage: { totalTokens: unknown } }> };
      };
      subCache.state.subagents['sub-a']!.usage.totalTokens = null;
      writeFileSync(cacheFile, JSON.stringify(subCache), 'utf8');
      const healedSub = collectSessionMetrics({ kimiHome, sessionId: 'ses-badc' });
      assert.equal(healedSub?.subagents[0]?.usage.totalTokens, 150);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('advances cleanly past oversized >4MiB WAL lines without stalling trailing events', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-hugewire-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const sessionDir = path.join(kimiHome, 'sessions', 'ws1', 'ses-huge');
      const mainDir = path.join(sessionDir, 'agents', 'main');
      mkdirSync(mainDir, { recursive: true });
      writeFileSync(
        path.join(kimiHome, 'session_index.jsonl'),
        `${JSON.stringify({ sessionId: 'ses-huge', sessionDir, workDir: '/tmp/repo' })}\n`,
        'utf8',
      );
      const hugePayload = `{"type":"blob","data":"${'x'.repeat(4_500_000)}"}\n`;
      const trailingEvent = `${JSON.stringify({
        type: 'usage.record',
        agentId: 'main',
        model: 'kimi-code/k3.1-pro',
        usage: { inputOther: 777, output: 23, inputCacheRead: 0, inputCacheCreation: 0 },
        time: 50,
      })}\n`;
      writeFileSync(path.join(mainDir, 'wire.jsonl'), `${hugePayload}${trailingEvent}`, 'utf8');

      const first = collectSessionMetrics({ kimiHome, sessionId: 'ses-huge' });
      assert.equal(first?.usage.inputOther, 777);
      assert.equal(first?.usage.output, 23);

      // Re-reading from committed cursor must not double-count trailing event.
      const second = collectSessionMetrics({ kimiHome, sessionId: 'ses-huge' });
      assert.equal(second?.usage.inputOther, 777);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('keeps cold replay and incremental scans consistent across main and subagent wire timestamps', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-order-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const sessionDir = path.join(kimiHome, 'sessions', 'ws1', 'ses-order');
      const mainDir = path.join(sessionDir, 'agents', 'main');
      const workerDir = path.join(sessionDir, 'agents', 'worker-1');
      mkdirSync(mainDir, { recursive: true });
      mkdirSync(workerDir, { recursive: true });
      writeFileSync(
        path.join(kimiHome, 'session_index.jsonl'),
        `${JSON.stringify({ sessionId: 'ses-order', sessionDir, workDir: '/tmp/repo' })}\n`,
        'utf8',
      );
      writeFileSync(
        path.join(workerDir, 'wire.jsonl'),
        [
          JSON.stringify({
            type: 'mcp.server_failed',
            agentId: 'worker-1',
            serverName: 'docs',
            error: 'timeout',
            time: 100,
          }),
          JSON.stringify({ type: 'swarm_mode.enter', agentId: 'worker-1', time: 105 }),
        ].join('\n') + '\n',
        'utf8',
      );
      writeFileSync(
        path.join(mainDir, 'wire.jsonl'),
        `${JSON.stringify({ type: 'mcp.server_failure_resolved', agentId: 'main', serverName: 'docs', time: 200 })}\n`,
        'utf8',
      );

      const cold = collectSessionMetrics({ kimiHome, sessionId: 'ses-order', allowCacheWrite: false });
      assert.equal(cold?.mcps.find((m) => m.serverName === 'docs')?.status, 'ready');
      assert.equal(cold?.swarmMode, false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('persists main-agent compactions across wire cache v6 incremental deltas and rejects corrupt compaction invariants', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-cmpcache-'));
    try {
      const t0 = 1_796_038_500_000;
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const sessionDir = path.join(kimiHome, 'sessions', 'ws1', 'ses-cmpv6');
      const mainDir = path.join(sessionDir, 'agents', 'main');
      mkdirSync(mainDir, { recursive: true });
      const mainWire = path.join(mainDir, 'wire.jsonl');
      writeFileSync(
        path.join(kimiHome, 'session_index.jsonl'),
        `${JSON.stringify({ sessionId: 'ses-cmpv6', sessionDir, workDir: '/tmp/repo' })}\n`,
        'utf8',
      );
      writeFileSync(
        mainWire,
        [
          JSON.stringify({ type: 'full_compaction.begin', agentId: 'main', source: 'manual', time: t0 }),
          JSON.stringify({
            type: 'context.apply_compaction',
            agentId: 'main',
            tokensBefore: 264_000,
            tokensAfter: 40_000,
            compactedCount: 120,
            time: t0 + 500,
          }),
        ].join('\n') + '\n',
        'utf8',
      );

      const mid = collectSessionMetrics({ kimiHome, sessionId: 'ses-cmpv6' });
      assert.equal(mid?.compacting, true);
      assert.equal(mid?.compaction?.count, 0);

      appendFileSync(
        mainWire,
        `${JSON.stringify({ type: 'full_compaction.complete', agentId: 'main', time: t0 + 1_000 })}\n`,
        'utf8',
      );
      const done = collectSessionMetrics({ kimiHome, sessionId: 'ses-cmpv6' });
      assert.equal(done?.compacting, false);
      assert.deepEqual(done?.compaction, {
        count: 1,
        last: {
          trigger: 'manual',
          tokensBefore: 264_000,
          tokensAfter: 40_000,
          compactedMessages: 120,
          completedAt: t0 + 1_000,
        },
      });

      const cachePath = resolveWireCachePath(kimiHome, `ses-cmpv6:${done!.sessionDir!}`);
      const valid = loadWireCache(cachePath, 'ses-cmpv6', done!.sessionDir!);
      assert.notEqual(valid, null);
      assert.equal(valid?.version, 6);
      assert.equal(valid?.state.compactionCount, 1);

      const assertCorruptRejectedAndHeals = (mutate: (raw: Record<string, unknown>) => void): void => {
        const snapshot = JSON.parse(readFileSync(cachePath, 'utf8')) as Record<string, unknown>;
        mutate(snapshot);
        writeFileSync(cachePath, JSON.stringify(snapshot), 'utf8');
        assert.equal(loadWireCache(cachePath, 'ses-cmpv6', done!.sessionDir!), null);
        const healed = collectSessionMetrics({ kimiHome, sessionId: 'ses-cmpv6' });
        assert.equal(healed?.compaction?.count, 1);
        assert.equal(healed?.compaction?.last?.trigger, 'manual');
      };

      assertCorruptRejectedAndHeals((raw) => {
        (raw.state as Record<string, unknown>).compacting = true;
      });
      assertCorruptRejectedAndHeals((raw) => {
        (raw.state as Record<string, unknown>).compactionCount = 0;
      });
      assertCorruptRejectedAndHeals((raw) => {
        (raw.state as Record<string, unknown>).lastCompaction = null;
      });
      assertCorruptRejectedAndHeals((raw) => {
        raw.version = 5;
      });
      assertCorruptRejectedAndHeals((raw) => {
        const st = raw.state as { lastCompaction: Record<string, unknown> };
        st.lastCompaction.trigger = 'bogus';
      });
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
