import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { loadHudConfigReadOnly, loadHudConfigStrict, saveHudConfigStrict } from '../hud-config-io.ts';
import { DEFAULT_HUD_CONFIG, normalizeHudConfig, resolveEffectiveSegments } from '../hud-config.ts';

void describe('hud-config', () => {
  void it('keeps balanced preset restrained with front-placed alerts and supports full preset + tps segment', () => {
    const balancedSegs = resolveEffectiveSegments(DEFAULT_HUD_CONFIG);
    assert.equal(balancedSegs.includes('context'), false);
    assert.ok(balancedSegs.indexOf('alerts') < balancedSegs.indexOf('workspace'));
    assert.ok(balancedSegs.includes('duration'));
    assert.ok(balancedSegs.includes('tps'));
    assert.ok(balancedSegs.includes('cache'));
    assert.ok(balancedSegs.includes('compactions'));
    assert.ok(balancedSegs.indexOf('compactions') > balancedSegs.indexOf('cache'));
    assert.ok(balancedSegs.indexOf('compactions') < balancedSegs.indexOf('quota'));
    assert.ok(balancedSegs.includes('quota'));
    assert.ok(balancedSegs.includes('cost'));
    for (const omitted of ['activity', 'skills', 'mcps', 'rules', 'agents', 'todos', 'perf'] as const) {
      assert.equal(balancedSegs.includes(omitted), false, `balanced should omit ${omitted}`);
    }

    const compactSegs = resolveEffectiveSegments({ ...DEFAULT_HUD_CONFIG, preset: 'compact' });
    assert.ok(compactSegs.includes('compactions'));
    assert.ok(compactSegs.indexOf('compactions') > compactSegs.indexOf('duration'));
    assert.ok(compactSegs.indexOf('compactions') < compactSegs.indexOf('quota'));

    const perfSegs = resolveEffectiveSegments({ ...DEFAULT_HUD_CONFIG, preset: 'perf' });
    assert.ok(perfSegs.includes('compactions'));
    assert.ok(perfSegs.indexOf('compactions') > perfSegs.indexOf('cache'));
    assert.ok(perfSegs.indexOf('compactions') < perfSegs.indexOf('cost'));

    const fullSegs = resolveEffectiveSegments({ ...DEFAULT_HUD_CONFIG, preset: 'full' });
    for (const expected of ['activity', 'skills', 'mcps', 'agents', 'todos', 'tps', 'cache', 'compactions'] as const) {
      assert.equal(fullSegs.includes(expected), true, `full should include ${expected}`);
    }

    const disabledCompactions = resolveEffectiveSegments({
      ...DEFAULT_HUD_CONFIG,
      disabledSegments: ['compactions'],
    });
    assert.equal(disabledCompactions.includes('compactions'), false);

    const minimalSegs = resolveEffectiveSegments({ ...DEFAULT_HUD_CONFIG, preset: 'minimal' });
    assert.deepEqual(minimalSegs, ['model', 'mode', 'workspace', 'git']);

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
      writeFileSync(cfgPath, '{"version":1,"preset":"full","segments":["mode","model","tps","cache"]}\n', 'utf8');
      const fullLoaded = loadHudConfigStrict(cfgPath);
      assert.equal(fullLoaded.config.preset, 'full');
      assert.deepEqual(fullLoaded.config.segments, ['mode', 'model', 'tps', 'cache']);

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
