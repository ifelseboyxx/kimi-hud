import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TSC_JS = path.join(ROOT_DIR, 'node_modules', 'typescript', 'bin', 'tsc');

void describe('dist declaration integrity', () => {
  void it('declares every runtime value export from dist/index.mjs and typechecks under strict tsc', () => {
    const bundled = readFileSync(path.join(ROOT_DIR, 'dist', 'index.mjs'), 'utf8');
    const decl = readFileSync(path.join(ROOT_DIR, 'dist', 'index.d.mts'), 'utf8');
    const exportMatch = /export\s*\{([^}]*)\}\s*;?\s*$/.exec(bundled);
    assert.notEqual(exportMatch, null);
    const runtimeExports = (exportMatch?.[1] ?? '')
      .split(',')
      .map((entry) => entry.trim().split(/\s+/).at(-1) ?? '')
      .filter((name) => name.length > 0);
    const declaredExports = new Set(
      [...decl.matchAll(/\bexport declare (?:function|const) (\w+)/g)].map((m) => m[1] ?? ''),
    );
    const missing = runtimeExports.filter((name) => !declaredExports.has(name));
    assert.deepEqual(missing, []);

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-dts-'));
    try {
      const probePath = path.join(tmpDir, 'probe.ts');
      const indexDtsImport = path.join(ROOT_DIR, 'dist', 'index.mjs').replace(/\\/g, '/');
      writeFileSync(
        probePath,
        [
          `import type { HudConfig, ProfileExportBundle, SessionMetrics } from '${indexDtsImport}';`,
          `import { collectSessionMetrics, detectWindowsCmdQuoteHazard, formatStatusLine, isKimiHudStatusLineCommand, mergeRedactedConfigToml, mergeRedactedJsonConfig, PREVIEW_PAYLOAD, REDACTED_SENTINEL, runHudPipeline, validateProfileExportBundle } from '${indexDtsImport}';`,
          'const cfg: Partial<HudConfig> = { preset: "balanced" };',
          'const line: string = formatStatusLine(PREVIEW_PAYLOAD, { config: cfg });',
          'const metrics: SessionMetrics | null = collectSessionMetrics({ kimiHome: "/tmp", sessionId: "s" });',
          'const out: string = runHudPipeline(PREVIEW_PAYLOAD);',
          'const owned: boolean = isKimiHudStatusLineCommand("kimi-hud statusline");',
          'const hazard: string | null = detectWindowsCmdQuoteHazard("kimi-hud statusline");',
          'const sentinel: string = REDACTED_SENTINEL;',
          'const mergedToml: string = mergeRedactedConfigToml("", null);',
          'const mergedJson: string = mergeRedactedJsonConfig("{}", null);',
          'const bundle: ProfileExportBundle = validateProfileExportBundle({ schemaVersion: 1, exportedAt: "2026-01-01T00:00:00Z", files: {} });',
          'void line; void metrics; void out; void owned; void hazard; void sentinel; void mergedToml; void mergedJson; void bundle;',
        ].join('\n'),
        'utf8',
      );
      execFileSync(
        process.execPath,
        [
          TSC_JS,
          '--noEmit',
          '--strict',
          '--module',
          'NodeNext',
          '--moduleResolution',
          'NodeNext',
          '--skipLibCheck',
          probePath,
        ],
        { cwd: ROOT_DIR, encoding: 'utf8', stdio: 'pipe', windowsHide: true },
      );
      assert.ok(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
