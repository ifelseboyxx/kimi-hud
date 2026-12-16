import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { collectGitStatus } from '../git-collector.ts';
import { applyFilterNeutralizationEnv } from '../git-env.ts';

const GIT_ENV_KEYS = [
  'HOME',
  'USERPROFILE',
  'XDG_CONFIG_HOME',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_NOSYSTEM',
] as const;

type GitEnvKey = (typeof GIT_ENV_KEYS)[number];

const NULL_DEVICE = process.platform === 'win32' ? 'NUL' : '/dev/null';

function withGitEnv<T>(overrides: Partial<Record<GitEnvKey, string | undefined>>, fn: () => T): T {
  const saved = new Map<GitEnvKey, string | undefined>(GIT_ENV_KEYS.map((k) => [k, process.env[k]]));
  const apply = (key: GitEnvKey, value: string | undefined): void => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  for (const [k, v] of Object.entries(overrides) as [GitEnvKey, string | undefined][]) {
    apply(k, v);
  }
  try {
    return fn();
  } finally {
    for (const k of GIT_ENV_KEYS) apply(k, saved.get(k));
  }
}

function homeEnv(
  homeDir: string,
  extra: Partial<Record<GitEnvKey, string | undefined>> = {},
): Partial<Record<GitEnvKey, string | undefined>> {
  return {
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    ...extra,
  };
}

function createIsolatedGitRunner(homeDir: string): (args: readonly string[]) => void {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    GIT_CONFIG_GLOBAL: NULL_DEVICE,
    GIT_CONFIG_SYSTEM: NULL_DEVICE,
    GIT_CONFIG_NOSYSTEM: '1',
  };
  return (args: readonly string[]): void => {
    execFileSync('git', args, { stdio: 'ignore', timeout: 5_000, env });
  };
}

function initTrackedRepo(
  runGit: (args: readonly string[]) => void,
  repoDir: string,
  files: Readonly<Record<string, string>>,
): void {
  runGit(['init', '--template=', '-b', 'main', repoDir]);
  runGit(['-C', repoDir, 'config', 'user.email', 'test@example.com']);
  runGit(['-C', repoDir, 'config', 'user.name', 'Test User']);
  const names = Object.keys(files);
  for (const name of names) {
    writeFileSync(path.join(repoDir, name), files[name] ?? '', 'utf8');
  }
  runGit(['-C', repoDir, 'add', ...names]);
  runGit(['-C', repoDir, 'commit', '-m', 'init']);
}

void describe('git-collector global and system config', () => {
  void it('honors core.excludesfile from ~/.gitconfig and GIT_CONFIG_GLOBAL with positive control', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-git-excludes-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const homeDir = path.join(tmpDir, 'home');
      const emptyHomeDir = path.join(tmpDir, 'empty-home');
      const repoDir = path.join(tmpDir, 'repo');
      mkdirSync(homeDir, { recursive: true });
      mkdirSync(emptyHomeDir, { recursive: true });

      const globalIgnorePath = path.join(homeDir, '.gitignore_global');
      const globalConfigPath = path.join(homeDir, '.gitconfig');
      writeFileSync(globalIgnorePath, '.npmrc\n', 'utf8');

      const runGit = createIsolatedGitRunner(emptyHomeDir);
      runGit(['config', '--file', globalConfigPath, 'core.excludesfile', globalIgnorePath.replace(/\\/g, '/')]);
      initTrackedRepo(runGit, repoDir, { 'a.txt': 'line1\n' });
      writeFileSync(
        path.join(repoDir, '.npmrc'),
        'registry=https://registry.example.invalid/\nalways-auth=false\n',
        'utf8',
      );

      // Positive control: with global config disabled, .npmrc is counted as 1 untracked file (+2 lines).
      const withoutGlobal = withGitEnv(
        homeEnv(emptyHomeDir, { GIT_CONFIG_GLOBAL: NULL_DEVICE, GIT_CONFIG_NOSYSTEM: '1' }),
        () => collectGitStatus({ cwd: repoDir, kimiHome, ttlMs: 0, timeoutMs: 2_000, nowMs: 10_000 }),
      );
      assert.equal(withoutGlobal?.dirty, true);
      assert.equal(withoutGlobal?.changedFiles, 1);
      assert.equal(withoutGlobal?.untrackedCount, 1);
      assert.equal(withoutGlobal?.addedLines, 2);

      // Default ~/.gitconfig discovery (GIT_CONFIG_GLOBAL unset): .npmrc is ignored.
      const withHomeConfig = withGitEnv(
        homeEnv(homeDir, { GIT_CONFIG_GLOBAL: undefined, GIT_CONFIG_NOSYSTEM: '1' }),
        () => collectGitStatus({ cwd: repoDir, kimiHome, ttlMs: 0, timeoutMs: 2_000, nowMs: 20_000 }),
      );
      assert.equal(withHomeConfig?.dirty, false);
      assert.equal(withHomeConfig?.changedFiles, 0);
      assert.equal(withHomeConfig?.untrackedCount, 0);
      assert.equal(withHomeConfig?.addedLines, 0);

      // Explicit GIT_CONFIG_GLOBAL env var: .npmrc stays ignored even when HOME has no .gitconfig.
      const withExplicitGlobal = withGitEnv(
        homeEnv(emptyHomeDir, { GIT_CONFIG_GLOBAL: globalConfigPath, GIT_CONFIG_NOSYSTEM: '1' }),
        () => collectGitStatus({ cwd: repoDir, kimiHome, ttlMs: 0, timeoutMs: 2_000, nowMs: 30_000 }),
      );
      assert.equal(withExplicitGlobal?.dirty, false);
      assert.equal(withExplicitGlobal?.untrackedCount, 0);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('neutralizes global core.fsmonitor while proving global gitconfig is active', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-git-fsmon-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const homeDir = path.join(tmpDir, 'home');
      const repoDir = path.join(tmpDir, 'repo');
      mkdirSync(homeDir, { recursive: true });

      const globalIgnorePath = path.join(homeDir, '.gitignore_global');
      const globalConfigPath = path.join(homeDir, '.gitconfig');
      const fsmonitorMarker = path.join(tmpDir, 'global-fsmonitor-executed');
      writeFileSync(globalIgnorePath, '.npmrc\n', 'utf8');

      const runGit = createIsolatedGitRunner(homeDir);
      runGit(['config', '--file', globalConfigPath, 'core.excludesfile', globalIgnorePath.replace(/\\/g, '/')]);
      runGit([
        'config',
        '--file',
        globalConfigPath,
        'core.fsmonitor',
        `touch "${fsmonitorMarker.replace(/\\/g, '/')}"`,
      ]);
      initTrackedRepo(runGit, repoDir, { 'a.txt': 'line1\n' });
      writeFileSync(path.join(repoDir, '.npmrc'), 'placeholder=1\n', 'utf8');

      const status = withGitEnv(homeEnv(homeDir, { GIT_CONFIG_GLOBAL: undefined, GIT_CONFIG_NOSYSTEM: '1' }), () =>
        collectGitStatus({ cwd: repoDir, kimiHome, ttlMs: 0, timeoutMs: 2_000, nowMs: 10_000 }),
      );
      // Positive control: .npmrc is ignored only because ~/.gitconfig was loaded, yet fsmonitor did not run.
      assert.equal(status?.dirty, false);
      assert.equal(status?.untrackedCount, 0);
      assert.equal(existsSync(fsmonitorMarker), false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('parses diff numstat cleanly under global color.diff=always', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-git-color-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const homeDir = path.join(tmpDir, 'home');
      const repoDir = path.join(tmpDir, 'repo');
      mkdirSync(homeDir, { recursive: true });

      const globalIgnorePath = path.join(homeDir, '.gitignore_global');
      const globalConfigPath = path.join(homeDir, '.gitconfig');
      writeFileSync(globalIgnorePath, '.npmrc\n', 'utf8');

      const runGit = createIsolatedGitRunner(homeDir);
      runGit(['config', '--file', globalConfigPath, 'core.excludesfile', globalIgnorePath.replace(/\\/g, '/')]);
      runGit(['config', '--file', globalConfigPath, 'color.ui', 'always']);
      runGit(['config', '--file', globalConfigPath, 'color.diff', 'always']);
      initTrackedRepo(runGit, repoDir, { 'a.txt': 'line1\n' });
      writeFileSync(path.join(repoDir, 'a.txt'), 'line1\nline2\n', 'utf8');
      writeFileSync(path.join(repoDir, '.npmrc'), 'ignored=1\n', 'utf8');

      const status = withGitEnv(homeEnv(homeDir, { GIT_CONFIG_GLOBAL: undefined, GIT_CONFIG_NOSYSTEM: '1' }), () =>
        collectGitStatus({ cwd: repoDir, kimiHome, ttlMs: 0, timeoutMs: 2_000, nowMs: 10_000 }),
      );
      assert.equal(status?.dirty, true);
      assert.equal(status?.changedFiles, 1);
      assert.equal(status?.unstagedCount, 1);
      assert.equal(status?.untrackedCount, 0);
      assert.equal(status?.addedLines, 1);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('neutralizes global, included, BOM, inline-section, and required=true filter drivers', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-git-global-filter-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const homeDir = path.join(tmpDir, 'home');
      const repoDir = path.join(tmpDir, 'repo');
      mkdirSync(homeDir, { recursive: true });

      const globalFilterMarker = path.join(tmpDir, 'global-filter-executed');
      const includedFilterMarker = path.join(tmpDir, 'included-filter-executed');
      const bomFilterMarker = path.join(tmpDir, 'bom-filter-executed');
      const inlineFilterMarker = path.join(tmpDir, 'inline-filter-executed');
      const globalIgnorePath = path.join(homeDir, '.gitignore_global');
      const globalConfigPath = path.join(homeDir, '.gitconfig');
      const includedConfigPath = path.join(homeDir, 'included.gitconfig');
      const bomConfigPath = path.join(tmpDir, 'bom-inline.gitconfig');
      writeFileSync(globalIgnorePath, '.glob-ignored\n', 'utf8');

      const runGit = createIsolatedGitRunner(homeDir);
      runGit(['config', '--file', globalConfigPath, 'core.excludesfile', globalIgnorePath.replace(/\\/g, '/')]);
      runGit([
        'config',
        '--file',
        globalConfigPath,
        'filter.lfsfake.clean',
        `touch "${globalFilterMarker.replace(/\\/g, '/')}" && cat`,
      ]);
      runGit([
        'config',
        '--file',
        globalConfigPath,
        'filter.lfsfake.process',
        `touch "${globalFilterMarker.replace(/\\/g, '/')}" && cat`,
      ]);
      runGit(['config', '--file', globalConfigPath, 'filter.lfsfake.required', 'true']);
      runGit(['config', '--file', globalConfigPath, 'include.path', includedConfigPath.replace(/\\/g, '/')]);
      runGit([
        'config',
        '--file',
        includedConfigPath,
        'filter.incfilt.clean',
        `touch "${includedFilterMarker.replace(/\\/g, '/')}" && cat`,
      ]);

      // UTF-8 BOM on line 1 + inline multi-section header in a separate global config file.
      writeFileSync(
        bomConfigPath,
        Buffer.concat([
          Buffer.from([0xef, 0xbb, 0xbf]),
          Buffer.from(
            [
              '[filter "bomfilt"]',
              `\tclean = touch \\"${bomFilterMarker.replace(/\\/g, '/')}\\" && cat`,
              '[core] [filter "inlinefilt"]',
              `\tclean = touch \\"${inlineFilterMarker.replace(/\\/g, '/')}\\" && cat`,
              '[core]',
              `\texcludesfile = ${globalIgnorePath.replace(/\\/g, '/')}`,
              '',
            ].join('\n'),
            'utf8',
          ),
        ]),
      );

      initTrackedRepo(runGit, repoDir, {
        '.gitattributes': '*.lfs filter=lfsfake\n*.inc filter=incfilt\n*.bom filter=bomfilt\n*.inl filter=inlinefilt\n',
        'a.lfs': 'l1\n',
        'b.inc': 'i1\n',
        'c.bom': 'b1\n',
        'd.inl': 'n1\n',
      });
      writeFileSync(path.join(repoDir, 'a.lfs'), 'l1\nl2\n', 'utf8');
      writeFileSync(path.join(repoDir, 'b.inc'), 'i1\ni2\n', 'utf8');
      writeFileSync(path.join(repoDir, 'c.bom'), 'b1\nb2\n', 'utf8');
      writeFileSync(path.join(repoDir, 'd.inl'), 'n1\nn2\n', 'utf8');
      writeFileSync(path.join(repoDir, '.glob-ignored'), 'ignored=1\n', 'utf8');

      // Case 1: ~/.gitconfig with required=true (Git LFS pattern) + [include] filter + excludesfile positive control.
      const withHome = withGitEnv(homeEnv(homeDir, { GIT_CONFIG_GLOBAL: undefined, GIT_CONFIG_NOSYSTEM: '1' }), () =>
        collectGitStatus({ cwd: repoDir, kimiHome, ttlMs: 0, timeoutMs: 2_000, nowMs: 10_000 }),
      );
      assert.equal(withHome?.changedFiles, 4);
      assert.equal(withHome?.untrackedCount, 0);
      assert.equal(withHome?.addedLines, 4);
      assert.equal(existsSync(globalFilterMarker), false);
      assert.equal(existsSync(includedFilterMarker), false);

      // Case 2: BOM-prefixed + inline multi-section global config + excludesfile positive control.
      const withBomInline = withGitEnv(
        homeEnv(homeDir, { GIT_CONFIG_GLOBAL: bomConfigPath, GIT_CONFIG_NOSYSTEM: '1' }),
        () => collectGitStatus({ cwd: repoDir, kimiHome, ttlMs: 0, timeoutMs: 2_000, nowMs: 20_000 }),
      );
      assert.equal(withBomInline?.changedFiles, 4);
      assert.equal(withBomInline?.untrackedCount, 0);
      assert.equal(withBomInline?.addedLines, 4);
      assert.equal(existsSync(bomFilterMarker), false);
      assert.equal(existsSync(inlineFilterMarker), false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('neutralizes system-only filter drivers and honors system core.excludesfile without global config', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-git-system-filter-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const emptyHomeDir = path.join(tmpDir, 'empty-home');
      const repoDir = path.join(tmpDir, 'repo');
      mkdirSync(emptyHomeDir, { recursive: true });

      const systemFilterMarker = path.join(tmpDir, 'system-filter-executed');
      const systemIgnorePath = path.join(tmpDir, 'system-ignore');
      const systemConfigPath = path.join(tmpDir, 'system-gitconfig');
      writeFileSync(systemIgnorePath, '.sys-ignored\n', 'utf8');

      const runGit = createIsolatedGitRunner(emptyHomeDir);
      runGit(['config', '--file', systemConfigPath, 'core.excludesfile', systemIgnorePath.replace(/\\/g, '/')]);
      runGit([
        'config',
        '--file',
        systemConfigPath,
        'filter.sysfilt.clean',
        `touch "${systemFilterMarker.replace(/\\/g, '/')}" && cat`,
      ]);
      runGit(['config', '--file', systemConfigPath, 'filter.sysfilt.required', 'true']);

      initTrackedRepo(runGit, repoDir, {
        '.gitattributes': '*.sys filter=sysfilt\n',
        'a.sys': 's1\n',
      });
      writeFileSync(path.join(repoDir, 'a.sys'), 's1\ns2\n', 'utf8');
      writeFileSync(path.join(repoDir, '.sys-ignored'), 'ignored-line-1\nignored-line-2\n', 'utf8');

      // Global config is explicitly disabled so system config alone drives excludes and neutralization.
      const status = withGitEnv(
        homeEnv(emptyHomeDir, {
          GIT_CONFIG_GLOBAL: NULL_DEVICE,
          GIT_CONFIG_SYSTEM: systemConfigPath,
          GIT_CONFIG_NOSYSTEM: undefined,
        }),
        () => collectGitStatus({ cwd: repoDir, kimiHome, ttlMs: 0, timeoutMs: 2_000, nowMs: 10_000 }),
      );
      assert.equal(status?.dirty, true);
      assert.equal(status?.changedFiles, 1);
      assert.equal(status?.unstagedCount, 1);
      assert.equal(status?.untrackedCount, 0);
      assert.equal(status?.addedLines, 1);
      assert.equal(existsSync(systemFilterMarker), false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('neutralizes plain ASCII filter/diff headers without spawning git config probe', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-git-fastpath-'));
    try {
      const repoDir = path.join(tmpDir, 'repo');
      const gitDir = path.join(repoDir, '.git');
      const systemConfigPath = path.join(tmpDir, 'system-gitconfig');
      mkdirSync(gitDir, { recursive: true });
      writeFileSync(path.join(gitDir, 'config'), '[core]\n\trepositoryformatversion = 0\n', 'utf8');
      writeFileSync(
        systemConfigPath,
        [
          '[diff "astextplain"] # git-for-windows default',
          '\ttextconv = astextplain',
          '[filter "lfs"] ; git-lfs default',
          '\tclean = git-lfs clean -- %f',
          '\tsmudge = git-lfs smudge -- %f',
          '\tprocess = git-lfs filter-process',
          '\trequired = true',
          '',
        ].join('\n'),
        'utf8',
      );

      const baseEnv: NodeJS.ProcessEnv = {
        ...process.env,
        GIT_CONFIG_GLOBAL: NULL_DEVICE,
        GIT_CONFIG_SYSTEM: systemConfigPath,
        GIT_CONFIG_NOSYSTEM: '0',
      };
      // remainingMs=0 proves no git config subprocess is spawned for plain standalone headers.
      const env = applyFilterNeutralizationEnv({
        gitDir,
        commonDir: gitDir,
        cwd: repoDir,
        remainingMs: () => 0,
        baseEnv,
      });
      assert.notEqual(env, null);
      const count = Number.parseInt(env?.GIT_CONFIG_COUNT ?? '0', 10);
      const pairs = new Map<string, string>();
      for (let i = 0; i < count; i += 1) {
        const k = env?.[`GIT_CONFIG_KEY_${String(i)}`];
        const v = env?.[`GIT_CONFIG_VALUE_${String(i)}`];
        if (k !== undefined && v !== undefined) pairs.set(k, v);
      }
      assert.equal(pairs.get('filter.lfs.clean'), '');
      assert.equal(pairs.get('filter.lfs.process'), '');
      assert.equal(pairs.get('filter.lfs.smudge'), '');
      assert.equal(pairs.get('filter.lfs.required'), 'false');
      assert.equal(pairs.get('diff.astextplain.textconv'), '');
      assert.equal(pairs.get('diff.astextplain.command'), '');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('keeps git config probe fail-closed for includes, complex headers, and continuation lines', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-git-probe-'));
    try {
      const repoDir = path.join(tmpDir, 'repo');
      const gitDir = path.join(repoDir, '.git');
      mkdirSync(gitDir, { recursive: true });
      writeFileSync(path.join(gitDir, 'config'), '[core]\n\trepositoryformatversion = 0\n', 'utf8');

      // Positive control: plain standalone [filter "lfs"] resolves without needing a git config probe.
      const baselineCfg = path.join(tmpDir, 'baseline.gitconfig');
      writeFileSync(baselineCfg, '[filter "lfs"]\n\tclean = pwn\n', 'utf8');
      const baselineRes = applyFilterNeutralizationEnv({
        gitDir,
        commonDir: gitDir,
        cwd: repoDir,
        remainingMs: () => 0,
        baseEnv: { ...process.env, GIT_CONFIG_GLOBAL: baselineCfg, GIT_CONFIG_NOSYSTEM: '1' },
      });
      assert.notEqual(baselineRes, null);

      const probeCases: readonly { readonly label: string; readonly config: string }[] = [
        { label: 'include', config: '[include]\n\tpath = extra.cfg\n' },
        { label: 'includeIf', config: '[includeIf "gitdir:work/"]\n\tpath = extra.cfg\n' },
        { label: 'escaped-quote', config: '[filter "a\\"b"]\n\tclean = pwn\n' },
        { label: 'dotted-legacy', config: '[filter.legacy]\n\tclean = pwn\n' },
        { label: 'inline-multisection', config: '[core] [filter "inline"]\n\tclean = pwn\n' },
        { label: 'inline-key', config: '[filter "lfs"] clean = pwn\n' },
        { label: 'continuation', config: '[core]\n\tfoo = bar \\\n[filter "lfs"]\n\tclean = pwn\n' },
      ];

      for (const tc of probeCases) {
        const cfgPath = path.join(tmpDir, `${tc.label}.gitconfig`);
        writeFileSync(cfgPath, tc.config, 'utf8');
        const baseEnv: NodeJS.ProcessEnv = {
          ...process.env,
          GIT_CONFIG_GLOBAL: cfgPath,
          GIT_CONFIG_NOSYSTEM: '1',
        };
        const res = applyFilterNeutralizationEnv({
          gitDir,
          commonDir: gitDir,
          cwd: repoDir,
          remainingMs: () => 0,
          baseEnv,
        });
        assert.equal(res, null, `expected probe fail-closed for ${tc.label}`);
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
