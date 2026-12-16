import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_DIST = path.join(ROOT_DIR, 'dist', 'cli.mjs');

function runCliProc(
  args: readonly string[],
  envOverrides: Record<string, string>,
): { readonly status: number; readonly stdout: string; readonly stderr: string } {
  const res = spawnSync(process.execPath, [CLI_DIST, ...args], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', ...envOverrides },
    timeout: 5_000,
    windowsHide: true,
  });
  return { status: res.status ?? 1, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function withTempKimiHome(
  fn: (ctx: { readonly kimiHome: string; readonly cacheDir: string; readonly env: Record<string, string> }) => void,
): void {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-cli-qc-'));
  try {
    const homeDir = path.join(tmp, 'home');
    const kimiHome = path.join(homeDir, '.kimi-code');
    const cacheDir = path.join(kimiHome, 'cache');
    mkdirSync(cacheDir, { recursive: true });
    fn({
      kimiHome,
      cacheDir,
      env: { HOME: homeDir, USERPROFILE: homeDir, KIMI_CODE_HOME: kimiHome },
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function writeQuotaCache(cacheDir: string, snapshot: Record<string, unknown>, freshNow: number): void {
  writeFileSync(
    path.join(cacheDir, 'kimi_hud_quota.json'),
    JSON.stringify({
      version: 1,
      snapshot,
      fetchedAt: freshNow,
      nextAllowedFetchAt: freshNow + 600_000,
      consecutiveFailures: 0,
      lastStatus: 'ok',
    }),
    'utf8',
  );
}

void describe('CLI monthly quota and compactions commands', () => {
  void it('persists --disable compactions in hud-config.json', () => {
    withTempKimiHome(({ kimiHome, env }) => {
      const disableRes = runCliProc(['configure', '--disable', 'compactions'], env);
      assert.equal(disableRes.status, 0, disableRes.stderr);
      const cfg = JSON.parse(readFileSync(path.join(kimiHome, 'hud-config.json'), 'utf8')) as {
        disabledSegments: string[];
      };
      assert.ok(cfg.disabledSegments.includes('compactions'));
    });
  });

  void it('prints 5h/1m windows in refresh-quota and documents 5h / 7d / 1m in --help', () => {
    withTempKimiHome(({ cacheDir, env }) => {
      const freshNow = Date.now();
      writeQuotaCache(
        cacheDir,
        {
          fiveHour: {
            limit: 1_000_000,
            used: 270_000,
            remaining: 730_000,
            remainingPct: 73,
            resetAtMs: freshNow + 7_200_000,
            basis: 'ratio',
          },
          weekly: null,
          monthly: {
            limit: 1_000_000,
            used: 260_000,
            remaining: 740_000,
            remainingPct: 74,
            resetAtMs: freshNow + 15 * 24 * 3_600_000,
            basis: 'ratio',
          },
          monthlyCode: {
            limit: 1_000_000,
            used: 200_000,
            remaining: 800_000,
            remainingPct: 80,
            resetAtMs: freshNow + 15 * 24 * 3_600_000,
            basis: 'ratio',
          },
          extraUsage: null,
          collectedAt: freshNow,
          source: 'api',
        },
        freshNow,
      );
      const refreshRes = runCliProc(['refresh-quota'], env);
      assert.equal(refreshRes.status, 0, refreshRes.stderr);
      assert.ok(refreshRes.stdout.includes('5h 73%'));
      assert.ok(refreshRes.stdout.includes('1m 74%'));

      const helpRes = runCliProc(['--help'], env);
      assert.equal(helpRes.status, 0);
      assert.ok(helpRes.stdout.includes('5h / 7d / 1m'));
    });
  });

  void it('prints Extra Usage fallback when no standard windows exist and rejects poisoned cache currency', () => {
    withTempKimiHome(({ cacheDir, env }) => {
      const freshNow = Date.now();
      writeQuotaCache(
        cacheDir,
        {
          fiveHour: null,
          weekly: null,
          monthly: null,
          monthlyCode: null,
          extraUsage: {
            balanceCents: 250,
            totalCents: 500,
            monthlyChargeLimitEnabled: false,
            monthlyChargeLimitCents: 0,
            monthlyUsedCents: 100,
            currency: 'USD',
          },
          collectedAt: freshNow,
          source: 'api',
        },
        freshNow,
      );
      const validExtraRes = runCliProc(['refresh-quota'], env);
      assert.equal(validExtraRes.status, 0, validExtraRes.stderr);
      assert.equal(validExtraRes.stdout.trim(), 'Quota (ok): Extra $2.50');

      writeQuotaCache(
        cacheDir,
        {
          fiveHour: null,
          weekly: null,
          monthly: null,
          monthlyCode: null,
          extraUsage: {
            balanceCents: 250,
            totalCents: 500,
            monthlyChargeLimitEnabled: false,
            monthlyChargeLimitCents: 0,
            monthlyUsedCents: 100,
            currency: '\u001b]0;pwn\u0007\nINJECT',
          },
          collectedAt: freshNow,
          source: 'api',
        },
        freshNow,
      );
      const poisonedRes = runCliProc(['refresh-quota'], env);
      assert.equal(poisonedRes.status, 0, poisonedRes.stderr);
      assert.ok(!poisonedRes.stdout.includes('\u001b'));
      assert.ok(!poisonedRes.stdout.includes('INJECT'));
    });
  });

  void it('prints monthlyCode summary in refresh-quota when only monthlyCode is cached', () => {
    withTempKimiHome(({ cacheDir, env }) => {
      const freshNow = Date.now();
      writeQuotaCache(
        cacheDir,
        {
          fiveHour: null,
          weekly: null,
          monthly: null,
          monthlyCode: {
            limit: 1_000_000,
            used: 250_000,
            remaining: 750_000,
            remainingPct: 75,
            resetAtMs: null,
            basis: 'ratio',
          },
          extraUsage: null,
          collectedAt: freshNow,
          source: 'api',
        },
        freshNow,
      );
      const res = runCliProc(['refresh-quota'], env);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.stdout.trim(), 'Quota (ok): code 75%');
    });
  });
});
