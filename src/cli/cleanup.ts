import { readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';

import { lstatIfPresentSync, readFileStrictUtf8Sync } from '../core/fs-utils.ts';
import { resolveHudCacheDir, resolveHudConfigPath, resolveTuiBackupPath, resolveTuiConfigPath } from '../core/paths.ts';
import { inspectTuiTomlStatusLine, isKimiHudStatusLineCommand } from '../core/toml-statusline.ts';

const TRANSIENT_HUD_CACHE_RE =
  /^\.?kimi_hud_(?:wire|git|snapshot|session_index|quota)(?:_[0-9a-f]{16})?\.(?:json|md|lock)(?:\.tmp[-.].+)?$/;

export interface TeardownCleanupReceipt {
  readonly removedCaches: readonly string[];
  readonly removedConfig: string | null;
  readonly configPreserved: boolean;
  readonly removedBackup: string | null;
  readonly skippedBackupReason: 'missing' | 'owned-other-live' | null;
}

export function sweepTransientHudCaches(kimiHome: string): string[] {
  const cacheDir = resolveHudCacheDir(kimiHome);
  const cacheLst = lstatIfPresentSync(cacheDir);
  if (cacheLst === null || cacheLst.isSymbolicLink() || !cacheLst.isDirectory()) return [];

  let entries: string[];
  try {
    entries = readdirSync(cacheDir);
  } catch {
    return [];
  }

  const removed: string[] = [];
  for (const name of entries.sort()) {
    if (!TRANSIENT_HUD_CACHE_RE.test(name)) continue;
    const fullPath = path.join(cacheDir, name);
    const st = lstatIfPresentSync(fullPath);
    if (st === null || st.isSymbolicLink() || !st.isFile()) continue;
    try {
      unlinkSync(fullPath);
      removed.push(fullPath);
    } catch {
      // Best-effort cleanup for transient caches.
    }
  }
  return removed;
}

function hasOtherLiveKimiHudWiring(
  kimiHome: string,
  expectedHudPath?: string,
  expectedShimPaths?: readonly string[],
): boolean {
  const tuiPath = resolveTuiConfigPath(kimiHome);
  try {
    const raw = readFileStrictUtf8Sync(tuiPath, { refuseSymlink: true, maxBytes: 1024 * 1024 });
    if (raw === null) return false;
    const inspected = inspectTuiTomlStatusLine(raw);
    if (!inspected.valid || inspected.state.command === null) return false;
    return (
      isKimiHudStatusLineCommand(inspected.state.command, expectedHudPath, expectedShimPaths) ||
      isKimiHudStatusLineCommand(inspected.state.command, undefined, expectedShimPaths)
    );
  } catch {
    return false;
  }
}

export function preflightPurgeTargets(kimiHome: string): void {
  const configPath = resolveHudConfigPath(kimiHome);
  const cfgLst = lstatIfPresentSync(configPath);
  if (cfgLst !== null && (cfgLst.isSymbolicLink() || !cfgLst.isFile())) {
    throw new Error(`Refusing to purge non-regular or symlink hud-config.json: ${configPath}`);
  }
  const cacheDir = resolveHudCacheDir(kimiHome);
  const cacheLst = lstatIfPresentSync(cacheDir);
  if (cacheLst !== null && (cacheLst.isSymbolicLink() || !cacheLst.isDirectory())) {
    throw new Error(`Refusing symlink or non-directory cache path: ${cacheDir}`);
  }
}

export function runPostTeardownCleanup(
  kimiHome: string,
  purge: boolean,
  expectedHudPath?: string,
  expectedShimPaths?: readonly string[],
): TeardownCleanupReceipt {
  const removedCaches = sweepTransientHudCaches(kimiHome);
  const configPath = resolveHudConfigPath(kimiHome);
  const cfgLst = lstatIfPresentSync(configPath);
  const configExists = cfgLst !== null;

  if (!purge) {
    return {
      removedCaches,
      removedConfig: null,
      configPreserved: configExists,
      removedBackup: null,
      skippedBackupReason: null,
    };
  }

  preflightPurgeTargets(kimiHome);
  let removedConfig: string | null = null;
  if (cfgLst !== null && !cfgLst.isSymbolicLink() && cfgLst.isFile()) {
    unlinkSync(configPath);
    removedConfig = configPath;
  }

  const backupPath = resolveTuiBackupPath(kimiHome);
  const bkpLst = lstatIfPresentSync(backupPath);
  if (bkpLst === null) {
    return {
      removedCaches,
      removedConfig,
      configPreserved: false,
      removedBackup: null,
      skippedBackupReason: 'missing',
    };
  }
  if (hasOtherLiveKimiHudWiring(kimiHome, expectedHudPath, expectedShimPaths)) {
    return {
      removedCaches,
      removedConfig,
      configPreserved: false,
      removedBackup: null,
      skippedBackupReason: 'owned-other-live',
    };
  }

  let removedBackup: string | null = null;
  if (!bkpLst.isSymbolicLink() && bkpLst.isFile()) {
    unlinkSync(backupPath);
    removedBackup = backupPath;
  }
  return {
    removedCaches,
    removedConfig,
    configPreserved: false,
    removedBackup,
    skippedBackupReason: null,
  };
}
