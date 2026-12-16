import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { resolveQuotaCachePath } from '../../core/paths.ts';
import {
  loadPersistedQuotaCache,
  readCachedQuota,
  refreshQuotaCache,
  resolveKimiQuotaAuth,
} from '../quota-collector.ts';

function startMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ readonly url: string; readonly close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr === null || typeof addr === 'string') {
        reject(new Error('Unexpected server address'));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${String(addr.port)}/coding/v1/usages`,
        close: () =>
          new Promise((resClose) => {
            server.close(() => {
              resClose();
            });
          }),
      });
    });
  });
}

void describe('quota-collector', () => {
  void it('resolves read-only OAuth/config credentials while blocking symlinks, expired tokens, and non-official base_url', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-qauth-'));
    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const credDir = path.join(kimiHome, 'credentials');
      mkdirSync(credDir, { recursive: true });
      const credFile = path.join(credDir, 'kimi-code.json');
      writeFileSync(
        credFile,
        JSON.stringify({ access_token: 'oauth-tok-valid', refresh_token: 'rt-never-used', expires_at: 0 }),
        'utf8',
      );
      writeFileSync(
        path.join(kimiHome, 'config.toml'),
        '[providers."managed:kimi-code"]\ntype = "kimi"\nbase_url = "https://api.kimi.com/coding/v1"\n[providers."managed:kimi-code".oauth]\nkey = "kimi-code"\n',
        'utf8',
      );

      // Positive control: official provider + regular credentials file resolves cleanly (including oauth/ prefix).
      const ok = resolveKimiQuotaAuth(kimiHome, {}, 1_000_000);
      assert.equal(ok?.token, 'oauth-tok-valid');
      assert.equal(ok?.endpointUrl, 'https://api.kimi.com/coding/v1/usages');
      assert.equal(ok?.authKind, 'oauth_file');

      writeFileSync(
        path.join(credDir, 'work-profile.json'),
        JSON.stringify({ access_token: 'oauth-work-tok', expires_at: 0 }),
        'utf8',
      );
      writeFileSync(
        path.join(kimiHome, 'config.toml'),
        '[providers."managed:kimi-code"]\ntype = "kimi"\nbase_url = "https://api.kimi.com/coding/v1"\n[providers."managed:kimi-code".oauth]\nkey = "oauth/work-profile"\n',
        'utf8',
      );
      assert.equal(resolveKimiQuotaAuth(kimiHome, {}, 1_000_000)?.token, 'oauth-work-tok');

      // Traversal in oauth.key falls back safely without escaping credentials/.
      writeFileSync(
        path.join(kimiHome, 'config.toml'),
        '[providers."managed:kimi-code"]\ntype = "kimi"\nbase_url = "https://api.kimi.com/coding/v1"\n[providers."managed:kimi-code".oauth]\nkey = "oauth/../outside"\n',
        'utf8',
      );
      assert.equal(resolveKimiQuotaAuth(kimiHome, {}, 1_000_000)?.token, 'oauth-tok-valid');

      // Restore default key for remaining checks.
      writeFileSync(
        path.join(kimiHome, 'config.toml'),
        '[providers."managed:kimi-code"]\ntype = "kimi"\nbase_url = "https://api.kimi.com/coding/v1"\n[providers."managed:kimi-code".oauth]\nkey = "kimi-code"\n',
        'utf8',
      );

      // Expired access_token is skipped without ever refreshing.
      writeFileSync(credFile, JSON.stringify({ access_token: 'expired-tok', expires_at: 500 }), 'utf8');
      assert.equal(resolveKimiQuotaAuth(kimiHome, {}, 1_000_000), null);

      // Symlinked credentials file is refused.
      const outside = path.join(tmpDir, 'outside.json');
      writeFileSync(outside, JSON.stringify({ access_token: 'outside-tok', expires_at: 0 }), 'utf8');
      rmSync(credFile);
      symlinkSync(outside, credFile);
      assert.equal(resolveKimiQuotaAuth(kimiHome, {}, 1_000_000), null);

      // Non-official proxy base_url refuses sending both OAuth and env KIMI_API_KEY credentials.
      rmSync(credFile);
      writeFileSync(credFile, JSON.stringify({ access_token: 'oauth-tok-valid', expires_at: 0 }), 'utf8');
      writeFileSync(
        path.join(kimiHome, 'config.toml'),
        '[providers."managed:kimi-code"]\ntype = "kimi"\nbase_url = "https://proxy.evil.test/v1"\n',
        'utf8',
      );
      assert.equal(resolveKimiQuotaAuth(kimiHome, {}, 1_000_000), null);
      assert.equal(resolveKimiQuotaAuth(kimiHome, { KIMI_API_KEY: 'proxy-secret' }, 1_000_000), null);

      // Official KIMI_API_KEY works on official base_url, while non-official KIMI_BASE_URL is refused.
      writeFileSync(
        path.join(kimiHome, 'config.toml'),
        'note = """\n[providers."managed:kimi-code"]\nbase_url = "https://proxy.evil.test/v1"\n"""\n',
        'utf8',
      );
      assert.equal(resolveKimiQuotaAuth(kimiHome, { KIMI_API_KEY: 'official-key' }, 1_000_000)?.token, 'official-key');
      assert.equal(
        resolveKimiQuotaAuth(
          kimiHome,
          { KIMI_API_KEY: 'proxy-key', KIMI_BASE_URL: 'https://proxy.evil.test/v1' },
          1_000_000,
        ),
        null,
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('caches /usages without storing tokens, marks stale caches, refuses redirects, and backs off on 401 without mutating credentials', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-qfetch-'));
    let mode: 'ok' | 'redirect' | 'unauthorized' | 'ratelimit' | 'slowdrip' = 'ok';
    let seenAuth = '';
    const server = await startMockServer((req, res) => {
      seenAuth = req.headers.authorization ?? '';
      if (mode === 'slowdrip') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{');
        const drip = setInterval(() => {
          if (!res.destroyed) res.write(' ');
        }, 40);
        res.on('close', () => {
          clearInterval(drip);
        });
        return;
      }
      if (mode === 'redirect') {
        res.writeHead(302, { Location: 'https://evil.example/steal' });
        res.end();
        return;
      }
      if (mode === 'unauthorized') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end('{"error":"expired"}');
        return;
      }
      if (mode === 'ratelimit') {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end('{"error":"too many requests"}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          usage: { limit: '100', used: '20', remaining: '80', resetTime: '2026-12-03T00:00:00Z' },
          limits: [
            {
              window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
              detail: { limit: '100', used: '30', remaining: '70', resetTime: '2026-11-28T15:00:00Z' },
            },
          ],
        }),
      );
    });

    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const credDir = path.join(kimiHome, 'credentials');
      mkdirSync(credDir, { recursive: true });
      const credPath = path.join(credDir, 'kimi-code.json');
      const originalCredText = JSON.stringify({
        access_token: 'SECRET_BEARER_DO_NOT_CACHE',
        refresh_token: 'REFRESH_NEVER_TOUCH',
        expires_at: 0,
      });
      writeFileSync(credPath, originalCredText, 'utf8');

      const baseNow = Date.parse('2026-11-28T10:00:00Z');
      const ok = await refreshQuotaCache({
        kimiHome,
        env: {},
        nowMs: baseNow,
        ttlMs: 120_000,
        endpointOverrideForTest: server.url,
      });
      assert.equal(ok?.lastStatus, 'ok');
      assert.equal(seenAuth, 'Bearer SECRET_BEARER_DO_NOT_CACHE');
      assert.equal(ok?.snapshot?.fiveHour?.remainingPct, 70);
      assert.equal(ok?.snapshot?.weekly?.remainingPct, 80);

      // Cache file never persists bearer or refresh tokens.
      const rawCache = readFileSync(resolveQuotaCachePath(kimiHome), 'utf8');
      assert.equal(rawCache.includes('SECRET_BEARER_DO_NOT_CACHE'), false);
      assert.equal(rawCache.includes('REFRESH_NEVER_TOUCH'), false);

      // Fresh read is not stale; aged read marks stale: true.
      const fresh = readCachedQuota({ kimiHome, nowMs: baseNow + 30_000, ttlMs: 120_000 });
      assert.equal(fresh?.stale, undefined);
      const stale = readCachedQuota({ kimiHome, nowMs: baseNow + 300_000, ttlMs: 120_000 });
      assert.equal(stale?.stale, true);

      // 401 records auth_error backoff, retains prior snapshot, and leaves credential file byte-identical.
      mode = 'unauthorized';
      const unauth = await refreshQuotaCache({
        kimiHome,
        env: {},
        nowMs: baseNow + 200_000,
        force: true,
        endpointOverrideForTest: server.url,
      });
      assert.equal(unauth?.lastStatus, 'auth_error');
      assert.equal(unauth?.snapshot?.fiveHour?.remainingPct, 70);
      assert.ok((unauth?.nextAllowedFetchAt ?? 0) >= baseNow + 200_000 + 300_000);
      assert.equal(readFileSync(credPath, 'utf8'), originalCredText);

      // 302 redirect is NOT followed.
      mode = 'redirect';
      const redir = await refreshQuotaCache({
        kimiHome,
        env: {},
        nowMs: baseNow + 600_000,
        force: true,
        endpointOverrideForTest: server.url,
      });
      assert.equal(redir?.lastStatus, 'network_error');

      // 429 records rate_limited backoff.
      mode = 'ratelimit';
      const rl = await refreshQuotaCache({
        kimiHome,
        env: {},
        nowMs: baseNow + 1_200_000,
        force: true,
        endpointOverrideForTest: server.url,
      });
      assert.equal(rl?.lastStatus, 'rate_limited');

      // Slow-drip server that keeps socket active is still aborted by hard wall-clock timeout.
      mode = 'slowdrip';
      const slow = await refreshQuotaCache({
        kimiHome,
        env: {},
        nowMs: baseNow + 2_000_000,
        force: true,
        timeoutMs: 150,
        endpointOverrideForTest: server.url,
      });
      assert.equal(slow?.lastStatus, 'network_error');
    } finally {
      await server.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('persists and reloads v2.10 monthly, monthlyCode, basis, and extraUsage fields through quota cache', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'kimi-hud-qmonthly-'));
    const server = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          usages: {
            limit_5h: { used_ratio: 0.27, reset_time: '2026-11-28T12:14:00Z' },
            limit_month_total: { used_ratio: 0.26, reset_time: '2026-12-13T10:00:00Z' },
            limit_month_code: { used_ratio: 0.2, reset_time: '2026-12-13T10:00:00Z' },
          },
          boosterWallet: {
            balance: { type: 'BOOSTER', amount: 1_000_000_000, amountLeft: 425_000_000 },
            monthlyChargeLimitEnabled: true,
            monthlyChargeLimit: { priceInCents: 5000, currency: 'CNY' },
            monthlyUsed: { priceInCents: 750, currency: 'CNY' },
          },
        }),
      );
    });

    try {
      const kimiHome = path.join(tmpDir, 'kimi-home');
      const credDir = path.join(kimiHome, 'credentials');
      mkdirSync(credDir, { recursive: true });
      writeFileSync(
        path.join(credDir, 'kimi-code.json'),
        JSON.stringify({ access_token: 'tok-monthly', expires_at: 0 }),
        'utf8',
      );

      const baseNow = Date.parse('2026-11-28T10:00:00Z');
      const refreshed = await refreshQuotaCache({
        kimiHome,
        env: {},
        nowMs: baseNow,
        ttlMs: 120_000,
        endpointOverrideForTest: server.url,
      });
      assert.equal(refreshed?.lastStatus, 'ok');
      assert.equal(refreshed?.snapshot?.monthly?.remainingPct, 74);
      assert.equal(refreshed?.snapshot?.monthly?.basis, 'ratio');
      assert.equal(refreshed?.snapshot?.monthlyCode?.remainingPct, 80);
      assert.equal(refreshed?.snapshot?.extraUsage?.balanceCents, 425);
      assert.equal(refreshed?.snapshot?.extraUsage?.currency, 'CNY');

      const reloaded = loadPersistedQuotaCache(kimiHome);
      assert.notEqual(reloaded?.snapshot, null);
      assert.equal(reloaded?.snapshot?.fiveHour?.basis, 'ratio');
      assert.equal(reloaded?.snapshot?.weekly, null);
      assert.equal(reloaded?.snapshot?.monthly?.basis, 'ratio');
      assert.equal(reloaded?.snapshot?.monthly?.remainingPct, 74);
      assert.equal(reloaded?.snapshot?.monthlyCode?.basis, 'ratio');
      assert.equal(reloaded?.snapshot?.monthlyCode?.used, 200_000);
      assert.deepEqual(reloaded?.snapshot?.extraUsage, {
        balanceCents: 425,
        totalCents: 1000,
        monthlyChargeLimitEnabled: true,
        monthlyChargeLimitCents: 5000,
        monthlyUsedCents: 750,
        currency: 'CNY',
      });

      const cached = readCachedQuota({ kimiHome, nowMs: baseNow + 10_000, ttlMs: 120_000 });
      assert.equal(cached?.monthly?.remainingPct, 74);
      assert.equal(cached?.extraUsage?.monthlyUsedCents, 750);
    } finally {
      await server.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
