import { createHash } from 'node:crypto';
import { closeSync, constants as fsConstants, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import path from 'node:path';

import { sanitizeTimestampMs } from '../core/duration.ts';
import { lstatIfPresentSync, readFileStrictUtf8Sync } from '../core/fs-utils.ts';
import { isPlainObject, nonEmptyStr, stripUnsafeKeys } from '../core/guards.ts';
import { resolveWireCachePath } from '../core/paths.ts';
import { applyWireRecord, createEmptyWireState, finalizeSessionMetrics } from '../core/wire-aggregator.ts';
import { MAX_DESCRIPTION_LEN, parseTaskStatus } from '../core/wire-extractors.ts';
import type { CollectSessionOptions, SessionMetrics, WireAccumulatorState } from '../types.ts';
import { findSessionRecordById, readSessionStateSummary, validateSessionDir } from './session-index.ts';
import { loadWireCache, saveWireCache, WIRE_CACHE_VERSION, type WireFileCursor } from './wire-cache.ts';

const PREFIX_HASH_BYTES = 512;
const MAX_TOTAL_SCAN_BYTES = 16 * 1024 * 1024;
const SCAN_CHUNK_BYTES = 256 * 1024;
const MAX_SINGLE_WIRE_LINE_BYTES = 4 * 1024 * 1024;
const MAX_AGENT_WIRE_FILES = 64;
const MAX_TASK_FILES = 64;

interface OpenWireHandle {
  readonly agentId: string;
  readonly fd: number;
  readonly ino: number;
  readonly size: number;
  readonly prefixHash: string;
}

function hashPrefixFromFd(fd: number, size: number): string {
  const len = Math.min(PREFIX_HASH_BYTES, size);
  if (len <= 0) return '';
  const buf = Buffer.allocUnsafe(len);
  let got = 0;
  while (got < len) {
    const n = readSync(fd, buf, got, len - got, got);
    if (n <= 0) break;
    got += n;
  }
  return createHash('sha256').update(buf.subarray(0, got)).digest('hex').slice(0, 16);
}

function openWireHandle(agentId: string, filePath: string): OpenWireHandle | null {
  const lst = lstatIfPresentSync(filePath);
  if (lst === null || lst.isSymbolicLink() || !lst.isFile()) return null;
  let flags = fsConstants.O_RDONLY;
  if (typeof fsConstants.O_NOFOLLOW === 'number') {
    flags |= fsConstants.O_NOFOLLOW;
  }
  let fd: number;
  try {
    fd = openSync(filePath, flags);
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      closeSync(fd);
      return null;
    }
    const prefixHash = hashPrefixFromFd(fd, st.size);
    return { agentId, fd, ino: st.ino, size: st.size, prefixHash };
  } catch {
    try {
      closeSync(fd);
    } catch {
      // Ignore close error on failed probe.
    }
    return null;
  }
}

function discoverWireFiles(sessionDir: string): readonly { readonly agentId: string; readonly filePath: string }[] {
  const agentsDir = path.join(sessionDir, 'agents');
  const lst = lstatIfPresentSync(agentsDir);
  if (lst === null || lst.isSymbolicLink() || !lst.isDirectory()) return [];

  let entries;
  try {
    entries = readdirSync(agentsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const found: Array<{ readonly agentId: string; readonly filePath: string; readonly mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const wirePath = path.join(agentsDir, entry.name, 'wire.jsonl');
    const wireLst = lstatIfPresentSync(wirePath);
    if (wireLst === null || wireLst.isSymbolicLink() || !wireLst.isFile()) continue;
    found.push({ agentId: entry.name, filePath: wirePath, mtimeMs: wireLst.mtimeMs });
  }

  found.sort((a, b) => {
    if (a.agentId === 'main') return -1;
    if (b.agentId === 'main') return 1;
    return b.mtimeMs - a.mtimeMs || a.agentId.localeCompare(b.agentId);
  });
  return found.slice(0, MAX_AGENT_WIRE_FILES).map(({ agentId, filePath }) => ({ agentId, filePath }));
}

// Advance monotonically in bounded chunks, skipping oversized lines cleanly and respecting deadlineMs mid-file.
function scanWireDeltaFromFd(
  handle: OpenWireHandle,
  startOffset: number,
  initialSkipToNewline: boolean,
  remainingBudgetBytes: number,
  deadlineMs: number | undefined,
  state: WireAccumulatorState,
): { readonly nextOffset: number; readonly skipToNewline: boolean; readonly bytesRead: number } {
  if (handle.size <= startOffset || remainingBudgetBytes <= 0) {
    return { nextOffset: startOffset, skipToNewline: initialSkipToNewline, bytesRead: 0 };
  }

  let committedOffset = startOffset;
  let readPos = startOffset;
  let skipToNewline = initialSkipToNewline;
  let bytesReadTotal = 0;
  let recordsProcessed = 0;
  let lineChunks: Buffer[] = [];
  let lineLen = 0;

  while (readPos < handle.size && bytesReadTotal < remainingBudgetBytes) {
    if (bytesReadTotal > 0 && deadlineMs !== undefined && Date.now() >= deadlineMs) break;
    const toRead = Math.min(SCAN_CHUNK_BYTES, handle.size - readPos, remainingBudgetBytes - bytesReadTotal);
    const chunk = Buffer.allocUnsafe(toRead);
    let actualRead = 0;
    try {
      while (actualRead < toRead) {
        const n = readSync(handle.fd, chunk, actualRead, toRead - actualRead, readPos + actualRead);
        if (n <= 0) break;
        actualRead += n;
      }
    } catch {
      break;
    }
    if (actualRead <= 0) break;
    bytesReadTotal += actualRead;

    let cursor = 0;
    while (cursor < actualRead) {
      if (skipToNewline) {
        const nlIdx = chunk.indexOf(0x0a, cursor);
        if (nlIdx === -1) {
          committedOffset = readPos + actualRead;
          cursor = actualRead;
          break;
        }
        committedOffset = readPos + nlIdx + 1;
        skipToNewline = false;
        cursor = nlIdx + 1;
        continue;
      }

      const nlIdx = chunk.indexOf(0x0a, cursor);
      if (nlIdx === -1) {
        const piece = chunk.subarray(cursor, actualRead);
        if (lineLen + piece.length > MAX_SINGLE_WIRE_LINE_BYTES) {
          lineChunks = [];
          lineLen = 0;
          skipToNewline = true;
          committedOffset = readPos + actualRead;
        } else {
          lineChunks.push(Buffer.from(piece));
          lineLen += piece.length;
        }
        cursor = actualRead;
        break;
      }

      const piece = chunk.subarray(cursor, nlIdx);
      if (lineLen + piece.length <= MAX_SINGLE_WIRE_LINE_BYTES) {
        const lineText =
          lineChunks.length === 0 ? piece.toString('utf8') : Buffer.concat([...lineChunks, piece]).toString('utf8');
        const trimmed = lineText.trim();
        if (trimmed.length > 0) {
          try {
            applyWireRecord(state, JSON.parse(trimmed) as unknown, handle.agentId);
          } catch {
            // Ignore malformed JSONL record.
          }
          recordsProcessed += 1;
        }
      }
      lineChunks = [];
      lineLen = 0;
      committedOffset = readPos + nlIdx + 1;
      cursor = nlIdx + 1;

      if (deadlineMs !== undefined && recordsProcessed % 128 === 0 && Date.now() >= deadlineMs) {
        return { nextOffset: committedOffset, skipToNewline, bytesRead: bytesReadTotal };
      }
    }
    readPos += actualRead;
  }

  return { nextOffset: committedOffset, skipToNewline, bytesRead: bytesReadTotal };
}

function overlayBackgroundTaskFiles(sessionDir: string, state: WireAccumulatorState): void {
  const tasksDir = path.join(sessionDir, 'tasks');
  const lst = lstatIfPresentSync(tasksDir);
  if (lst === null || lst.isSymbolicLink() || !lst.isDirectory()) return;

  let entries;
  try {
    entries = readdirSync(tasksDir, { withFileTypes: true });
  } catch {
    return;
  }

  let processed = 0;
  for (const entry of entries) {
    if (processed >= MAX_TASK_FILES) break;
    if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.endsWith('.json')) continue;
    processed += 1;
    const taskPath = path.join(tasksDir, entry.name);
    let raw: string | null;
    try {
      raw = readFileStrictUtf8Sync(taskPath, { refuseSymlink: true, maxBytes: 128 * 1024 });
    } catch {
      continue;
    }
    if (raw === null) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!isPlainObject(parsed)) continue;
    const clean = stripUnsafeKeys(parsed);
    const taskId = nonEmptyStr(clean.taskId ?? clean.id) ?? entry.name.replace(/\.json$/, '');
    const fileStatus = parseTaskStatus(clean.status, 'running');
    const fileStart = sanitizeTimestampMs(clean.startedAt);
    const fileEnd = sanitizeTimestampMs(clean.endedAt);
    const prev = state.backgroundTasks[taskId];
    if (prev === undefined) {
      state.backgroundTasks[taskId] = {
        taskId,
        description: nonEmptyStr(clean.description ?? clean.command)?.slice(0, MAX_DESCRIPTION_LEN) ?? taskId,
        kind: nonEmptyStr(clean.kind) ?? 'task',
        status: fileStatus,
        startedAt: fileStart,
        endedAt: fileStatus === 'running' ? null : fileEnd,
      };
      continue;
    }

    const prevTerminal = prev.status !== 'running';
    const fileTerminal = fileStatus !== 'running';
    // Never regress a terminal wire task back to running; allow terminal task files to complete or backfill endedAt.
    if (prevTerminal && !fileTerminal) continue;
    const prevTime = prev.endedAt ?? prev.startedAt;
    const fileTime = fileEnd ?? fileStart;
    if (prevTerminal && fileTerminal && prevTime !== null && fileTime !== null && fileTime < prevTime) continue;

    state.backgroundTasks[taskId] = {
      ...prev,
      description:
        prev.description || nonEmptyStr(clean.description ?? clean.command)?.slice(0, MAX_DESCRIPTION_LEN) || taskId,
      status: fileTerminal ? fileStatus : prev.status,
      startedAt: prev.startedAt ?? fileStart,
      endedAt: fileTerminal ? (fileEnd ?? prev.endedAt) : prev.endedAt,
    };
  }
}

export function collectSessionMetrics(options: CollectSessionOptions): SessionMetrics | null {
  const allowCacheWrite = options.allowCacheWrite ?? true;
  const deadlineMs = options.deadlineMs;
  let sessionDir: string | null = null;
  let workDir: string | null = options.workDir ?? null;

  if (options.sessionDir !== undefined) {
    sessionDir = validateSessionDir(options.kimiHome, options.sessionDir);
  }
  if (sessionDir === null) {
    const rec = findSessionRecordById(options.kimiHome, options.sessionId, allowCacheWrite);
    if (rec === null) return null;
    sessionDir = rec.sessionDir;
    workDir = workDir ?? (rec.workDir || null);
  }

  const wireFiles = discoverWireFiles(sessionDir);
  const handles: OpenWireHandle[] = [];
  for (const wf of wireFiles) {
    const h = openWireHandle(wf.agentId, wf.filePath);
    if (h !== null) handles.push(h);
  }

  try {
    const cachePath = resolveWireCachePath(options.kimiHome, `${options.sessionId}:${sessionDir}`);
    const cached = loadWireCache(cachePath, options.sessionId, sessionDir);

    let needsFullRescan = cached === null;
    if (cached !== null) {
      for (const h of handles) {
        const prev = cached.cursors[h.agentId];
        if (prev !== undefined && (prev.ino !== h.ino || h.size < prev.offset || prev.prefixHash !== h.prefixHash)) {
          needsFullRescan = true;
          break;
        }
      }
      for (const prevAgent of Object.keys(cached.cursors)) {
        if (!handles.some((h) => h.agentId === prevAgent)) {
          needsFullRescan = true;
          break;
        }
      }
    }

    const state = needsFullRescan ? createEmptyWireState() : cached!.state;
    const nextCursors: Record<string, WireFileCursor> = Object.create(null) as Record<string, WireFileCursor>;
    let dirty = needsFullRescan;
    let remainingBudget = MAX_TOTAL_SCAN_BYTES;

    for (const handle of handles) {
      const prevCursor = needsFullRescan ? undefined : cached?.cursors[handle.agentId];
      const startOffset = prevCursor?.offset ?? 0;
      const startSkip = prevCursor?.skipToNewline === true;
      if (handle.agentId !== 'main' && deadlineMs !== undefined && Date.now() >= deadlineMs) {
        nextCursors[handle.agentId] = {
          offset: startOffset,
          ino: handle.ino,
          prefixHash: handle.prefixHash,
          ...(startSkip ? { skipToNewline: true } : {}),
        };
        continue;
      }
      const { nextOffset, skipToNewline, bytesRead } = scanWireDeltaFromFd(
        handle,
        startOffset,
        startSkip,
        remainingBudget,
        deadlineMs,
        state,
      );
      remainingBudget = Math.max(0, remainingBudget - bytesRead);
      if (nextOffset !== startOffset || skipToNewline !== startSkip || needsFullRescan || prevCursor === undefined) {
        dirty = true;
      }
      nextCursors[handle.agentId] = {
        offset: nextOffset,
        ino: handle.ino,
        prefixHash: handle.prefixHash,
        ...(skipToNewline ? { skipToNewline: true } : {}),
      };
    }

    if (dirty && allowCacheWrite && handles.length > 0) {
      saveWireCache(cachePath, {
        version: WIRE_CACHE_VERSION,
        sessionId: options.sessionId,
        sessionDir,
        cursors: nextCursors,
        state,
      });
    }

    overlayBackgroundTaskFiles(sessionDir, state);
    const stateSummary = readSessionStateSummary(options.kimiHome, sessionDir);

    return finalizeSessionMetrics(state, {
      sessionId: options.sessionId,
      sessionDir,
      workDir: workDir ?? stateSummary.cwd,
      title: stateSummary.title,
      fallbackModel: options.fallbackModel ?? null,
      usdToCnyRate: options.usdToCnyRate,
      wireFilesScanned: handles.length,
    });
  } finally {
    for (const h of handles) {
      try {
        closeSync(h.fd);
      } catch {
        // Ignore close error on cleanup.
      }
    }
  }
}
