import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { readFileStrictUtf8Sync, writeFileAtomicSync } from '../fs-utils.ts';

void describe('fs-utils strict UTF-8 and symlink guards', () => {
  void it('reads valid UTF-8 and rejects invalid UTF-8 byte sequences', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-fs-'));
    try {
      const validFile = path.join(tmpDir, 'valid.txt');
      writeFileAtomicSync(validFile, 'hello kimi-hud\n');
      assert.equal(readFileStrictUtf8Sync(validFile, { refuseSymlink: true }), 'hello kimi-hud\n');

      const invalidFile = path.join(tmpDir, 'invalid.txt');
      writeFileSync(invalidFile, Buffer.from([0xff, 0xfe, 0xfd]));
      assert.throws(() => readFileStrictUtf8Sync(invalidFile, { refuseSymlink: true }));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('refuses symlink reads and overwrites after verifying baseline regular file succeeds', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-sym-'));
    try {
      const target = path.join(tmpDir, 'real.txt');
      const link = path.join(tmpDir, 'link.txt');
      writeFileAtomicSync(target, 'baseline');
      assert.equal(readFileStrictUtf8Sync(target, { refuseSymlink: true }), 'baseline');

      symlinkSync(target, link);
      assert.throws(() => readFileStrictUtf8Sync(link, { refuseSymlink: true }), /symlink/i);
      assert.throws(() => writeFileAtomicSync(link, 'evil'), /symlink/i);

      if (process.platform !== 'win32') {
        const privateDir = path.join(tmpDir, 'private-cache');
        const privateFile = path.join(privateDir, 'secret.json');
        writeFileAtomicSync(privateFile, '{}\n', { mode: 0o600 });
        assert.equal(statSync(privateDir).mode & 0o777, 0o700);
        assert.equal(statSync(privateFile).mode & 0o777, 0o600);
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
