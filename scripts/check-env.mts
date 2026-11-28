import { isMainEntry } from '../src/core/fs-utils.ts';
import { isSupportedNodeVersion, NODE_RANGE_LABEL } from '../src/core/guards.ts';

export function checkRuntimeEnvironment(): string[] {
  const errors: string[] = [];
  if (!isSupportedNodeVersion(process.versions.node)) {
    errors.push(`Node ${process.versions.node} does not satisfy ${NODE_RANGE_LABEL}`);
  }

  const ua = process.env.npm_config_user_agent ?? '';
  if (ua !== '' && !ua.startsWith('pnpm/')) {
    errors.push(`This repository requires pnpm (detected ${ua.split(' ')[0] ?? ua}); run pnpm install instead`);
  }
  return errors;
}

if (isMainEntry(import.meta.url)) {
  const errors = checkRuntimeEnvironment();
  if (errors.length > 0) {
    for (const err of errors) process.stderr.write(`[FAIL] ${err}\n`);
    process.exit(1);
  }
  process.stdout.write(`[OK] Environment check passed (Node ${process.versions.node})\n`);
}
