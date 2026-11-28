import path from 'node:path';

function tokenizeCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i] ?? '';
    if (quote !== null) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

export function hasUnquotedShellMetachar(command: string): boolean {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i] ?? '';
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quote = null;
      else if (ch === '`' || ch === '$' || ch === '%' || ch === '!') return true;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (
      ch === ';' ||
      ch === '|' ||
      ch === '&' ||
      ch === '>' ||
      ch === '<' ||
      ch === '`' ||
      ch === '$' ||
      ch === '(' ||
      ch === ')' ||
      ch === '*' ||
      ch === '?' ||
      ch === '!' ||
      ch === '%' ||
      ch === '\n' ||
      ch === '\r' ||
      ch === '\0'
    ) {
      return true;
    }
  }
  return quote !== null;
}

function normalizePathForCompare(rawPath: string): string {
  return path.resolve(rawPath).replace(/\\/g, '/').toLowerCase();
}

const CANONICAL_MANAGED_HUD_PATH = '~/.kimi-code/plugins/managed/kimi-hud/dist/hud.mjs';
const CANONICAL_MANAGED_CLI_PATH = '~/.kimi-code/plugins/managed/kimi-hud/dist/cli.mjs';
const KIMI_HUD_HUD_SEGMENT_RE = /(?:^|\/)kimi-hud\/dist\/hud\.mjs$/;
const KIMI_HUD_CLI_SEGMENT_RE = /(?:^|\/)kimi-hud\/dist\/cli\.mjs$/;

function matchesExpectedPaths(candidate: string, expectedPaths?: readonly string[]): boolean {
  if (expectedPaths === undefined || expectedPaths.length === 0) return false;
  const norm = normalizePathForCompare(candidate);
  return expectedPaths.some((p) => normalizePathForCompare(p) === norm);
}

export function isKimiHudStatusLineCommand(
  command: string | null,
  expectedHudPath?: string,
  expectedShimPaths?: readonly string[],
): boolean {
  if (command === null) return false;
  const trimmed = command.trim();
  if (trimmed.length === 0 || hasUnquotedShellMetachar(trimmed)) return false;
  const tokens = tokenizeCommand(trimmed);
  if (tokens.length === 0 || tokens.length > 3) return false;

  const first = (tokens[0] ?? '').replace(/\\/g, '/').toLowerCase();
  const second = (tokens[1] ?? '').replace(/\\/g, '/').toLowerCase();
  const third = (tokens[2] ?? '').replace(/\\/g, '/').toLowerCase();

  // Reject control characters anywhere inside tokens (including inside single quotes) and unanchored tilde expansion.
  for (const tok of tokens) {
    for (let i = 0; i < tok.length; i += 1) {
      const code = tok.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) return false;
    }
    // Block leading shell tilde expansion (e.g. `~/evil`, `~root/...`), while allowing Windows 8.3 short paths (`RUNNER~1`).
    if (tok.startsWith('~') && tok !== CANONICAL_MANAGED_HUD_PATH && tok !== CANONICAL_MANAGED_CLI_PATH) {
      return false;
    }
  }

  // Direct Windows/POSIX status shim: require known managed path (never match arbitrary third-party directory with same basename).
  if (tokens.length === 1 && /(?:^|\/)kimi-hud-status(?:\.cmd|\.bat|\.sh)?$/.test(first)) {
    if (expectedShimPaths !== undefined && expectedShimPaths.length > 0) {
      return matchesExpectedPaths(tokens[0] ?? '', expectedShimPaths);
    }
    return /(?:^|\/)\.?kimi-hud(?:\/bin)?\/kimi-hud-status(?:\.cmd|\.bat|\.sh)?$/.test(first);
  }

  // CLI shim: bare `kimi-hud statusline` or known managed shim path
  if (tokens.length === 2 && /(?:^|\/)kimi-hud(?:\.cmd|\.bat)?$/.test(first) && second === 'statusline') {
    if (!first.includes('/')) return true;
    if (expectedShimPaths !== undefined && expectedShimPaths.length > 0) {
      return matchesExpectedPaths(tokens[0] ?? '', expectedShimPaths);
    }
    return /(?:^|\/)(?:\.local\/bin|\.?kimi-hud(?:\/bin)?)\/kimi-hud(?:\.cmd|\.bat)?$/.test(first);
  }

  // Node invoking standalone dist/hud.mjs (2 tokens) or dist/cli.mjs statusline (3 tokens)
  if (/(?:^|\/)node(?:\.exe)?$/.test(first)) {
    if (tokens.length === 2) {
      if (expectedHudPath !== undefined) {
        if (second === CANONICAL_MANAGED_HUD_PATH) return true;
        return normalizePathForCompare(tokens[1] ?? '') === normalizePathForCompare(expectedHudPath);
      }
      return KIMI_HUD_HUD_SEGMENT_RE.test(second);
    }
    if (tokens.length === 3 && third === 'statusline') {
      if (expectedHudPath !== undefined) {
        if (second === CANONICAL_MANAGED_CLI_PATH) return true;
        const expectedCliPath = path.join(path.dirname(expectedHudPath), 'cli.mjs');
        return normalizePathForCompare(tokens[1] ?? '') === normalizePathForCompare(expectedCliPath);
      }
      return KIMI_HUD_CLI_SEGMENT_RE.test(second);
    }
  }

  return false;
}

export function detectWindowsCmdQuoteHazard(command: string): string | null {
  const trimmed = command.trim();
  const quoteCount = (trimmed.match(/"/g) ?? []).length;
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && quoteCount >= 4) {
    return 'Windows cmd.exe /d /s /c strips outer quotes when a command starts and ends with double quotes and contains multiple quoted segments (kimi-code#3505). Use a no-space shim such as C:\\kimi-hud\\bin\\kimi-hud-status.cmd.';
  }
  if (quoteCount >= 4) {
    return 'Multiple double-quoted segments in status_line.command are fragile under Windows cmd.exe /s (kimi-code#3505). Prefer a no-space shim path.';
  }
  if (/[%!]/.test(trimmed)) {
    return 'Windows cmd.exe expands %VAR% / !VAR! even inside double quotes; avoid paths containing % or !.';
  }
  return null;
}
