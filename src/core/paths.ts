import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

import { nonEmptyStr } from './guards.ts';

export function resolveHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  return nonEmptyStr(env.HOME) ?? nonEmptyStr(env.USERPROFILE) ?? os.homedir();
}

export function resolveKimiHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = nonEmptyStr(env.KIMI_CODE_HOME);
  if (override !== undefined) {
    return path.resolve(override);
  }
  return path.join(resolveHomeDir(env), '.kimi-code');
}

/** Where dispatchers of other agents publish Agent Progress files; the HUD only reads it. */
export function resolveAgentProgressDir(env: NodeJS.ProcessEnv = process.env): string {
  const home = resolveHomeDir(env);
  const expandHome = (dir: string): string =>
    dir === '~' || dir.startsWith('~/') ? path.join(home, dir.slice(1)) : dir;
  const explicit = nonEmptyStr(env.AGENT_PROGRESS_DIR);
  if (explicit !== undefined) return path.resolve(expandHome(explicit));
  return path.join(expandHome(nonEmptyStr(env.XDG_STATE_HOME) ?? '~/.local/state'), 'agent-progress');
}

export function resolveTuiConfigPath(kimiHome: string): string {
  return path.join(kimiHome, 'tui.toml');
}

export function resolveKimiConfigPath(kimiHome: string): string {
  return path.join(kimiHome, 'config.toml');
}

export function resolveMcpConfigPath(kimiHome: string): string {
  return path.join(kimiHome, 'mcp.json');
}

export function resolvePluginsInstalledPath(kimiHome: string): string {
  return path.join(kimiHome, 'plugins', 'installed.json');
}

export function resolveSessionIndexPath(kimiHome: string): string {
  return path.join(kimiHome, 'session_index.jsonl');
}

export function resolveHudConfigPath(kimiHome: string): string {
  return path.join(kimiHome, 'hud-config.json');
}

export function resolveHudCacheDir(kimiHome: string): string {
  return path.join(kimiHome, 'cache');
}

export function shortKeyHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

export function resolveWireCachePath(kimiHome: string, sessionKey: string): string {
  return path.join(resolveHudCacheDir(kimiHome), `kimi_hud_wire_${shortKeyHash(sessionKey)}.json`);
}

export function resolveGitCachePath(kimiHome: string, cwd: string): string {
  return path.join(resolveHudCacheDir(kimiHome), `kimi_hud_git_${shortKeyHash(path.resolve(cwd))}.json`);
}

export function resolveSessionIndexCachePath(kimiHome: string): string {
  return path.join(resolveHudCacheDir(kimiHome), 'kimi_hud_session_index.json');
}

export function resolveSnapshotPath(kimiHome: string, sessionKey: string): string {
  return path.join(resolveHudCacheDir(kimiHome), `kimi_hud_snapshot_${shortKeyHash(sessionKey)}.md`);
}

export function resolveTuiBackupPath(kimiHome: string): string {
  return path.join(resolveHudCacheDir(kimiHome), 'kimi_hud_tui_backup.json');
}

export function resolveQuotaCachePath(kimiHome: string): string {
  return path.join(resolveHudCacheDir(kimiHome), 'kimi_hud_quota.json');
}

export function resolveQuotaLockPath(kimiHome: string): string {
  return path.join(resolveHudCacheDir(kimiHome), 'kimi_hud_quota.lock');
}

export function resolvePosixShimPath(env: NodeJS.ProcessEnv = process.env, binDir?: string): string {
  const customDir = nonEmptyStr(binDir) ?? nonEmptyStr(env.KIMI_HUD_BIN_DIR);
  if (customDir !== undefined) {
    return path.join(path.resolve(customDir), 'kimi-hud');
  }
  return path.join(resolveHomeDir(env), '.local', 'bin', 'kimi-hud');
}

const WIN_UNSAFE_PATH_RE = /[\s%!^&|<>()"\r\n\0]/;

function isSafeWindowsBaseDir(raw: string | undefined): raw is string {
  return raw !== undefined && !WIN_UNSAFE_PATH_RE.test(raw) && !raw.startsWith('\\\\') && !raw.startsWith('//');
}

export function resolveWindowsShimDir(env: NodeJS.ProcessEnv = process.env): string {
  const localAppData = nonEmptyStr(env.LOCALAPPDATA);
  if (isSafeWindowsBaseDir(localAppData)) {
    return path.join(localAppData, 'kimi-hud');
  }
  const home = resolveHomeDir(env);
  if (isSafeWindowsBaseDir(home)) {
    return path.join(home, '.kimi-hud', 'bin');
  }
  const systemDrive = nonEmptyStr(env.SystemDrive) ?? 'C:';
  return path.join(`${systemDrive}\\`, 'kimi-hud', 'bin');
}

export function resolveWindowsCliShimDir(env: NodeJS.ProcessEnv = process.env, binDir?: string): string {
  const customDir = nonEmptyStr(binDir) ?? nonEmptyStr(env.KIMI_HUD_BIN_DIR);
  if (customDir !== undefined) {
    return path.resolve(customDir);
  }
  return resolveWindowsShimDir(env);
}

export function resolveManagedShimPaths(env: NodeJS.ProcessEnv = process.env, binDir?: string): readonly string[] {
  const paths = new Set<string>([
    resolvePosixShimPath(env, binDir),
    path.join(resolveHomeDir(env), '.local', 'bin', 'kimi-hud'),
    path.join(resolveWindowsShimDir(env), 'kimi-hud-status.cmd'),
    path.join(resolveWindowsShimDir(env), 'kimi-hud.cmd'),
  ]);
  const winCliDir = resolveWindowsCliShimDir(env, binDir);
  paths.add(path.join(winCliDir, 'kimi-hud.cmd'));
  return [...paths];
}

export function formatWorkspaceLabel(cwd: string): string {
  const normalized = cwd.trim().replace(/[\\/]+$/, '');
  if (normalized.length === 0) return '';
  const parts = normalized.split(/[\\/]/).filter((segment) => segment.length > 0);
  return parts[parts.length - 1] ?? normalized;
}
