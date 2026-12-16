import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { loadPersistedQuotaCache, resolveKimiQuotaAuth } from '../collectors/quota-collector.ts';
import { lstatIfPresentSync, readFileStrictUtf8Sync, statIfPresentSync } from '../core/fs-utils.ts';
import {
  isPlainObject,
  isSupportedNodeVersion,
  NODE_RANGE_LABEL,
  nonEmptyStr,
  stripUnsafeKeys,
} from '../core/guards.ts';
import { loadHudConfigStrict } from '../core/hud-config-io.ts';
import {
  resolveHudConfigPath,
  resolveKimiHome,
  resolveManagedShimPaths,
  resolvePluginsInstalledPath,
  resolvePosixShimPath,
  resolveSessionIndexPath,
  resolveTuiConfigPath,
  resolveWindowsCliShimDir,
} from '../core/paths.ts';
import {
  detectWindowsCmdQuoteHazard,
  inspectTuiTomlStatusLine,
  isKimiHudStatusLineCommand,
} from '../core/toml-statusline.ts';
import { PREVIEW_PAYLOAD } from '../render/format-statusline.ts';
import type { DoctorCheckResult } from '../types.ts';
import { resolveDistBundlePaths } from './wire-cmd.ts';

export async function runDoctorCommand(args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  let json = false;
  let customBinDir: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === '--json') json = true;
    else if (arg === '--bin-dir') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        process.stderr.write('Missing value for --bin-dir\n');
        return 1;
      }
      customBinDir = next;
      i += 1;
    } else {
      process.stderr.write(`Unknown flag for doctor: ${arg}\n`);
      return 1;
    }
  }

  const checks: DoctorCheckResult[] = [];
  const kimiHome = resolveKimiHome(env);
  const bundles = resolveDistBundlePaths();
  const expectedShimPaths = resolveManagedShimPaths(env, customBinDir);

  const nodeOk = isSupportedNodeVersion(process.version);
  checks.push({
    id: 'node-version',
    label: 'Node.js runtime',
    status: nodeOk ? 'pass' : 'fail',
    detail: `${process.version} (required ${NODE_RANGE_LABEL})`,
  });

  const hudExists = existsSync(bundles.hudPath);
  const cliExists = existsSync(bundles.cliPath);
  checks.push({
    id: 'bundles',
    label: 'Standalone dist bundles',
    status: hudExists && cliExists ? 'pass' : 'fail',
    detail: hudExists && cliExists ? bundles.hudPath : `Missing bundle under ${path.dirname(bundles.hudPath)}`,
  });

  const homeStat = statIfPresentSync(kimiHome);
  checks.push({
    id: 'kimi-home',
    label: 'Kimi Code home',
    status: homeStat?.isDirectory() ? 'pass' : 'warn',
    detail: homeStat?.isDirectory() ? kimiHome : `${kimiHome} (directory not yet created)`,
  });

  const tuiPath = resolveTuiConfigPath(kimiHome);
  try {
    const tuiText = readFileStrictUtf8Sync(tuiPath, { refuseSymlink: true, maxBytes: 1024 * 1024 });
    if (tuiText === null) {
      checks.push({
        id: 'tui-toml',
        label: 'tui.toml [status_line]',
        status: 'warn',
        detail: `${tuiPath} not found (not wired)`,
      });
    } else {
      const inspected = inspectTuiTomlStatusLine(tuiText);
      if (!inspected.valid) {
        checks.push({
          id: 'tui-toml',
          label: 'tui.toml [status_line]',
          status: 'fail',
          detail: inspected.error ?? 'Invalid TOML',
        });
      } else if (inspected.state.command === null) {
        checks.push({
          id: 'tui-toml',
          label: 'tui.toml [status_line]',
          status: 'warn',
          detail: 'Valid TOML, [status_line].command not set',
        });
      } else {
        const owned = isKimiHudStatusLineCommand(inspected.state.command, bundles.hudPath, expectedShimPaths);
        const winHazard = detectWindowsCmdQuoteHazard(inspected.state.command);
        if (winHazard !== null) {
          checks.push({ id: 'tui-toml', label: 'tui.toml [status_line]', status: 'warn', detail: winHazard });
        } else {
          checks.push({
            id: 'tui-toml',
            label: 'tui.toml [status_line]',
            status: owned ? 'pass' : 'warn',
            detail: owned
              ? `Owned by kimi-hud (${inspected.state.command})`
              : `Third-party command (${inspected.state.command})`,
          });
        }
      }
    }
  } catch (err: unknown) {
    checks.push({
      id: 'tui-toml',
      label: 'tui.toml [status_line]',
      status: 'fail',
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  const hudCfgPath = resolveHudConfigPath(kimiHome);
  let quotaPollingEnabled = true;
  try {
    const cfg = loadHudConfigStrict(hudCfgPath);
    quotaPollingEnabled = cfg.config.quotaPolling;
    checks.push({
      id: 'hud-config',
      label: 'hud-config.json',
      status: 'pass',
      detail: cfg.exists
        ? `preset=${cfg.config.preset}, currency=${cfg.config.costCurrency}, quota=${cfg.config.quotaPolling ? 'on' : 'off'}`
        : 'Using built-in defaults',
    });
  } catch (err: unknown) {
    checks.push({
      id: 'hud-config',
      label: 'hud-config.json',
      status: 'fail',
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  const quotaAuth = resolveKimiQuotaAuth(kimiHome, env);
  const quotaCache = loadPersistedQuotaCache(kimiHome);
  checks.push({
    id: 'plan-quota',
    label: 'Plan quota (5h / 7d / 1m)',
    status: !quotaPollingEnabled ? 'pass' : quotaAuth !== null ? 'pass' : 'warn',
    detail: !quotaPollingEnabled
      ? 'Disabled in hud-config.json (pure offline mode; enable via configure --quota on)'
      : quotaAuth !== null
        ? `Enabled (${quotaAuth.authKind}, cache=${quotaCache?.lastStatus ?? 'pending'})`
        : `Enabled, no active official Kimi token detected (cache=${quotaCache?.lastStatus ?? 'none'}; run "kimi login" or set KIMI_API_KEY)`,
  });

  const idxPath = resolveSessionIndexPath(kimiHome);
  const idxLst = lstatIfPresentSync(idxPath);
  if (idxLst === null) {
    checks.push({
      id: 'session-index',
      label: 'session_index.jsonl',
      status: 'warn',
      detail: 'Not found yet (no Kimi Code sessions)',
    });
  } else if (idxLst.isSymbolicLink() || !idxLst.isFile()) {
    checks.push({
      id: 'session-index',
      label: 'session_index.jsonl',
      status: 'fail',
      detail: 'Refused symlink or non-regular file',
    });
  } else {
    checks.push({
      id: 'session-index',
      label: 'session_index.jsonl',
      status: 'pass',
      detail: `${String(idxLst.size)} bytes`,
    });
  }

  const pluginsPath = resolvePluginsInstalledPath(kimiHome);
  try {
    const pluginsRaw = readFileStrictUtf8Sync(pluginsPath, { refuseSymlink: true, maxBytes: 1024 * 1024 });
    if (pluginsRaw === null) {
      checks.push({
        id: 'official-plugin',
        label: 'Kimi Code plugin registry',
        status: 'warn',
        detail: `${pluginsPath} not found (install in Kimi Code via /plugins install https://github.com/ifelseboyxx/kimi-hud)`,
      });
    } else {
      const parsed: unknown = JSON.parse(pluginsRaw);
      const clean = isPlainObject(parsed) ? stripUnsafeKeys(parsed) : null;
      const list = Array.isArray(clean?.plugins) ? clean.plugins : null;
      if (list === null) {
        checks.push({
          id: 'official-plugin',
          label: 'Kimi Code plugin registry',
          status: 'fail',
          detail: `Invalid plugins array in ${pluginsPath}`,
        });
      } else {
        const entry = list.find((item) => isPlainObject(item) && stripUnsafeKeys(item).id === 'kimi-hud');
        if (!isPlainObject(entry)) {
          checks.push({
            id: 'official-plugin',
            label: 'Kimi Code plugin registry',
            status: 'warn',
            detail:
              'Not registered in plugins/installed.json (install in Kimi Code via /plugins install https://github.com/ifelseboyxx/kimi-hud)',
          });
        } else {
          const rec = stripUnsafeKeys(entry);
          const enabled = rec.enabled === true;
          const root = nonEmptyStr(rec.root) ?? '(unknown root)';
          checks.push({
            id: 'official-plugin',
            label: 'Kimi Code plugin registry',
            status: enabled ? 'pass' : 'warn',
            detail: enabled
              ? `Registered & enabled at ${root}`
              : `Registered at ${root} (currently disabled in Kimi Code /plugins; note: tui.toml [status_line] is controlled separately)`,
          });
        }
      }
    }
  } catch (err: unknown) {
    checks.push({
      id: 'official-plugin',
      label: 'Kimi Code plugin registry',
      status: 'fail',
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  const shimPath =
    process.platform === 'win32'
      ? path.join(resolveWindowsCliShimDir(env, customBinDir), 'kimi-hud.cmd')
      : resolvePosixShimPath(env, customBinDir);
  const shimLst = lstatIfPresentSync(shimPath);
  checks.push({
    id: 'cli-shim',
    label: 'CLI shim',
    status: shimLst !== null && !shimLst.isSymbolicLink() && shimLst.isFile() ? 'pass' : 'warn',
    detail: shimLst !== null ? shimPath : `${shimPath} not installed (run "kimi-hud wire")`,
  });

  if (hudExists) {
    const start = Date.now();
    try {
      const out = execFileSync(process.execPath, [bundles.hudPath], {
        input: JSON.stringify(PREVIEW_PAYLOAD),
        encoding: 'utf8',
        env: { ...env, KIMI_CODE_HOME: kimiHome, NO_COLOR: '1', KIMI_HUD_NO_CACHE_WRITE: '1' },
        timeout: 2_000,
        windowsHide: true,
      });
      const elapsedMs = Date.now() - start;
      const lines = out.replace(/\r?\n$/, '').split(/\r?\n/);
      const singleLine = lines.length === 1 && (lines[0]?.length ?? 0) > 0;
      checks.push({
        id: 'hud-smoke',
        label: 'HUD stdin smoke & latency',
        status: !singleLine || elapsedMs >= 300 ? 'fail' : elapsedMs >= 150 ? 'warn' : 'pass',
        detail: singleLine
          ? `1 line in ${String(elapsedMs)}ms (host limit 300ms)`
          : `Unexpected output (${String(lines.length)} lines)`,
      });
    } catch (err: unknown) {
      checks.push({
        id: 'hud-smoke',
        label: 'HUD stdin smoke & latency',
        status: 'fail',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const hasFail = checks.some((c) => c.status === 'fail');
  if (json) {
    process.stdout.write(`${JSON.stringify({ ok: !hasFail, checks }, null, 2)}\n`);
  } else {
    for (const c of checks) {
      const tag = c.status === 'pass' ? '[PASS]' : c.status === 'warn' ? '[WARN]' : '[FAIL]';
      process.stdout.write(`${tag} ${c.label}: ${c.detail}\n`);
    }
  }
  return hasFail ? 1 : 0;
}
