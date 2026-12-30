import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HUD_DIST = path.join(ROOT_DIR, 'dist', 'hud.mjs');
const CLI_DIST = path.join(ROOT_DIR, 'dist', 'cli.mjs');

void describe('dist bundles smoke tests', () => {
  void it('renders a single line from dist/hud.mjs within 300ms-class stdin contract', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-smoke-'));
    try {
      const payload = JSON.stringify({
        model: 'K3',
        cwd: '/tmp/demo-repo',
        gitBranch: 'main',
        permissionMode: 'yolo',
        planMode: true,
        contextUsage: 0.35,
        contextTokens: 90_000,
        maxContextTokens: 262_144,
        sessionId: 'ses-smoke',
        version: '2.8.1',
      });

      const out = execFileSync(process.execPath, [HUD_DIST], {
        input: payload,
        encoding: 'utf8',
        env: { ...process.env, KIMI_CODE_HOME: tmpDir, AGENT_PROGRESS_DIR: tmpDir, NO_COLOR: '1' },
        timeout: 5_000,
      });

      assert.equal(out, '[K3] │ ⏵⏵ YOLO ‖ plan │ demo-repo git:(main)\n');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('enriches HUD output from wire.jsonl + git repo + writes OSC 8 snapshot without modifying host config', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-rich-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const repoDir = path.join(tmpDir, 'demo-repo');
      const sessionDir = path.join(kimiHome, 'sessions', 'ws1', 'ses-rich');
      mkdirSync(path.join(sessionDir, 'agents', 'main'), { recursive: true });
      execFileSync('git', ['init', '--template=', '-b', 'feat-hud', repoDir], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'config', 'user.email', 't@example.com'], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
      writeFileSync(path.join(repoDir, 'file.txt'), 'a\nb\n', 'utf8');
      execFileSync('git', ['-C', repoDir, 'add', 'file.txt'], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'ignore' });
      writeFileSync(path.join(repoDir, 'file.txt'), 'a\nb\nc\n', 'utf8');

      writeFileSync(
        path.join(kimiHome, 'session_index.jsonl'),
        `${JSON.stringify({ sessionId: 'ses-rich', sessionDir, workDir: repoDir })}\n`,
        'utf8',
      );
      writeFileSync(
        path.join(sessionDir, 'agents', 'main', 'wire.jsonl'),
        [
          JSON.stringify({
            type: 'config.update',
            agentId: 'main',
            modelAlias: 'kimi-code/k3.1-pro',
            thinkingEffort: 'high',
            time: 100,
          }),
          JSON.stringify({
            type: 'usage.record',
            agentId: 'main',
            model: 'kimi-code/k3.1-pro',
            usage: { inputOther: 50_000, output: 10_000, inputCacheRead: 100_000, inputCacheCreation: 0 },
            time: 101,
          }),
          JSON.stringify({
            type: 'mcp.tools_discovered',
            agentId: 'main',
            serverName: 'kimi-cu',
            enabledNames: ['list_apps'],
            time: 102,
          }),
          JSON.stringify({
            type: 'context.append_message',
            agentId: 'main',
            message: { role: 'user', origin: { kind: 'user', skillActivations: [{ skillName: 'ask-matt' }] } },
            time: 103,
          }),
          JSON.stringify({
            type: 'changeNotifier.snapshot',
            agentId: 'main',
            agentsMdFiles: { '/repo/AGENTS.md': 'h1' },
            time: 104,
          }),
          JSON.stringify({
            type: 'context.append_loop_event',
            agentId: 'main',
            event: {
              type: 'step.end',
              llmFirstTokenLatencyMs: 420,
              llmStreamDurationMs: 2_000,
              usage: { inputOther: 50_000, output: 120, inputCacheRead: 100_000, inputCacheCreation: 0 },
            },
            time: 104,
          }),
          JSON.stringify({
            type: 'turn.ended',
            agentId: 'main',
            durationMs: 12_400,
            time: 105,
          }),
        ].join('\n') + '\n',
        'utf8',
      );

      const payload = JSON.stringify({
        model: 'K3.1 Pro',
        cwd: repoDir,
        gitBranch: 'feat-hud',
        permissionMode: 'auto',
        planMode: false,
        contextUsage: 0.25,
        contextTokens: 60_000,
        maxContextTokens: 262_144,
        sessionId: 'ses-rich',
        version: '2.8.1',
      });

      const out = execFileSync(process.execPath, [HUD_DIST], {
        input: payload,
        encoding: 'utf8',
        env: {
          ...process.env,
          KIMI_CODE_HOME: kimiHome,
          AGENT_PROGRESS_DIR: kimiHome,
          TERM: 'xterm-256color',
          COLORTERM: 'truecolor',
          NO_COLOR: '',
        },
        timeout: 5_000,
      });

      const lines = out.replace(/\n$/, '').split('\n');
      assert.equal(lines.length, 1);
      assert.equal(out.includes('\x1b[2m'), false);
      assert.ok(out.includes('\x1b[38;2;250;204;21m◕ high\x1b[39m'));
      assert.ok(out.includes('feat-hud'));
      assert.ok(out.includes('1f'));
      assert.ok(out.includes('+1'));
      assert.ok(out.includes('✓'));
      assert.ok(out.includes('12s'));
      assert.ok(out.includes('60tok/s'));
      assert.ok(out.includes('cache'));
      assert.ok(out.includes('67%'));
      assert.ok(out.includes('\x1b]8;;file:///'));
      // Default balanced preset stays restrained: omits healthy skills, mcps, and verbose TTFT.
      assert.equal(out.includes('skill:ask-matt'), false);
      assert.equal(out.includes('mcp:1'), false);
      assert.equal(out.includes('TTFT'), false);

      // Full preset retains all single-line chips on the same session.
      writeFileSync(path.join(kimiHome, 'hud-config.json'), '{"version":1,"preset":"full"}\n', 'utf8');
      const fullOut = execFileSync(process.execPath, [HUD_DIST], {
        input: payload,
        encoding: 'utf8',
        env: {
          ...process.env,
          KIMI_CODE_HOME: kimiHome,
          AGENT_PROGRESS_DIR: kimiHome,
          TERM: 'xterm-256color',
          NO_COLOR: '',
        },
        timeout: 5_000,
      });
      assert.ok(fullOut.includes('skill:ask-matt'));
      assert.ok(fullOut.includes('mcp:1'));
      assert.ok(fullOut.includes('12s'));
      assert.ok(fullOut.includes('60tok/s'));

      // Perf preset includes TTFT alongside throughput without duplicating tok/s.
      writeFileSync(path.join(kimiHome, 'hud-config.json'), '{"version":1,"preset":"perf"}\n', 'utf8');
      const perfOut = execFileSync(process.execPath, [HUD_DIST], {
        input: payload,
        encoding: 'utf8',
        env: {
          ...process.env,
          KIMI_CODE_HOME: kimiHome,
          AGENT_PROGRESS_DIR: kimiHome,
          TERM: 'xterm-256color',
          NO_COLOR: '',
        },
        timeout: 5_000,
      });
      assert.ok(perfOut.includes('TTFT'));
      assert.ok(perfOut.includes('420ms'));
      assert.equal(perfOut.split('60tok/s').length - 1, 1);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('degrades silently on malformed JSON stdin without failing exit code', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-bad-'));
    try {
      const out = execFileSync(process.execPath, [HUD_DIST], {
        input: '{not valid json',
        encoding: 'utf8',
        env: { ...process.env, KIMI_CODE_HOME: tmpDir, AGENT_PROGRESS_DIR: tmpDir, NO_COLOR: '1' },
        timeout: 5_000,
      });
      assert.equal(out, '');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('renders preview from dist/cli.mjs and exits immediately even when stdin remains open', async () => {
    const out = execFileSync(process.execPath, [CLI_DIST, 'preview', '--no-color'], {
      encoding: 'utf8',
      timeout: 5_000,
    });
    assert.equal(out, '[K3] │ ⏵ auto │ kimi-hud git:(main) │ 5h 73%(2h14m) · 1m 74%(15d)\n');

    // Regression guard: dist/cli.mjs must never bundle hud-entry.ts's top-level stdin listener.
    const exitResult = await new Promise<{ readonly code: number | null; readonly stdout: string }>(
      (resolve, reject) => {
        const child = spawn(process.execPath, [CLI_DIST, 'preview', '--no-color'], {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
        const chunks: string[] = [];
        child.stdout.on('data', (d: Buffer) => chunks.push(d.toString('utf8')));
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error('dist/cli.mjs hung waiting for open stdin EOF'));
        }, 2_500);
        child.on('close', (code) => {
          clearTimeout(timer);
          resolve({ code, stdout: chunks.join('') });
        });
        child.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      },
    );
    assert.equal(exitResult.code, 0);
    assert.equal(exitResult.stdout, '[K3] │ ⏵ auto │ kimi-hud git:(main) │ 5h 73%(2h14m) · 1m 74%(15d)\n');
  });
});
