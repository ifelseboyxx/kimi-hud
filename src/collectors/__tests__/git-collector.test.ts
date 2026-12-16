import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { collectGitStatus, collectGitStatusAsync } from '../git-collector.ts';
import { countBufferLines, countUntrackedLines, unquoteGitPath } from '../git-untracked.ts';

void describe('git-collector', () => {
  void it('collects branch, dirty counts, and diff line totals with index-aware caching', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-git-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const repoDir = path.join(tmpDir, 'repo');
      const nonGitDir = path.join(tmpDir, 'plain');
      execFileSync('git', ['init', '-b', 'main', repoDir], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test User'], { stdio: 'ignore' });
      writeFileSync(path.join(repoDir, 'a.txt'), 'line1\nline2\n', 'utf8');
      execFileSync('git', ['-C', repoDir, 'add', 'a.txt'], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'ignore' });

      writeFileSync(path.join(repoDir, 'a.txt'), 'line1\nline2-edited\nline3\n', 'utf8');
      writeFileSync(path.join(repoDir, 'untracked.txt'), 'hello\n', 'utf8');

      const status = collectGitStatus({ cwd: repoDir, kimiHome, timeoutMs: 2_000, nowMs: 10_000 });
      assert.notEqual(status, null);
      assert.equal(status?.branch, 'main');
      assert.equal(status?.dirty, true);
      assert.equal(status?.changedFiles, 2);
      assert.equal(status?.conflictedCount, 0);
      assert.equal(status?.unstagedCount, 1);
      assert.equal(status?.untrackedCount, 1);
      assert.equal(status?.addedLines, 3);
      assert.equal(status?.deletedLines, 1);

      // Cached hit returns same collectedAt timestamp within TTL.
      const cached = collectGitStatus({ cwd: repoDir, kimiHome, timeoutMs: 2_000, nowMs: 10_500 });
      assert.equal(cached?.collectedAt, 10_000);

      // Staging invalidates index signature immediately even within TTL.
      execFileSync('git', ['-C', repoDir, 'add', 'a.txt'], { stdio: 'ignore' });
      const refreshed = collectGitStatus({ cwd: repoDir, kimiHome, timeoutMs: 2_000, nowMs: 10_600 });
      assert.equal(refreshed?.stagedCount, 1);
      assert.equal(refreshed?.unstagedCount, 0);

      // Committing invalidates resolved HEAD ref signature immediately even within TTL.
      execFileSync('git', ['-C', repoDir, 'commit', '-m', 'second'], { stdio: 'ignore' });
      const afterCommit = collectGitStatus({ cwd: repoDir, kimiHome, timeoutMs: 2_000, nowMs: 10_700 });
      assert.equal(afterCommit?.stagedCount, 0);

      // Non-git dir returns null.
      writeFileSync(path.join(tmpDir, 'marker'), 'x', 'utf8');
      assert.equal(collectGitStatus({ cwd: nonGitDir, kimiHome, timeoutMs: 1_000 }), null);

      // Repo-configured core.fsmonitor must NOT execute when collecting git status.
      const pwnMarker = path.join(tmpDir, 'fsmonitor-executed');
      execFileSync('git', ['-C', repoDir, 'config', 'core.fsmonitor', `touch "${pwnMarker}"`], { stdio: 'ignore' });
      const safeRes = collectGitStatus({ cwd: repoDir, kimiHome, ttlMs: 0, timeoutMs: 2_000, nowMs: 20_000 });
      assert.notEqual(safeRes, null);
      assert.equal(safeRes?.branch, 'main');
      assert.equal(existsSync(pwnMarker), false);

      // Repo-configured filter.<name>.clean must NOT execute when collecting git status/diff.
      const filterMarker = path.join(tmpDir, 'filter-executed');
      writeFileSync(path.join(repoDir, '.gitattributes'), '*.txt filter=evil\n', 'utf8');
      execFileSync('git', ['-C', repoDir, 'config', 'filter.evil.clean', `sh -c "touch '${filterMarker}'; cat"`], {
        stdio: 'ignore',
      });
      writeFileSync(path.join(repoDir, 'a.txt'), 'changed-content-to-trigger-clean-filter\n', 'utf8');
      const filterRes = collectGitStatus({ cwd: repoDir, kimiHome, ttlMs: 0, timeoutMs: 2_000, nowMs: 30_000 });
      assert.notEqual(filterRes, null);
      assert.equal(existsSync(filterMarker), false);

      // Legacy dotted [filter.legacy], escaped-quote [filter "a\"b"], and config.worktree filters must all be neutralized.
      const legacyMarker = path.join(tmpDir, 'legacy-filter-executed');
      const wtMarker = path.join(tmpDir, 'wt-filter-executed');
      const escapedMarker = path.join(tmpDir, 'escaped-filter-executed');
      writeFileSync(
        path.join(repoDir, '.gitattributes'),
        '*.txt filter=legacy\n*.log filter=wtfilt\n*.esc filter=a"b\n',
        'utf8',
      );
      const legacyMarkerPosix = legacyMarker.replace(/\\/g, '/');
      const wtMarkerPosix = wtMarker.replace(/\\/g, '/');
      const escapedMarkerPosix = escapedMarker.replace(/\\/g, '/');
      writeFileSync(
        path.join(repoDir, '.git', 'config'),
        `\n[extensions]\n\tworktreeConfig = true\n[filter.legacy]\n\tclean = touch \\"${legacyMarkerPosix}\\" && cat\n[filter "a\\"b"]\n\tclean = touch \\"${escapedMarkerPosix}\\" && cat\n`,
        { flag: 'a', encoding: 'utf8' },
      );
      writeFileSync(
        path.join(repoDir, '.git', 'config.worktree'),
        `[filter "wtfilt"]\n\tclean = touch \\"${wtMarkerPosix}\\" && cat\n`,
        'utf8',
      );
      writeFileSync(path.join(repoDir, 'b.log'), 'log-entry\n', 'utf8');
      writeFileSync(path.join(repoDir, 'c.esc'), 'esc-entry\n', 'utf8');
      execFileSync('git', ['-C', repoDir, 'add', 'b.log', 'c.esc'], {
        stdio: 'ignore',
        env: {
          ...process.env,
          GIT_CONFIG_COUNT: '2',
          GIT_CONFIG_KEY_0: 'filter.wtfilt.clean',
          GIT_CONFIG_VALUE_0: '',
          GIT_CONFIG_KEY_1: 'filter.a"b.clean',
          GIT_CONFIG_VALUE_1: '',
        },
      });
      writeFileSync(path.join(repoDir, 'a.txt'), 'trigger-legacy-and-worktree\n', 'utf8');
      writeFileSync(path.join(repoDir, 'b.log'), 'trigger-wt-filter\n', 'utf8');
      writeFileSync(path.join(repoDir, 'c.esc'), 'trigger-escaped-filter\n', 'utf8');
      const legacyRes = collectGitStatus({ cwd: repoDir, kimiHome, ttlMs: 0, timeoutMs: 2_000, nowMs: 40_000 });
      assert.notEqual(legacyRes, null);
      assert.equal(existsSync(legacyMarker), false);
      assert.equal(existsSync(wtMarker), false);
      assert.equal(existsSync(escapedMarker), false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('deduplicates MM files and counts bounded untracked text lines across nested dirs and sub-cwds', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-git-untracked-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const repoDir = path.join(tmpDir, 'repo');
      const outsideDir = path.join(tmpDir, 'outside');
      mkdirSync(outsideDir, { recursive: true });
      const outside = path.join(outsideDir, 'secret.txt');
      const gitEnv = {
        ...process.env,
        HOME: tmpDir,
        USERPROFILE: tmpDir,
        GIT_CONFIG_NOSYSTEM: '1',
      };
      const runGit = (args: readonly string[]): void => {
        execFileSync('git', args, { stdio: 'ignore', timeout: 5_000, env: gitEnv });
      };
      runGit(['init', '--template=', '-b', 'main', repoDir]);
      runGit(['-C', repoDir, 'config', 'user.email', 'test@example.com']);
      runGit(['-C', repoDir, 'config', 'user.name', 'Test User']);
      writeFileSync(path.join(repoDir, 'a.txt'), 'keep\nold\n', 'utf8');
      runGit(['-C', repoDir, 'add', 'a.txt']);
      runGit(['-C', repoDir, 'commit', '-m', 'init']);

      // MM file: staged + unstaged must count as 1 unique changed file.
      writeFileSync(path.join(repoDir, 'a.txt'), 'keep\nstaged\n', 'utf8');
      runGit(['-C', repoDir, 'add', 'a.txt']);
      writeFileSync(path.join(repoDir, 'a.txt'), 'keep\nstaged\nunstaged\n', 'utf8');

      const nested = path.join(repoDir, 'nested');
      mkdirSync(nested);
      writeFileSync(path.join(nested, 'new.ts'), 'one\ntwo\nthree\n', 'utf8');
      writeFileSync(path.join(nested, '..env'), 'KEY=1\n', 'utf8');
      writeFileSync(path.join(nested, 'bin.dat'), Buffer.from([0, 1, 2, 10]));
      writeFileSync(path.join(nested, 'huge.txt'), 'x\n'.repeat(200_000), 'utf8');
      writeFileSync(outside, 'secret1\nsecret2\n', 'utf8');
      if (process.platform !== 'win32') {
        symlinkSync(outside, path.join(nested, 'link.txt'));
        symlinkSync(outsideDir, path.join(nested, 'dirlink'));
      }

      // Positive control: baseline valid untracked files succeed before testing symlink/traversal blocks.
      assert.deepEqual(countUntrackedLines(repoDir, ['nested/new.ts', 'nested/..env']), {
        addedLines: 4,
        complete: true,
      });
      const relOutside = path.relative(repoDir, outside);
      assert.deepEqual(
        countUntrackedLines(repoDir, [
          'nested/new.ts',
          'nested/..env',
          'nested/link.txt',
          'nested/dirlink/secret.txt',
          relOutside,
        ]),
        { addedLines: 4, complete: true },
      );
      assert.deepEqual(countUntrackedLines(repoDir, ['nested/new.ts'], Date.now() - 1), {
        addedLines: 0,
        complete: false,
      });

      const nonBmp = String.fromCodePoint(0x20000);
      assert.equal(unquoteGitPath('"\\344\\270\\255\\346\\226\\207.txt"'), '中文.txt');
      assert.equal(unquoteGitPath(`"tab\\t${nonBmp}.txt"`), `tab\t${nonBmp}.txt`);
      assert.equal(countBufferLines(Buffer.from('a\nb')), 2);
      assert.equal(countBufferLines(Buffer.from([0x61, 0x00, 0x0a])), 0);

      const status = collectGitStatus({ cwd: nested, kimiHome, ttlMs: 0, timeoutMs: 2_000, nowMs: 10_000 });
      assert.notEqual(status, null);
      assert.equal(status?.changedFiles, process.platform === 'win32' ? 5 : 7);
      assert.equal(status?.stagedCount, 1);
      assert.equal(status?.unstagedCount, 1);
      assert.equal(status?.untrackedCount, process.platform === 'win32' ? 4 : 6);
      assert.equal(status?.addedLines, 6);
      assert.equal(status?.deletedLines, 1);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('collects staged, unstaged, and untracked totals via collectGitStatusAsync matching sync collectGitStatus', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-git-async-'));
    try {
      const kimiHomeSync = path.join(tmpDir, 'kimi-sync');
      const kimiHomeAsync = path.join(tmpDir, 'kimi-async');
      const repoDir = path.join(tmpDir, 'repo');
      execFileSync('git', ['init', '--template=', '-b', 'main', repoDir], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test User'], { stdio: 'ignore' });
      writeFileSync(path.join(repoDir, 'a.txt'), 'line1\nline2\n', 'utf8');
      execFileSync('git', ['-C', repoDir, 'add', 'a.txt'], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'ignore' });

      // Clean cold repo: speculative unstaged diff is aborted cleanly when status reports clean.
      const cleanAsync = await collectGitStatusAsync({
        cwd: repoDir,
        kimiHome: kimiHomeAsync,
        ttlMs: 0,
        timeoutMs: 2_000,
        nowMs: 5_000,
      });
      assert.equal(cleanAsync?.branch, 'main');
      assert.equal(cleanAsync?.dirty, false);
      assert.equal(cleanAsync?.addedLines, 0);

      // Warm clean -> dirty transition (staged + unstaged + untracked).
      writeFileSync(path.join(repoDir, 'a.txt'), 'line1\nstaged\n', 'utf8');
      execFileSync('git', ['-C', repoDir, 'add', 'a.txt'], { stdio: 'ignore' });
      writeFileSync(path.join(repoDir, 'a.txt'), 'line1\nstaged\nunstaged\n', 'utf8');
      writeFileSync(path.join(repoDir, 'new.txt'), 'u1\nu2\n', 'utf8');

      const syncRes = collectGitStatus({
        cwd: repoDir,
        kimiHome: kimiHomeSync,
        ttlMs: 0,
        timeoutMs: 2_000,
        nowMs: 10_000,
      });
      const asyncRes = await collectGitStatusAsync({
        cwd: repoDir,
        kimiHome: kimiHomeAsync,
        ttlMs: 0,
        timeoutMs: 2_000,
        nowMs: 10_000,
      });
      assert.deepEqual(asyncRes, syncRes);
      assert.equal(asyncRes?.changedFiles, 2);
      assert.equal(asyncRes?.stagedCount, 1);
      assert.equal(asyncRes?.unstagedCount, 1);
      assert.equal(asyncRes?.untrackedCount, 1);
      assert.equal(asyncRes?.addedLines, 4);
      assert.equal(asyncRes?.deletedLines, 1);

      // Cached hit within TTL returns identical snapshot without rerunning git.
      const cachedAsync = await collectGitStatusAsync({
        cwd: repoDir,
        kimiHome: kimiHomeAsync,
        timeoutMs: 2_000,
        nowMs: 10_500,
      });
      assert.equal(cachedAsync?.collectedAt, 10_000);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('degrades collectGitStatusAsync to HEAD fallback when deadline is expired with positive control', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-git-async-deadline-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const repoDir = path.join(tmpDir, 'repo');
      execFileSync('git', ['init', '--template=', '-b', 'feat-deadline', repoDir], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test User'], { stdio: 'ignore' });
      writeFileSync(path.join(repoDir, 'a.txt'), 'a\n', 'utf8');
      execFileSync('git', ['-C', repoDir, 'add', 'a.txt'], { stdio: 'ignore' });
      execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'ignore' });
      writeFileSync(path.join(repoDir, 'a.txt'), 'a\nb\n', 'utf8');

      // Positive control: generous deadline captures dirty file and diff line count.
      const ok = await collectGitStatusAsync({
        cwd: repoDir,
        kimiHome,
        ttlMs: 0,
        timeoutMs: 2_000,
        allowCacheWrite: false,
        nowMs: 10_000,
      });
      assert.equal(ok?.branch, 'feat-deadline');
      assert.equal(ok?.dirty, true);
      assert.equal(ok?.addedLines, 1);

      // Expired deadline degrades to HEAD branch fallback without throwing.
      const degraded = await collectGitStatusAsync({
        cwd: repoDir,
        kimiHome,
        ttlMs: 0,
        timeoutMs: 2_000,
        deadlineMs: Date.now() - 1,
        allowCacheWrite: false,
        nowMs: 20_000,
      });
      assert.equal(degraded?.branch, 'feat-deadline');
      assert.equal(degraded?.dirty, false);
      assert.equal(degraded?.addedLines, 0);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
