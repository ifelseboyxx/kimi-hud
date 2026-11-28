import { randomBytes } from 'node:crypto';
import { readdirSync, realpathSync, unlinkSync } from 'node:fs';
import path from 'node:path';

import {
  isPathInsideDir,
  lstatIfPresentSync,
  readFileStrictUtf8Sync,
  statIfPresentSync,
  writeFileAtomicSync,
} from '../core/fs-utils.ts';
import { normalizeHudConfig } from '../core/hud-config.ts';
import {
  resolveHudCacheDir,
  resolveHudConfigPath,
  resolveKimiConfigPath,
  resolveKimiHome,
  resolveMcpConfigPath,
  resolvePluginsInstalledPath,
  resolveTuiConfigPath,
} from '../core/paths.ts';
import {
  mergeRedactedConfigToml,
  mergeRedactedJsonConfig,
  sanitizeConfigToml,
  sanitizeJsonConfigGeneric,
  sanitizeMcpJson,
  validateProfileExportBundle,
} from '../core/profile-sanitizer.ts';
import {
  inspectTuiTomlStatusLine,
  removeTuiTomlStatusLineCommand,
  setTuiTomlStatusLineCommand,
} from '../core/toml-statusline.ts';
import type { ProfileExportBundle, ProfileExportFiles } from '../types.ts';

const PROTECTED_KIMI_DIRS: readonly string[] = ['credentials', 'oauth', 'sessions'];
const PROTECTED_KIMI_FILES: readonly string[] = ['session_index.jsonl', 'server.token'];
const MAX_PROFILE_BACKUPS = 5;

const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32';

function normalizeFsPath(p: string): string {
  const abs = path.resolve(p);
  return CASE_INSENSITIVE_FS ? abs.toLowerCase() : abs;
}

function isSameOrInsideFsDir(target: string, dir: string): boolean {
  const normTarget = normalizeFsPath(target);
  const normDir = normalizeFsPath(dir);
  return normTarget === normDir || isPathInsideDir(normTarget, normDir);
}

function resolveNearestExistingRealPath(filePath: string): string {
  const abs = path.resolve(filePath);
  const realpathFn = typeof realpathSync.native === 'function' ? realpathSync.native : realpathSync;
  const tail: string[] = [];
  let cursor = abs;
  while (true) {
    const lst = lstatIfPresentSync(cursor);
    if (lst !== null) {
      try {
        const real = realpathFn(cursor);
        return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
      } catch {
        return abs;
      }
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) return abs;
    tail.push(path.basename(cursor));
    cursor = parent;
  }
}

function collectStatKey(filePath: string): string | null {
  const st = statIfPresentSync(filePath);
  if (st === null) return null;
  return `${String(st.dev)}:${String(st.ino)}`;
}

function collectTargetAndAncestorStatKeys(filePath: string): Set<string> {
  const keys = new Set<string>();
  let cursor = path.resolve(filePath);
  while (true) {
    const key = collectStatKey(cursor);
    if (key !== null) keys.add(key);
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return keys;
}

function assertNotProtectedKimiPath(targetPath: string, kimiHome: string): void {
  const lexicalTarget = path.resolve(targetPath);
  const lexicalHome = path.resolve(kimiHome);
  const resolvedTarget = resolveNearestExistingRealPath(targetPath);
  const realHome = resolveNearestExistingRealPath(kimiHome);
  const targetStatKeys = collectTargetAndAncestorStatKeys(lexicalTarget);

  for (const dirName of PROTECTED_KIMI_DIRS) {
    const lexicalProtected = path.join(lexicalHome, dirName);
    const realProtectedFromHome = path.join(realHome, dirName);
    const realProtectedResolved = resolveNearestExistingRealPath(lexicalProtected);
    const protectedKey = collectStatKey(lexicalProtected) ?? collectStatKey(realProtectedFromHome);
    if (protectedKey !== null && targetStatKeys.has(protectedKey)) {
      throw new Error(`Refusing protected Kimi Code path under ${dirName}/: ${targetPath}`);
    }
    const candidates = [lexicalProtected, realProtectedFromHome, realProtectedResolved];
    for (const protectedDir of candidates) {
      if (isSameOrInsideFsDir(lexicalTarget, protectedDir) || isSameOrInsideFsDir(resolvedTarget, protectedDir)) {
        throw new Error(`Refusing protected Kimi Code path under ${dirName}/: ${targetPath}`);
      }
    }
  }
  const leafKey = collectStatKey(lexicalTarget);
  for (const fileName of PROTECTED_KIMI_FILES) {
    const lexicalProtected = path.join(lexicalHome, fileName);
    const realProtectedFromHome = path.join(realHome, fileName);
    const realProtectedResolved = resolveNearestExistingRealPath(lexicalProtected);
    const protectedKey = collectStatKey(lexicalProtected) ?? collectStatKey(realProtectedFromHome);
    if (protectedKey !== null && (leafKey === protectedKey || targetStatKeys.has(protectedKey))) {
      throw new Error(`Refusing protected Kimi Code host file (${fileName}): ${targetPath}`);
    }
    if (
      normalizeFsPath(lexicalTarget) === normalizeFsPath(lexicalProtected) ||
      normalizeFsPath(resolvedTarget) === normalizeFsPath(realProtectedFromHome) ||
      normalizeFsPath(resolvedTarget) === normalizeFsPath(realProtectedResolved)
    ) {
      throw new Error(`Refusing protected Kimi Code host file (${fileName}): ${targetPath}`);
    }
  }
}

function pruneOldProfileBackups(cacheDir: string): void {
  try {
    const lst = lstatIfPresentSync(cacheDir);
    if (lst === null || lst.isSymbolicLink() || !lst.isDirectory()) return;
    const files = readdirSync(cacheDir)
      .filter((name) => name.startsWith('kimi_hud_profile_backup_') && name.endsWith('.json'))
      .sort()
      .reverse();
    for (const stale of files.slice(MAX_PROFILE_BACKUPS)) {
      const fullPath = path.join(cacheDir, stale);
      const itemLst = lstatIfPresentSync(fullPath);
      if (itemLst !== null && !itemLst.isSymbolicLink() && itemLst.isFile()) {
        unlinkSync(fullPath);
      }
    }
  } catch {
    // Pruning stale backups is best-effort only.
  }
}

function assertWritableTargetHierarchy(targetPath: string, kimiHome: string): void {
  const resolvedHome = path.resolve(kimiHome);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedHome, resolvedTarget);
  const parts = rel.split(path.sep).filter((p) => p.length > 0);
  let cursor = resolvedHome;
  const homeLst = lstatIfPresentSync(cursor);
  if (homeLst !== null && (homeLst.isSymbolicLink() || !homeLst.isDirectory())) {
    throw new Error(`Refusing symlink or non-directory Kimi home: ${cursor}`);
  }
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    cursor = path.join(cursor, part);
    const lst = lstatIfPresentSync(cursor);
    if (lst === null) continue;
    if (lst.isSymbolicLink()) {
      throw new Error(`Refusing symlink in target path: ${cursor}`);
    }
    const isLeaf = i === parts.length - 1;
    if (isLeaf && !lst.isFile()) {
      throw new Error(`Refusing non-regular file at target path: ${cursor}`);
    }
    if (!isLeaf && !lst.isDirectory()) {
      throw new Error(`Expected directory in target path: ${cursor}`);
    }
  }
}

export async function runExportProfileCommand(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let outPath: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === '--out' || arg === '-o') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        process.stderr.write('Missing value for --out\n');
        return 1;
      }
      outPath = next;
      i += 1;
    } else {
      process.stderr.write(`Unknown flag for export-profile: ${arg}\n`);
      return 1;
    }
  }

  const kimiHome = resolveKimiHome(env);
  if (outPath !== undefined) {
    try {
      assertNotProtectedKimiPath(outPath, kimiHome);
    } catch (err: unknown) {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }

  const redacted: string[] = [];
  const files: {
    configToml?: string;
    tuiToml?: string;
    mcpJson?: string;
    hudConfigJson?: string;
    pluginsInstalledJson?: string;
  } = {};

  try {
    const configToml = readFileStrictUtf8Sync(resolveKimiConfigPath(kimiHome), {
      refuseSymlink: true,
      maxBytes: 1024 * 1024,
    });
    if (configToml !== null) {
      const res = sanitizeConfigToml(configToml);
      files.configToml = res.sanitized;
      redacted.push(...res.redacted);
    }

    const tuiToml = readFileStrictUtf8Sync(resolveTuiConfigPath(kimiHome), {
      refuseSymlink: true,
      maxBytes: 1024 * 1024,
    });
    if (tuiToml !== null) {
      const check = inspectTuiTomlStatusLine(tuiToml);
      if (!check.valid) throw new Error(`Invalid tui.toml: ${check.error ?? 'parse error'}`);
      // Strip host-specific executable [status_line].command so neither credentials nor arbitrary shell commands travel.
      if (check.state.command !== null) {
        redacted.push('tui.toml:status_line.command');
        files.tuiToml = removeTuiTomlStatusLineCommand(tuiToml);
      } else {
        files.tuiToml = tuiToml;
      }
    }

    const mcpJson = readFileStrictUtf8Sync(resolveMcpConfigPath(kimiHome), {
      refuseSymlink: true,
      maxBytes: 1024 * 1024,
    });
    if (mcpJson !== null) {
      const res = sanitizeMcpJson(mcpJson);
      files.mcpJson = res.sanitized;
      redacted.push(...res.redacted);
    }

    const hudCfg = readFileStrictUtf8Sync(resolveHudConfigPath(kimiHome), {
      refuseSymlink: true,
      maxBytes: 256 * 1024,
    });
    if (hudCfg !== null) {
      const res = sanitizeJsonConfigGeneric(hudCfg, 'hud-config.json');
      files.hudConfigJson = res.sanitized;
      redacted.push(...res.redacted);
    }

    const pluginsJson = readFileStrictUtf8Sync(resolvePluginsInstalledPath(kimiHome), {
      refuseSymlink: true,
      maxBytes: 1024 * 1024,
    });
    if (pluginsJson !== null) {
      const res = sanitizeJsonConfigGeneric(pluginsJson, 'plugins/installed.json');
      files.pluginsInstalledJson = res.sanitized;
      redacted.push(...res.redacted);
    }
  } catch (err: unknown) {
    process.stderr.write(`Failed to export profile: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  const bundle: ProfileExportBundle = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    files: files as ProfileExportFiles,
    redactedFields: [...new Set(redacted)].sort(),
  };

  const payload = `${JSON.stringify(bundle, null, 2)}\n`;
  if (outPath !== undefined) {
    try {
      writeFileAtomicSync(path.resolve(outPath), payload, { mode: 0o600 });
      process.stdout.write(
        `Exported sanitized profile to ${path.resolve(outPath)} (${String(Object.keys(files).length)} files, ${String(bundle.redactedFields.length)} fields redacted; credentials/ untouched)\n`,
      );
    } catch (err: unknown) {
      process.stderr.write(`Failed to write profile file: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  } else {
    process.stdout.write(payload);
  }
  return 0;
}

export async function runImportProfileCommand(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let inputPath: string | undefined;
  let dryRun = false;

  for (const arg of args) {
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (!arg.startsWith('-') && inputPath === undefined) {
      inputPath = arg;
    } else {
      process.stderr.write(`Unknown argument for import-profile: ${arg}\n`);
      return 1;
    }
  }

  if (inputPath === undefined) {
    process.stderr.write('Usage: kimi-hud import-profile <bundle.json> [--dry-run]\n');
    return 1;
  }

  const kimiHome = resolveKimiHome(env);
  let bundle: ProfileExportBundle;
  try {
    assertNotProtectedKimiPath(inputPath, kimiHome);
    const raw = readFileStrictUtf8Sync(path.resolve(inputPath), { refuseSymlink: true, maxBytes: 4 * 1024 * 1024 });
    if (raw === null) {
      process.stderr.write(`Profile bundle not found: ${inputPath}\n`);
      return 1;
    }
    bundle = validateProfileExportBundle(JSON.parse(raw));
  } catch (err: unknown) {
    process.stderr.write(`Invalid profile bundle: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  const targets: Array<{
    readonly key: keyof ProfileExportFiles;
    readonly path: string;
    readonly next: string;
    readonly prev: string | null;
  }> = [];

  try {
    const cacheDir = resolveHudCacheDir(kimiHome);
    const cacheLst = lstatIfPresentSync(cacheDir);
    if (cacheLst !== null && (cacheLst.isSymbolicLink() || !cacheLst.isDirectory())) {
      throw new Error(`Refusing symlink or non-directory cache path: ${cacheDir}`);
    }

    if (bundle.files.configToml !== undefined) {
      if (bundle.files.configToml.includes('\0')) {
        throw new Error('Invalid config.toml in bundle: NUL byte detected');
      }
      const targetPath = resolveKimiConfigPath(kimiHome);
      assertWritableTargetHierarchy(targetPath, kimiHome);
      const prev = readFileStrictUtf8Sync(targetPath, { refuseSymlink: true, maxBytes: 1024 * 1024 });
      const next = mergeRedactedConfigToml(bundle.files.configToml, prev);
      targets.push({ key: 'configToml', path: targetPath, next, prev });
    }
    if (bundle.files.tuiToml !== undefined) {
      const incomingCheck = inspectTuiTomlStatusLine(bundle.files.tuiToml);
      if (!incomingCheck.valid) throw new Error(`Invalid tui.toml in bundle: ${incomingCheck.error ?? 'parse error'}`);
      const targetPath = resolveTuiConfigPath(kimiHome);
      assertWritableTargetHierarchy(targetPath, kimiHome);
      const prev = readFileStrictUtf8Sync(targetPath, { refuseSymlink: true, maxBytes: 1024 * 1024 });
      let localCommand: string | null = null;
      if (prev !== null) {
        const localCheck = inspectTuiTomlStatusLine(prev);
        if (!localCheck.valid) throw new Error(`Invalid local tui.toml: ${localCheck.error ?? 'parse error'}`);
        localCommand = localCheck.state.command;
      }
      // Never activate executable [status_line].command from an external bundle; preserve local command instead.
      const stripped = removeTuiTomlStatusLineCommand(bundle.files.tuiToml);
      const next = localCommand !== null ? setTuiTomlStatusLineCommand(stripped, localCommand) : stripped;
      targets.push({ key: 'tuiToml', path: targetPath, next, prev });
    }
    if (bundle.files.mcpJson !== undefined) {
      const targetPath = resolveMcpConfigPath(kimiHome);
      assertWritableTargetHierarchy(targetPath, kimiHome);
      const prev = readFileStrictUtf8Sync(targetPath, { refuseSymlink: true, maxBytes: 1024 * 1024 });
      const next = mergeRedactedJsonConfig(bundle.files.mcpJson, prev);
      targets.push({ key: 'mcpJson', path: targetPath, next, prev });
    }
    if (bundle.files.hudConfigJson !== undefined) {
      const targetPath = resolveHudConfigPath(kimiHome);
      assertWritableTargetHierarchy(targetPath, kimiHome);
      const prev = readFileStrictUtf8Sync(targetPath, { refuseSymlink: true, maxBytes: 256 * 1024 });
      const mergedJson = mergeRedactedJsonConfig(bundle.files.hudConfigJson, prev);
      const normalized = normalizeHudConfig(JSON.parse(mergedJson));
      targets.push({ key: 'hudConfigJson', path: targetPath, next: `${JSON.stringify(normalized, null, 2)}\n`, prev });
    }
    if (bundle.files.pluginsInstalledJson !== undefined) {
      const targetPath = resolvePluginsInstalledPath(kimiHome);
      assertWritableTargetHierarchy(targetPath, kimiHome);
      const prev = readFileStrictUtf8Sync(targetPath, { refuseSymlink: true, maxBytes: 1024 * 1024 });
      const next = mergeRedactedJsonConfig(bundle.files.pluginsInstalledJson, prev);
      targets.push({ key: 'pluginsInstalledJson', path: targetPath, next, prev });
    }
  } catch (err: unknown) {
    process.stderr.write(
      `Aborted import before writing (local files untouched): ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 1;
  }

  if (dryRun) {
    process.stdout.write(`[dry-run] Would import ${String(targets.length)} profile files into ${kimiHome}:\n`);
    for (const t of targets) {
      process.stdout.write(`  - ${t.path} (${t.prev !== null ? 'merge/update' : 'create'})\n`);
    }
    return 0;
  }

  const backupPath = path.join(
    resolveHudCacheDir(kimiHome),
    `kimi_hud_profile_backup_${String(Date.now())}_${randomBytes(4).toString('hex')}.json`,
  );
  const applied: Array<{ readonly path: string; readonly prev: string | null }> = [];
  try {
    const backupPayload = {
      version: 1,
      createdAt: new Date().toISOString(),
      previousFiles: Object.fromEntries(targets.filter((t) => t.prev !== null).map((t) => [t.key, t.prev])),
    };
    writeFileAtomicSync(backupPath, `${JSON.stringify(backupPayload, null, 2)}\n`, { mode: 0o600 });
    for (const t of targets) {
      writeFileAtomicSync(t.path, t.next, { mode: 0o600 });
      applied.push({ path: t.path, prev: t.prev });
    }
  } catch (err: unknown) {
    // Best-effort rollback of already-written targets so a partial import never leaves mixed state.
    for (let i = applied.length - 1; i >= 0; i -= 1) {
      const item = applied[i]!;
      try {
        if (item.prev !== null) {
          writeFileAtomicSync(item.path, item.prev, { mode: 0o600 });
        } else {
          const lst = lstatIfPresentSync(item.path);
          if (lst !== null && !lst.isSymbolicLink() && lst.isFile()) unlinkSync(item.path);
        }
      } catch {
        // Backup file remains available for manual recovery.
      }
    }
    process.stderr.write(
      `Failed while applying profile import (rolled back; backup at ${backupPath}): ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 1;
  }

  pruneOldProfileBackups(resolveHudCacheDir(kimiHome));
  process.stdout.write(
    `Imported ${String(targets.length)} profile files into ${kimiHome} (backup: ${backupPath}; local secrets & [status_line].command preserved, credentials/ untouched).\n`,
  );
  return 0;
}
