import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  mergeRedactedConfigToml,
  mergeRedactedJsonConfig,
  REDACTED_SENTINEL,
  sanitizeConfigToml,
  sanitizeMcpJson,
  validateProfileExportBundle,
} from '../profile-sanitizer.ts';

void describe('profile-sanitizer', () => {
  void it('redacts api_key, custom_headers, and URL credentials in config.toml and preserves local secrets on merge', () => {
    const rawToml = [
      'default_model = "kimi-code/k3.1-pro"',
      '',
      '[providers.moonshot]',
      'base_url = "https://user:pass@api.moonshot.cn/v1?api_key=leak123"',
      'api_key = "sk-live-secret-999"',
      '',
      '[providers.moonshot.custom_headers]',
      'Authorization = "Bearer super-secret"',
      '',
    ].join('\n');

    const { sanitized, redacted } = sanitizeConfigToml(rawToml);
    assert.equal(sanitized.includes('sk-live-secret-999'), false);
    assert.equal(sanitized.includes('super-secret'), false);
    assert.equal(sanitized.includes('user:pass'), false);
    assert.equal(sanitized.includes('leak123'), false);
    assert.ok(sanitized.includes(REDACTED_SENTINEL));
    assert.ok(redacted.length >= 3);

    const localToml = ['[providers.moonshot]', 'api_key = "sk-local-keep"', ''].join('\n');
    const merged = mergeRedactedConfigToml(sanitized, localToml);
    assert.ok(merged.includes('api_key = "sk-local-keep"'));
  });

  void it('redacts dotted TOML keys, nested inline tables, multiline secrets, compound secret_key, and MCP --env/KEY=VAL args while preserving multiline local secrets', () => {
    const rawToml = [
      'providers.demo.api_key = "sk-dotted-secret"',
      'providers.demo.custom_headers = { Authorization = "Bearer src-hdr", X-Custom = "val" }',
      'providers = { nested = { secret_key = "sk-nested-inline", custom_headers = { X-Auth = "nested-hdr" } } }',
      '[providers.multi]',
      'api_key = """',
      'line-1-secret',
      'line-2-secret',
      '"""',
      '',
    ].join('\n');

    const { sanitized } = sanitizeConfigToml(rawToml);
    assert.equal(sanitized.includes('sk-dotted-secret'), false);
    assert.equal(sanitized.includes('src-hdr'), false);
    assert.equal(sanitized.includes('sk-nested-inline'), false);
    assert.equal(sanitized.includes('nested-hdr'), false);
    assert.equal(sanitized.includes('line-1-secret'), false);
    assert.equal(sanitized.includes('line-2-secret'), false);
    assert.ok(sanitized.includes(REDACTED_SENTINEL));

    const localToml = [
      'providers.demo.api_key = "sk-local-dotted"',
      'providers.demo.custom_headers = { Authorization = "Bearer local-keep" }',
      '[providers.multi]',
      'api_key = """',
      'local-line-1',
      'local-line-2',
      '"""',
      '',
    ].join('\n');
    const merged = mergeRedactedConfigToml(sanitized, localToml);
    assert.ok(merged.includes('sk-local-dotted'));
    assert.ok(merged.includes('Bearer local-keep'));
    assert.ok(merged.includes('local-line-1\nlocal-line-2\n"""'));

    const mcpRaw = JSON.stringify({
      mcpServers: {
        svc: {
          command: 'node',
          args: [
            'server.js',
            '--api-key',
            'sk-arg-1',
            '--token=tok-arg-2',
            '--env',
            'OPENAI_API_KEY=sk-env-3',
            'AWS_SECRET_ACCESS_KEY=aws-secret-4',
            'Authorization: Bearer hdr-5',
          ],
        },
      },
    });
    const mcpClean = sanitizeMcpJson(mcpRaw).sanitized;
    assert.equal(mcpClean.includes('sk-arg-1'), false);
    assert.equal(mcpClean.includes('tok-arg-2'), false);
    assert.equal(mcpClean.includes('sk-env-3'), false);
    assert.equal(mcpClean.includes('aws-secret-4'), false);
    assert.equal(mcpClean.includes('hdr-5'), false);
  });

  void it('redacts TOML inline arrays, PEM private keys, AWS_ACCESS_KEY_ID, generalized URL params, and merges JSON array objects', () => {
    const rawToml = [
      'servers = [{ name = "s1", api_key = "sk-arr-secret" }]',
      '[mcp.servers.aws.env]',
      'AWS_ACCESS_KEY_ID = "AKIAIOSFODNN7EXAMPLE"',
      'endpoint = "https://api.test/v1?aws_secret_access_key=urlsec1&access_token_v2=urlsec2"',
      'cert = """',
      '-----BEGIN PRIVATE KEY-----',
      'MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSk',
      '-----END PRIVATE KEY-----',
      '"""',
      '',
    ].join('\n');

    const { sanitized } = sanitizeConfigToml(rawToml);
    assert.equal(sanitized.includes('sk-arr-secret'), false);
    assert.equal(sanitized.includes('AKIAIOSFODNN7EXAMPLE'), false);
    assert.equal(sanitized.includes('urlsec1'), false);
    assert.equal(sanitized.includes('urlsec2'), false);
    assert.equal(sanitized.includes('MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSk'), false);

    const existingJson = JSON.stringify({ items: [{ name: 'p1', env: { SECRET: 'keep-local-val' } }] });
    const incomingJson = JSON.stringify({ items: [{ name: 'p1', env: { SECRET: REDACTED_SENTINEL } }] });
    const mergedJson = mergeRedactedJsonConfig(incomingJson, existingJson);
    assert.ok(mergedJson.includes('keep-local-val'));
    assert.equal(mergedJson.includes(REDACTED_SENTINEL), false);
  });

  void it('redacts escaped TOML keys and multiline arrays, and preserves per-instance [[array]] secrets and inline sibling updates', () => {
    const rawToml = [
      '"api\\u005fkey" = "sk-unicode-escaped"',
      'providers = [',
      '  { name = "p1", api_key = "sk-multi-arr-1" },',
      '  { name = "p2", "api\\u005fkey" = "sk-multi-arr-2" },',
      ']',
      '',
    ].join('\n');
    const { sanitized } = sanitizeConfigToml(rawToml);
    assert.equal(sanitized.includes('sk-unicode-escaped'), false);
    assert.equal(sanitized.includes('sk-multi-arr-1'), false);
    assert.equal(sanitized.includes('sk-multi-arr-2'), false);

    // Per-instance [[servers]] merge must not cross-contaminate secrets, and inline-table sibling updates must survive.
    const localToml = [
      'provider = { base_url = "https://old.example", api_key = "sk-inline-local" }',
      '[[servers]]',
      'name = "s1"',
      'api_key = "sk-srv-1"',
      '[[servers]]',
      'name = "s2"',
      'api_key = "sk-srv-2"',
      '',
    ].join('\n');
    const incomingToml = [
      `provider = { base_url = "https://new.example", api_key = "${REDACTED_SENTINEL}" }`,
      '[[servers]]',
      'name = "s1"',
      `api_key = "${REDACTED_SENTINEL}"`,
      '[[servers]]',
      'name = "s2"',
      `api_key = "${REDACTED_SENTINEL}"`,
      '',
    ].join('\n');
    const merged = mergeRedactedConfigToml(incomingToml, localToml);
    assert.ok(merged.includes('https://new.example'));
    assert.equal(merged.includes('https://old.example'), false);
    assert.ok(merged.includes('sk-inline-local'));
    assert.ok(merged.includes('sk-srv-1'));
    assert.ok(merged.includes('sk-srv-2'));
    assert.equal(merged.includes(REDACTED_SENTINEL), false);
  });

  void it('redacts mcp.json env and headers and restores local secrets on merge', () => {
    const rawMcp = JSON.stringify({
      mcpServers: {
        github: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github'],
          env: { GITHUB_TOKEN: 'ghp_secret_123' },
          headers: { Authorization: 'Bearer xyz' },
        },
      },
    });

    const { sanitized, redacted } = sanitizeMcpJson(rawMcp);
    assert.equal(sanitized.includes('ghp_secret_123'), false);
    assert.equal(sanitized.includes('Bearer xyz'), false);
    assert.ok(redacted.includes('mcp.json.mcpServers.github.env.GITHUB_TOKEN'));

    const localMcp = JSON.stringify({
      mcpServers: { github: { env: { GITHUB_TOKEN: 'ghp_local_token' } } },
    });
    const merged = mergeRedactedJsonConfig(sanitized, localMcp);
    assert.ok(merged.includes('ghp_local_token'));
  });

  void it('validates profile export bundle schema and rejects unexpected entries', () => {
    const valid = validateProfileExportBundle({
      schemaVersion: 1,
      exportedAt: '2026-11-28T00:00:00.000Z',
      files: { tuiToml: 'theme = "dark"\n' },
      redactedFields: [],
    });
    assert.equal(valid.schemaVersion, 1);

    assert.throws(
      () =>
        validateProfileExportBundle({
          schemaVersion: 1,
          exportedAt: '2026-11-28T00:00:00.000Z',
          files: { credentialsJson: '{}' },
        }),
      /Unexpected file entry/,
    );
  });

  void it('redacts non-HTTP DSNs, shell command secrets, -H/-u args, case-variant JSON containers, and escaped multiline quotes safely', () => {
    const rawMcp = JSON.stringify({
      mcpServers: {
        db: {
          command: 'sh',
          args: [
            '-c',
            'OPENAI_API_KEY=sk-shell-1 my-mcp --token=tok-shell-2 postgres://dbuser:dbpass@db.internal:5432/app',
            '-H',
            'X-Custom-Hdr: hdr-secret-3',
            '-u',
            'admin:basicpw4',
            'redis://:redispass5@127.0.0.1:6379/0',
          ],
          customHeaders: { 'X-Vendor': 'vendor-secret-6' },
        },
      },
    });
    const mcpClean = sanitizeMcpJson(rawMcp).sanitized;
    for (const leaked of [
      'sk-shell-1',
      'tok-shell-2',
      'dbuser:dbpass',
      'hdr-secret-3',
      'admin:basicpw4',
      ':redispass5',
      'vendor-secret-6',
    ]) {
      assert.equal(mcpClean.includes(leaked), false, `expected ${leaked} to be redacted`);
    }

    const rawToml = [
      '[providers.esc]',
      'api_key = """',
      'part1\\"""',
      'TRAILING_SECRET_AFTER_ESCAPED_QUOTES',
      '"""',
      'dsn = "https://:emptyuser-tok@api.example/v1"',
      'note = """',
      '[providers.esc]',
      `api_key = "${REDACTED_SENTINEL}"`,
      '"""',
      '',
    ].join('\n');
    const { sanitized } = sanitizeConfigToml(rawToml);
    assert.equal(sanitized.includes('TRAILING_SECRET_AFTER_ESCAPED_QUOTES'), false);
    assert.equal(sanitized.includes('emptyuser-tok'), false);

    // Multiline string inside incomingToml must not be mutated or hijack section scope during merge.
    const localToml = '[providers.esc]\napi_key = "sk-local-real"\n';
    const merged = mergeRedactedConfigToml(sanitized, localToml);
    assert.ok(merged.includes('api_key = "sk-local-real"'));
    assert.ok(merged.includes(`note = """\n[providers.esc]\napi_key = "${REDACTED_SENTINEL}"\n"""`));

    // Linear-time handling against bare-key ReDoS line.
    const startMs = Date.now();
    sanitizeConfigToml(`${'k'.repeat(80)}!\n`);
    assert.ok(Date.now() - startMs < 200);
  });
});
