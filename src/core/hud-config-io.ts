import type { HudConfig } from '../types.ts';
import { readFileStrictUtf8Sync, writeFileAtomicSync } from './fs-utils.ts';
import { isPlainObject } from './guards.ts';
import { DEFAULT_HUD_CONFIG, normalizeHudConfig, validateHudConfigStrict } from './hud-config.ts';

export function loadHudConfigReadOnly(configPath: string): HudConfig {
  try {
    const raw = readFileStrictUtf8Sync(configPath, { refuseSymlink: true, maxBytes: 256 * 1024 });
    if (raw === null) return DEFAULT_HUD_CONFIG;
    const parsed: unknown = JSON.parse(raw);
    return normalizeHudConfig(parsed);
  } catch {
    return DEFAULT_HUD_CONFIG;
  }
}

export function loadHudConfigStrict(configPath: string): { readonly exists: boolean; readonly config: HudConfig } {
  const raw = readFileStrictUtf8Sync(configPath, { refuseSymlink: true, maxBytes: 256 * 1024 });
  if (raw === null) {
    return { exists: false, config: DEFAULT_HUD_CONFIG };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in ${configPath}: ${msg}`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Expected JSON object in ${configPath}`);
  }
  return { exists: true, config: validateHudConfigStrict(parsed) };
}

export function saveHudConfigStrict(configPath: string, config: HudConfig): void {
  const normalized = normalizeHudConfig(config);
  writeFileAtomicSync(configPath, `${JSON.stringify(normalized, null, 2)}\n`, { mode: 0o600 });
}
