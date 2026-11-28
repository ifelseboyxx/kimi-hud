import { execFileSync } from 'node:child_process';
import path from 'node:path';

import {
  readBufferSafeSync,
  readFileStrictUtf8Sync,
  statIfPresentSync,
  writeFileAtomicSync,
} from '../core/fs-utils.ts';
import { isFiniteNum, isPlainObject, nonEmptyStr, nonNegInt, stripUnsafeKeys } from '../core/guards.ts';
import { resolveGitCachePath } from '../core/paths.ts';
import type { CollectGitOptions, GitRepoStatus } from '../types.ts';

const GIT_CACHE_VERSION = 1;
const DEFAULT_GIT_TIMEOUT_MS = 120;
const DEFAULT_GIT_TTL_MS = 3_000;
const MIN_SUBPROCESS_BUDGET_MS = 20;
const MAX_GIT_CACHE_BYTES = 64 * 1024;
const MAX_GIT_CONFIG_BYTES = 256 * 1024;

const NULL_DEVICE = process.platform === 'win32' ? 'NUL' : '/dev/null';

// Disable repo-configured executable hooks/ext-diff/fsmonitor when querying untrusted workspaces.
const SAFE_GIT_PREFIX_ARGS: readonly string[] = [
  '--no-optional-locks',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.untrackedCache=false',
  '-c',
  `core.hooksPath=${NULL_DEVICE}`,
  '-c',
  'diff.external=',
  '-c',
  'core.pager=cat',
  '-c',
  'safe.bareRepository=explicit',
];

interface CachedGitEntry {
  readonly version: number;
  readonly cwd: string;
  readonly headSig: string;
  readonly indexSig: string;
  readonly status: GitRepoStatus;
}

interface GitDirMetadata {
  readonly repoRoot: string;
  readonly gitDir: string;
  readonly commonDir: string;
  readonly headSig: string;
  readonly indexSig: string;
}

function buildCleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('GIT_') || v === undefined) continue;
    env[k] = v;
  }
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_NO_LAZY_FETCH = '1';
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null';
  return env;
}

function statSignature(filePath: string): string {
  try {
    const st = statIfPresentSync(filePath);
    if (st === null) return 'none';
    return `${String(st.ino)}:${String(st.size)}:${String(Math.trunc(st.mtimeMs))}`;
  } catch {
    return 'err';
  }
}

function locateGitDir(startCwd: string): GitDirMetadata | null {
  let current = path.resolve(startCwd);
  for (let depth = 0; depth < 32; depth += 1) {
    const dotGit = path.join(current, '.git');
    let st;
    try {
      st = statIfPresentSync(dotGit);
    } catch {
      return null;
    }
    if (st !== null) {
      let gitDir: string | null = null;
      if (st.isDirectory()) {
        gitDir = dotGit;
      } else if (st.isFile()) {
        try {
          const content = readFileStrictUtf8Sync(dotGit, { maxBytes: 8 * 1024 });
          const match = content !== null ? /^gitdir:\s*(.+)$/im.exec(content) : null;
          if (match?.[1]) gitDir = path.resolve(current, match[1].trim());
        } catch {
          return null;
        }
      }
      if (gitDir !== null) {
        let commonDir = gitDir;
        try {
          const commondirText = readFileStrictUtf8Sync(path.join(gitDir, 'commondir'), { maxBytes: 4 * 1024 });
          if (commondirText !== null && commondirText.trim().length > 0) {
            commonDir = path.resolve(gitDir, commondirText.trim());
          }
        } catch {
          // Non-worktree repo has no commondir file.
        }
        const headPath = path.join(gitDir, 'HEAD');
        let refSig = '';
        try {
          const headText = readFileStrictUtf8Sync(headPath, { maxBytes: 4 * 1024 });
          const refMatch = headText !== null ? /^ref:\s*(refs\/[^\r\n]+)$/m.exec(headText.trim()) : null;
          if (refMatch?.[1]) {
            const refPath = path.resolve(commonDir, refMatch[1].trim());
            const packedPath = path.join(commonDir, 'packed-refs');
            refSig = `|${statSignature(refPath)}|${statSignature(packedPath)}`;
          }
        } catch {
          // Ignore unreadable HEAD ref when computing cache signature.
        }
        return {
          repoRoot: current,
          gitDir,
          commonDir,
          headSig: `${statSignature(headPath)}${refSig}`,
          indexSig: statSignature(path.join(gitDir, 'index')),
        };
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function readHeadBranchFallback(meta: GitDirMetadata, nowMs: number): GitRepoStatus | null {
  try {
    const headRaw = readFileStrictUtf8Sync(path.join(meta.gitDir, 'HEAD'), { maxBytes: 4 * 1024 });
    if (headRaw === null) return null;
    const trimmed = headRaw.trim();
    const refMatch = /^ref:\s*refs\/heads\/(.+)$/.exec(trimmed);
    const branch = refMatch?.[1] ?? null;
    const detached = refMatch === null && /^[0-9a-f]{7,64}$/i.test(trimmed);
    return {
      branch,
      detached,
      dirty: false,
      stagedCount: 0,
      unstagedCount: 0,
      untrackedCount: 0,
      ahead: 0,
      behind: 0,
      addedLines: 0,
      deletedLines: 0,
      repoRoot: meta.repoRoot,
      collectedAt: nowMs,
    };
  } catch {
    return null;
  }
}

// Collect repo-defined filter/diff driver names and neutralize clean/process/smudge/textconv via GIT_CONFIG_COUNT env vars
// (avoids Windows CreateProcess argv quote mangling on escaped subsections such as [filter "a\"b"]).
function applyFilterNeutralizationEnv(
  meta: GitDirMetadata,
  cwd: string,
  remainingMs: () => number,
  baseEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv | null {
  const neutralizedKeys = new Set<string>();
  const filterNames = new Set<string>();
  const diffNames = new Set<string>();
  let needsGitConfigProbe = false;

  const worktreeCfgPaths = [path.join(meta.gitDir, 'config.worktree'), path.join(meta.commonDir, 'config.worktree')];
  const configPaths = new Set([
    path.join(meta.gitDir, 'config'),
    path.join(meta.commonDir, 'config'),
    ...worktreeCfgPaths,
  ]);
  for (const cfgPath of configPaths) {
    let raw: string | null = null;
    try {
      const buf = readBufferSafeSync(cfgPath, { maxBytes: MAX_GIT_CONFIG_BYTES });
      raw = buf !== null ? buf.toString('latin1') : null;
    } catch {
      return null;
    }
    if (raw === null) continue;
    if (worktreeCfgPaths.includes(cfgPath)) needsGitConfigProbe = true;
    for (const line of raw.split(/\r?\n/)) {
      if (/^\s*worktreeconfig\s*=/i.test(line)) {
        needsGitConfigProbe = true;
        continue;
      }
      if (/^\s*\[\s*(?:include|includeif|extensions|filter|diff)\b/i.test(line)) {
        needsGitConfigProbe = true;
      }
      const m = /^\s*\[\s*([A-Za-z0-9_-]+)(?:\s+"((?:\\.|[^"\\])+)"|\.([^\s\]]+))?\s*\]/.exec(line);
      if (!m?.[1]) continue;
      const sec = m[1].toLowerCase();
      const sub = m[2] !== undefined ? m[2].replace(/\\(["\\])/g, '$1') : m[3];
      if (sec === 'filter' && sub !== undefined) {
        filterNames.add(sub);
      } else if (sec === 'diff' && sub !== undefined) {
        diffNames.add(sub);
      }
    }
  }

  if (needsGitConfigProbe) {
    // `git config --includes --null --get-regexp` uses Git's own parser across config, config.worktree, legacy sections, and includes.
    const budget = remainingMs();
    if (budget < MIN_SUBPROCESS_BUDGET_MS) return null;
    try {
      const out = execFileSync(
        'git',
        [
          ...SAFE_GIT_PREFIX_ARGS,
          'config',
          '--includes',
          '--null',
          '--name-only',
          '--get-regexp',
          '^(filter|diff)\\..*\\.(clean|process|smudge|textconv|command)$',
        ],
        {
          cwd,
          encoding: 'utf8',
          timeout: budget,
          maxBuffer: 128 * 1024,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: baseEnv,
        },
      );
      for (const entry of out.split('\0')) {
        const key = entry.split('\n')[0]?.trim() ?? '';
        if (key.length > 0) neutralizedKeys.add(key);
      }
    } catch (err: unknown) {
      // Exit code 1 means zero matching filter/diff keys; any other failure degrades safely.
      const status =
        typeof err === 'object' && err !== null && 'status' in err ? (err as { status?: unknown }).status : null;
      if (status !== 1) return null;
    }
  }

  for (const name of filterNames) {
    neutralizedKeys.add(`filter.${name}.clean`);
    neutralizedKeys.add(`filter.${name}.process`);
    neutralizedKeys.add(`filter.${name}.smudge`);
  }
  for (const name of diffNames) {
    neutralizedKeys.add(`diff.${name}.textconv`);
    neutralizedKeys.add(`diff.${name}.command`);
  }
  if (neutralizedKeys.size === 0) return baseEnv;
  const nextEnv: NodeJS.ProcessEnv = { ...baseEnv };
  let idx = 0;
  for (const key of neutralizedKeys) {
    nextEnv[`GIT_CONFIG_KEY_${String(idx)}`] = key;
    nextEnv[`GIT_CONFIG_VALUE_${String(idx)}`] = '';
    idx += 1;
  }
  nextEnv.GIT_CONFIG_COUNT = String(idx);
  return nextEnv;
}

function parsePorcelainV2(output: string): {
  readonly branch: string | null;
  readonly detached: boolean;
  readonly stagedCount: number;
  readonly unstagedCount: number;
  readonly untrackedCount: number;
  readonly ahead: number;
  readonly behind: number;
} {
  let branch: string | null = null;
  let detached = false;
  let stagedCount = 0;
  let unstagedCount = 0;
  let untrackedCount = 0;
  let ahead = 0;
  let behind = 0;

  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('# branch.head ')) {
      const head = line.slice('# branch.head '.length).trim();
      if (head === '(detached)') detached = true;
      else if (head.length > 0) branch = head;
    } else if (line.startsWith('# branch.ab ')) {
      const match = /\+(\d+)\s+-(\d+)/.exec(line);
      if (match?.[1] && match[2]) {
        ahead = Number.parseInt(match[1], 10);
        behind = Number.parseInt(match[2], 10);
      }
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const xy = line.slice(2, 4);
      if ((xy[0] ?? '.') !== '.') stagedCount += 1;
      if ((xy[1] ?? '.') !== '.') unstagedCount += 1;
    } else if (line.startsWith('u ')) {
      stagedCount += 1;
      unstagedCount += 1;
    } else if (line.startsWith('? ')) {
      untrackedCount += 1;
    }
  }

  return { branch, detached, stagedCount, unstagedCount, untrackedCount, ahead, behind };
}

function parseNumstatTotals(output: string): { readonly added: number; readonly deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const line of output.split(/\r?\n/)) {
    if (line.trim().length === 0) continue;
    const parts = line.split('\t');
    const a = parts[0];
    const d = parts[1];
    if (a !== undefined && /^\d+$/.test(a)) added += Number.parseInt(a, 10);
    if (d !== undefined && /^\d+$/.test(d)) deleted += Number.parseInt(d, 10);
  }
  return { added, deleted };
}

function runGitReadOnly(
  cwd: string,
  args: readonly string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): string | null {
  if (timeoutMs < MIN_SUBPROCESS_BUDGET_MS) return null;
  try {
    return execFileSync('git', [...SAFE_GIT_PREFIX_ARGS, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env,
    });
  } catch {
    return null;
  }
}

function loadCachedGitEntry(cachePath: string, resolvedCwd: string): CachedGitEntry | null {
  try {
    const raw = readFileStrictUtf8Sync(cachePath, { refuseSymlink: true, maxBytes: MAX_GIT_CACHE_BYTES });
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;
    const clean = stripUnsafeKeys(parsed);
    if (clean.version !== GIT_CACHE_VERSION || clean.cwd !== resolvedCwd) return null;
    if (typeof clean.headSig !== 'string' || typeof clean.indexSig !== 'string' || !isPlainObject(clean.status)) {
      return null;
    }
    const st = stripUnsafeKeys(clean.status);
    if (!isFiniteNum(st.collectedAt)) return null;
    const status: GitRepoStatus = {
      branch: nonEmptyStr(st.branch) ?? null,
      detached: st.detached === true,
      dirty: st.dirty === true,
      stagedCount: nonNegInt(st.stagedCount),
      unstagedCount: nonNegInt(st.unstagedCount),
      untrackedCount: nonNegInt(st.untrackedCount),
      ahead: nonNegInt(st.ahead),
      behind: nonNegInt(st.behind),
      addedLines: nonNegInt(st.addedLines),
      deletedLines: nonNegInt(st.deletedLines),
      repoRoot: nonEmptyStr(st.repoRoot) ?? null,
      collectedAt: st.collectedAt,
    };
    return { version: GIT_CACHE_VERSION, cwd: resolvedCwd, headSig: clean.headSig, indexSig: clean.indexSig, status };
  } catch {
    return null;
  }
}

export function collectGitStatus(options: CollectGitOptions): GitRepoStatus | null {
  if (options.cwd.trim().length === 0) return null;
  const resolvedCwd = path.resolve(options.cwd);
  const meta = locateGitDir(resolvedCwd);
  if (meta === null) return null;

  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_GIT_TTL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const deadlineMs = options.deadlineMs ?? Date.now() + timeoutMs;
  const cachePath = resolveGitCachePath(options.kimiHome, resolvedCwd);
  const cached = loadCachedGitEntry(cachePath, resolvedCwd);

  if (
    cached !== null &&
    nowMs - cached.status.collectedAt <= ttlMs &&
    cached.headSig === meta.headSig &&
    cached.indexSig === meta.indexSig
  ) {
    return cached.status;
  }

  const baseEnv = buildCleanGitEnv();
  const remaining = (): number => Math.min(timeoutMs, deadlineMs - Date.now());
  const env = applyFilterNeutralizationEnv(meta, resolvedCwd, remaining, baseEnv);
  if (env === null) {
    return cached?.status ?? readHeadBranchFallback(meta, nowMs);
  }

  const statusOut = runGitReadOnly(resolvedCwd, ['status', '--porcelain=v2', '--branch'], remaining(), env);
  if (statusOut === null) {
    return cached?.status ?? readHeadBranchFallback(meta, nowMs);
  }

  const parsed = parsePorcelainV2(statusOut);
  let addedLines = 0;
  let deletedLines = 0;
  let diffComplete = true;

  if (parsed.unstagedCount > 0) {
    const unstagedOut = runGitReadOnly(
      resolvedCwd,
      ['diff', '--no-ext-diff', '--no-textconv', '--numstat'],
      remaining(),
      env,
    );
    if (unstagedOut !== null) {
      const totals = parseNumstatTotals(unstagedOut);
      addedLines += totals.added;
      deletedLines += totals.deleted;
    } else {
      diffComplete = false;
    }
  }
  if (parsed.stagedCount > 0) {
    const stagedOut = runGitReadOnly(
      resolvedCwd,
      ['diff', '--no-ext-diff', '--no-textconv', '--cached', '--numstat'],
      remaining(),
      env,
    );
    if (stagedOut !== null) {
      const totals = parseNumstatTotals(stagedOut);
      addedLines += totals.added;
      deletedLines += totals.deleted;
    } else {
      diffComplete = false;
    }
  }

  const dirty = parsed.stagedCount > 0 || parsed.unstagedCount > 0 || parsed.untrackedCount > 0;
  const status: GitRepoStatus = {
    branch: parsed.branch,
    detached: parsed.detached,
    dirty,
    stagedCount: parsed.stagedCount,
    unstagedCount: parsed.unstagedCount,
    untrackedCount: parsed.untrackedCount,
    ahead: parsed.ahead,
    behind: parsed.behind,
    addedLines,
    deletedLines,
    repoRoot: meta.repoRoot,
    collectedAt: nowMs,
  };

  // Do not persist partial results if a diff call was skipped or timed out due to deadline.
  if ((options.allowCacheWrite ?? true) && diffComplete) {
    try {
      const entry: CachedGitEntry = {
        version: GIT_CACHE_VERSION,
        cwd: resolvedCwd,
        headSig: meta.headSig,
        indexSig: meta.indexSig,
        status,
      };
      const serialized = JSON.stringify(entry);
      if (Buffer.byteLength(serialized, 'utf8') <= MAX_GIT_CACHE_BYTES) {
        writeFileAtomicSync(cachePath, serialized, { mode: 0o600, fsync: false });
      }
    } catch {
      // Cache persistence is best-effort only.
    }
  }

  return status;
}
