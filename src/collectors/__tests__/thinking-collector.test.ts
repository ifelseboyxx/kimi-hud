import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { readConfiguredThinkingEffort } from '../thinking-collector.ts';

const VALID_CONFIG = `
default_model = "kimi-code/k3.1-pro-highspeed"

[thinking]
enabled = true
effort = "high"

[models."kimi-code/k3.1-pro-highspeed"]
model = "k3.1-pro-highspeed"
display_name = "K3.1 Pro Highspeed 2x Usage Cost"
capabilities = [ "thinking", "always_thinking" ]
support_efforts = [ "low", "high", "max" ]
default_effort = "high"
`;

void describe('readConfiguredThinkingEffort', () => {
  void it('reads configured thinking effort from config.toml and honors KIMI_MODEL_THINKING_EFFORT', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-thinkcol-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      mkdirSync(kimiHome, { recursive: true });
      writeFileSync(path.join(kimiHome, 'config.toml'), VALID_CONFIG, 'utf8');

      assert.equal(
        readConfiguredThinkingEffort({
          kimiHome,
          model: 'K3.1 Pro Highspeed 2x Usage Cost',
          env: {},
        }),
        'high',
      );
      assert.equal(
        readConfiguredThinkingEffort({
          kimiHome,
          model: 'K3.1 Pro Highspeed 2x Usage Cost',
          env: { KIMI_MODEL_THINKING_EFFORT: 'max' },
        }),
        'max',
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('refuses symlinked config.toml and degrades silently on missing or invalid UTF-8 files after valid baseline succeeds', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-thinksym-'));
    try {
      const goodHome = path.join(tmpDir, 'good');
      mkdirSync(goodHome, { recursive: true });
      const targetPath = path.join(goodHome, 'config.toml');
      writeFileSync(targetPath, VALID_CONFIG, 'utf8');
      assert.equal(
        readConfiguredThinkingEffort({ kimiHome: goodHome, model: 'K3.1 Pro Highspeed 2x Usage Cost', env: {} }),
        'high',
      );

      // Symlink refusal
      const symHome = path.join(tmpDir, 'sym');
      mkdirSync(symHome, { recursive: true });
      symlinkSync(targetPath, path.join(symHome, 'config.toml'));
      assert.equal(
        readConfiguredThinkingEffort({ kimiHome: symHome, model: 'K3.1 Pro Highspeed 2x Usage Cost', env: {} }),
        null,
      );

      // Missing config.toml
      const emptyHome = path.join(tmpDir, 'empty');
      mkdirSync(emptyHome, { recursive: true });
      assert.equal(
        readConfiguredThinkingEffort({ kimiHome: emptyHome, model: 'K3.1 Pro Highspeed 2x Usage Cost', env: {} }),
        null,
      );

      // Invalid UTF-8 config.toml (lone continuation and invalid lead bytes)
      const badUtf8Home = path.join(tmpDir, 'bad-utf8');
      mkdirSync(badUtf8Home, { recursive: true });
      writeFileSync(path.join(badUtf8Home, 'config.toml'), Buffer.from([0x80, 0xc0, 0xff]));
      assert.equal(
        readConfiguredThinkingEffort({ kimiHome: badUtf8Home, model: 'K3.1 Pro Highspeed 2x Usage Cost', env: {} }),
        null,
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
