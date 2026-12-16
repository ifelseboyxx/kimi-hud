import path from 'node:path';

import { readFileStrictUtf8Sync, statIfPresentSync, writeFileAtomicSync } from '../core/fs-utils.ts';
import { isFiniteNum, isPlainObject, nonEmptyStr, nonNegInt, stripUnsafeKeys } from '../core/guards.ts';
import { resolveGitCachePath } from '../core/paths.ts';
import type { CollectGitOptions, GitRepoStatus } from '../types.ts';
import { applyFilterNeutralizationEnv, buildCleanGitEnv, runGitReadOnly, runGitReadOnlyAsync } from './git-env.ts';
import { countUntrackedLines, extractUntrackedPaths, parseNumstatTotals, parsePorcelainV2 } from './git-untracked.ts';

const GIT_CACHE_VERSION = 2;
const DEFAULT_GIT_TIMEOUT_MS = 150;
const DEFAULT_GIT_TTL_MS = 3_000;
const MAX_GIT_CACHE_BYTES = 64 * 1024;
const STATUS_ARGS: readonly string[] = ['status', '--porcelain=v2', '--branch', '--untracked-files=all'];
const SAFE_DIFF_BASE_ARGS: readonly string[] = [
  'diff',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--no-relative',
];
const UNSTAGED_DIFF_ARGS: readonly string[] = [...SAFE_DIFF_BASE_ARGS, '--numstat'];
const STAGED_DIFF_ARGS: readonly string[] = [...SAFE_DIFF_BASE_ARGS, '--cached', '--numstat'];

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
      changedFiles: 0,
      conflictedCount: 0,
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
      changedFiles: nonNegInt(st.changedFiles),
      conflictedCount: nonNegInt(st.conflictedCount),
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

interface PreparedGitRun {
  readonly kind: 'run';
  readonly resolvedCwd: string;
  readonly meta: GitDirMetadata;
  readonly nowMs: number;
  readonly deadlineMs: number;
  readonly cachePath: string;
  readonly cached: CachedGitEntry | null;
  readonly env: NodeJS.ProcessEnv;
  readonly remaining: () => number;
  readonly allowCacheWrite: boolean;
}

type PreparedGitCollection = { readonly kind: 'done'; readonly result: GitRepoStatus | null } | PreparedGitRun;

function prepareGitCollection(options: CollectGitOptions): PreparedGitCollection {
  if (options.cwd.trim().length === 0) return { kind: 'done', result: null };
  const resolvedCwd = path.resolve(options.cwd);
  const meta = locateGitDir(resolvedCwd);
  if (meta === null) return { kind: 'done', result: null };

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
    return { kind: 'done', result: cached.status };
  }

  const baseEnv = buildCleanGitEnv();
  const remaining = (): number => Math.min(timeoutMs, deadlineMs - Date.now());
  const env = applyFilterNeutralizationEnv({
    gitDir: meta.gitDir,
    commonDir: meta.commonDir,
    cwd: resolvedCwd,
    remainingMs: remaining,
    baseEnv,
  });
  if (env === null) {
    return { kind: 'done', result: cached?.status ?? readHeadBranchFallback(meta, nowMs) };
  }

  return {
    kind: 'run',
    resolvedCwd,
    meta,
    nowMs,
    deadlineMs,
    cachePath,
    cached,
    env,
    remaining,
    allowCacheWrite: options.allowCacheWrite ?? true,
  };
}

function finalizeGitCollection(
  ctx: PreparedGitRun,
  statusOut: string,
  parsed: ReturnType<typeof parsePorcelainV2>,
  unstagedOut: string | null,
  stagedOut: string | null,
): GitRepoStatus {
  let addedLines = 0;
  let deletedLines = 0;
  let diffComplete = true;

  if (parsed.unstagedCount > 0) {
    if (unstagedOut !== null) {
      const totals = parseNumstatTotals(unstagedOut);
      addedLines += totals.added;
      deletedLines += totals.deleted;
    } else {
      diffComplete = false;
    }
  }
  if (parsed.stagedCount > 0) {
    if (stagedOut !== null) {
      const totals = parseNumstatTotals(stagedOut);
      addedLines += totals.added;
      deletedLines += totals.deleted;
    } else {
      diffComplete = false;
    }
  }
  if (parsed.untrackedCount > 0) {
    const untrackedStats = countUntrackedLines(ctx.meta.repoRoot, extractUntrackedPaths(statusOut), ctx.deadlineMs);
    addedLines += untrackedStats.addedLines;
    if (!untrackedStats.complete) diffComplete = false;
  }

  const dirty = parsed.changedFiles > 0;
  const status: GitRepoStatus = {
    branch: parsed.branch,
    detached: parsed.detached,
    dirty,
    changedFiles: parsed.changedFiles,
    conflictedCount: parsed.conflictedCount,
    stagedCount: parsed.stagedCount,
    unstagedCount: parsed.unstagedCount,
    untrackedCount: parsed.untrackedCount,
    ahead: parsed.ahead,
    behind: parsed.behind,
    addedLines,
    deletedLines,
    repoRoot: ctx.meta.repoRoot,
    collectedAt: ctx.nowMs,
  };

  // Do not persist partial results if a diff call was skipped or timed out due to deadline.
  if (ctx.allowCacheWrite && diffComplete) {
    try {
      const entry: CachedGitEntry = {
        version: GIT_CACHE_VERSION,
        cwd: ctx.resolvedCwd,
        headSig: ctx.meta.headSig,
        indexSig: ctx.meta.indexSig,
        status,
      };
      const serialized = JSON.stringify(entry);
      if (Buffer.byteLength(serialized, 'utf8') <= MAX_GIT_CACHE_BYTES) {
        writeFileAtomicSync(ctx.cachePath, serialized, { mode: 0o600, fsync: false });
      }
    } catch {
      // Cache persistence is best-effort only.
    }
  }

  return status;
}

export function collectGitStatus(options: CollectGitOptions): GitRepoStatus | null {
  const prep = prepareGitCollection(options);
  if (prep.kind === 'done') return prep.result;

  const statusOut = runGitReadOnly(prep.resolvedCwd, STATUS_ARGS, prep.remaining(), prep.env);
  if (statusOut === null) {
    return prep.cached?.status ?? readHeadBranchFallback(prep.meta, prep.nowMs);
  }

  const parsed = parsePorcelainV2(statusOut);
  const unstagedOut =
    parsed.unstagedCount > 0 ? runGitReadOnly(prep.resolvedCwd, UNSTAGED_DIFF_ARGS, prep.remaining(), prep.env) : null;
  const stagedOut =
    parsed.stagedCount > 0 ? runGitReadOnly(prep.resolvedCwd, STAGED_DIFF_ARGS, prep.remaining(), prep.env) : null;

  return finalizeGitCollection(prep, statusOut, parsed, unstagedOut, stagedOut);
}

export async function collectGitStatusAsync(options: CollectGitOptions): Promise<GitRepoStatus | null> {
  const prep = prepareGitCollection(options);
  if (prep.kind === 'done') return prep.result;

  const initialBudget = prep.remaining();
  // Overlap git status + unstaged numstat on cold or dirty repos so Windows stays within a single git spawn RTT.
  const shouldSpeculateUnstaged = prep.cached === null || prep.cached.status.unstagedCount > 0;
  const diffAbort = new AbortController();
  const statusPromise = runGitReadOnlyAsync(prep.resolvedCwd, STATUS_ARGS, initialBudget, prep.env);
  const speculativeUnstagedPromise = shouldSpeculateUnstaged
    ? runGitReadOnlyAsync(prep.resolvedCwd, UNSTAGED_DIFF_ARGS, initialBudget, prep.env, diffAbort.signal)
    : null;

  const statusOut = await statusPromise;
  if (statusOut === null) {
    diffAbort.abort();
    return prep.cached?.status ?? readHeadBranchFallback(prep.meta, prep.nowMs);
  }

  const parsed = parsePorcelainV2(statusOut);
  if (parsed.unstagedCount === 0) {
    diffAbort.abort();
  }

  const unstagedPromise =
    parsed.unstagedCount > 0
      ? (speculativeUnstagedPromise ??
        runGitReadOnlyAsync(prep.resolvedCwd, UNSTAGED_DIFF_ARGS, prep.remaining(), prep.env))
      : Promise.resolve(null);
  const stagedPromise =
    parsed.stagedCount > 0
      ? runGitReadOnlyAsync(prep.resolvedCwd, STAGED_DIFF_ARGS, prep.remaining(), prep.env)
      : Promise.resolve(null);

  const [unstagedOut, stagedOut] = await Promise.all([unstagedPromise, stagedPromise]);
  return finalizeGitCollection(prep, statusOut, parsed, unstagedOut, stagedOut);
}
