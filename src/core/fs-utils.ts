import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
  type Stats,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });
const DEFAULT_MAX_READ_BYTES = 16 * 1024 * 1024;

function normalizeEntryPath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

export function isMainEntry(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return normalizeEntryPath(fileURLToPath(metaUrl)) === normalizeEntryPath(entry);
}

function isNotFoundError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: unknown }).code === 'ENOENT';
}

export function statIfPresentSync(filePath: string): Stats | null {
  try {
    return statSync(filePath);
  } catch (err: unknown) {
    if (isNotFoundError(err)) return null;
    throw err;
  }
}

export function lstatIfPresentSync(filePath: string): Stats | null {
  try {
    return lstatSync(filePath);
  } catch (err: unknown) {
    if (isNotFoundError(err)) return null;
    throw err;
  }
}

export function realpathIfPresentSync(filePath: string): string | null {
  try {
    return realpathSync(filePath);
  } catch {
    return null;
  }
}

export function decodeStrictUtf8(buffer: Uint8Array): string {
  return UTF8_FATAL_DECODER.decode(buffer);
}

export interface StrictReadOptions {
  readonly refuseSymlink?: boolean;
  readonly maxBytes?: number;
}

export function readBufferSafeSync(filePath: string, options: StrictReadOptions = {}): Buffer | null {
  const refuseSymlink = options.refuseSymlink ?? false;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_READ_BYTES;

  let preStat: Stats | null = null;
  if (refuseSymlink) {
    preStat = lstatIfPresentSync(filePath);
    if (preStat === null) return null;
    if (preStat.isSymbolicLink()) {
      throw new Error(`Refusing to read symlink: ${filePath}`);
    }
    if (!preStat.isFile()) {
      throw new Error(`Refusing to read non-regular file: ${filePath}`);
    }
  }

  let flags = fsConstants.O_RDONLY;
  if (refuseSymlink && process.platform !== 'win32') {
    if (typeof fsConstants.O_NOFOLLOW === 'number') flags |= fsConstants.O_NOFOLLOW;
    if (typeof fsConstants.O_NONBLOCK === 'number') flags |= fsConstants.O_NONBLOCK;
  }

  let fd: number;
  try {
    fd = openSync(filePath, flags);
  } catch (err: unknown) {
    if (isNotFoundError(err)) return null;
    throw err;
  }

  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      throw new Error(`Refusing to read non-regular file: ${filePath}`);
    }
    if (preStat !== null && (st.dev !== preStat.dev || st.ino !== preStat.ino)) {
      throw new Error(`Refusing to read replaced file: ${filePath}`);
    }
    if (st.size > maxBytes) {
      throw new Error(`File exceeds maximum allowed size (${maxBytes} bytes): ${filePath}`);
    }
    const buf = Buffer.allocUnsafe(st.size);
    let offset = 0;
    while (offset < st.size) {
      const n = readSync(fd, buf, offset, st.size - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    return offset === st.size ? buf : buf.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

export function readFileStrictUtf8Sync(filePath: string, options: StrictReadOptions = {}): string | null {
  const buf = readBufferSafeSync(filePath, options);
  if (buf === null) return null;
  return decodeStrictUtf8(buf);
}

export interface AtomicWriteOptions {
  readonly mode?: number;
  readonly dirMode?: number;
  readonly refuseParentSymlink?: boolean;
  readonly fsync?: boolean;
}

export function ensureDirSecureSync(dirPath: string, mode = 0o700, refuseSymlink = true): void {
  const resolved = path.resolve(dirPath);
  if (refuseSymlink) {
    // Check existing ancestor segments for symlinks (stopping at first missing segment unless target itself exists).
    const parts: string[] = [];
    let cur = resolved;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      parts.push(cur);
      cur = parent;
    }
    parts.reverse();
    for (const seg of parts) {
      const lst = lstatIfPresentSync(seg);
      if (lst === null) break;
      if (lst.isSymbolicLink()) {
        // Allow OS-level root aliases like /tmp -> /private/tmp or /var -> /private/var on macOS only for system roots.
        const depth = seg.split(path.sep).filter((p) => p.length > 0).length;
        if (depth <= 1 && (seg === '/tmp' || seg === '/var')) continue;
        throw new Error(`Refusing to write inside symlink directory: ${seg}`);
      }
      if (!lst.isDirectory()) {
        throw new Error(`Expected directory at path: ${seg}`);
      }
    }
  }

  const existing = lstatIfPresentSync(resolved);
  if (existing !== null) {
    if (refuseSymlink && existing.isSymbolicLink()) {
      throw new Error(`Refusing to write inside symlink directory: ${resolved}`);
    }
    if (!existing.isDirectory()) {
      throw new Error(`Expected directory at path: ${resolved}`);
    }
    return;
  }
  mkdirSync(resolved, { recursive: true, mode });
}

export function writeFileAtomicSync(
  filePath: string,
  content: string | Uint8Array,
  options: AtomicWriteOptions = {},
): void {
  const mode = options.mode ?? 0o600;
  const dirMode = options.dirMode ?? ((mode & 0o077) === 0 ? 0o700 : 0o755);
  const refuseParentSymlink = options.refuseParentSymlink ?? true;
  const dirPath = path.dirname(filePath);
  ensureDirSecureSync(dirPath, dirMode, refuseParentSymlink);

  const existing = lstatIfPresentSync(filePath);
  if (existing !== null) {
    if (existing.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlink: ${filePath}`);
    }
    if (!existing.isFile()) {
      throw new Error(`Refusing to overwrite non-regular file: ${filePath}`);
    }
  }

  const baseName = path.basename(filePath);
  const tmpPath = path.join(dirPath, `.${baseName}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
  const data = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);

  let flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL;
  if (typeof fsConstants.O_NOFOLLOW === 'number') {
    flags |= fsConstants.O_NOFOLLOW;
  }

  let fd: number | null = null;
  try {
    fd = openSync(tmpPath, flags, mode);
    let written = 0;
    while (written < data.length) {
      written += writeSync(fd, data, written, data.length - written);
    }
    if (process.platform !== 'win32') {
      fchmodSync(fd, mode);
    }
    if (options.fsync !== false) {
      fsyncSync(fd);
    }
    closeSync(fd);
    fd = null;
    renameSync(tmpPath, filePath);
  } catch (err: unknown) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close error on cleanup path.
      }
    }
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error if temp file was never created or already moved.
    }
    throw err;
  }
}

export function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}
