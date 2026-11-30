import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { resolveQuotaCachePath, resolveQuotaLockPath, resolveSnapshotPath } from '../src/core/paths.ts';
import { runHudPipeline } from '../src/hud-pipeline.ts';
import { stripAnsi } from '../src/render/ansi.ts';
import { PREVIEW_PAYLOAD } from '../src/render/format-statusline.ts';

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
