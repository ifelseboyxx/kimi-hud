import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import { readBufferSafeSync } from '../core/fs-utils.ts';

export const MIN_SUBPROCESS_BUDGET_MS = 20;

const MAX_GIT_CONFIG_BYTES = 256 * 1024;
const NULL_DEVICE = process.platform === 'win32' ? 'NUL' : '/dev/null';
const UTF8_BOM_LATIN1 = '\u00ef\u00bb\u00bf';
const SECTION_PROBE_RE = /\[\s*(?:include\b|includeif\b|extensions\b|filter\b|diff(?:\s+"|\.))/i;
const DRIVER_SECTION_RE = /\[\s*([A-Za-z0-9_-]+)(?:\s+"((?:\\.|[^"\\])+)"|\.([^\s\]]+))?\s*\]/g;
const FILTER_DRIVER_KEY_RE = /^filter\.(.+)\.(clean|process|smudge|required)$/i;

// Disable executable hooks/ext-diff/fsmonitor/pager while preserving user/system git config (e.g. core.excludesfile).
export const SAFE_GIT_PREFIX_ARGS: readonly string[] = [
  '--no-optional-locks',
  '--no-pager',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.untrackedCache=false',
  '-c',
  'core.quotePath=false',
  '-c',
  'status.relativePaths=false',
  '-c',
  `core.hooksPath=${NULL_DEVICE}`,
  '-c',
  'diff.external=',
  '-c',
  'core.pager=cat',
  '-c',
  'safe.bareRepository=explicit',
];

const PRESERVED_GIT_ENV_KEYS = new Set(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM']);

export interface FilterNeutralizationOptions {
  readonly gitDir: string;
  readonly commonDir: string;
  readonly cwd: string;
  readonly remainingMs: () => number;
  readonly baseEnv: NodeJS.ProcessEnv;
}

interface ConfigScanState {
  readonly filterNames: Set<string>;
  readonly diffNames: Set<string>;
  needsProbe: boolean;
}

function getEnvCaseInsensitive(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (Object.prototype.hasOwnProperty.call(env, name)) return env[name];
  const target = name.toUpperCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toUpperCase() === target) return v;
  }
  return undefined;
}

function isNullDevicePath(filePath: string): boolean {
  const trimmed = filePath.trim();
  if (trimmed.length === 0) return true;
  if (process.platform === 'win32') return /^(?:\\\\\.\\)?nul$/i.test(trimmed);
  return trimmed === '/dev/null';
}

function isGitEnvTruthy(value: string | undefined): boolean {
  if (value === undefined) return false;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed === 'false' || trimmed === 'no' || trimmed === 'off') return false;
  if (trimmed === 'true' || trimmed === 'yes' || trimmed === 'on') return true;
  if (/^[+-]?\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10) !== 0;
  return false;
}

function resolveHomeDir(cwd: string, env: NodeJS.ProcessEnv): string {
  const home = getEnvCaseInsensitive(env, 'HOME');
  if (home && home.trim().length > 0) return path.resolve(cwd, home);
  if (process.platform === 'win32') {
    const homeDrive = getEnvCaseInsensitive(env, 'HOMEDRIVE');
    const homePath = getEnvCaseInsensitive(env, 'HOMEPATH');
    if (homeDrive && homePath && `${homeDrive}${homePath}`.trim().length > 0) {
      return path.resolve(cwd, `${homeDrive}${homePath}`);
    }
    const userProfile = getEnvCaseInsensitive(env, 'USERPROFILE');
    if (userProfile && userProfile.trim().length > 0) return path.resolve(cwd, userProfile);
  }
  try {
    return os.homedir();
  } catch {
    return '';
  }
}

export function buildCleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    const upper = k.toUpperCase();
    if (upper.startsWith('GIT_') && !PRESERVED_GIT_ENV_KEYS.has(upper)) continue;
    env[k] = v;
  }
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_NO_LAZY_FETCH = '1';
  return env;
}

function collectExternalGitConfigPaths(cwd: string, env: NodeJS.ProcessEnv): readonly string[] {
  const paths: string[] = [];

  const explicitGlobal = getEnvCaseInsensitive(env, 'GIT_CONFIG_GLOBAL');
  if (explicitGlobal !== undefined) {
    if (!isNullDevicePath(explicitGlobal)) paths.push(path.resolve(cwd, explicitGlobal));
  } else {
    const home = resolveHomeDir(cwd, env);
    const xdg = getEnvCaseInsensitive(env, 'XDG_CONFIG_HOME');
    if (xdg && xdg.trim().length > 0) {
      paths.push(path.join(path.resolve(cwd, xdg), 'git', 'config'));
    } else if (home.trim().length > 0) {
      paths.push(path.join(home, '.config', 'git', 'config'));
    }
    if (home.trim().length > 0) {
      paths.push(path.join(home, '.gitconfig'));
    }
  }

  if (!isGitEnvTruthy(getEnvCaseInsensitive(env, 'GIT_CONFIG_NOSYSTEM'))) {
    const explicitSystem = getEnvCaseInsensitive(env, 'GIT_CONFIG_SYSTEM');
    if (explicitSystem !== undefined) {
      if (!isNullDevicePath(explicitSystem)) paths.push(path.resolve(cwd, explicitSystem));
    } else if (process.platform === 'win32') {
      const programData = getEnvCaseInsensitive(env, 'PROGRAMDATA');
      const programFiles = getEnvCaseInsensitive(env, 'ProgramFiles');
      const programFilesX86 = getEnvCaseInsensitive(env, 'ProgramFiles(x86)');
      const localAppData = getEnvCaseInsensitive(env, 'LOCALAPPDATA');
      if (programData) paths.push(path.join(programData, 'Git', 'config'));
      if (programFiles) paths.push(path.join(programFiles, 'Git', 'etc', 'gitconfig'));
      if (programFilesX86) paths.push(path.join(programFilesX86, 'Git', 'etc', 'gitconfig'));
      if (localAppData) paths.push(path.join(localAppData, 'Programs', 'Git', 'etc', 'gitconfig'));
    } else {
      paths.push(
        '/etc/gitconfig',
        '/opt/homebrew/etc/gitconfig',
        '/usr/local/etc/gitconfig',
        '/home/linuxbrew/.linuxbrew/etc/gitconfig',
      );
      if (process.platform === 'darwin') {
        paths.push(
          '/Library/Developer/CommandLineTools/usr/share/git-core/gitconfig',
          '/Applications/Xcode.app/Contents/Developer/usr/share/git-core/gitconfig',
          '/opt/local/etc/gitconfig',
        );
      }
    }
  }

  return paths;
}

function collectConfigDriverHints(raw: string, state: ConfigScanState): void {
  const text = raw.startsWith(UTF8_BOM_LATIN1) ? raw.slice(UTF8_BOM_LATIN1.length) : raw;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*worktreeconfig\s*=/i.test(line)) {
      state.needsProbe = true;
      continue;
    }
    if (SECTION_PROBE_RE.test(line)) {
      state.needsProbe = true;
    }
    for (const m of line.matchAll(DRIVER_SECTION_RE)) {
      const sec = m[1]?.toLowerCase();
      if (!sec) continue;
      const sub = m[2] !== undefined ? m[2].replace(/\\(["\\])/g, '$1') : m[3];
      if (sec === 'filter' && sub !== undefined) {
        state.filterNames.add(sub);
      } else if (sec === 'diff' && sub !== undefined) {
        state.diffNames.add(sub);
      }
    }
  }
}

function scanConfigFile(cfgPath: string, state: ConfigScanState, failClosed: boolean): 'missing' | 'scanned' | 'error' {
  let raw: string | null = null;
  try {
    const buf = readBufferSafeSync(cfgPath, { maxBytes: MAX_GIT_CONFIG_BYTES });
    raw = buf !== null ? buf.toString('latin1') : null;
  } catch {
    if (failClosed) return 'error';
    // Unreadable or oversized external config falls back to Git's own config parser probe.
    state.needsProbe = true;
    return 'scanned';
  }
  if (raw === null) return 'missing';
  collectConfigDriverHints(raw, state);
  return 'scanned';
}

// Collect repo/global/system filter/diff driver names and neutralize clean/process/smudge/required/textconv via
// GIT_CONFIG_COUNT (avoids Windows CreateProcess argv quote mangling on escaped subsections such as [filter "a\"b"]).
export function applyFilterNeutralizationEnv(options: FilterNeutralizationOptions): NodeJS.ProcessEnv | null {
  const { gitDir, commonDir, cwd, remainingMs, baseEnv } = options;
  const neutralizedValues = new Map<string, string>();
  const scanState: ConfigScanState = {
    filterNames: new Set<string>(),
    diffNames: new Set<string>(),
    needsProbe: false,
  };

  const worktreeCfgPaths = [path.join(gitDir, 'config.worktree'), path.join(commonDir, 'config.worktree')];
  const repoConfigPaths = new Set([path.join(gitDir, 'config'), path.join(commonDir, 'config'), ...worktreeCfgPaths]);
  for (const cfgPath of repoConfigPaths) {
    const scanResult = scanConfigFile(cfgPath, scanState, true);
    if (scanResult === 'error') return null;
    if (scanResult === 'scanned' && worktreeCfgPaths.includes(cfgPath)) {
      scanState.needsProbe = true;
    }
  }

  for (const cfgPath of collectExternalGitConfigPaths(cwd, baseEnv)) {
    if (repoConfigPaths.has(cfgPath)) continue;
    scanConfigFile(cfgPath, scanState, false);
  }

  if (scanState.needsProbe) {
    // `git config --includes --null --get-regexp` uses Git's own parser across system, global, local, worktree, and includes.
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
          '^(filter|diff)\\..*\\.(clean|process|smudge|required|textconv|command)$',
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
        if (key.length === 0) continue;
        const filterMatch = FILTER_DRIVER_KEY_RE.exec(key);
        if (filterMatch?.[1] && filterMatch[2]) {
          neutralizedValues.set(`filter.${filterMatch[1]}.required`, 'false');
          neutralizedValues.set(key, filterMatch[2].toLowerCase() === 'required' ? 'false' : '');
        } else {
          neutralizedValues.set(key, '');
        }
      }
    } catch (err: unknown) {
      // Exit code 1 means zero matching filter/diff keys; any other failure degrades safely.
      const status =
        typeof err === 'object' && err !== null && 'status' in err ? (err as { status?: unknown }).status : null;
      if (status !== 1) return null;
    }
  }

  for (const name of scanState.filterNames) {
    neutralizedValues.set(`filter.${name}.clean`, '');
    neutralizedValues.set(`filter.${name}.process`, '');
    neutralizedValues.set(`filter.${name}.smudge`, '');
    neutralizedValues.set(`filter.${name}.required`, 'false');
  }
  for (const name of scanState.diffNames) {
    neutralizedValues.set(`diff.${name}.textconv`, '');
    neutralizedValues.set(`diff.${name}.command`, '');
  }
  if (neutralizedValues.size === 0) return baseEnv;
  const nextEnv: NodeJS.ProcessEnv = { ...baseEnv };
  let idx = 0;
  for (const [key, value] of neutralizedValues) {
    nextEnv[`GIT_CONFIG_KEY_${String(idx)}`] = key;
    nextEnv[`GIT_CONFIG_VALUE_${String(idx)}`] = value;
    idx += 1;
  }
  nextEnv.GIT_CONFIG_COUNT = String(idx);
  return nextEnv;
}
