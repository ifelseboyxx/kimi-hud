import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { findSessionRecordById, listRecentSessions } from '../session-index.ts';

void describe('session-index collector', () => {
  void it('finds sessions by id and rejects sessionDir outside sessions root or symlinks', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-idx-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const sessionsRoot = path.join(kimiHome, 'sessions', 'ws1');
      const goodSessionDir = path.join(sessionsRoot, 'ses-good');
      const outsideDir = path.join(tmpDir, 'outside-secret');
      const symlinkSessionDir = path.join(sessionsRoot, 'ses-link');
      const innerWorkspaceLink = path.join(kimiHome, 'sessions', 'ws-alias');
      const viaInnerLinkSessionDir = path.join(innerWorkspaceLink, 'ses-good');
      mkdirSync(path.join(goodSessionDir, 'agents', 'main'), { recursive: true });
      mkdirSync(outsideDir, { recursive: true });
      symlinkSync(outsideDir, symlinkSessionDir);
      symlinkSync(sessionsRoot, innerWorkspaceLink);

      writeFileSync(
        path.join(goodSessionDir, 'state.json'),
        JSON.stringify({ id: 'ses-good', title: 'Demo Task', cwd: '/tmp/proj-a', updatedAt: 2000 }),
        'utf8',
      );
      writeFileSync(
        path.join(kimiHome, 'session_index.jsonl'),
        [
          JSON.stringify({ sessionId: 'ses-good', sessionDir: goodSessionDir, workDir: '/tmp/proj-a' }),
          JSON.stringify({ sessionId: 'ses-escape', sessionDir: outsideDir, workDir: '/tmp/proj-a' }),
          JSON.stringify({ sessionId: 'ses-link', sessionDir: symlinkSessionDir, workDir: '/tmp/proj-a' }),
          JSON.stringify({ sessionId: 'ses-inner-link', sessionDir: viaInnerLinkSessionDir, workDir: '/tmp/proj-a' }),
        ].join('\n') + '\n',
        'utf8',
      );

      // Positive control succeeds first.
      const good = findSessionRecordById(kimiHome, 'ses-good');
      assert.notEqual(good, null);
      assert.equal(good?.sessionId, 'ses-good');

      // Security rejections (including intermediate symlink pointing back inside sessionsRoot).
      assert.equal(findSessionRecordById(kimiHome, 'ses-escape'), null);
      assert.equal(findSessionRecordById(kimiHome, 'ses-link'), null);
      assert.equal(findSessionRecordById(kimiHome, 'ses-inner-link'), null);
      assert.equal(findSessionRecordById(kimiHome, '../escape'), null);

      const recent = listRecentSessions(kimiHome, { cwd: '/tmp/proj-a' });
      assert.equal(recent.length, 1);
      assert.equal(recent[0]?.state.title, 'Demo Task');

      // Preserves the last JSONL session line even when session_index.jsonl lacks a trailing newline.
      const tailSessionDir = path.join(sessionsRoot, 'ses-tail');
      mkdirSync(path.join(tailSessionDir, 'agents', 'main'), { recursive: true });
      writeFileSync(
        path.join(kimiHome, 'session_index.jsonl'),
        [
          JSON.stringify({ sessionId: 'ses-good', sessionDir: goodSessionDir, workDir: '/tmp/proj-a' }),
          JSON.stringify({ sessionId: 'ses-tail', sessionDir: tailSessionDir, workDir: '/tmp/proj-a' }),
        ].join('\n'),
        'utf8',
      );
      const tailRec = findSessionRecordById(kimiHome, 'ses-tail', false);
      assert.notEqual(tailRec, null);
      assert.equal(tailRec?.sessionId, 'ses-tail');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
