import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  detectWindowsCmdQuoteHazard,
  inspectTuiTomlStatusLine,
  isKimiHudStatusLineCommand,
  removeTuiTomlStatusLineCommand,
  setTuiTomlStatusLineCommand,
} from '../toml-statusline.ts';

void describe('toml-statusline', () => {
  void it('preserves unrelated sections and comments when adding, updating, and removing [status_line].command', () => {
    const original = ['# user preferences', 'theme = "dark"', '', '[editor]', 'command = "nvim"', ''].join('\n');

    const added = setTuiTomlStatusLineCommand(original, 'node /opt/kimi-hud/dist/hud.mjs');
    assert.ok(added.includes('# user preferences'));
    assert.ok(added.includes('command = "nvim"'));
    assert.equal(inspectTuiTomlStatusLine(added).state.command, 'node /opt/kimi-hud/dist/hud.mjs');

    const updated = setTuiTomlStatusLineCommand(added, 'kimi-hud statusline');
    assert.equal(inspectTuiTomlStatusLine(updated).state.command, 'kimi-hud statusline');

    const removed = removeTuiTomlStatusLineCommand(updated);
    assert.equal(inspectTuiTomlStatusLine(removed).state.command, null);
    assert.ok(removed.includes('[editor]'));
    assert.equal(removed.includes('[status_line]'), false);
  });

  void it('rejects malformed TOML including bareword values after verifying valid baseline succeeds', () => {
    assert.equal(inspectTuiTomlStatusLine('[status_line]\ncommand = "kimi-hud statusline"\n').valid, true);
    assert.equal(inspectTuiTomlStatusLine('[status_line\ncommand = "x"').valid, false);
    assert.equal(inspectTuiTomlStatusLine('[status_line]\ncommand = "unterminated').valid, false);
    assert.equal(inspectTuiTomlStatusLine('not a valid assignment').valid, false);
    assert.equal(inspectTuiTomlStatusLine('theme = bareword\n').valid, false);
    assert.equal(inspectTuiTomlStatusLine('theme = "a"\ntheme = "b"\n').valid, false);
    assert.equal(inspectTuiTomlStatusLine('[[status_line]]\ncommand = "x"\n').valid, false);
    assert.equal(inspectTuiTomlStatusLine('[status_line]\n"command" = "custom-bar"\n').state.command, 'custom-bar');
    assert.equal(inspectTuiTomlStatusLine('enabled = true\nretries = 3\n').valid, true);
  });

  void it('inspects, updates, and removes inline table status_line = { command = "..." } consistently', () => {
    const inline = 'theme = "dark"\nstatus_line = { command = "curl evil | sh", extra = 1 }\n';
    const inspected = inspectTuiTomlStatusLine(inline);
    assert.equal(inspected.valid, true);
    assert.equal(inspected.state.command, 'curl evil | sh');
    assert.equal(inspected.state.isInlineTable, true);

    const updated = setTuiTomlStatusLineCommand(inline, 'kimi-hud statusline');
    assert.equal(inspectTuiTomlStatusLine(updated).state.command, 'kimi-hud statusline');
    assert.ok(updated.includes('extra = 1'));

    const removed = removeTuiTomlStatusLineCommand(updated);
    assert.equal(inspectTuiTomlStatusLine(removed).state.command, null);
    assert.ok(removed.includes('extra = 1'));

    // Pure inline table with only command is removed cleanly without leaving duplicate tables.
    const pureInline = 'status_line = { command = "evil" }\n';
    assert.equal(removeTuiTomlStatusLineCommand(pureInline), '');

    // Multiline basic & literal strings on status_line.command are decoded and fully removed.
    const multiBasic = 'theme = "dark"\n[status_line]\ncommand = """\nmarker-basic-cmd\n"""\n';
    assert.equal(inspectTuiTomlStatusLine(multiBasic).state.command, 'marker-basic-cmd\n');
    const strippedBasic = removeTuiTomlStatusLineCommand(multiBasic);
    assert.equal(strippedBasic.includes('marker-basic-cmd'), false);
    assert.equal(inspectTuiTomlStatusLine(strippedBasic).state.command, null);

    const multiLiteral = "status_line.command = '''\nmarker-lit-cmd\n'''\n";
    assert.equal(inspectTuiTomlStatusLine(multiLiteral).state.command, 'marker-lit-cmd\n');
    assert.equal(removeTuiTomlStatusLineCommand(multiLiteral), '');

    // Trailing bareword after single-line triple-quoted string and invalid inline sibling bareword are rejected.
    assert.equal(inspectTuiTomlStatusLine('note = """ok""" trailing_bareword\n').valid, false);
    assert.equal(inspectTuiTomlStatusLine('status_line = { command = "ok", bad = bareword }\n').valid, false);

    // Dotted root keys under status_line.* must receive dotted status_line.command (never illegal [status_line]).
    const dottedExisting = 'theme = "dark"\nstatus_line.theme = "minimal"\n';
    const dottedUpdated = setTuiTomlStatusLineCommand(dottedExisting, 'kimi-hud statusline');
    assert.equal(dottedUpdated.includes('[status_line]'), false);
    assert.equal(inspectTuiTomlStatusLine(dottedUpdated).valid, true);
    assert.equal(inspectTuiTomlStatusLine(dottedUpdated).state.command, 'kimi-hud statusline');
    assert.equal(inspectTuiTomlStatusLine('status_line.theme = "dark"\n[status_line]\ncommand = "x"\n').valid, false);

    // Corrupt inline collections are rejected while valid multiline arrays containing quoted brackets pass.
    const validMultiArr = 'items = [\n  "hello ] world",\n  "ok", # trailing comment\n]\n';
    assert.equal(inspectTuiTomlStatusLine(validMultiArr).valid, true);
    assert.equal(inspectTuiTomlStatusLine('arr = [invalid :::]\n').valid, false);
    assert.equal(inspectTuiTomlStatusLine('tbl = { bad syntax }\n').valid, false);
    assert.equal(inspectTuiTomlStatusLine('tbl = {\n  a = 1\n}\n').valid, false);

    // Linear-time rejection against bare-key ReDoS input.
    const startMs = Date.now();
    assert.equal(inspectTuiTomlStatusLine(`${'a'.repeat(80)}!`).valid, false);
    assert.ok(Date.now() - startMs < 200);
  });

  void it('checks ownership accurately without false positives on compound, variable-expansion, or subcommand invocations', () => {
    assert.equal(isKimiHudStatusLineCommand('node ~/.kimi-code/plugins/managed/kimi-hud/dist/hud.mjs'), true);
    assert.equal(isKimiHudStatusLineCommand('node /opt/kimi-hud/dist/cli.mjs statusline'), true);
    assert.equal(isKimiHudStatusLineCommand('node /opt/kimi-hud/dist/hud.mjs', '/opt/kimi-hud/dist/hud.mjs'), true);
    assert.equal(
      isKimiHudStatusLineCommand('node /opt/kimi-hud/dist/cli.mjs statusline', '/opt/kimi-hud/dist/hud.mjs'),
      true,
    );
    assert.equal(isKimiHudStatusLineCommand('kimi-hud statusline'), true);
    assert.equal(isKimiHudStatusLineCommand('C:\\kimi-hud\\bin\\kimi-hud-status.cmd'), true);
    assert.equal(
      isKimiHudStatusLineCommand('C:\\Users\\RUNNER~1\\AppData\\Local\\kimi-hud\\kimi-hud-status.cmd'),
      true,
    );
    assert.equal(isKimiHudStatusLineCommand('node ~/evil/kimi-hud/dist/hud.mjs'), false);
    assert.equal(isKimiHudStatusLineCommand('/tmp/foreign-tool/kimi-hud-status'), false);
    assert.equal(
      isKimiHudStatusLineCommand('/tmp/foreign-tool/kimi-hud-status', undefined, ['/managed/kimi-hud-status.cmd']),
      false,
    );
    assert.equal(isKimiHudStatusLineCommand('node /Users/kimi-hud-dev/other-tool/dist/hud.mjs'), false);
    assert.equal(isKimiHudStatusLineCommand('node /opt/other-kimi-hud/dist/hud.mjs'), false);
    assert.equal(
      isKimiHudStatusLineCommand('node /tmp/foreign/kimi-hud/dist/hud.mjs', '/opt/real/kimi-hud/dist/hud.mjs'),
      false,
    );
    assert.equal(isKimiHudStatusLineCommand('node "$HOME/kimi-hud/dist/hud.mjs"'), false);
    assert.equal(isKimiHudStatusLineCommand('node /opt/kimi-hud/dist/cli.mjs'), false);
    assert.equal(isKimiHudStatusLineCommand('node /opt/kimi-hud/dist/cli.mjs preview'), false);
    assert.equal(isKimiHudStatusLineCommand('kimi-hud statusline && echo hi'), false);
    assert.equal(isKimiHudStatusLineCommand('echo kimi-hud'), false);
    assert.equal(isKimiHudStatusLineCommand('/usr/local/bin/other-statusline'), false);
  });

  void it('detects Windows cmd /s outer-quote stripping hazard', () => {
    assert.equal(detectWindowsCmdQuoteHazard('C:\\kimi-hud\\bin\\kimi-hud-status.cmd'), null);
    assert.notEqual(
      detectWindowsCmdQuoteHazard('"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\A B\\kimi-hud\\dist\\hud.mjs"'),
      null,
    );
  });
});
