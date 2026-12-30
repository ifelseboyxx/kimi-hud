import fs from 'node:fs';
import path from 'node:path';

import { parseAgentProgress } from '../core/agent-progress.ts';
import { isPathInsideDir, readFileStrictUtf8Sync, realpathIfPresentSync } from '../core/fs-utils.ts';
import { resolveAgentProgressDir } from '../core/paths.ts';
import type { ProgressFile, ProgressRun } from '../types.ts';

// Above a busy day of dispatches: files of other projects count too, and must not push this project's out.
const MAX_FILES = 256;
const MAX_FILE_BYTES = 128 * 1024;
const HOST_CALLER = 'kimi';
const FILE_NAME_RE = /^(\d+)-\d+\.json$/;

/** Names start with the dispatch time in ms, so the newest files are found without a stat per entry. */
function newestFiles(dir: string): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .flatMap((name) => {
      const startedAt = FILE_NAME_RE.exec(name)?.[1];
      return startedAt === undefined ? [] : [{ name, startedAt: Number(startedAt) }];
    })
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, MAX_FILES)
    .map(({ name }) => path.join(dir, name));
}

function readQuietly<T>(read: () => T | null): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

/** Symlinks resolved and case folded where the filesystem does, because the writer and the host may spell one directory differently. */
function canonicalDir(dir: string): string {
  const real = path.resolve(readQuietly(() => realpathIfPresentSync(dir)) ?? dir);
  return process.platform === 'linux' ? real : real.toLowerCase();
}

function isSameOrInside(target: string, root: string): boolean {
  return target === root || isPathInsideDir(target, root);
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Any other failure (EPERM) means the process exists but belongs to someone else.
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH');
  }
}

/** Several clients and windows can share one project. A run that does not say who dispatched it stays visible. */
function isOwnRun(run: ProgressFile, sessionId: string): boolean {
  if (run.caller !== '' && run.caller !== HOST_CALLER) return false;
  return sessionId === '' || run.sessionId === undefined || run.sessionId === sessionId;
}

/** Agent Progress runs this session dispatched in its project: same directory, or one contains the other. */
export function collectAgentProgress(sessionDir: string, sessionId: string, env: NodeJS.ProcessEnv): ProgressRun[] {
  if (!path.isAbsolute(sessionDir)) return [];
  const files = newestFiles(resolveAgentProgressDir(env));
  if (files.length === 0) return [];
  const projectDir = canonicalDir(sessionDir);
  return files.flatMap((file) => {
    const text = readQuietly(() => readFileStrictUtf8Sync(file, { refuseSymlink: true, maxBytes: MAX_FILE_BYTES }));
    const progress = text === null ? null : parseAgentProgress(text);
    if (progress === null || !isOwnRun(progress, sessionId) || !path.isAbsolute(progress.cwd)) return [];
    const runDir = canonicalDir(progress.cwd);
    if (!isSameOrInside(runDir, projectDir) && !isSameOrInside(projectDir, runDir)) return [];
    return [{ ...progress, isDispatcherAlive: progress.closedAtMs === null && isProcessAlive(progress.pid) }];
  });
}
