import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const RENDER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IMPORT_SPEC_RE = /(?:import|export)\s+(?:type\s+)?[\s\S]*?\bfrom\s+['"]([^'"]+)['"]/g;
const FORBIDDEN_BUILTINS: ReadonlySet<string> = new Set(['node:fs', 'fs', 'node:child_process', 'child_process']);

function collectRuntimeImports(filePath: string): readonly string[] {
  const content = readFileSync(filePath, 'utf8');
  const specs: string[] = [];
  for (const match of content.matchAll(IMPORT_SPEC_RE)) {
    const rawStmt = match[0];
    const spec = match[1];
    if (spec === undefined) continue;
    if (/^(?:import|export)\s+type\b/.test(rawStmt)) continue;
    specs.push(spec);
  }
  return specs;
}

void describe('render layer transitive purity invariant', () => {
  void it('forbids fs, child_process, and collector imports transitively across all src/render/*.ts files', () => {
    const queue = readdirSync(RENDER_DIR)
      .filter((name) => name.endsWith('.ts'))
      .map((name) => path.join(RENDER_DIR, name));
    assert.ok(queue.length >= 4);

    const visited = new Set<string>();
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined || visited.has(current)) continue;
      visited.add(current);

      for (const spec of collectRuntimeImports(current)) {
        assert.equal(
          FORBIDDEN_BUILTINS.has(spec),
          false,
          `${path.relative(RENDER_DIR, current)} transitively imports forbidden built-in "${spec}"`,
        );
        if (!spec.startsWith('.')) continue;
        const resolved = path.resolve(path.dirname(current), spec);
        assert.equal(
          resolved.includes(`${path.sep}collectors${path.sep}`),
          false,
          `${path.relative(RENDER_DIR, current)} transitively imports collector "${spec}"`,
        );
        if (existsSync(resolved)) {
          queue.push(resolved);
        }
      }
    }
  });
});
