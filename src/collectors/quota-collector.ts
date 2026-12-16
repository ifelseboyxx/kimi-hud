import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, constants as fsConstants, existsSync, fstatSync, openSync, unlinkSync, writeSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ensureDirSecureSync,
  lstatIfPresentSync,
  readFileStrictUtf8Sync,
  writeFileAtomicSync,
} from '../core/fs-utils.ts';
import { isFiniteNum, isPlainObject, stripUnsafeKeys } from '../core/guards.ts';
import { resolveHudCacheDir, resolveQuotaCachePath, resolveQuotaLockPath } from '../core/paths.ts';
import { DEFAULT_QUOTA_CACHE_TTL_MS, isAllowedOfficialUsagesUrl, parseUsagesApiResponse } from '../core/quota.ts';
import type { QuotaSnapshot } from '../types.ts';
import { resolveKimiQuotaAuth, type KimiQuotaAuth } from './quota-auth.ts';

export { resolveKimiQuotaAuth, type KimiQuotaAuth };

const QUOTA_CACHE_VERSION = 1;
const MAX_QUOTA_CACHE_BYTES = 32 * 1024;
const MAX_HTTP_BODY_BYTES = 64 * 1024;
const HTTP_TIMEOUT_MS = 4_000;
const LOCK_STALE_MS = 15_000;
const MAX_STALE_DISPLAY_AGE_MS = 24 * 60 * 60 * 1000;
const NO_CREDENTIAL_BACKOFF_MS = 60_000;
const BASE_ERROR_BACKOFF_MS = 5 * 60 * 1000;
const MAX_ERROR_BACKOFF_MS = 15 * 60 * 1000;

export type QuotaFetchStatus = 'ok' | 'auth_error' | 'rate_limited' | 'unsupported' | 'network_error' | 'no_credential';

export interface PersistedQuotaCache {
  readonly version: 1;
  readonly snapshot: QuotaSnapshot | null;
  readonly fetchedAt: number;
  readonly nextAllowedFetchAt: number;
  readonly consecutiveFailures: number;
  readonly lastStatus: QuotaFetchStatus;
}

export interface ReadCachedQuotaOptions {
  readonly kimiHome: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly ttlMs?: number;
  readonly nowMs?: number;
  readonly allowCacheWrite?: boolean;
  readonly triggerBackgroundRefresh?: boolean;
}

export interface RefreshQuotaOptions {
  readonly kimiHome: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly ttlMs?: number;
  readonly nowMs?: number;
  readonly force?: boolean;
  readonly timeoutMs?: number;
  readonly endpointOverrideForTest?: string;
}

const VALID_STATUSES: ReadonlySet<string> = new Set([
  'ok',
  'auth_error',
  'rate_limited',
  'unsupported',
  'network_error',
  'no_credential',
]);

export function loadPersistedQuotaCache(kimiHome: string): PersistedQuotaCache | null {
  const cachePath = resolveQuotaCachePath(kimiHome);
  try {
    const raw = readFileStrictUtf8Sync(cachePath, { refuseSymlink: true, maxBytes: MAX_QUOTA_CACHE_BYTES });
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;
    const clean = stripUnsafeKeys(parsed);
    if (clean.version !== QUOTA_CACHE_VERSION) return null;
    if (!isFiniteNum(clean.fetchedAt) || !isFiniteNum(clean.nextAllowedFetchAt)) return null;
    const failures =
      isFiniteNum(clean.consecutiveFailures) && clean.consecutiveFailures >= 0 ? clean.consecutiveFailures : 0;
    const status = typeof clean.lastStatus === 'string' ? clean.lastStatus : 'ok';
    if (!VALID_STATUSES.has(status)) return null;
    const snapshot =
      clean.snapshot !== null && clean.snapshot !== undefined
        ? parseUsagesApiResponse(clean.snapshot, clean.fetchedAt, 'api')
        : null;
    return {
      version: 1,
      snapshot,
      fetchedAt: clean.fetchedAt,
      nextAllowedFetchAt: clean.nextAllowedFetchAt,
      consecutiveFailures: Math.trunc(failures),
      lastStatus: status as QuotaFetchStatus,
    };
  } catch {
    return null;
  }
}

function savePersistedQuotaCache(kimiHome: string, record: PersistedQuotaCache): void {
  const cacheDir = resolveHudCacheDir(kimiHome);
  const cacheLst = lstatIfPresentSync(cacheDir);
  if (cacheLst !== null && (cacheLst.isSymbolicLink() || !cacheLst.isDirectory())) return;
  try {
    const serialized = `${JSON.stringify(record)}\n`;
    if (Buffer.byteLength(serialized, 'utf8') <= MAX_QUOTA_CACHE_BYTES) {
      writeFileAtomicSync(resolveQuotaCachePath(kimiHome), serialized, { mode: 0o600, fsync: false });
    }
  } catch {
    // Best-effort cache write only.
  }
}

function isQuotaLockActive(lockPath: string, nowMs: number): boolean {
  const lst = lstatIfPresentSync(lockPath);
  if (lst === null || lst.isSymbolicLink() || !lst.isFile()) return false;
  return nowMs - lst.mtimeMs < LOCK_STALE_MS;
}

function acquireQuotaLock(kimiHome: string, nowMs: number): (() => void) | null {
  const cacheDir = resolveHudCacheDir(kimiHome);
  try {
    ensureDirSecureSync(cacheDir);
  } catch {
    return null;
  }
  const lockPath = resolveQuotaLockPath(kimiHome);
  const existing = lstatIfPresentSync(lockPath);
  if (existing !== null) {
    if (existing.isSymbolicLink() || !existing.isFile()) return null;
    if (nowMs - existing.mtimeMs < LOCK_STALE_MS) return null;
    try {
      unlinkSync(lockPath);
    } catch {
      return null;
    }
  }
  let flags = fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY;
  if (typeof fsConstants.O_NOFOLLOW === 'number') flags |= fsConstants.O_NOFOLLOW;
  let fd: number;
  try {
    fd = openSync(lockPath, flags, 0o600);
  } catch {
    return null;
  }
  const lockToken = `${String(process.pid)}:${String(nowMs)}:${randomBytes(6).toString('hex')}\n`;
  let lockIno = 0;
  try {
    writeSync(fd, lockToken, null, 'utf8');
    lockIno = fstatSync(fd).ino;
  } finally {
    closeSync(fd);
  }
  return () => {
    try {
      const lst = lstatIfPresentSync(lockPath);
      if (lst === null || lst.isSymbolicLink() || !lst.isFile()) return;
      if (lockIno > 0 && lst.ino !== lockIno) return;
      if (lockIno === 0) {
        const cur = readFileStrictUtf8Sync(lockPath, { refuseSymlink: true, maxBytes: 1024 });
        if (cur !== lockToken) return;
      }
      unlinkSync(lockPath);
    } catch {
      // Ignore lock cleanup failure.
    }
  };
}

function resolveCliWorkerPath(): string | null {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const sameDirCli = path.join(currentDir, 'cli.mjs');
  if (existsSync(sameDirCli)) return sameDirCli;
  const distCli = path.resolve(currentDir, '..', '..', 'dist', 'cli.mjs');
  return existsSync(distCli) ? distCli : null;
}

function triggerDetachedQuotaRefresh(kimiHome: string, env: NodeJS.ProcessEnv, nowMs: number): void {
  const lockPath = resolveQuotaLockPath(kimiHome);
  if (isQuotaLockActive(lockPath, nowMs)) return;
  const cliPath = resolveCliWorkerPath();
  if (cliPath === null) return;
  try {
    const child = spawn(process.execPath, [cliPath, 'refresh-quota'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...env, KIMI_CODE_HOME: kimiHome },
    });
    child.unref();
  } catch {
    // Background refresh is strictly best-effort.
  }
}

export function readCachedQuota(options: ReadCachedQuotaOptions): QuotaSnapshot | null {
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_QUOTA_CACHE_TTL_MS;
  const cached = loadPersistedQuotaCache(options.kimiHome);

  const effectiveNextFetchAt =
    cached === null
      ? 0
      : cached.lastStatus === 'ok'
        ? Math.min(cached.nextAllowedFetchAt, cached.fetchedAt + ttlMs)
        : cached.nextAllowedFetchAt;

  const env = options.env ?? process.env;
  const shouldRefresh =
    options.triggerBackgroundRefresh === true &&
    (options.allowCacheWrite ?? true) &&
    (cached === null || nowMs >= effectiveNextFetchAt) &&
    resolveKimiQuotaAuth(options.kimiHome, env, nowMs) !== null;

  if (shouldRefresh) {
    triggerDetachedQuotaRefresh(options.kimiHome, env, nowMs);
  }

  if (cached?.snapshot === null || cached?.snapshot === undefined) return null;
  const ageMs = nowMs - cached.snapshot.collectedAt;
  if (ageMs > MAX_STALE_DISPLAY_AGE_MS) return null;
  const stale = ageMs > Math.max(ttlMs * 2, 180_000);
  return stale ? { ...cached.snapshot, stale: true } : cached.snapshot;
}

function requestUsagesJson(
  endpointUrl: string,
  token: string,
  timeoutMs: number,
  allowCustomEndpointForTest: boolean,
): Promise<{ readonly statusCode: number; readonly body: string }> {
  if (!allowCustomEndpointForTest && !isAllowedOfficialUsagesUrl(endpointUrl)) {
    return Promise.reject(new Error('Disallowed quota endpoint URL'));
  }
  const parsed = new URL(endpointUrl);
  const transport = allowCustomEndpointForTest && parsed.protocol === 'http:' ? http : https;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finishResolve = (val: { readonly statusCode: number; readonly body: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(wallTimer);
      resolve(val);
    };
    const finishReject = (err: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(wallTimer);
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const req = transport.request(
      parsed,
      {
        method: 'GET',
        timeout: timeoutMs,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'User-Agent': 'kimi-hud/0.3.1',
        },
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        // Never follow redirects so Authorization header can never be forwarded elsewhere.
        if (statusCode >= 300 && statusCode < 400) {
          res.resume();
          finishResolve({ statusCode, body: '' });
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer | string) => {
          if (settled) return;
          const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
          total += buf.length;
          if (total > MAX_HTTP_BODY_BYTES) {
            req.destroy(new Error('Quota response exceeded size limit'));
            return;
          }
          chunks.push(buf);
        });
        res.on('end', () => {
          finishResolve({ statusCode, body: Buffer.concat(chunks).toString('utf8') });
        });
        res.on('error', finishReject);
      },
    );
    const wallTimer = setTimeout(() => {
      req.destroy(new Error('Quota request exceeded wall-clock timeout'));
    }, timeoutMs);
    wallTimer.unref();
    req.on('timeout', () => {
      req.destroy(new Error('Quota request timed out'));
    });
    req.on('error', finishReject);
    req.end();
  });
}

function computeBackoffMs(consecutiveFailures: number): number {
  const exponent = Math.min(2, Math.max(0, consecutiveFailures - 1));
  return Math.min(MAX_ERROR_BACKOFF_MS, BASE_ERROR_BACKOFF_MS * 2 ** exponent);
}

export async function refreshQuotaCache(options: RefreshQuotaOptions): Promise<PersistedQuotaCache | null> {
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_QUOTA_CACHE_TTL_MS;
  const releaseLock = acquireQuotaLock(options.kimiHome, nowMs);
  if (releaseLock === null) {
    return loadPersistedQuotaCache(options.kimiHome);
  }

  try {
    const existing = loadPersistedQuotaCache(options.kimiHome);
    if (options.force !== true && existing !== null && nowMs < existing.nextAllowedFetchAt) {
      return existing;
    }

    const auth = resolveKimiQuotaAuth(options.kimiHome, options.env ?? process.env, nowMs);
    if (auth === null) {
      const rec: PersistedQuotaCache = {
        version: 1,
        snapshot: existing?.snapshot ?? null,
        fetchedAt: nowMs,
        nextAllowedFetchAt: nowMs + NO_CREDENTIAL_BACKOFF_MS,
        consecutiveFailures: (existing?.consecutiveFailures ?? 0) + 1,
        lastStatus: 'no_credential',
      };
      savePersistedQuotaCache(options.kimiHome, rec);
      return rec;
    }

    const endpointUrl = options.endpointOverrideForTest ?? auth.endpointUrl;
    const allowCustom = options.endpointOverrideForTest !== undefined;
    try {
      const res = await requestUsagesJson(endpointUrl, auth.token, options.timeoutMs ?? HTTP_TIMEOUT_MS, allowCustom);
      if (res.statusCode === 200) {
        let parsedBody: unknown;
        try {
          parsedBody = JSON.parse(res.body);
        } catch {
          parsedBody = null;
        }
        const snapshot = parseUsagesApiResponse(parsedBody, nowMs, 'api');
        if (snapshot !== null) {
          const okRecord: PersistedQuotaCache = {
            version: 1,
            snapshot,
            fetchedAt: nowMs,
            nextAllowedFetchAt: nowMs + ttlMs,
            consecutiveFailures: 0,
            lastStatus: 'ok',
          };
          savePersistedQuotaCache(options.kimiHome, okRecord);
          return okRecord;
        }
      }

      const nextFailures = (existing?.consecutiveFailures ?? 0) + 1;
      const status: QuotaFetchStatus =
        res.statusCode === 401 || res.statusCode === 403
          ? 'auth_error'
          : res.statusCode === 429
            ? 'rate_limited'
            : res.statusCode === 404
              ? 'unsupported'
              : 'network_error';
      const backoff = status === 'unsupported' ? MAX_ERROR_BACKOFF_MS : computeBackoffMs(nextFailures);
      const errRecord: PersistedQuotaCache = {
        version: 1,
        snapshot: existing?.snapshot ?? null,
        fetchedAt: nowMs,
        nextAllowedFetchAt: nowMs + backoff,
        consecutiveFailures: nextFailures,
        lastStatus: status,
      };
      savePersistedQuotaCache(options.kimiHome, errRecord);
      return errRecord;
    } catch {
      const nextFailures = (existing?.consecutiveFailures ?? 0) + 1;
      const errRecord: PersistedQuotaCache = {
        version: 1,
        snapshot: existing?.snapshot ?? null,
        fetchedAt: nowMs,
        nextAllowedFetchAt: nowMs + computeBackoffMs(nextFailures),
        consecutiveFailures: nextFailures,
        lastStatus: 'network_error',
      };
      savePersistedQuotaCache(options.kimiHome, errRecord);
      return errRecord;
    }
  } finally {
    releaseLock();
  }
}
