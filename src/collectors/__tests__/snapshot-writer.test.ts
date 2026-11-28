import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { decodeStrictUtf8 } from '../../core/fs-utils.ts';
import { writeSnapshotIfChanged } from '../snapshot-writer.ts';

void describe('snapshot-writer', () => {
  void it('writes 0o600 snapshot only when content digest changes and refuses symlink targets', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-snap-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const first = writeSnapshotIfChanged(kimiHome, 'ses-1', '# Snapshot\n\nhello\n');
      assert.notEqual(first, null);
      assert.equal(first?.written, true);
      assert.ok(first?.fileUrl.startsWith('file:///'));
      if (process.platform !== 'win32') {
        const mode = statSync(first!.filePath).mode & 0o777;
        assert.equal(mode, 0o600);
      }

      const second = writeSnapshotIfChanged(kimiHome, 'ses-1', '# Snapshot\n\nhello\n');
      assert.equal(second?.written, false);
      assert.equal(second?.digest, first?.digest);

      const third = writeSnapshotIfChanged(kimiHome, 'ses-1', '# Snapshot\n\nupdated\n');
      assert.equal(third?.written, true);
      assert.notEqual(third?.digest, first?.digest);

      // Replace snapshot file with symlink -> must refuse and return null.
      const decoy = path.join(tmpDir, 'decoy.md');
      writeFileSync(decoy, 'decoy', 'utf8');
      rmSync(first!.filePath);
      symlinkSync(decoy, first!.filePath);
      assert.equal(writeSnapshotIfChanged(kimiHome, 'ses-1', '# evil\n'), null);

      // Oversized existing regular snapshot (>1MiB) must be overwritten cleanly rather than stuck.
      rmSync(first!.filePath);
      writeFileSync(first!.filePath, 'x'.repeat(1_200_000), 'utf8');
      const recovered = writeSnapshotIfChanged(kimiHome, 'ses-1', '# recovered\n');
      assert.equal(recovered?.written, true);

      // Multibyte UTF-8 content exceeding 1MiB truncates on a valid UTF-8 codepoint boundary.
      const hugeUtf8 = `# 标题\n${'中'.repeat(400_000)}`;
      const truncated = writeSnapshotIfChanged(kimiHome, 'ses-utf8', hugeUtf8);
      assert.notEqual(truncated, null);
      const savedBytes = readFileSync(truncated!.filePath);
      assert.ok(savedBytes.length <= 1024 * 1024);
      assert.doesNotThrow(() => decodeStrictUtf8(savedBytes));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
