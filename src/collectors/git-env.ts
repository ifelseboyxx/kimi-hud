import { execFileSync, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import { readBufferSafeSync } from '../core/fs-utils.ts';

export const MIN_SUBPROCESS_BUDGET_MS = 20;

const MAX_GIT_CONFIG_BYTES = 256 * 1024;
const MAX_GIT_STDOUT_BYTES = 256 * 1024;
const NULL_DEVICE = process.platform === 'win32' ? 'NUL' : '/dev/null';
const UTF8_BOM_LATIN1 = '\u00ef\u00bb\u00bf';
const SECTION_PROBE_RE = /\[\s*(?:include\b|includeif\b|extensions\b|filter\b|diff(?:\s+"|\.))/i;
const SIMPLE_DRIVER_HEADER_RE = /^\s*\[(filter|diff)\s+"([A-Za-z0-9_.-]+)"\]\s*(?:[#;].*)?$/i;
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

function hasOddTrailingBackslashes(line: string): boolean {
  let count = 0;
  for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i -= 1) count += 1;
  return count % 2 === 1;
}

function collectConfigDriverHints(raw: string, state: ConfigScanState): void {
  const text = raw.startsWith(UTF8_BOM_LATIN1) ? raw.slice(UTF8_BOM_LATIN1.length) : raw;
  let prevContinued = false;
  for (const line of text.split(/\r?\n/)) {
    const continued = hasOddTrailingBackslashes(line);
    if (/^\s*worktreeconfig\s*=/i.test(line)) {
      state.needsProbe = true;
      prevContinued = continued;
      continue;
    }
    if (!prevContinued) {
      const simple = SIMPLE_DRIVER_HEADER_RE.exec(line);
      if (simple?.[1] && simple[2]) {
        if (simple[1].toLowerCase() === 'filter') state.filterNames.add(simple[2]);
        else state.diffNames.add(simple[2]);
        prevContinued = continued;
        continue;
      }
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
    prevContinued = continued;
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

export function runGitReadOnly(
  cwd: string,
  args: readonly string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): string | null {
  if (timeoutMs < MIN_SUBPROCESS_BUDGET_MS) return null;
  try {
    return execFileSync('git', [...SAFE_GIT_PREFIX_ARGS, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: MAX_GIT_STDOUT_BYTES,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env,
    });
  } catch {
    return null;
  }
}

export function runGitReadOnlyAsync(
  cwd: string,
  args: readonly string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<string | null> {
  if (timeoutMs < MIN_SUBPROCESS_BUDGET_MS || signal?.aborted === true) {
    return Promise.resolve(null);
  }
  return new Promise<string | null>((resolve) => {
    let child;
    try {
      child = spawn('git', [...SAFE_GIT_PREFIX_ARGS, ...args], {
        cwd,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      resolve(null);
      return;
    }

    const stdout = child.stdout;
    if (stdout === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore kill error on already-exited child.
      }
      child.unref();
      resolve(null);
      return;
    }

    let settled = false;
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    const terminate = (): void => {
      try {
        stdout.destroy();
      } catch {
        // Ignore stream destroy error.
      }
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore kill error if process already exited.
      }
      // Unref so a slow Windows grandchild holding the pipe cannot delay HUD stdout exit.
      child.unref();
    };

    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };

    const onAbort = (): void => {
      terminate();
      finish(null);
    };

    const timer = setTimeout(() => {
      terminate();
      finish(null);
    }, timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    stdout.on('data', (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_GIT_STDOUT_BYTES) {
        terminate();
        finish(null);
        return;
      }
      chunks.push(chunk);
    });

    stdout.on('error', () => {
      finish(null);
    });

    child.on('error', () => {
      finish(null);
    });

    child.on('close', (code, exitSignal) => {
      finish(code === 0 && exitSignal === null ? Buffer.concat(chunks).toString('utf8') : null);
    });
  });
}
