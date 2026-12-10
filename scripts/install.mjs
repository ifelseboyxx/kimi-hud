#!/usr/bin/env node
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const NODE_RANGE_LABEL = '^22.20.0 || >=24.0.0';
const NODE_LTS_MAJOR = 22;
const NODE_LTS_MIN_MINOR = 20;
const NODE_CURRENT_MIN_MAJOR = 24;
const ALLOWED_COMMANDS = new Set(['wire', 'unwire', 'on', 'off', 'doctor']);

function assertBootNodeVersion() {
  const parts = process.versions.node.split('.').map((p) => Number.parseInt(p, 10));
  const major = Number.isFinite(parts[0]) ? parts[0] : 0;
  const minor = Number.isFinite(parts[1]) ? parts[1] : 0;
  if (!((major === NODE_LTS_MAJOR && minor >= NODE_LTS_MIN_MINOR) || major >= NODE_CURRENT_MIN_MAJOR)) {
    throw new Error(`Node.js ${NODE_RANGE_LABEL} required (current: v${process.versions.node})`);
  }
}

function printInstallerHelp() {
  process.stdout.write(
    [
      'kimi-hud plugin installer entrypoint (official Kimi Code plugin companion)',
      '',
      'Usage: node scripts/install.mjs <command> [options]',
      '',
      'Commands:',
      '  wire [--force] [--no-shim] [--bin-dir <dir>]    Wire [status_line].command in tui.toml & install CLI shim',
      '  unwire [--purge] [--keep-shim] [--bin-dir <dir>] Restore tui.toml, remove owned shim & sweep transient caches',
      '  on [--force] [--shim] [--bin-dir <dir>]         Re-enable [status_line].command in tui.toml',
      '  off                                             Detach [status_line].command without removing CLI shim or caches',
      '  doctor [--json] [--bin-dir <dir>]               Check Node, plugin registry, tui.toml, hud-config & HUD latency',
      '',
      'Official plugin install/update/removal is managed inside Kimi Code CLI via:',
      '  /plugins install https://github.com/ifelseboyxx/kimi-hud',
      '  /plugins   (interactive menu to update/remove; run unwire first so tui.toml is detached cleanly)',
      '',
    ].join('\n'),
  );
}

try {
  assertBootNodeVersion();
  const args = process.argv.slice(2);
  const sub = args[0];
  if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
    printInstallerHelp();
  } else if (!ALLOWED_COMMANDS.has(sub)) {
    process.stderr.write(`Unknown installer command: ${sub}\nRun "node scripts/install.mjs --help" for usage.\n`);
    process.exitCode = 1;
  } else {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const cliPath = path.join(root, 'dist', 'cli.mjs');
    if (!existsSync(cliPath)) {
      throw new Error("Missing required file: dist/cli.mjs. Run 'pnpm build' first.");
    }
    const mod = await import(pathToFileURL(cliPath).href);
    const code = await mod.runCli(args);
    if (code !== 0) process.exitCode = code;
  }
} catch (err) {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
