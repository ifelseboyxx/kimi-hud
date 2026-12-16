#!/usr/bin/env node
import { runConfigureCommand } from './cli/configure-cmd.ts';
import { runDoctorCommand } from './cli/doctor-cmd.ts';
import { runInspectCommand } from './cli/inspect-cmd.ts';
import { runExportProfileCommand, runImportProfileCommand } from './cli/profile-cmd.ts';
import { runWatchCommand } from './cli/watch-cmd.ts';
import { runUnwireCommand, runWireCommand } from './cli/wire-cmd.ts';
import { refreshQuotaCache } from './collectors/quota-collector.ts';
import { isMainEntry } from './core/fs-utils.ts';
import { loadHudConfigReadOnly } from './core/hud-config-io.ts';
import { resolveHudConfigPath, resolveKimiHome, resolveTuiConfigPath } from './core/paths.ts';
import {
  formatExtraUsageAmount,
  formatQuotaRemainingPct,
  formatResetCountdown,
  listQuotaWindows,
} from './core/quota.ts';
import { renderStatusLine, resolveColorMode, runHudFromStdin } from './hud-pipeline.ts';
import { createPreviewQuota, PREVIEW_PAYLOAD } from './render/format-statusline.ts';

const VERSION = '0.4.0';

function printHelp(env: NodeJS.ProcessEnv = process.env): void {
  const kimiHome = resolveKimiHome(env);
  const tuiPath = resolveTuiConfigPath(kimiHome);
  const text = [
    `kimi-hud v${VERSION} — Terminal HUD statusline, wire.jsonl inspector & watch panel for Kimi Code CLI`,
    '',
    'Usage:',
    '  kimi-hud [inspect|snapshot] [-p|--popup] [--json|--md] [--section <list>] [--session <id>] [--list] [--keybindings [term]]',
    '  kimi-hud preview [--no-color] [--context]     Render sample single-line HUD offline',
    '  kimi-hud statusline                           Read Kimi Code StatusLinePayload JSON from stdin',
    '  kimi-hud watch [--preset <p>] [--once] [--pane [term]]  Live multi-line companion watch pane',
    '  kimi-hud configure [-i] [--preset <p>] [--currency <usd|cny|both>] [--quota <on|off>] [--quota-ttl <sec>] [--show] [--reset]',
    '  kimi-hud refresh-quota [--force]                          Refresh cached Kimi Code plan quota (5h / 7d / 1m) from /usages',
    '  kimi-hud wire [--force] [--no-shim] [--bin-dir <dir>]     Wire [status_line].command in tui.toml & install CLI shim',
    '  kimi-hud on | off | unwire [--purge] [--keep-shim]        Toggle or cleanly unwire & sweep caches (--purge removes hud-config.json)',
    '  kimi-hud doctor [--json] [--bin-dir <dir>]                Validate runtime, plugin registry, tui.toml, hud-config & latency',
    '  kimi-hud export-profile [--out <file>]        Export sanitized profile bundle (never touches credentials/)',
    '  kimi-hud import-profile <file> [--dry-run]    Import sanitized profile bundle while preserving local secrets',
    '  kimi-hud --version | -v                       Show version',
    '  kimi-hud --help | -h                          Show this help',
    '',
    `Kimi Code home: ${kimiHome}`,
    `TUI config:     ${tuiPath}`,
    '',
  ].join('\n');
  process.stdout.write(text);
}

const INSPECT_LEADING_FLAGS: ReadonlySet<string> = new Set([
  '-p',
  '--popup',
  '--json',
  '--markdown',
  '--md',
  '--list',
  '--section',
  '--sections',
  '--session',
  '-s',
  '--cwd',
  '--keybindings',
  '--no-color',
]);

export async function runCli(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const cmd = argv[0];
  if (cmd === undefined) {
    return runInspectCommand([], env);
  }
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
    printHelp(env);
    return 0;
  }
  if (cmd === '--version' || cmd === '-v') {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (cmd === 'preview') {
    let noColor = false;
    let includeContext = false;
    for (const arg of argv.slice(1)) {
      if (arg === '--no-color') noColor = true;
      else if (arg === '--context') includeContext = true;
      else {
        process.stderr.write(`Unknown flag for preview: ${arg}\n`);
        return 1;
      }
    }
    const colorMode = noColor ? 'none' : resolveColorMode(env);
    const line = renderStatusLine(PREVIEW_PAYLOAD, {
      color: colorMode !== 'none',
      colorMode,
      includeContext,
      quota: createPreviewQuota(),
    });
    process.stdout.write(`${line}\n`);
    return 0;
  }
  if (cmd === 'refresh-quota') {
    const rest = argv.slice(1);
    let force = false;
    for (const arg of rest) {
      if (arg === '--force' || arg === '-f') force = true;
      else {
        process.stderr.write(`Unknown flag for refresh-quota: ${arg}\n`);
        return 1;
      }
    }
    const kimiHome = resolveKimiHome(env);
    const config = loadHudConfigReadOnly(resolveHudConfigPath(kimiHome));
    if (!config.quotaPolling && !force) {
      process.stdout.write(
        'Quota polling is disabled in hud-config.json (pass --force or enable via configure --quota on).\n',
      );
      return 0;
    }
    const result = await refreshQuotaCache({ kimiHome, env, ttlMs: config.quotaCacheTtlMs, force });
    if (result?.snapshot !== null && result?.snapshot !== undefined) {
      const parts = listQuotaWindows(result.snapshot).map((item) => {
        const cd = formatResetCountdown(item.window.resetAtMs);
        return `${item.label} ${formatQuotaRemainingPct(item.window)}${cd !== null ? ` (${cd})` : ''}`;
      });
      if (parts.length === 0) {
        const monthlyCode = result.snapshot.monthlyCode ?? null;
        if (monthlyCode !== null) {
          const cd = formatResetCountdown(monthlyCode.resetAtMs);
          parts.push(`code ${formatQuotaRemainingPct(monthlyCode)}${cd !== null ? ` (${cd})` : ''}`);
        }
        const extra = result.snapshot.extraUsage ?? null;
        if (extra !== null) {
          parts.push(`Extra ${formatExtraUsageAmount(extra.balanceCents, extra.currency)}`);
        }
      }
      if (parts.length > 0) {
        process.stdout.write(`Quota (${result.lastStatus}): ${parts.join(' · ')}\n`);
      } else {
        process.stdout.write(`Quota refresh status: ${result.lastStatus}\n`);
      }
    } else {
      process.stdout.write(`Quota refresh status: ${result?.lastStatus ?? 'skipped'}\n`);
    }
    return 0;
  }
  if (cmd === 'statusline') {
    await runHudFromStdin(env);
    return 0;
  }
  if (cmd === 'inspect' || cmd === 'snapshot') {
    return runInspectCommand(argv.slice(1), env);
  }
  if (INSPECT_LEADING_FLAGS.has(cmd)) {
    return runInspectCommand(argv, env);
  }
  if (cmd === 'watch') {
    return runWatchCommand(argv.slice(1), env);
  }
  if (cmd === 'configure' || cmd === 'config') {
    return runConfigureCommand(argv.slice(1), env);
  }
  if (cmd === 'wire') {
    return runWireCommand(argv.slice(1), { mode: 'wire', env });
  }
  if (cmd === 'on') {
    return runWireCommand(argv.slice(1), { mode: 'on', env });
  }
  if (cmd === 'off') {
    return runUnwireCommand(argv.slice(1), { mode: 'off', env });
  }
  if (cmd === 'unwire') {
    return runUnwireCommand(argv.slice(1), { mode: 'unwire', env });
  }
  if (cmd === 'doctor') {
    return runDoctorCommand(argv.slice(1), env);
  }
  if (cmd === 'export-profile') {
    return runExportProfileCommand(argv.slice(1), env);
  }
  if (cmd === 'import-profile') {
    return runImportProfileCommand(argv.slice(1), env);
  }

  process.stderr.write(`Unknown command: ${cmd}\nRun "kimi-hud --help" for usage.\n`);
  return 1;
}

if (isMainEntry(import.meta.url)) {
  void runCli(process.argv.slice(2)).then((code) => {
    if (code !== 0) process.exitCode = code;
  });
}
