import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { resolveThinkingEffortFromConfigToml } from '../thinking-config.ts';

const SAMPLE_CONFIG_TOML = `
default_model = "kimi-code/k3.1-pro-highspeed"

[thinking]
enabled = true
effort = "high"

[models."kimi-code/k3.1-pro-highspeed"]
provider = "managed:kimi-code"
model = "k3.1-pro-highspeed"
max_context_size = 1048576
capabilities = [ "thinking", "always_thinking", "image_in", "tool_use" ]
display_name = "K3.1 Pro Highspeed 2x Usage Cost"
support_efforts = [ "low", "high", "max" ]
default_effort = "high"

[models."kimi-code/kimi-for-coding"]
provider = "managed:kimi-code"
model = "kimi-for-coding"
capabilities = [ "thinking", "always_thinking", "tool_use" ]
display_name = "K2.8 Preview"
support_efforts = [ "low", "high", "max" ]
default_effort = "max"

[models."kimi-code/kimi-for-coding-highspeed"]
provider = "managed:kimi-code"
model = "kimi-for-coding-highspeed"
capabilities = [ "thinking", "always_thinking", "tool_use" ]
display_name = "K2.7 Code Highspeed"

[models."custom/toggle-think"]
provider = "custom"
model = "toggle-think-v1"
capabilities = [ "thinking", "tool_use" ]
display_name = "Toggle Think"
support_efforts = [ "low", "medium", "high" ]

[models."custom/no-think"]
provider = "custom"
model = "plain-chat-v1"
capabilities = [ "tool_use" ]
display_name = "Plain Chat"
`;

void describe('resolveThinkingEffortFromConfigToml', () => {
  void it('matches active model by display_name, raw model id, alias, or default_model', () => {
    assert.equal(
      resolveThinkingEffortFromConfigToml(SAMPLE_CONFIG_TOML, {
        model: 'K3.1 Pro Highspeed 2x Usage Cost',
      }),
      'high',
    );
    assert.equal(
      resolveThinkingEffortFromConfigToml(SAMPLE_CONFIG_TOML, {
        model: 'k3.1-pro-highspeed',
      }),
      'high',
    );
    assert.equal(
      resolveThinkingEffortFromConfigToml(SAMPLE_CONFIG_TOML, {
        modelAlias: 'kimi-code/k3.1-pro-highspeed',
      }),
      'high',
    );
    // Raw model id passed via modelAlias (e.g. from wire.jsonl llm.request/usage) still resolves model metadata.
    const enabledOnly = SAMPLE_CONFIG_TOML.replace('effort = "high"', '');
    assert.equal(
      resolveThinkingEffortFromConfigToml(enabledOnly, {
        modelAlias: 'kimi-for-coding',
      }),
      'max',
    );
    assert.equal(resolveThinkingEffortFromConfigToml(SAMPLE_CONFIG_TOML), 'high');
  });

  void it('prefers live model over stale session modelAlias when they disagree', () => {
    const enabledOnly = SAMPLE_CONFIG_TOML.replace('effort = "high"', '');
    assert.equal(
      resolveThinkingEffortFromConfigToml(enabledOnly, {
        model: 'K2.8 Preview',
        modelAlias: 'kimi-code/k3.1-pro-highspeed',
      }),
      'max',
    );
    assert.equal(
      resolveThinkingEffortFromConfigToml(enabledOnly, {
        model: 'Plain Chat',
        modelAlias: 'kimi-code/k3.1-pro-highspeed',
      }),
      null,
    );
  });

  void it('falls back to model default_effort or middle effort when [thinking] omits or mismatches effort', () => {
    const enabledOnly = SAMPLE_CONFIG_TOML.replace('effort = "high"', '');
    assert.equal(
      resolveThinkingEffortFromConfigToml(enabledOnly, { model: 'K3.1 Pro Highspeed 2x Usage Cost' }),
      'high',
    );
    assert.equal(resolveThinkingEffortFromConfigToml(enabledOnly, { model: 'K2.8 Preview' }), 'max');
    assert.equal(resolveThinkingEffortFromConfigToml(enabledOnly, { model: 'Toggle Think' }), 'medium');

    const unsupportedEffort = SAMPLE_CONFIG_TOML.replace('effort = "high"', 'effort = "medium"');
    assert.equal(
      resolveThinkingEffortFromConfigToml(unsupportedEffort, { model: 'K3.1 Pro Highspeed 2x Usage Cost' }),
      'high',
    );
    assert.equal(resolveThinkingEffortFromConfigToml(unsupportedEffort, { model: 'Toggle Think' }), 'medium');
  });

  void it('distinguishes always_thinking, toggleable thinking, binary thinking, and non-thinking models', () => {
    assert.equal(resolveThinkingEffortFromConfigToml(SAMPLE_CONFIG_TOML, { model: 'K2.7 Code Highspeed' }), 'on');
    assert.equal(resolveThinkingEffortFromConfigToml(SAMPLE_CONFIG_TOML, { model: 'Plain Chat' }), null);

    const disabled = SAMPLE_CONFIG_TOML.replace('enabled = true', 'enabled = false');
    assert.equal(resolveThinkingEffortFromConfigToml(disabled, { model: 'Toggle Think' }), 'off');
    assert.equal(resolveThinkingEffortFromConfigToml(disabled, { model: 'K3.1 Pro Highspeed 2x Usage Cost' }), 'high');
    assert.equal(resolveThinkingEffortFromConfigToml(disabled, { model: 'K2.7 Code Highspeed' }), 'on');
    assert.equal(resolveThinkingEffortFromConfigToml(disabled, { model: 'Plain Chat' }), null);
  });

  void it('honors envEffort override over config.toml settings', () => {
    assert.equal(
      resolveThinkingEffortFromConfigToml(SAMPLE_CONFIG_TOML, {
        model: 'K3.1 Pro Highspeed 2x Usage Cost',
        envEffort: 'MAX',
      }),
      'max',
    );
    assert.equal(
      resolveThinkingEffortFromConfigToml('', {
        model: 'Unlisted Model',
        envEffort: 'xhigh',
      }),
      'xhigh',
    );
  });

  void it('applies table and inline overrides and checks inherited default_effort case-insensitively', () => {
    const withTableOverrides = `
[thinking]
enabled = true

[models."kimi-code/k3.1-pro"]
model = "k3.1-pro"
display_name = "K3.1 Pro"
capabilities = [ "thinking", "always_thinking" ]
support_efforts = [ "low", "high", "max" ]
default_effort = "HIGH"

[models."kimi-code/k3.1-pro".overrides]
display_name = "K3.1 Pro Custom"
support_efforts = [ "low", "high" ]
`;
    assert.equal(resolveThinkingEffortFromConfigToml(withTableOverrides, { model: 'K3.1 Pro Custom' }), 'high');

    const withInlineOverrides = `
[thinking]
enabled = true

[models."kimi-code/k3.1-pro"]
model = "k3.1-pro"
display_name = "K3.1 Pro"
capabilities = [ "thinking", "always_thinking" ]
support_efforts = [ "low", "high", "max" ]
default_effort = "high"
overrides = { display_name = "K3.1 Pro Inline", support_efforts = [ "low", "medium" ] }
`;
    assert.equal(resolveThinkingEffortFromConfigToml(withInlineOverrides, { model: 'K3.1 Pro Inline' }), 'medium');
  });

  void it('does not apply default_model metadata to an unrecognized model name', () => {
    assert.equal(resolveThinkingEffortFromConfigToml(SAMPLE_CONFIG_TOML, { model: 'Unlisted External Model' }), 'high');

    const enabledOnly = SAMPLE_CONFIG_TOML.replace('effort = "high"', '');
    assert.equal(resolveThinkingEffortFromConfigToml(enabledOnly, { model: 'Unlisted External Model' }), null);
  });

  void it('ignores decoy [thinking] sections inside multiline strings and multiline arrays under array-of-tables', () => {
    const decoyToml = `
[hooks]
note = """
[thinking]
enabled = false
effort = "low"
"""

[[hooks.rules]]
args = [
  """
[thinking]
enabled = false
effort = "low"
""",
]

[models."kimi-code/k3.1-pro-highspeed"]
display_name = "K3.1 Pro Highspeed 2x Usage Cost"
capabilities = [
  "thinking", # inline comment
  "always_thinking",
]
support_efforts = [
  "low",
  "high",
  "max", # trailing comma
]
default_effort = "high"

[thinking] # [ignored]
enabled = true
effort = 'max' # literal string
`;
    assert.equal(resolveThinkingEffortFromConfigToml(decoyToml, { model: 'K3.1 Pro Highspeed 2x Usage Cost' }), 'max');
  });

  void it('supports inline [thinking] table, dotted thinking keys, and ignores __proto__ model sections', () => {
    assert.equal(
      resolveThinkingEffortFromConfigToml('thinking = { enabled = true, effort = "low" }\n', { model: 'Any Model' }),
      'low',
    );
    assert.equal(
      resolveThinkingEffortFromConfigToml('thinking.enabled = true\nthinking.effort = "xhigh"\n', {
        model: 'Any Model',
      }),
      'xhigh',
    );

    const protoToml = `
[models.__proto__]
display_name = "Poisoned"
capabilities = ["thinking"]
support_efforts = ["low"]
`;
    resolveThinkingEffortFromConfigToml(protoToml, { model: 'Poisoned' });
    assert.equal(({} as Record<string, unknown>).displayName, undefined);
  });

  void it('bounds oversized single-line arrays, total scanned lines, and effort string length', () => {
    // Positive control: normal config resolves cleanly.
    assert.equal(
      resolveThinkingEffortFromConfigToml(SAMPLE_CONFIG_TOML, { model: 'K3.1 Pro Highspeed 2x Usage Cost' }),
      'high',
    );

    const hugeArray = `[models."m"]\ncapabilities = ["thinking"]\nsupport_efforts = [${Array(15_000).fill('"low"').join(',')}]\n`;
    assert.equal(resolveThinkingEffortFromConfigToml(hugeArray, { model: 'm' }), 'on');

    const longEnv = resolveThinkingEffortFromConfigToml('', { envEffort: 'x'.repeat(80) });
    assert.equal(longEnv, 'x'.repeat(32));

    const overLineCap = `${'# filler\n'.repeat(8_200)}[thinking]\nenabled = true\neffort = "low"\n`;
    assert.equal(resolveThinkingEffortFromConfigToml(overLineCap, { model: 'Unlisted' }), null);
  });
});
