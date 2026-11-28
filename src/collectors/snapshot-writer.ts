import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

import { lstatIfPresentSync, readBufferSafeSync, writeFileAtomicSync } from '../core/fs-utils.ts';
import { resolveSnapshotPath } from '../core/paths.ts';
import type { WriteSnapshotResult } from '../types.ts';

const MAX_SNAPSHOT_BYTES = 1024 * 1024;

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function truncateUtf8Bytes(buf: Buffer, maxBytes: number): Buffer {
  if (buf.length <= maxBytes) return buf;
  let end = maxBytes;
  // Walk back past UTF-8 continuation bytes (10xxxxxx) so we never split a multibyte sequence.
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  // If we landed on a multibyte lead byte whose full sequence exceeds maxBytes, exclude that lead byte too.
  if (end > 0) {
    const lead = buf[end - 1] ?? 0;
    const seqLen =
      (lead & 0x80) === 0
        ? 1
        : (lead & 0xe0) === 0xc0
          ? 2
          : (lead & 0xf0) === 0xe0
            ? 3
            : (lead & 0xf8) === 0xf0
              ? 4
              : 1;
    if (end - 1 + seqLen > maxBytes) {
      end -= 1;
    }
  }
  return buf.subarray(0, end);
}

export function writeSnapshotIfChanged(
  kimiHome: string,
  sessionKey: string,
  markdownContent: string,
): WriteSnapshotResult | null {
  const filePath = resolveSnapshotPath(kimiHome, sessionKey);
  const rawBytes = Buffer.from(markdownContent, 'utf8');
  const nextBytes = truncateUtf8Bytes(rawBytes, MAX_SNAPSHOT_BYTES);
  const nextDigest = sha256Hex(nextBytes);

  try {
    const existingStat = lstatIfPresentSync(filePath);
    if (existingStat !== null) {
      if (existingStat.isSymbolicLink() || !existingStat.isFile()) return null;
      // Only compare digests when byte lengths match; oversized or differing files overwrite atomically.
      if (existingStat.size === nextBytes.length) {
        const existing = readBufferSafeSync(filePath, { refuseSymlink: true, maxBytes: MAX_SNAPSHOT_BYTES });
        if (existing !== null && sha256Hex(existing) === nextDigest) {
          return {
            filePath,
            fileUrl: pathToFileURL(filePath).href,
            written: false,
            digest: nextDigest,
          };
        }
      }
    }

    writeFileAtomicSync(filePath, nextBytes, { mode: 0o600, fsync: false });
    return {
      filePath,
      fileUrl: pathToFileURL(filePath).href,
      written: true,
      digest: nextDigest,
    };
  } catch {
    return null;
  }
}
