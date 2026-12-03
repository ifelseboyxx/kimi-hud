import { readFileStrictUtf8Sync } from '../core/fs-utils.ts';
import { resolveKimiConfigPath } from '../core/paths.ts';
import { resolveThinkingEffortFromConfigToml } from '../core/thinking-config.ts';

const MAX_CONFIG_TOML_BYTES = 1024 * 1024;

export interface ReadConfiguredThinkingOptions {
  readonly kimiHome: string;
  readonly model?: string | null;
  readonly modelAlias?: string | null;
  readonly env?: NodeJS.ProcessEnv;
}

export function readConfiguredThinkingEffort(options: ReadConfiguredThinkingOptions): string | null {
  let raw: string | null = null;
  try {
    raw = readFileStrictUtf8Sync(resolveKimiConfigPath(options.kimiHome), {
      refuseSymlink: true,
      maxBytes: MAX_CONFIG_TOML_BYTES,
    });
  } catch {
    raw = null;
  }

  const envEffort = options.env?.KIMI_MODEL_THINKING_EFFORT;
  if (raw === null && (envEffort === undefined || envEffort.trim().length === 0)) {
    return null;
  }

  return resolveThinkingEffortFromConfigToml(raw ?? '', {
    model: options.model,
    modelAlias: options.modelAlias,
    envEffort,
  });
}
