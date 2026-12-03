import path from 'node:path';

import { isPathInsideDir, lstatIfPresentSync, readBufferSafeSync, realpathIfPresentSync } from '../core/fs-utils.ts';

const MAX_UNTRACKED_ENTRIES = 200;
const MAX_UNTRACKED_FILES = 50;
const MAX_UNTRACKED_FILE_BYTES = 256 * 1024;
const MAX_UNTRACKED_TOTAL_BYTES = 2 * 1024 * 1024;

const ESCAPED_BYTE: Readonly<Record<string, number>> = {
  a: 0x07,
  b: 0x08,
  t: 0x09,
  n: 0x0a,
  v: 0x0b,
  f: 0x0c,
  r: 0x0d,
  '"': 0x22,
  '\\': 0x5c,
};

interface ParsedPorcelainStatus {
  readonly branch: string | null;
  readonly detached: boolean;
  readonly changedFiles: number;
  readonly conflictedCount: number;
  readonly stagedCount: number;
  readonly unstagedCount: number;
  readonly untrackedCount: number;
  readonly ahead: number;
  readonly behind: number;
}

export function unquoteGitPath(raw: string): string {
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const inner = raw.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length;) {
    const ch = inner[i];
    if (ch === '\\' && i + 1 < inner.length) {
      const oct = inner.slice(i + 1, i + 4);
      if (/^[0-7]{3}$/.test(oct)) {
        bytes.push(Number.parseInt(oct, 8));
        i += 4;
        continue;
      }
      const next = inner[i + 1] ?? '';
      const mapped = ESCAPED_BYTE[next];
      if (mapped !== undefined) {
        bytes.push(mapped);
        i += 2;
        continue;
      }
    }
    const cp = inner.codePointAt(i);
    if (cp === undefined) break;
    const width = cp > 0xffff ? 2 : 1;
    for (const b of Buffer.from(String.fromCodePoint(cp), 'utf8')) bytes.push(b);
    i += width;
  }
  return Buffer.from(bytes).toString('utf8');
}

export function parsePorcelainV2(output: string): ParsedPorcelainStatus {
  let branch: string | null = null;
  let detached = false;
  let changedFiles = 0;
  let conflictedCount = 0;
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
      changedFiles += 1;
      const xy = line.slice(2, 4);
      if ((xy[0] ?? '.') !== '.') stagedCount += 1;
      if ((xy[1] ?? '.') !== '.') unstagedCount += 1;
    } else if (line.startsWith('u ')) {
      changedFiles += 1;
      conflictedCount += 1;
      stagedCount += 1;
      unstagedCount += 1;
    } else if (line.startsWith('? ')) {
      changedFiles += 1;
      untrackedCount += 1;
    }
  }

  return { branch, detached, changedFiles, conflictedCount, stagedCount, unstagedCount, untrackedCount, ahead, behind };
}

export function parseNumstatTotals(output: string): { readonly added: number; readonly deleted: number } {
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

export function extractUntrackedPaths(porcelainOutput: string): string[] {
  const paths: string[] = [];
  for (const line of porcelainOutput.split(/\r?\n/)) {
    if (!line.startsWith('? ')) continue;
    const raw = line.slice(2);
    if (raw.length === 0 || raw.endsWith('/')) continue;
    const decoded = unquoteGitPath(raw);
    if (decoded.length > 0 && !decoded.endsWith('/')) paths.push(decoded);
  }
  return paths;
}

export function countBufferLines(buf: Buffer): number {
  if (buf.length === 0 || buf.includes(0)) return 0;
  let lines = 0;
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] === 0x0a) lines += 1;
  }
  return buf[buf.length - 1] === 0x0a ? lines : lines + 1;
}

export function countUntrackedLines(
  repoRoot: string,
  relPaths: readonly string[],
  deadlineMs?: number,
): { readonly addedLines: number; readonly complete: boolean } {
  if (relPaths.length === 0) return { addedLines: 0, complete: true };
  const realRoot = realpathIfPresentSync(path.resolve(repoRoot));
  if (realRoot === null) return { addedLines: 0, complete: true };

  let entriesInspected = 0;
  let filesChecked = 0;
  let totalBytes = 0;
  let addedLines = 0;

  for (const rel of relPaths) {
    if (entriesInspected >= MAX_UNTRACKED_ENTRIES || filesChecked >= MAX_UNTRACKED_FILES) break;
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) {
      return { addedLines, complete: false };
    }
    entriesInspected += 1;
    if (rel.length === 0 || rel.includes('\0') || path.isAbsolute(rel)) continue;

    const candidate = path.resolve(realRoot, rel);
    if (!isPathInsideDir(candidate, realRoot)) continue;

    const parentReal = realpathIfPresentSync(path.dirname(candidate));
    if (parentReal === null || (parentReal !== realRoot && !isPathInsideDir(parentReal, realRoot))) continue;

    const canonicalTarget = path.join(parentReal, path.basename(candidate));
    let stat;
    try {
      stat = lstatIfPresentSync(canonicalTarget);
    } catch {
      continue;
    }
    if (stat === null || stat.isSymbolicLink() || !stat.isFile()) continue;
    if (stat.size > MAX_UNTRACKED_FILE_BYTES) continue;
    if (totalBytes + stat.size > MAX_UNTRACKED_TOTAL_BYTES) break;

    filesChecked += 1;
    if (stat.size === 0) continue;

    let buf: Buffer | null = null;
    try {
      buf = readBufferSafeSync(canonicalTarget, { refuseSymlink: true, maxBytes: MAX_UNTRACKED_FILE_BYTES });
    } catch {
      continue;
    }
    if (buf === null) continue;
    totalBytes += buf.length;
    addedLines += countBufferLines(buf);
  }

  return { addedLines, complete: true };
}
