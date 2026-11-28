import { closeSync, constants as fsConstants, fstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';

import {
  decodeStrictUtf8,
  isPathInsideDir,
  lstatIfPresentSync,
  readFileStrictUtf8Sync,
  writeFileAtomicSync,
} from '../core/fs-utils.ts';
import { isFiniteNum, isPlainObject, nonEmptyStr, stripUnsafeKeys } from '../core/guards.ts';
import { resolveSessionIndexCachePath, resolveSessionIndexPath } from '../core/paths.ts';
import type { DiscoveredSession, SessionIndexRecord, SessionStateSummary } from '../types.ts';

const MAX_INDEX_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_INDEX_CACHE_BYTES = 4 * 1024 * 1024;

interface CachedSessionIndex {
  readonly version: 1;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
  readonly records: readonly SessionIndexRecord[];
}

function resolveSessionsRootSecure(kimiHome: string): string | null {
  const rawRoot = path.join(kimiHome, 'sessions');
  const rootLst = lstatIfPresentSync(rawRoot);
  if (rootLst === null || rootLst.isSymbolicLink() || !rootLst.isDirectory()) return null;
  try {
    return realpathSync(rawRoot);
  } catch {
    return null;
  }
}

export function validateSessionDir(kimiHome: string, sessionDir: string): string | null {
  const sessionsRoot = resolveSessionsRootSecure(kimiHome);
  if (sessionsRoot === null) return null;

  const rawRoot = path.join(path.resolve(kimiHome), 'sessions');
  const rawTarget = path.resolve(sessionDir);

  let matchedBase: string | null = null;
  if (isPathInsideDir(rawTarget, rawRoot)) matchedBase = rawRoot;
  else if (isPathInsideDir(rawTarget, sessionsRoot)) matchedBase = sessionsRoot;
  if (matchedBase === null) return null;

  // Walk every component of the original lexical path BEFORE realpathSync so intermediate symlinks are rejected.
  const rel = path.relative(matchedBase, rawTarget);
  let cursor = matchedBase;
  for (const part of rel.split(path.sep)) {
    if (part.length === 0) continue;
    cursor = path.join(cursor, part);
    const segLst = lstatIfPresentSync(cursor);
    if (segLst === null || segLst.isSymbolicLink() || !segLst.isDirectory()) return null;
  }

  let realSessionDir: string;
  try {
    realSessionDir = realpathSync(rawTarget);
  } catch {
    return null;
  }
  if (!isPathInsideDir(realSessionDir, sessionsRoot)) return null;
  return realSessionDir;
}

function parseSessionIndexLine(line: string): SessionIndexRecord | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const clean = stripUnsafeKeys(parsed);
  const sessionId = nonEmptyStr(clean.sessionId);
  const sessionDir = nonEmptyStr(clean.sessionDir);
  if (sessionId === undefined || sessionDir === undefined) return null;
  return {
    sessionId,
    sessionDir,
    workDir: nonEmptyStr(clean.workDir) ?? '',
    projectRoot: nonEmptyStr(clean.projectRoot) ?? null,
  };
}

function tryReadCachedIndex(
  cachePath: string,
  ino: number,
  size: number,
  mtimeMs: number,
): readonly SessionIndexRecord[] | null {
  try {
    const raw = readFileStrictUtf8Sync(cachePath, { refuseSymlink: true, maxBytes: MAX_INDEX_CACHE_BYTES });
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;
    const clean = stripUnsafeKeys(parsed);
    if (clean.version !== 1 || clean.ino !== ino || clean.size !== size || clean.mtimeMs !== mtimeMs) return null;
    if (!Array.isArray(clean.records)) return null;
    const records: SessionIndexRecord[] = [];
    for (const item of clean.records) {
      if (!isPlainObject(item)) continue;
      const row = stripUnsafeKeys(item);
      const sessionId = nonEmptyStr(row.sessionId);
      const sessionDir = nonEmptyStr(row.sessionDir);
      if (sessionId === undefined || sessionDir === undefined) continue;
      records.push({
        sessionId,
        sessionDir,
        workDir: nonEmptyStr(row.workDir) ?? '',
        projectRoot: nonEmptyStr(row.projectRoot) ?? null,
      });
    }
    return records;
  } catch {
    return null;
  }
}

function readBoundedIndexTail(
  indexPath: string,
  maxBytes: number,
): { readonly text: string; readonly truncatedHead: boolean } | null {
  let flags = fsConstants.O_RDONLY;
  if (typeof fsConstants.O_NOFOLLOW === 'number') flags |= fsConstants.O_NOFOLLOW;
  let fd: number;
  try {
    fd = openSync(indexPath, flags);
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return null;
    const truncatedHead = st.size > maxBytes;
    const startOffset = truncatedHead ? st.size - maxBytes : 0;
    const toRead = st.size - startOffset;
    const buf = Buffer.allocUnsafe(toRead);
    let got = 0;
    while (got < toRead) {
      const n = readSync(fd, buf, got, toRead - got, startOffset + got);
      if (n <= 0) break;
      got += n;
    }
    const slice = buf.subarray(0, got);
    // Align to the first complete line when reading tail of an oversized file; preserve trailing lines without a final newline.
    const firstNewline = truncatedHead ? slice.indexOf(0x0a) : -1;
    const startIdx = truncatedHead ? (firstNewline >= 0 ? firstNewline + 1 : slice.length) : 0;
    const aligned = slice.subarray(startIdx);
    const text = truncatedHead ? aligned.toString('utf8') : decodeStrictUtf8(aligned);
    return { text, truncatedHead };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

export function loadSessionIndexRecords(kimiHome: string, allowCacheWrite = true): readonly SessionIndexRecord[] {
  const indexPath = resolveSessionIndexPath(kimiHome);
  const lst = lstatIfPresentSync(indexPath);
  if (lst === null || lst.isSymbolicLink() || !lst.isFile()) return [];

  const cachePath = resolveSessionIndexCachePath(kimiHome);
  const cached = tryReadCachedIndex(cachePath, lst.ino, lst.size, lst.mtimeMs);
  if (cached !== null) return cached;

  const readRes = readBoundedIndexTail(indexPath, MAX_INDEX_SOURCE_BYTES);
  if (readRes === null) return [];

  const byId = new Map<string, SessionIndexRecord>();
  for (const line of readRes.text.split(/\r?\n/)) {
    const rec = parseSessionIndexLine(line);
    if (rec !== null) {
      byId.delete(rec.sessionId);
      byId.set(rec.sessionId, rec);
    }
  }
  const records = [...byId.values()];

  if (allowCacheWrite) {
    try {
      const payload: CachedSessionIndex = {
        version: 1,
        ino: lst.ino,
        size: lst.size,
        mtimeMs: lst.mtimeMs,
        records,
      };
      const serialized = JSON.stringify(payload);
      if (Buffer.byteLength(serialized, 'utf8') <= MAX_INDEX_CACHE_BYTES) {
        writeFileAtomicSync(cachePath, serialized, { mode: 0o600, fsync: false });
      }
    } catch {
      // Cache persistence is best-effort only.
    }
  }

  return records;
}

export function findSessionRecordById(
  kimiHome: string,
  sessionId: string,
  allowCacheWrite = true,
): SessionIndexRecord | null {
  const cleanId = sessionId.trim();
  if (cleanId.length === 0 || cleanId.includes('/') || cleanId.includes('\\') || cleanId.includes('..')) {
    return null;
  }

  const records = loadSessionIndexRecords(kimiHome, allowCacheWrite);
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const rec = records[i];
    if (rec?.sessionId === cleanId) {
      const validated = validateSessionDir(kimiHome, rec.sessionDir);
      return validated !== null ? { ...rec, sessionDir: validated } : null;
    }
  }

  const sessionsRoot = resolveSessionsRootSecure(kimiHome);
  if (sessionsRoot === null) return null;

  try {
    for (const wsEntry of readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!wsEntry.isDirectory() || wsEntry.isSymbolicLink()) continue;
      const candidate = path.join(sessionsRoot, wsEntry.name, cleanId);
      const validated = validateSessionDir(kimiHome, candidate);
      if (validated !== null) {
        return { sessionId: cleanId, sessionDir: validated, workDir: '', projectRoot: null };
      }
    }
  } catch {
    return null;
  }
  return null;
}

function parseTimestamp(val: unknown): number | null {
  if (isFiniteNum(val) && val > 0) return val;
  if (typeof val === 'string' && val.trim().length > 0) {
    const ms = Date.parse(val);
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return null;
}

export function readSessionStateSummary(kimiHome: string, sessionDir: string): SessionStateSummary {
  const empty: SessionStateSummary = { title: null, cwd: null, updatedAt: null, createdAt: null };
  const validatedDir = validateSessionDir(kimiHome, sessionDir);
  if (validatedDir === null) return empty;

  const statePath = path.join(validatedDir, 'state.json');
  let raw: string | null;
  try {
    raw = readFileStrictUtf8Sync(statePath, { refuseSymlink: true, maxBytes: 512 * 1024 });
  } catch {
    return empty;
  }
  if (raw === null) return empty;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (!isPlainObject(parsed)) return empty;
  const clean = stripUnsafeKeys(parsed);
  const custom = isPlainObject(clean.custom) ? stripUnsafeKeys(clean.custom) : null;
  const title =
    nonEmptyStr(clean.title) ?? nonEmptyStr(custom?.title) ?? nonEmptyStr(clean.lastPrompt)?.slice(0, 80) ?? null;

  return {
    title,
    cwd: nonEmptyStr(clean.cwd) ?? null,
    updatedAt: parseTimestamp(clean.updatedAt),
    createdAt: parseTimestamp(clean.createdAt),
  };
}

function normalizeComparePath(dirPath: string): string {
  const resolved = path.resolve(dirPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function listRecentSessions(
  kimiHome: string,
  options: {
    readonly cwd?: string;
    readonly strictCwd?: boolean;
    readonly limit?: number;
    readonly allowCacheWrite?: boolean;
  } = {},
): readonly DiscoveredSession[] {
  const limit = Math.max(1, options.limit ?? 10);
  const records = loadSessionIndexRecords(kimiHome, options.allowCacheWrite ?? true);
  const targetCwd =
    options.cwd !== undefined && options.cwd.trim().length > 0 ? normalizeComparePath(options.cwd) : null;

  const discovered: DiscoveredSession[] = [];
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const rec = records[i];
    if (rec === undefined) continue;
    const validatedDir = validateSessionDir(kimiHome, rec.sessionDir);
    if (validatedDir === null) continue;

    const mainWire = path.join(validatedDir, 'agents', 'main', 'wire.jsonl');
    const wireLst = lstatIfPresentSync(mainWire);
    const wireMtime = wireLst !== null && !wireLst.isSymbolicLink() && wireLst.isFile() ? wireLst.mtimeMs : 0;
    const state = readSessionStateSummary(kimiHome, validatedDir);
    const effectiveWorkDir = rec.workDir || state.cwd || '';
    const lastModifiedMs = Math.max(wireMtime, state.updatedAt ?? 0, state.createdAt ?? 0);

    discovered.push({
      record: { ...rec, sessionDir: validatedDir, workDir: effectiveWorkDir },
      state,
      lastModifiedMs,
    });
  }

  discovered.sort((a, b) => b.lastModifiedMs - a.lastModifiedMs);
  if (targetCwd === null) return discovered.slice(0, limit);

  const matching = discovered.filter((item) => {
    const w = item.record.workDir ? normalizeComparePath(item.record.workDir) : '';
    const p = item.record.projectRoot ? normalizeComparePath(item.record.projectRoot) : '';
    return w === targetCwd || p === targetCwd || (w.length > 0 && targetCwd.startsWith(`${w}${path.sep}`));
  });
  if (options.strictCwd === true) return matching.slice(0, limit);
  return (matching.length > 0 ? matching : discovered).slice(0, limit);
}
