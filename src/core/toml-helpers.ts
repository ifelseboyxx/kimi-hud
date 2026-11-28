const TOML_BOOL_RE = /^(?:true|false)$/;
const TOML_INT_RE =
  /^[+-]?(?:0|[1-9](?:_?\d)*)$|^0x[0-9a-fA-F](?:_?[0-9a-fA-F])*$|^0o[0-7](?:_?[0-7])*$|^0b[01](?:_?[01])*$/;
const TOML_FLOAT_RE = /^[+-]?(?:(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?|inf|nan)$/;
const TOML_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?$|^\d{2}:\d{2}:\d{2}(?:\.\d+)?$/;

export function stripTomlCommentOutsideQuotes(valuePart: string): string {
  let quote: '"' | "'" | '"""' | "'''" | null = null;
  let escaped = false;
  for (let i = 0; i < valuePart.length; i += 1) {
    const ch = valuePart[i] ?? '';
    if (quote === '"""') {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (valuePart.startsWith('"""', i)) {
        let extra = 0;
        while (extra < 2 && valuePart[i + 3 + extra] === '"') extra += 1;
        i += 2 + extra;
        quote = null;
      }
      continue;
    }
    if (quote === "'''") {
      if (valuePart.startsWith("'''", i)) {
        let extra = 0;
        while (extra < 2 && valuePart[i + 3 + extra] === "'") extra += 1;
        i += 2 + extra;
        quote = null;
      }
      continue;
    }
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (valuePart.startsWith('"""', i)) {
      quote = '"""';
      i += 2;
    } else if (valuePart.startsWith("'''", i)) {
      quote = "'''";
      i += 2;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return valuePart.slice(0, i).trim();
    }
  }
  return valuePart.trim();
}

export function findMultilineClosingIndex(
  line: string,
  delim: '"""' | "'''",
  startAt = 0,
): { readonly contentEnd: number; readonly delimEnd: number } | null {
  const q = delim[0]!;
  let escaped = false;
  for (let i = startAt; i < line.length; i += 1) {
    const ch = line[i] ?? '';
    if (delim === '"""') {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
    }
    if (ch === q && line.startsWith(delim, i)) {
      let run = 3;
      while (line[i + run] === q) run += 1;
      if (run > 5) throw new Error(`Too many consecutive quotes in TOML multiline string`);
      const extraQuotes = run - 3;
      return { contentEnd: i + extraQuotes, delimEnd: i + run };
    }
  }
  return null;
}

export function unescapeTomlBasicString(inner: string, allowLineEndingTrim = false): string {
  let out = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i] ?? '';
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = inner[i + 1];
    if (next === undefined) throw new Error('Unterminated escape sequence in TOML basic string');
    if (allowLineEndingTrim && (next === ' ' || next === '\t' || next === '\r' || next === '\n')) {
      let j = i + 1;
      let sawNewline = false;
      while (j < inner.length) {
        const ws = inner[j] ?? '';
        if (ws === '\n' || ws === '\r') sawNewline = true;
        else if (ws !== ' ' && ws !== '\t') break;
        j += 1;
      }
      if (!sawNewline) throw new Error('Invalid line-ending backslash escape in TOML multiline string');
      i = j - 1;
      continue;
    }
    i += 1;
    switch (next) {
      case 'b':
        out += '\b';
        break;
      case 't':
        out += '\t';
        break;
      case 'n':
        out += '\n';
        break;
      case 'f':
        out += '\f';
        break;
      case 'r':
        out += '\r';
        break;
      case '"':
        out += '"';
        break;
      case '\\':
        out += '\\';
        break;
      case 'u': {
        const hex = inner.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error('Invalid \\u escape in TOML string');
        const cp = Number.parseInt(hex, 16);
        if (cp >= 0xd800 && cp <= 0xdfff) throw new Error('Surrogate code point forbidden in TOML string');
        out += String.fromCodePoint(cp);
        i += 4;
        break;
      }
      case 'U': {
        const hex = inner.slice(i + 1, i + 9);
        if (!/^[0-9a-fA-F]{8}$/.test(hex)) throw new Error('Invalid \\U escape in TOML string');
        const cp = Number.parseInt(hex, 16);
        if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
          throw new Error('Invalid Unicode scalar value in TOML string');
        }
        out += String.fromCodePoint(cp);
        i += 8;
        break;
      }
      default:
        throw new Error(`Unsupported TOML escape sequence: \\${next}`);
    }
  }
  return out;
}

export function decodeTomlMultilineBody(delim: '"""' | "'''", rawInner: string): string {
  const normalized = rawInner.startsWith('\r\n')
    ? rawInner.slice(2)
    : rawInner.startsWith('\n')
      ? rawInner.slice(1)
      : rawInner;
  return delim === '"""' ? unescapeTomlBasicString(normalized, true) : normalized;
}

export function parseTomlStringValue(rawValue: string): string {
  const trimmed = stripTomlCommentOutsideQuotes(rawValue);
  if (trimmed.length < 2) throw new Error('TOML string value must be quoted');
  if (trimmed.startsWith('"""') || trimmed.startsWith("'''")) {
    const delim: '"""' | "'''" = trimmed.startsWith('"""') ? '"""' : "'''";
    const found = findMultilineClosingIndex(trimmed, delim, 3);
    if (found === null) throw new Error('Unterminated TOML multiline string');
    const trailing = stripTomlCommentOutsideQuotes(trimmed.slice(found.delimEnd));
    if (trailing.length > 0) throw new Error('Unexpected trailing tokens after TOML multiline string');
    return decodeTomlMultilineBody(delim, trimmed.slice(3, found.contentEnd));
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    let escaped = false;
    for (let i = 1; i < trimmed.length - 1; i += 1) {
      const ch = trimmed[i] ?? '';
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') throw new Error('Unexpected characters after closing quote in TOML basic string');
    }
    if (escaped) throw new Error('Unterminated TOML basic string');
    return unescapeTomlBasicString(trimmed.slice(1, -1));
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    const inner = trimmed.slice(1, -1);
    if (inner.includes("'")) throw new Error('Unexpected quote inside TOML literal string');
    return inner;
  }
  throw new Error('Unterminated or non-string TOML value');
}

const BARE_KEY_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;

export function normalizeTomlKeyPath(rawKey: string): string {
  const parts: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let expectDot = false;
  let sawDot = false;
  for (let i = 0; i < rawKey.length; i += 1) {
    const ch = rawKey[i] ?? '';
    if (quote === '"') {
      if (escaped) {
        cur += ch;
        escaped = false;
      } else if (ch === '\\') {
        cur += ch;
        escaped = true;
      } else if (ch === '"') {
        parts.push(unescapeTomlBasicString(cur));
        cur = '';
        quote = null;
        expectDot = true;
      } else {
        cur += ch;
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        parts.push(cur);
        cur = '';
        quote = null;
        expectDot = true;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (expectDot || cur.trim().length > 0) throw new Error('Missing dot between TOML key segments');
      quote = ch;
      sawDot = false;
    } else if (ch === '.') {
      const seg = cur.trim();
      if (!expectDot) {
        if (seg.length === 0 || !BARE_KEY_SEGMENT_RE.test(seg)) throw new Error('Invalid bare TOML key segment');
        parts.push(seg);
      }
      cur = '';
      expectDot = false;
      sawDot = true;
    } else if (expectDot) {
      if (!/\s/.test(ch)) throw new Error('Unexpected character after quoted TOML key segment');
    } else {
      cur += ch;
      if (ch.trim().length > 0) sawDot = false;
    }
  }
  if (quote !== null || escaped) throw new Error('Unterminated quoted TOML key');
  if (sawDot) throw new Error('Trailing dot in TOML key');
  const tail = cur.trim();
  if (!expectDot && tail.length > 0) {
    if (!BARE_KEY_SEGMENT_RE.test(tail)) throw new Error('Invalid bare TOML key segment');
    parts.push(tail);
  }
  if (parts.length === 0) throw new Error('Empty TOML key');
  return parts.join('.');
}

export function validateSimpleTomlValue(rawValue: string): boolean {
  const trimmed = stripTomlCommentOutsideQuotes(rawValue);
  if (trimmed.length === 0) return false;
  if (trimmed.startsWith('"""') || trimmed.startsWith("'''") || trimmed.startsWith('"') || trimmed.startsWith("'")) {
    try {
      parseTomlStringValue(trimmed);
      return true;
    } catch {
      return false;
    }
  }
  return (
    TOML_BOOL_RE.test(trimmed) ||
    TOML_INT_RE.test(trimmed) ||
    TOML_FLOAT_RE.test(trimmed) ||
    TOML_DATETIME_RE.test(trimmed)
  );
}

export function escapeTomlBasicString(value: string): string {
  let out = '"';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i] ?? '';
    const code = ch.charCodeAt(0);
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\f') out += '\\f';
    else if (ch === '\r') out += '\\r';
    else if (code < 0x20 || code === 0x7f) out += `\\u${code.toString(16).padStart(4, '0')}`;
    else out += ch;
  }
  return `${out}"`;
}

export {
  parseInlineStatusLineTable,
  scanTomlCollectionLine,
  validateInlineTomlValue,
  type CollectionScanState,
  type InlineStatusLineEntry,
} from './toml-collections.ts';
