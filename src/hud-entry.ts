#!/usr/bin/env node
import { isMainEntry } from './core/fs-utils.ts';
import { runHudFromStdin } from './hud-pipeline.ts';

export {
  parseKimiStatusLinePayload,
  renderStatusLine,
  runHudFromStdin,
  runHudPipeline,
  shouldUseColor,
} from './hud-pipeline.ts';

if (isMainEntry(import.meta.url)) {
  runHudFromStdin().catch(() => {
    // Degrade gracefully so Kimi Code falls back cleanly without breaking the TUI footer.
  });
}
