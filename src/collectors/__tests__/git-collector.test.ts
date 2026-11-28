import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { collectGitStatus } from '../git-collector.ts';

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
      assert.equal(status?.unstagedCount, 1);
      assert.equal(status?.untrackedCount, 1);
      assert.equal(status?.addedLines, 2);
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
        `\n[extensions]\n\tworktreeConfig = true\n[filter.legacy]\n\tclean = sh -c "touch '${legacyMarkerPosix}'; cat"\n[filter "a\\"b"]\n\tclean = sh -c "touch '${escapedMarkerPosix}'; cat"\n`,
        { flag: 'a', encoding: 'utf8' },
      );
      writeFileSync(
        path.join(repoDir, '.git', 'config.worktree'),
        `[filter "wtfilt"]\n\tclean = sh -c "touch '${wtMarkerPosix}'; cat"\n`,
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
});
