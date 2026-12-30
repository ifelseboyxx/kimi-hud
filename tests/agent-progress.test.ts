import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { HUD_PRESETS } from '../src/core/hud-config.ts';
import { runHudPipeline } from '../src/hud-pipeline.ts';

const NOW_SEC = 1_798_600_000;
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const RUNNING = '◐ Gemini Rewrite intro 03:42';

type Json = Record<string, unknown>;

let root: string;
let project: string;
let progressDir: string;
let kimiHome: string;
let fileSeq = 0;

function job(overrides: Json = {}): Json {
  return {
    id: 'intro',
    agent: 'gemini',
    name: 'Gemini',
    title: 'Rewrite intro',
    state: 'running',
    started_at: NOW_SEC - 222,
    last_at: NOW_SEC - 4,
    ended_at: null,
    action: { kind: 'run', target: 'pnpm test' },
    steps: 17,
    reason: '',
    ...overrides,
  };
}

function finished(state: string, overrides: Json = {}): Json {
  return job({ state, started_at: NOW_SEC - 75, last_at: NOW_SEC - 10, ended_at: NOW_SEC - 10, ...overrides });
}

function progressFile(jobs: readonly Json[], overrides: Json = {}): Json {
  return {
    version: 1,
    source: 'example-runner',
    pid: process.pid,
    caller: 'kimi',
    cwd: project,
    started_at: NOW_SEC - 300,
    closed_at: null,
    jobs,
    ...overrides,
  };
}

function nextFilePath(): string {
  fileSeq += 1;
  return path.join(progressDir, `${String(NOW_SEC * 1000 + fileSeq)}-${String(process.pid)}.json`);
}

function publish(jobs: readonly Json[], overrides: Json = {}): void {
  writeFileSync(nextFilePath(), JSON.stringify(progressFile(jobs, overrides)));
}

function clearProgress(): void {
  rmSync(progressDir, { recursive: true, force: true });
  mkdirSync(progressDir);
}

function configure(config: Json): void {
  writeFileSync(path.join(kimiHome, 'hud-config.json'), JSON.stringify({ version: 1, quotaPolling: false, ...config }));
}

function segments(sessionId = 's1'): string[] {
  const line = runHudPipeline(
    {
      model: 'K3',
      cwd: project,
      gitBranch: 'main',
      permissionMode: 'auto',
      planMode: false,
      contextUsage: 0.1,
      contextTokens: 10,
      maxContextTokens: 100,
      sessionId,
      version: '2.10.0',
    },
    {
      env: { HOME: root, USERPROFILE: root, KIMI_CODE_HOME: kimiHome, AGENT_PROGRESS_DIR: progressDir },
      kimiHome,
      color: false,
      allowCacheWrite: false,
      nowMs: NOW_SEC * 1000,
    },
  );
  assert.doesNotMatch(line, /\n/);
  return line.split(' │ ');
}

function progressSegment(): string | undefined {
  return segments().find((text) => text.includes('Gemini'));
}

void describe('dispatched agent segment', () => {
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-progress-'));
    project = path.join(root, 'project');
    progressDir = path.join(root, 'agent-progress');
    kimiHome = path.join(root, 'kimi');
    for (const dir of [project, progressDir, kimiHome]) mkdirSync(dir);
    configure({});
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  void it('follows the model and mode, ahead of the workspace the host may cut off', () => {
    const quiet = segments();
    publish([job()]);
    const shown = segments();
    const at = shown.indexOf(RUNNING);
    assert.ok(at > 0 && at < shown.findIndex((text) => text.startsWith('project')), shown.join(' │ '));
    assert.deepEqual(shown.toSpliced(at, 1), quiet);
  });

  void it('appears once under every preset and survives the narrowest line', () => {
    publish([job()]);
    for (const preset of HUD_PRESETS) {
      configure({ preset });
      assert.equal(segments().filter((text) => text === RUNNING).length, 1, preset);
    }
    configure({ maxLineWidth: 50 });
    assert.equal(progressSegment(), RUNNING);
  });

  void it('changes nothing when there is nothing to show', () => {
    const quiet = segments();
    publish([job()], { cwd: path.join(root, 'other') });
    assert.deepEqual(segments(), quiet);
  });

  void it('keeps the longest-running job in its single slot and counts the others', () => {
    publish([job({ title: 'older' }), job({ title: 'busier', started_at: NOW_SEC - 100, last_at: NOW_SEC - 1 })]);
    publish([finished('success')]);
    assert.equal(progressSegment(), '◐ Gemini older 03:42 +2');
  });

  void it('gives silence and every outcome its own words', () => {
    const cases: ReadonlyArray<readonly [Json, string]> = [
      [job({ last_at: NOW_SEC - 90 }), '◌ Gemini Rewrite intro 03:42 quiet 1m30s'],
      [job({ started_at: NOW_SEC - 500, last_at: NOW_SEC - 302 }), '! Gemini Rewrite intro 08:20 no activity 5m02s'],
      [job({ state: 'queued' }), '○ Gemini Rewrite intro 03:42 queued'],
      [finished('success'), '✓ Gemini Rewrite intro 01:05 done'],
      [finished('failed'), '✗ Gemini Rewrite intro 01:05 failed'],
      [finished('timeout'), '✗ Gemini Rewrite intro 01:05 timed out'],
      [finished('cancelled'), '– Gemini Rewrite intro 01:05 cancelled'],
    ];
    for (const [data, expected] of cases) {
      clearProgress();
      publish([data]);
      assert.equal(progressSegment(), expected);
    }
  });

  void it('drops a run 30s after it closes', () => {
    publish([finished('success')], { closed_at: NOW_SEC - 29 });
    assert.notEqual(progressSegment(), undefined);
    clearProgress();
    publish([finished('success')], { closed_at: NOW_SEC - 30 });
    assert.equal(progressSegment(), undefined);
  });

  void it('marks a job interrupted when its dispatcher is gone', () => {
    const { pid } = spawnSync(process.execPath, ['-e', ''], { timeout: 10_000, windowsHide: true });
    publish([job()], { pid });
    assert.match(progressSegment() ?? '', /^✗ Gemini .* interrupted$/);
  });

  void it('hides what another client or another Kimi Code session dispatched, and keeps unnamed runs', () => {
    for (const foreign of [{ caller: 'codex' }, { session_id: 's2' }]) {
      clearProgress();
      publish([job()], foreign);
      assert.equal(progressSegment(), undefined, JSON.stringify(foreign));
    }
    for (const own of [{ session_id: 's1' }, { session_id: '' }, { caller: '' }]) {
      clearProgress();
      publish([job()], own);
      assert.equal(progressSegment(), RUNNING, JSON.stringify(own));
    }
  });

  void it('shows a run from a parent or child directory of the session', () => {
    const child = path.join(project, 'app');
    mkdirSync(child);
    for (const cwd of [child, root]) {
      clearProgress();
      publish([job()], { cwd });
      assert.equal(progressSegment(), RUNNING, cwd);
    }
  });

  void it('skips unusable files and still shows the valid one', () => {
    publish([job()]);
    publish([job()], { version: 2 });
    publish([job({ steps: -1 })]);
    publish([job({ reason: 'x'.repeat(200_000) })]);
    writeFileSync(nextFilePath(), '{ broken');
    const outside = path.join(root, 'outside.json');
    writeFileSync(outside, JSON.stringify(progressFile([job()])));
    if (process.platform !== 'win32') symlinkSync(outside, nextFilePath());
    assert.equal(progressSegment(), RUNNING);
  });

  void it('strips terminal escapes and cuts a long wide title', () => {
    const attack = `${ESC}[2J${ESC}]0;owned${BEL}\u202e`;
    publish([job({ name: `Ge${attack}mini`, title: `重${attack}写\n${'开头'.repeat(40)}` })]);
    assert.equal(progressSegment(), '◐ Gemini 重写 开头开头开头开头... 03:42');
  });
});
