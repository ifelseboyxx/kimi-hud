import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { loadHudConfigReadOnly, loadHudConfigStrict, saveHudConfigStrict } from '../hud-config-io.ts';
import { DEFAULT_HUD_CONFIG, normalizeHudConfig, resolveEffectiveSegments } from '../hud-config.ts';

void describe('hud-config', () => {
  void it('omits context segment in default presets and adds it only when explicitly requested', () => {
    const defaultSegs = resolveEffectiveSegments(DEFAULT_HUD_CONFIG);
    assert.equal(defaultSegs.includes('context'), false);

    const withContext = resolveEffectiveSegments(DEFAULT_HUD_CONFIG, true);
    assert.equal(withContext.includes('context'), true);
    assert.ok(withContext.indexOf('context') < withContext.indexOf('snapshot'));
  });

  void it('degrades silently in read-only mode on corrupt JSON while strict mode throws', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-cfg-'));
    try {
      const cfgPath = path.join(tmpDir, 'hud-config.json');
      saveHudConfigStrict(cfgPath, { ...DEFAULT_HUD_CONFIG, preset: 'perf', costCurrency: 'cny' });
      const loaded = loadHudConfigStrict(cfgPath);
      assert.equal(loaded.exists, true);
      assert.equal(loaded.config.preset, 'perf');
      assert.equal(loaded.config.costCurrency, 'cny');

      writeFileSync(cfgPath, '{corrupt json', 'utf8');
      assert.deepEqual(loadHudConfigReadOnly(cfgPath), DEFAULT_HUD_CONFIG);
      assert.throws(() => loadHudConfigStrict(cfgPath), /Invalid JSON/);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('rejects invalid field values in strict mode while degrading gracefully in read-only mode', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-strict-'));
    try {
      const cfgPath = path.join(tmpDir, 'hud-config.json');
      writeFileSync(cfgPath, '{"version":1,"preset":"perf","quotaPolling":false}\n', 'utf8');
      assert.equal(loadHudConfigStrict(cfgPath).config.preset, 'perf');

      writeFileSync(cfgPath, '{"version":1,"preset":"typo"}\n', 'utf8');
      assert.equal(loadHudConfigReadOnly(cfgPath).preset, 'balanced');
      assert.throws(() => loadHudConfigStrict(cfgPath), /Invalid preset/);

      writeFileSync(cfgPath, '{"version":1,"quotaPolling":"no"}\n', 'utf8');
      assert.throws(() => loadHudConfigStrict(cfgPath), /Invalid quotaPolling/);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('sanitizes invalid config values and prototype pollution keys', () => {
    const raw = JSON.parse('{"__proto__":{"p":1},"preset":"bogus","usdToCnyRate":-5,"costCurrency":"both"}') as unknown;
    const norm = normalizeHudConfig(raw);
    assert.equal(norm.preset, 'balanced');
    assert.equal(norm.usdToCnyRate, DEFAULT_HUD_CONFIG.usdToCnyRate);
    assert.equal(norm.costCurrency, 'both');
    assert.equal(({} as Record<string, unknown>).p, undefined);
  });
});
