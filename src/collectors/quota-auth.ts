import path from 'node:path';

import { isPathInsideDir, lstatIfPresentSync, readFileStrictUtf8Sync } from '../core/fs-utils.ts';
import { isFiniteNum, isPlainObject, nonEmptyStr, stripUnsafeKeys } from '../core/guards.ts';
import { resolveKimiConfigPath } from '../core/paths.ts';
import { REDACTED_SENTINEL, splitDottedTomlKey } from '../core/profile-merge.ts';
import { DEFAULT_KIMI_USAGES_URL, resolveOfficialKimiUsagesUrl } from '../core/quota.ts';
import { findMultilineClosingIndex, parseTomlStringValue } from '../core/toml-helpers.ts';

const MAX_CREDENTIAL_FILE_BYTES = 64 * 1024;
const SAFE_OAUTH_KEY_RE = /^(?!\.+$)[A-Za-z0-9._-]+$/;

function isSafeOauthKey(val: string): boolean {
  return SAFE_OAUTH_KEY_RE.test(val) && !val.includes('..');
}

function normalizeOauthKey(raw: string): string | null {
  const trimmed = raw.trim();
  const stripped = trimmed.startsWith('oauth/') ? trimmed.slice('oauth/'.length) : trimmed;
  return isSafeOauthKey(stripped) ? stripped : null;
}

export interface KimiQuotaAuth {
  readonly token: string;
  readonly endpointUrl: string;
  readonly authKind: 'env_api_key' | 'config_api_key' | 'oauth_file';
}

interface ParsedConfigAuthHints {
  readonly officialEndpointUrl: string | null;
  readonly hasNonOfficialKimiProvider: boolean;
  readonly apiKey: string | null;
  readonly oauthKey: string;
}

function parseKimiConfigAuthHints(kimiHome: string): ParsedConfigAuthHints {
  const defaults: ParsedConfigAuthHints = {
    officialEndpointUrl: DEFAULT_KIMI_USAGES_URL,
    hasNonOfficialKimiProvider: false,
    apiKey: null,
    oauthKey: 'kimi-code',
  };
  let raw: string | null = null;
  try {
    raw = readFileStrictUtf8Sync(resolveKimiConfigPath(kimiHome), { refuseSymlink: true, maxBytes: 1024 * 1024 });
  } catch {
    return defaults;
  }
  if (raw === null) return defaults;

  const providers = new Map<
    string,
    { type?: string; baseUrl?: string; apiKey?: string; oauthKey?: string; hasOauth?: boolean }
  >();
  let currentProvider: string | null = null;
  let inProviderOauth = false;
  let pendingMultilineDelim: '"""' | "'''" | null = null;

  for (const line of raw.split(/\r?\n/)) {
    if (pendingMultilineDelim !== null) {
      try {
        if (findMultilineClosingIndex(line, pendingMultilineDelim, 0) !== null) {
          pendingMultilineDelim = null;
        }
      } catch {
        pendingMultilineDelim = null;
      }
      continue;
    }
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    const secMatch = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (secMatch?.[1]) {
      currentProvider = null;
      inProviderOauth = false;
      try {
        const parts = splitDottedTomlKey(secMatch[1].trim());
        if (parts[0] === 'providers' && parts[1] !== undefined) {
          currentProvider = parts[1];
          inProviderOauth = parts[2] === 'oauth';
          if (!providers.has(currentProvider)) providers.set(currentProvider, {});
          if (inProviderOauth) providers.get(currentProvider)!.hasOauth = true;
        }
      } catch {
        // Ignore unparseable section header.
      }
      continue;
    }
    const kvMatch = /^\s*(?:[A-Za-z0-9_.-]+|"(?:\\.|[^"\\])+"|'[^']+')\s*=\s*(.+)$/.exec(line);
    if (kvMatch?.[1] !== undefined) {
      const valTrim = kvMatch[1].trim();
      if (valTrim.startsWith('"""') || valTrim.startsWith("'''")) {
        const delim: '"""' | "'''" = valTrim.startsWith('"""') ? '"""' : "'''";
        try {
          if (findMultilineClosingIndex(valTrim, delim, 3) === null) {
            pendingMultilineDelim = delim;
            continue;
          }
        } catch {
          continue;
        }
      }
    }
    if (currentProvider === null) continue;
    const simpleKv = /^\s*([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!simpleKv?.[1] || simpleKv[2] === undefined) continue;
    const entry = providers.get(currentProvider)!;
    const key = simpleKv[1].trim();
    let val: string;
    try {
      val = parseTomlStringValue(simpleKv[2]);
    } catch {
      continue;
    }
    if (inProviderOauth) {
      if (key === 'key') {
        const normalizedKey = normalizeOauthKey(val);
        if (normalizedKey !== null) entry.oauthKey = normalizedKey;
      }
    } else if (key === 'type') {
      entry.type = val;
    } else if (key === 'base_url') {
      entry.baseUrl = val;
    } else if (key === 'api_key' && val.trim().length > 0 && !val.includes(REDACTED_SENTINEL)) {
      entry.apiKey = val.trim();
    }
  }

  const ordered: Array<[string, { type?: string; baseUrl?: string; apiKey?: string; oauthKey?: string }]> = [];
  const managed = providers.get('managed:kimi-code');
  if (managed !== undefined) ordered.push(['managed:kimi-code', managed]);
  for (const pair of providers.entries()) {
    if (pair[0] !== 'managed:kimi-code') ordered.push(pair);
  }

  for (const [name, p] of ordered) {
    const looksKimi = name.includes('kimi') || p.type === 'kimi' || (p.baseUrl?.includes('kimi.') ?? false);
    if (!looksKimi) continue;
    const officialUrl = resolveOfficialKimiUsagesUrl(p.baseUrl);
    if (officialUrl === null) {
      return {
        officialEndpointUrl: null,
        hasNonOfficialKimiProvider: true,
        apiKey: null,
        oauthKey: p.oauthKey ?? 'kimi-code',
      };
    }
    return {
      officialEndpointUrl: officialUrl,
      hasNonOfficialKimiProvider: false,
      apiKey: p.apiKey ?? null,
      oauthKey: p.oauthKey ?? 'kimi-code',
    };
  }
  return defaults;
}

function readOauthAccessTokenFromFile(baseDir: string, fileName: string, nowMs: number): string | null {
  const dirLst = lstatIfPresentSync(baseDir);
  if (dirLst === null || dirLst.isSymbolicLink() || !dirLst.isDirectory()) return null;
  const fullPath = path.resolve(baseDir, fileName);
  if (!isPathInsideDir(fullPath, baseDir)) return null;
  let raw: string | null = null;
  try {
    raw = readFileStrictUtf8Sync(fullPath, { refuseSymlink: true, maxBytes: MAX_CREDENTIAL_FILE_BYTES });
  } catch {
    return null;
  }
  if (raw === null || raw.trim().length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const clean = stripUnsafeKeys(parsed);
  const token = nonEmptyStr(clean.access_token ?? clean.accessToken);
  if (token === undefined) return null;

  // Strictly read-only: never refresh OAuth tokens; skip pre-emptively if expires_at is explicitly in the past.
  const rawExp = clean.expires_at ?? clean.expiresAt;
  if (isFiniteNum(rawExp) && rawExp > 0) {
    const expMs = rawExp < 1e12 ? rawExp * 1000 : rawExp;
    if (expMs <= nowMs) return null;
  }
  return token;
}

export function resolveKimiQuotaAuth(
  kimiHome: string,
  env: NodeJS.ProcessEnv = process.env,
  nowMs: number = Date.now(),
): KimiQuotaAuth | null {
  const envBaseUrl = nonEmptyStr(env.KIMI_BASE_URL);
  let envOfficialUrl: string | null = null;
  if (envBaseUrl !== undefined) {
    envOfficialUrl = resolveOfficialKimiUsagesUrl(envBaseUrl);
    if (envOfficialUrl === null) return null;
  }

  const hints = parseKimiConfigAuthHints(kimiHome);
  if (envOfficialUrl === null && (hints.hasNonOfficialKimiProvider || hints.officialEndpointUrl === null)) {
    return null;
  }
  const endpointUrl = envOfficialUrl ?? hints.officialEndpointUrl ?? DEFAULT_KIMI_USAGES_URL;

  const envKey = nonEmptyStr(env.KIMI_API_KEY);
  if (envKey !== undefined) {
    return {
      token: envKey,
      endpointUrl,
      authKind: 'env_api_key',
    };
  }

  if (hints.apiKey !== null) {
    return {
      token: hints.apiKey,
      endpointUrl,
      authKind: 'config_api_key',
    };
  }

  const keyName = normalizeOauthKey(hints.oauthKey) ?? 'kimi-code';
  const credToken = readOauthAccessTokenFromFile(path.join(kimiHome, 'credentials'), `${keyName}.json`, nowMs);
  if (credToken !== null) {
    return { token: credToken, endpointUrl, authKind: 'oauth_file' };
  }
  const legacyToken = readOauthAccessTokenFromFile(path.join(kimiHome, 'oauth'), keyName, nowMs);
  if (legacyToken !== null) {
    return { token: legacyToken, endpointUrl, authKind: 'oauth_file' };
  }
  return null;
}
