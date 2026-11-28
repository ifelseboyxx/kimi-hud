import { existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { lstatIfPresentSync, readFileStrictUtf8Sync, writeFileAtomicSync } from '../core/fs-utils.ts';
import { isPlainObject, nonEmptyStr, stripUnsafeKeys } from '../core/guards.ts';
import {
  resolveHudCacheDir,
  resolveKimiHome,
  resolveManagedShimPaths,
  resolvePosixShimPath,
  resolveTuiBackupPath,
  resolveTuiConfigPath,
  resolveWindowsCliShimDir,
  resolveWindowsShimDir,
} from '../core/paths.ts';
import {
  inspectTuiTomlStatusLine,
  isKimiHudStatusLineCommand,
  removeTuiTomlStatusLineCommand,
  setTuiTomlStatusLineCommand,
} from '../core/toml-statusline.ts';
import { preflightPurgeTargets, runPostTeardownCleanup, type TeardownCleanupReceipt } from './cleanup.ts';

const POSIX_SHIM_MARKER = '# kimi-hud-managed-shim';
const WIN_SHIM_MARKER = 'REM kimi-hud-managed-shim';
const CONTROL_UNSAFE_RE = /[\r\n\0]/;
const POSIX_SAFE_BARE_PATH_RE = /^[A-Za-z0-9._/@:-]+$/;
// Inside double-quoted Windows .cmd paths, () are literal (supporting "Program Files (x86)"), while %!^&|<>" remain unsafe.
const WIN_CMD_UNSAFE_RE = /[%!^&|<>"\r\n\0]/;
const MAX_BACKUP_COMMAND_LEN = 1024;

interface TuiBackupRecord {
  readonly version: 1;
  readonly savedAt: string;
  readonly previousCommand: string | null;
}

export function resolveDistBundlePaths(metaUrl: string = import.meta.url): {
  readonly hudPath: string;
  readonly cliPath: string;
} {
  const currentDir = path.dirname(fileURLToPath(metaUrl));
  const sameDirHud = path.join(currentDir, 'hud.mjs');
  if (existsSync(sameDirHud)) {
    return { hudPath: sameDirHud, cliPath: path.join(currentDir, 'cli.mjs') };
  }
  const repoRoot = path.resolve(currentDir, '..', '..');
  return {
    hudPath: path.join(repoRoot, 'dist', 'hud.mjs'),
    cliPath: path.join(repoRoot, 'dist', 'cli.mjs'),
  };
}

function assertValidBackupCommand(command: string, context: string): void {
  if (CONTROL_UNSAFE_RE.test(command) || command.length > MAX_BACKUP_COMMAND_LEN) {
    throw new Error(
      `Refusing unsupported previous [status_line].command in ${context} (max ${String(MAX_BACKUP_COMMAND_LEN)} chars, no control chars)`,
    );
  }
}

function quotePosixLiteral(rawPath: string): string {
  if (CONTROL_UNSAFE_RE.test(rawPath)) {
    throw new Error(`Unsupported control characters in path: ${rawPath}`);
  }
  if (POSIX_SAFE_BARE_PATH_RE.test(rawPath)) return rawPath;
  return `'${rawPath.replace(/'/g, "'\\''")}'`;
}

function buildPosixStatusCommand(hudPath: string): string {
  const resolved = path.resolve(hudPath);
  return `node ${quotePosixLiteral(resolved)}`;
}

function assertSafeWindowsPath(rawPath: string, label: string): string {
  const resolved = path.resolve(rawPath);
  if (WIN_CMD_UNSAFE_RE.test(resolved) || rawPath.startsWith('\\\\') || resolved.startsWith('\\\\')) {
    throw new Error(`Unsupported cmd.exe metacharacters or UNC path in ${label}: ${resolved}`);
  }
  return resolved;
}

function installPosixShim(
  cliPath: string,
  env: NodeJS.ProcessEnv,
  binDir?: string,
): { readonly path: string; readonly installed: boolean; readonly note: string } {
  const shimPath = resolvePosixShimPath(env, binDir);
  const resolvedCli = path.resolve(cliPath);
  const existing = lstatIfPresentSync(shimPath);
  if (existing !== null) {
    if (existing.isSymbolicLink() || !existing.isFile()) {
      return { path: shimPath, installed: false, note: 'Skipped existing non-regular or symlink file' };
    }
    const current = readFileStrictUtf8Sync(shimPath, { refuseSymlink: true, maxBytes: 16 * 1024 }) ?? '';
    if (!current.includes(POSIX_SHIM_MARKER)) {
      return { path: shimPath, installed: false, note: 'Skipped existing third-party binary' };
    }
  }
  const script = `#!/bin/sh\n${POSIX_SHIM_MARKER}\nexec node ${quotePosixLiteral(resolvedCli)} "$@"\n`;
  writeFileAtomicSync(shimPath, script, { mode: 0o755 });
  return { path: shimPath, installed: true, note: 'Installed POSIX CLI shim' };
}

function writeManagedWindowsCmd(
  filePath: string,
  content: string,
): { readonly written: boolean; readonly note: string } {
  const existing = lstatIfPresentSync(filePath);
  if (existing !== null) {
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(`Refusing to overwrite non-regular or symlink file: ${filePath}`);
    }
    const current = readFileStrictUtf8Sync(filePath, { refuseSymlink: true, maxBytes: 16 * 1024 }) ?? '';
    if (!current.includes(WIN_SHIM_MARKER)) {
      throw new Error(`Refusing to overwrite existing third-party file: ${filePath}`);
    }
  }
  writeFileAtomicSync(filePath, content, { mode: 0o755 });
  return { written: true, note: filePath };
}

function installWindowsShims(
  hudPath: string,
  cliPath: string,
  installCliShim: boolean,
  env: NodeJS.ProcessEnv,
  binDir?: string,
): { readonly statusShimPath: string; readonly cliShimPath: string | null } {
  const shimDir = assertSafeWindowsPath(resolveWindowsShimDir(env), 'Windows shim directory');
  const safeNode = assertSafeWindowsPath(process.execPath, 'Node executable path');
  const safeHud = assertSafeWindowsPath(hudPath, 'hud.mjs path');
  const statusShimPath = path.join(shimDir, 'kimi-hud-status.cmd');

  const statusCmd = `@echo off\r\n${WIN_SHIM_MARKER}\r\n"${safeNode}" "${safeHud}"\r\n`;
  writeManagedWindowsCmd(statusShimPath, statusCmd);

  let cliShimPath: string | null = null;
  if (installCliShim && existsSync(cliPath)) {
    const cliDir = assertSafeWindowsPath(resolveWindowsCliShimDir(env, binDir), 'Windows CLI shim directory');
    const safeCli = assertSafeWindowsPath(cliPath, 'cli.mjs path');
    cliShimPath = path.join(cliDir, 'kimi-hud.cmd');
    const cliCmd = `@echo off\r\n${WIN_SHIM_MARKER}\r\n"${safeNode}" "${safeCli}" %*\r\n`;
    writeManagedWindowsCmd(cliShimPath, cliCmd);
  }
  return { statusShimPath, cliShimPath };
}

function removeManagedShim(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, binDir?: string): string | null {
  if (platform === 'win32') {
    const candidates = new Set<string>([
      path.join(resolveWindowsShimDir(env), 'kimi-hud-status.cmd'),
      path.join(resolveWindowsShimDir(env), 'kimi-hud.cmd'),
      path.join(resolveWindowsCliShimDir(env, binDir), 'kimi-hud.cmd'),
    ]);
    const removed: string[] = [];
    for (const fullPath of candidates) {
      const dirLst = lstatIfPresentSync(path.dirname(fullPath));
      if (dirLst === null || dirLst.isSymbolicLink() || !dirLst.isDirectory()) continue;
      const lst = lstatIfPresentSync(fullPath);
      if (lst === null || lst.isSymbolicLink() || !lst.isFile()) continue;
      const text = readFileStrictUtf8Sync(fullPath, { refuseSymlink: true, maxBytes: 16 * 1024 }) ?? '';
      if (text.includes(WIN_SHIM_MARKER)) {
        unlinkSync(fullPath);
        removed.push(fullPath);
      }
    }
    return removed.length > 0 ? removed.join(', ') : null;
  }

  const shimPath = resolvePosixShimPath(env, binDir);
  const lst = lstatIfPresentSync(shimPath);
  if (lst === null || lst.isSymbolicLink() || !lst.isFile()) return null;
  const text = readFileStrictUtf8Sync(shimPath, { refuseSymlink: true, maxBytes: 16 * 1024 }) ?? '';
  if (!text.includes(POSIX_SHIM_MARKER)) return null;
  unlinkSync(shimPath);
  return shimPath;
}

function resolveValidatedBackupPath(kimiHome: string, mustExist: boolean): string | null {
  const cacheDir = resolveHudCacheDir(kimiHome);
  const cacheLst = lstatIfPresentSync(cacheDir);
  if (cacheLst === null) return mustExist ? null : resolveTuiBackupPath(kimiHome);
  if (cacheLst.isSymbolicLink() || !cacheLst.isDirectory()) {
    throw new Error(`Refusing symlink or non-directory cache path: ${cacheDir}`);
  }
  return resolveTuiBackupPath(kimiHome);
}

function readTuiBackup(kimiHome: string): { readonly path: string; readonly record: TuiBackupRecord } | null {
  const backupPath = resolveValidatedBackupPath(kimiHome, true);
  if (backupPath === null) return null;
  const lst = lstatIfPresentSync(backupPath);
  if (lst === null) return null;
  if (lst.isSymbolicLink() || !lst.isFile()) {
    throw new Error(`Refusing unsafe backup file: ${backupPath}`);
  }
  const raw = readFileStrictUtf8Sync(backupPath, { refuseSymlink: true, maxBytes: 64 * 1024 });
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  if (!isPlainObject(parsed)) return null;
  const clean = stripUnsafeKeys(parsed);
  if (clean.version !== 1) return null;
  const prevCmd = nonEmptyStr(clean.previousCommand) ?? null;
  if (prevCmd !== null) assertValidBackupCommand(prevCmd, `backup file ${backupPath}`);
  return {
    path: backupPath,
    record: {
      version: 1,
      savedAt: nonEmptyStr(clean.savedAt) ?? '',
      previousCommand: prevCmd,
    },
  };
}

function cleanupTuiBackup(kimiHome: string, expectedBackupPath: string): void {
  const validatedPath = resolveValidatedBackupPath(kimiHome, true);
  if (validatedPath === null || validatedPath !== expectedBackupPath) return;
  const lst = lstatIfPresentSync(validatedPath);
  if (lst !== null && !lst.isSymbolicLink() && lst.isFile()) {
    unlinkSync(validatedPath);
  }
}

function printCleanupReceipt(receipt: TeardownCleanupReceipt): void {
  if (receipt.removedCaches.length > 0) {
    const names = receipt.removedCaches.map((p) => path.basename(p));
    process.stdout.write(
      `Removed ${String(receipt.removedCaches.length)} transient kimi-hud cache file(s) (${names.join(', ')}).\n`,
    );
  }
  if (receipt.removedBackup !== null) {
    process.stdout.write(`Removed orphaned status_line backup at ${receipt.removedBackup}\n`);
  } else if (receipt.skippedBackupReason === 'owned-other-live') {
    process.stdout.write('Skipped status_line backup purge: tui.toml is wired to another active kimi-hud install.\n');
  }
  if (receipt.removedConfig !== null) {
    process.stdout.write(`Removed ${receipt.removedConfig}\n`);
  } else if (receipt.configPreserved) {
    process.stdout.write('Preserved hud-config.json (pass --purge to remove user HUD preferences).\n');
  }
}

export async function runWireCommand(
  args: readonly string[],
  options: { readonly mode: 'wire' | 'on'; readonly env?: NodeJS.ProcessEnv; readonly platform?: NodeJS.Platform },
): Promise<number> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  let force = false;
  let installShim = options.mode === 'wire';
  let customHudPath: string | undefined;
  let customBinDir: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === '--force' || arg === '-f') force = true;
    else if (arg === '--no-shim') installShim = false;
    else if (arg === '--shim') installShim = true;
    else if (arg === '--hud-path' || arg === '--bin-dir') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        process.stderr.write(`Missing value for ${arg}\n`);
        return 1;
      }
      if (arg === '--hud-path') customHudPath = next;
      else customBinDir = next;
      i += 1;
    } else {
      process.stderr.write(`Unknown flag for ${options.mode}: ${arg}\n`);
      return 1;
    }
  }

  const bundles = resolveDistBundlePaths();
  const hudPath = customHudPath !== undefined ? path.resolve(customHudPath) : bundles.hudPath;
  const hudLst = lstatIfPresentSync(hudPath);
  if (hudLst === null || hudLst.isSymbolicLink() || !hudLst.isFile()) {
    process.stderr.write(`HUD bundle not found or not a regular file: ${hudPath}\nRun "pnpm build" first.\n`);
    return 1;
  }

  const kimiHome = resolveKimiHome(env);
  const tuiPath = resolveTuiConfigPath(kimiHome);
  const expectedShimPaths = resolveManagedShimPaths(env, customBinDir);

  let existingToml = '';
  try {
    const read = readFileStrictUtf8Sync(tuiPath, { refuseSymlink: true, maxBytes: 1024 * 1024 });
    existingToml = read ?? '';
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Cannot read ${tuiPath} safely (left untouched): ${msg}\n`);
    return 1;
  }

  const inspected = inspectTuiTomlStatusLine(existingToml);
  if (!inspected.valid) {
    process.stderr.write(`Refusing to modify invalid ${tuiPath}: ${inspected.error ?? 'parse error'}\n`);
    return 1;
  }

  const prevCmd = inspected.state.command;
  const isForeignCommand = prevCmd !== null && !isKimiHudStatusLineCommand(prevCmd, hudPath, expectedShimPaths);
  if (isForeignCommand && !force) {
    process.stderr.write(
      `Existing third-party [status_line].command detected in ${tuiPath}: ${prevCmd}\nRe-run with --force to back it up and replace with kimi-hud.\n`,
    );
    return 1;
  }

  let statusCommand: string;
  let shimNote = '';
  try {
    // Validate prior command before writing shims, backup, or tui.toml so off/unwire can always restore it cleanly.
    if (isForeignCommand && prevCmd !== null) {
      assertValidBackupCommand(prevCmd, tuiPath);
    }

    if (platform === 'win32') {
      const winShims = installWindowsShims(hudPath, bundles.cliPath, installShim, env, customBinDir);
      statusCommand = winShims.statusShimPath;
      shimNote = installShim
        ? `Windows status & CLI shims written (${winShims.statusShimPath}${winShims.cliShimPath ? `, ${winShims.cliShimPath}` : ''})`
        : `Windows status shim written to ${winShims.statusShimPath} (required for cmd /s safety; CLI shim skipped via --no-shim)`;
    } else {
      statusCommand = buildPosixStatusCommand(hudPath);
      const expectedForValidation = customHudPath !== undefined ? undefined : bundles.hudPath;
      if (!isKimiHudStatusLineCommand(statusCommand, expectedForValidation, expectedShimPaths)) {
        throw new Error(
          `Custom --hud-path does not match kimi-hud ownership pattern (expected .../kimi-hud/dist/hud.mjs): ${hudPath}`,
        );
      }
      if (installShim && existsSync(bundles.cliPath)) {
        const res = installPosixShim(bundles.cliPath, env, customBinDir);
        shimNote = `${res.note}: ${res.path}`;
      }
    }

    if (isForeignCommand) {
      const backupPath = resolveValidatedBackupPath(kimiHome, false);
      if (backupPath === null) throw new Error('Unable to resolve safe cache backup path');
      const backup: TuiBackupRecord = {
        version: 1,
        savedAt: new Date().toISOString(),
        previousCommand: prevCmd,
      };
      writeFileAtomicSync(backupPath, `${JSON.stringify(backup, null, 2)}\n`, { mode: 0o600 });
    }

    const updatedToml = setTuiTomlStatusLineCommand(existingToml, statusCommand);
    writeFileAtomicSync(tuiPath, updatedToml, { mode: 0o600 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Failed to wire kimi-hud: ${msg}\n`);
    return 1;
  }

  process.stdout.write(`Wired [status_line].command in ${tuiPath}\n`);
  process.stdout.write(`Command: ${statusCommand}\n`);
  if (shimNote.length > 0) process.stdout.write(`${shimNote}\n`);
  process.stdout.write('Run /reload-tui inside Kimi Code CLI to activate immediately.\n');
  return 0;
}

export async function runUnwireCommand(
  args: readonly string[],
  options: { readonly mode: 'unwire' | 'off'; readonly env?: NodeJS.ProcessEnv; readonly platform?: NodeJS.Platform },
): Promise<number> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  let removeShim = options.mode === 'unwire';
  let purge = false;
  let customBinDir: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === '--remove-shim') removeShim = true;
    else if (arg === '--keep-shim') removeShim = false;
    else if (arg === '--purge') {
      if (options.mode !== 'unwire') {
        process.stderr.write('--purge is only supported with unwire\n');
        return 1;
      }
      purge = true;
    } else if (arg === '--bin-dir') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        process.stderr.write('Missing value for --bin-dir\n');
        return 1;
      }
      customBinDir = next;
      i += 1;
    } else {
      process.stderr.write(`Unknown flag for ${options.mode}: ${arg}\n`);
      return 1;
    }
  }

  const kimiHome = resolveKimiHome(env);
  const tuiPath = resolveTuiConfigPath(kimiHome);
  const bundles = resolveDistBundlePaths();
  const expectedShimPaths = resolveManagedShimPaths(env, customBinDir);

  if (purge) {
    try {
      preflightPurgeTargets(kimiHome);
    } catch (err: unknown) {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }

  let existingToml: string | null;
  try {
    existingToml = readFileStrictUtf8Sync(tuiPath, { refuseSymlink: true, maxBytes: 1024 * 1024 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Cannot read ${tuiPath} safely (left untouched): ${msg}\n`);
    return 1;
  }

  let backup: { readonly path: string; readonly record: TuiBackupRecord } | null = null;
  let updatedTui = false;

  if (existingToml !== null) {
    const inspected = inspectTuiTomlStatusLine(existingToml);
    if (!inspected.valid) {
      process.stderr.write(`Refusing to modify invalid ${tuiPath}: ${inspected.error ?? 'parse error'}\n`);
      return 1;
    }

    const currentCmd = inspected.state.command;
    if (currentCmd !== null) {
      if (!isKimiHudStatusLineCommand(currentCmd, bundles.hudPath, expectedShimPaths)) {
        process.stderr.write(
          `Ownership check failed: [status_line].command is not managed by kimi-hud (${currentCmd}). Leaving ${tuiPath} untouched.\n`,
        );
        return 1;
      }
      try {
        backup = readTuiBackup(kimiHome);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`Failed to read backup metadata: ${msg}\n`);
        return 1;
      }
      try {
        const nextToml =
          backup?.record.previousCommand !== null && backup?.record.previousCommand !== undefined
            ? setTuiTomlStatusLineCommand(existingToml, backup.record.previousCommand)
            : removeTuiTomlStatusLineCommand(existingToml);
        writeFileAtomicSync(tuiPath, nextToml, { mode: 0o600 });
        if (backup !== null) cleanupTuiBackup(kimiHome, backup.path);
        updatedTui = true;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`Failed to update ${tuiPath} (backup retained): ${msg}\n`);
        return 1;
      }
    }
  }

  if (updatedTui) {
    if (backup?.record.previousCommand) {
      process.stdout.write(`Restored previous [status_line].command in ${tuiPath}: ${backup.record.previousCommand}\n`);
    } else {
      process.stdout.write(`Removed kimi-hud [status_line].command from ${tuiPath}\n`);
    }
  } else {
    process.stdout.write(
      existingToml === null
        ? `No ${tuiPath} found; nothing to detach.\n`
        : `[status_line].command is not configured in ${tuiPath}.\n`,
    );
  }

  if (removeShim && options.mode === 'unwire') {
    const removed = removeManagedShim(env, platform, customBinDir);
    if (removed !== null) {
      process.stdout.write(`Removed managed CLI shim: ${removed}\n`);
    }
  }

  if (options.mode === 'unwire') {
    try {
      const receipt = runPostTeardownCleanup(kimiHome, purge, bundles.hudPath, expectedShimPaths);
      printCleanupReceipt(receipt);
    } catch (err: unknown) {
      process.stderr.write(`Cleanup warning: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }

  if (updatedTui) process.stdout.write('Run /reload-tui inside Kimi Code CLI to apply.\n');
  return 0;
}
