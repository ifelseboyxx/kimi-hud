import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { collectGitStatus } from '../src/collectors/git-collector.ts';
import { resolveQuotaCachePath, resolveQuotaLockPath, resolveSnapshotPath } from '../src/core/paths.ts';
import { parseKimiStatusLinePayload, runHudPipeline, runHudPipelineAsync } from '../src/hud-pipeline.ts';
import { stripAnsi } from '../src/render/ansi.ts';
import { createPreviewQuota, PREVIEW_PAYLOAD } from '../src/render/format-statusline.ts';

void describe('runHudPipeline integration', () => {
  void it('keeps live 1s HUD ticking while bucketing automatic snapshot writes within 15s and staying offline when quotaPolling is off', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-snapbucket-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const sessionDir = path.join(kimiHome, 'sessions', 'ws1', 'ses-bucket');
      mkdirSync(path.join(sessionDir, 'agents', 'main'), { recursive: true });
      const t0 = 1_796_038_380_000;
      writeFileSync(
        path.join(kimiHome, 'hud-config.json'),
        `${JSON.stringify({ version: 1, preset: 'balanced', quotaPolling: false })}\n`,
        'utf8',
      );
      writeFileSync(
        path.join(kimiHome, 'session_index.jsonl'),
        `${JSON.stringify({ sessionId: 'ses-bucket', sessionDir, workDir: tmpDir })}\n`,
        'utf8',
      );
      writeFileSync(
        path.join(sessionDir, 'agents', 'main', 'wire.jsonl'),
        `${JSON.stringify({ type: 'turn.prompt', agentId: 'main', turnId: 0, time: t0 })}\n`,
        'utf8',
      );
      const payload = { ...PREVIEW_PAYLOAD, cwd: tmpDir, sessionId: 'ses-bucket' };
      const isolatedEnv: NodeJS.ProcessEnv = {
        HOME: tmpDir,
        USERPROFILE: tmpDir,
        KIMI_CODE_HOME: kimiHome,
        TERM: 'xterm-256color',
        KIMI_API_KEY: 'sk-synthetic-must-not-poll',
      };
      const snapPath = resolveSnapshotPath(kimiHome, 'ses-bucket');

      const line1 = runHudPipeline(payload, { env: isolatedEnv, kimiHome, color: true, nowMs: t0 + 1_000 });
      const st1 = statSync(snapPath);
      const line2 = runHudPipeline(payload, { env: isolatedEnv, kimiHome, color: true, nowMs: t0 + 4_000 });
      const st2 = statSync(snapPath);
      const line3 = runHudPipeline(payload, { env: isolatedEnv, kimiHome, color: true, nowMs: t0 + 16_000 });
      const st3 = statSync(snapPath);

      assert.ok(stripAnsi(line1).includes('◐ 1.0s'));
      assert.ok(stripAnsi(line2).includes('◐ 4.0s'));
      assert.ok(stripAnsi(line3).includes('◐ 16s'));
      assert.equal(st2.ino, st1.ino);
      assert.equal(st2.mtimeMs, st1.mtimeMs);
      assert.notEqual(st3.ino, st1.ino);
      assert.equal(existsSync(resolveQuotaCachePath(kimiHome)), false);
      assert.equal(existsSync(resolveQuotaLockPath(kimiHome)), false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

const THINKING_CONFIG_TOML = [
  'default_model = "kimi-code/k3.1-pro-highspeed"',
  '',
  '[thinking]',
  'enabled = true',
  'effort = "high"',
  '',
  '[models."kimi-code/k3.1-pro-highspeed"]',
  'model = "k3.1-pro-highspeed"',
  'display_name = "K3.1 Pro Highspeed 2x Usage Cost"',
  'capabilities = [ "thinking", "always_thinking", "tool_use" ]',
  'support_efforts = [ "low", "high", "max" ]',
  'default_effort = "high"',
  '',
].join('\n');

void describe('runHudPipeline thinkingEffort fallback', () => {
  void it('resolves thinkingEffort from config.toml for fresh empty sessions in both status line and snapshot', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-thinkfresh-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      mkdirSync(kimiHome, { recursive: true });
      writeFileSync(
        path.join(kimiHome, 'hud-config.json'),
        `${JSON.stringify({ version: 1, preset: 'balanced', quotaPolling: false })}\n`,
        'utf8',
      );
      writeFileSync(path.join(kimiHome, 'config.toml'), THINKING_CONFIG_TOML, 'utf8');
      const now = 1_796_270_500_000;
      const line = runHudPipeline(
        {
          ...PREVIEW_PAYLOAD,
          model: 'K3.1 Pro Highspeed 2x Usage Cost',
          cwd: tmpDir,
          sessionId: '',
          quota: createPreviewQuota(now),
        },
        {
          env: { HOME: tmpDir, USERPROFILE: tmpDir, KIMI_CODE_HOME: kimiHome, TERM: 'xterm-256color' },
          kimiHome,
          color: true,
          nowMs: now,
        },
      );
      assert.ok(stripAnsi(line).includes('[K3.1 Pro Highspeed 2x Usage Cost ◕ high]'));
      const snap = readFileSync(resolveSnapshotPath(kimiHome, tmpDir), 'utf8');
      assert.ok(snap.includes('`K3.1 Pro Highspeed 2x Usage Cost` (thinking: `high`)'));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('falls back to config.toml when wire.jsonl lacks profile.bind and prefers live wire or stdin overrides', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-thinkwire-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const sessionDir = path.join(kimiHome, 'sessions', 'ws1', 'ses-think');
      mkdirSync(path.join(sessionDir, 'agents', 'main'), { recursive: true });
      writeFileSync(
        path.join(kimiHome, 'hud-config.json'),
        `${JSON.stringify({ version: 1, preset: 'balanced', quotaPolling: false })}\n`,
        'utf8',
      );
      writeFileSync(path.join(kimiHome, 'config.toml'), THINKING_CONFIG_TOML, 'utf8');
      writeFileSync(
        path.join(kimiHome, 'session_index.jsonl'),
        `${JSON.stringify({ sessionId: 'ses-think', sessionDir, workDir: tmpDir })}\n`,
        'utf8',
      );
      writeFileSync(
        path.join(sessionDir, 'agents', 'main', 'wire.jsonl'),
        `${JSON.stringify({ type: 'turn.prompt', agentId: 'main', turnId: 0, time: 1_796_270_500_000 })}\n`,
        'utf8',
      );
      const env: NodeJS.ProcessEnv = {
        HOME: tmpDir,
        USERPROFILE: tmpDir,
        KIMI_CODE_HOME: kimiHome,
        TERM: 'xterm-256color',
      };
      const basePayload = {
        ...PREVIEW_PAYLOAD,
        model: 'K3.1 Pro Highspeed 2x Usage Cost',
        cwd: tmpDir,
        sessionId: 'ses-think',
      };

      const noBindLine = runHudPipeline(basePayload, { env, kimiHome, color: false, nowMs: 1_796_270_501_000 });
      assert.ok(noBindLine.includes('[K3.1 Pro Highspeed 2x Usage Cost ◕ high]'));

      writeFileSync(
        path.join(sessionDir, 'agents', 'main', 'wire.jsonl'),
        [
          JSON.stringify({
            type: 'profile.bind',
            agentId: 'main',
            modelAlias: 'kimi-code/k3.1-pro-highspeed',
            thinkingEffort: 'max',
            time: 1_796_270_500_000,
          }),
          JSON.stringify({ type: 'turn.prompt', agentId: 'main', turnId: 0, time: 1_796_270_500_100 }),
        ].join('\n') + '\n',
        'utf8',
      );
      const wireWinsLine = runHudPipeline(basePayload, { env, kimiHome, color: false, nowMs: 1_796_270_502_000 });
      assert.ok(wireWinsLine.includes('[K3.1 Pro Highspeed 2x Usage Cost ✦ max]'));

      const stdinWinsLine = runHudPipeline(
        { ...basePayload, thinkingEffort: 'low' },
        { env, kimiHome, color: false, nowMs: 1_796_270_503_000 },
      );
      assert.ok(stdinWinsLine.includes('[K3.1 Pro Highspeed 2x Usage Cost ◔ low]'));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('parses top-level v2.10 usages on stdin payload and collects wire compactions when only compactions is enabled', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-cmp-pipe-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const sessionDir = path.join(kimiHome, 'sessions', 'ws1', 'ses-cmppipe');
      mkdirSync(path.join(sessionDir, 'agents', 'main'), { recursive: true });
      const now = Date.parse('2026-11-28T10:00:00Z');
      writeFileSync(
        path.join(kimiHome, 'hud-config.json'),
        `${JSON.stringify({ version: 1, preset: 'minimal', segments: ['model', 'compactions', 'quota'], quotaPolling: false })}\n`,
        'utf8',
      );
      writeFileSync(
        path.join(kimiHome, 'session_index.jsonl'),
        `${JSON.stringify({ sessionId: 'ses-cmppipe', sessionDir, workDir: tmpDir })}\n`,
        'utf8',
      );
      writeFileSync(
        path.join(sessionDir, 'agents', 'main', 'wire.jsonl'),
        [
          JSON.stringify({ type: 'full_compaction.begin', agentId: 'main', source: 'auto', time: now - 5_000 }),
          JSON.stringify({
            type: 'context.apply_compaction',
            agentId: 'main',
            tokensBefore: 200_000,
            tokensAfter: 35_000,
            time: now - 4_000,
          }),
          JSON.stringify({ type: 'full_compaction.complete', agentId: 'main', time: now - 3_000 }),
        ].join('\n') + '\n',
        'utf8',
      );

      const parsed = parseKimiStatusLinePayload({
        ...PREVIEW_PAYLOAD,
        cwd: tmpDir,
        sessionId: 'ses-cmppipe',
        usages: {
          limit_5h: { used_ratio: 0.25, reset_time: '2026-11-28T12:00:00Z' },
          limit_month_total: { used_ratio: 0.3, reset_time: '2026-12-13T10:00:00Z' },
        },
      });
      assert.notEqual(parsed, null);
      assert.equal(parsed?.quota?.monthly?.remainingPct, 70);

      const line = runHudPipeline(parsed!, {
        env: { HOME: tmpDir, USERPROFILE: tmpDir, KIMI_CODE_HOME: kimiHome, NO_COLOR: '1' },
        kimiHome,
        color: false,
        nowMs: now,
      });
      assert.equal(line, '[K3] │ cmp:1 │ 5h 75%(2h) · 1m 70%(15d)');

      const boosterOnly = parseKimiStatusLinePayload({
        ...PREVIEW_PAYLOAD,
        cwd: tmpDir,
        boosterWallet: {
          balance: { type: 'BOOSTER', amount: 500_000_000, amountLeft: 250_000_000 },
          monthlyChargeLimitEnabled: false,
          monthlyUsed: { priceInCents: 100, currency: 'USD' },
        },
      });
      assert.equal(boosterOnly?.quota?.extraUsage?.balanceCents, 250);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('parses direct top-level stdin quota aliases and honors explicit quota field precedence', () => {
    assert.equal(parseKimiStatusLinePayload(PREVIEW_PAYLOAD)?.quota, undefined);

    const shortAliases = parseKimiStatusLinePayload({
      ...PREVIEW_PAYLOAD,
      '5h': { used_ratio: 0.25 },
      '1m': { used_ratio: 0.3 },
      monthCode: { used_ratio: 0.1 },
    });
    assert.equal(shortAliases?.quota?.source, 'stdin');
    assert.equal(shortAliases?.quota?.fiveHour?.remainingPct, 75);
    assert.equal(shortAliases?.quota?.monthly?.remainingPct, 70);
    assert.equal(shortAliases?.quota?.monthlyCode?.remainingPct, 90);

    const longAliases = parseKimiStatusLinePayload({
      ...PREVIEW_PAYLOAD,
      fiveHour: { limit: 100, used: 20, remaining: 80 },
      weekly: { limit: 100, used: 40, remaining: 60 },
      monthTotal: { used_ratio: 0.45 },
      monthlyCode: { used_ratio: 0.2 },
    });
    assert.equal(longAliases?.quota?.fiveHour?.remainingPct, 80);
    assert.equal(longAliases?.quota?.weekly?.remainingPct, 60);
    assert.equal(longAliases?.quota?.monthly?.remainingPct, 55);
    assert.equal(longAliases?.quota?.monthlyCode?.remainingPct, 80);

    const explicitNullQuota = parseKimiStatusLinePayload({
      ...PREVIEW_PAYLOAD,
      quota: null,
      '5h': { used_ratio: 0.25 },
    });
    assert.equal(explicitNullQuota?.quota, undefined);
  });

  void it('matches sync runHudPipeline output via runHudPipelineAsync on a dirty git repo', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-async-pipe-'));
    try {
      const kimiSync = path.join(tmpDir, 'kimi-sync');
      const kimiAsync = path.join(tmpDir, 'kimi-async');
      const repoDir = path.join(tmpDir, 'repo');
      mkdirSync(kimiSync, { recursive: true });
      mkdirSync(kimiAsync, { recursive: true });
      writeFileSync(path.join(kimiSync, 'hud-config.json'), '{"version":1,"quotaPolling":false}\n', 'utf8');
      writeFileSync(path.join(kimiAsync, 'hud-config.json'), '{"version":1,"quotaPolling":false}\n', 'utf8');
      execFileSync('git', ['init', '--template=', '-b', 'feat-async', repoDir], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test User'], { stdio: 'ignore' });
      writeFileSync(path.join(repoDir, 'a.txt'), 'one\n', 'utf8');
      execFileSync('git', ['-C', repoDir, 'add', 'a.txt'], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'ignore' });
      writeFileSync(path.join(repoDir, 'a.txt'), 'one\ntwo\n', 'utf8');

      // Warm the sync reference cache under a generous CI budget so Windows CPU contention does not
      // degrade the serial sync baseline, while keeping kimiAsync cold to exercise live async git.
      const baselineGit = collectGitStatus({ cwd: repoDir, kimiHome: kimiSync, timeoutMs: 2_000 });
      assert.equal(baselineGit?.dirty, true);
      assert.equal(baselineGit?.changedFiles, 1);
      assert.equal(baselineGit?.addedLines, 1);

      const payload = { ...PREVIEW_PAYLOAD, cwd: repoDir, gitBranch: 'feat-async', sessionId: '' };
      const now = 1_796_038_380_000;
      const syncLine = runHudPipeline(payload, { kimiHome: kimiSync, color: false, nowMs: now });
      const asyncLine = await runHudPipelineAsync(payload, { kimiHome: kimiAsync, color: false, nowMs: now });

      assert.equal(asyncLine, syncLine);
      assert.ok(asyncLine.includes('feat-async'));
      assert.ok(asyncLine.includes('1f'));
      assert.ok(asyncLine.includes('+1'));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
