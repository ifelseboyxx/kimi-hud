import {
  normalizeTomlKeyPath,
  parseTomlStringValue,
  stripTomlCommentOutsideQuotes,
  validateSimpleTomlValue,
} from './toml-helpers.ts';

export interface InlineStatusLineEntry {
  readonly rawKey: string;
  readonly normKey: string;
  readonly rawValue: string;
}

export interface CollectionScanState {
  quote: '"' | "'" | '"""' | "'''" | null;
  escaped: boolean;
  depth: number;
}

export function scanTomlCollectionLine(line: string, state: CollectionScanState): boolean {
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? '';
    if (state.quote === '"""') {
      if (state.escaped) state.escaped = false;
      else if (ch === '\\') state.escaped = true;
      else if (line.startsWith('"""', i)) {
        let extra = 0;
        while (extra < 2 && line[i + 3 + extra] === '"') extra += 1;
        i += 2 + extra;
        state.quote = null;
      }
      continue;
    }
    if (state.quote === "'''") {
      if (line.startsWith("'''", i)) {
        let extra = 0;
        while (extra < 2 && line[i + 3 + extra] === "'") extra += 1;
        i += 2 + extra;
        state.quote = null;
      }
      continue;
    }
    if (state.quote === '"') {
      if (state.escaped) state.escaped = false;
      else if (ch === '\\') state.escaped = true;
      else if (ch === '"') state.quote = null;
      continue;
    }
    if (state.quote === "'") {
      if (ch === "'") state.quote = null;
      continue;
    }
    if (ch === '#') break;
    if (line.startsWith('"""', i)) {
      state.quote = '"""';
      i += 2;
    } else if (line.startsWith("'''", i)) {
      state.quote = "'''";
      i += 2;
    } else if (ch === '"' || ch === "'") {
      state.quote = ch;
    } else if (ch === '[' || ch === '{') {
      state.depth += 1;
    } else if (ch === ']' || ch === '}') {
      state.depth -= 1;
      if (state.depth < 0) return false;
    }
  }
  if (state.quote === '"' || state.quote === "'") return false;
  return true;
}

export function splitInlineCollection(inner: string, allowTrailingComma: boolean, allowComments = false): string[] {
  const items: string[] = [];
  let cur = '';
  let quote: '"' | "'" | '"""' | "'''" | null = null;
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i] ?? '';
    if (quote === '"""') {
      cur += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (inner.startsWith('"""', i)) {
        let extra = 0;
        while (extra < 2 && inner[i + 3 + extra] === '"') extra += 1;
        cur += '"'.repeat(2 + extra);
        i += 2 + extra;
        quote = null;
      }
      continue;
    }
    if (quote === "'''") {
      cur += ch;
      if (inner.startsWith("'''", i)) {
        let extra = 0;
        while (extra < 2 && inner[i + 3 + extra] === "'") extra += 1;
        cur += "'".repeat(2 + extra);
        i += 2 + extra;
        quote = null;
      }
      continue;
    }
    if (quote === '"') {
      cur += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      cur += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (allowComments && ch === '#') {
      const nl = inner.indexOf('\n', i);
      if (nl === -1) break;
      i = nl;
      continue;
    }
    if (inner.startsWith('"""', i)) {
      quote = '"""';
      cur += '"""';
      i += 2;
    } else if (inner.startsWith("'''", i)) {
      quote = "'''";
      cur += "'''";
      i += 2;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === '{' || ch === '[') {
      depth += 1;
      cur += ch;
    } else if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth < 0) throw new Error('Unbalanced closing delimiter in inline TOML collection');
      cur += ch;
    } else if (ch === ',' && depth === 0) {
      const piece = cur.trim();
      if (piece.length === 0) throw new Error('Empty element in inline TOML collection');
      items.push(piece);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (quote !== null || depth !== 0) throw new Error('Unterminated inline TOML collection');
  const tail = cur.trim();
  if (tail.length > 0) {
    items.push(tail);
  } else if (items.length > 0 && !allowTrailingComma) {
    throw new Error('Trailing comma not allowed in TOML inline table');
  }
  return items;
}

export function validateInlineTomlValue(rawVal: string, depth = 0, allowMultilineArray = false): boolean {
  if (depth > 16) return false;
  const trimmed = rawVal.includes('\n') && allowMultilineArray ? rawVal.trim() : stripTomlCommentOutsideQuotes(rawVal);
  if (trimmed.length === 0) return false;
  if (trimmed.startsWith('{')) {
    if (trimmed.includes('\n') || trimmed.includes('\r')) return false;
    if (!trimmed.endsWith('}')) return false;
    const inner = trimmed.slice(1, -1).trim();
    if (inner.length === 0) return true;
    try {
      const items = splitInlineCollection(inner, false, false);
      const seen = new Set<string>();
      for (const item of items) {
        const eqIdx = item.indexOf('=');
        if (eqIdx === -1) return false;
        const norm = normalizeTomlKeyPath(item.slice(0, eqIdx).trim());
        if (seen.has(norm)) return false;
        seen.add(norm);
        if (!validateInlineTomlValue(item.slice(eqIdx + 1).trim(), depth + 1, false)) return false;
      }
      return true;
    } catch {
      return false;
    }
  }
  if (trimmed.startsWith('[')) {
    const cleanArr = allowMultilineArray
      ? trimmed.replace(/\s+#[^\n]*$/m, '').trim()
      : stripTomlCommentOutsideQuotes(trimmed);
    const closeIdx = cleanArr.lastIndexOf(']');
    if (closeIdx <= 0) return false;
    const afterClose = stripTomlCommentOutsideQuotes(cleanArr.slice(closeIdx + 1));
    if (afterClose.length > 0) return false;
    const inner = cleanArr.slice(1, closeIdx).trim();
    if (inner.length === 0) return true;
    try {
      return splitInlineCollection(inner, true, allowMultilineArray).every((el) =>
        validateInlineTomlValue(el, depth + 1, allowMultilineArray),
      );
    } catch {
      return false;
    }
  }
  return validateSimpleTomlValue(trimmed);
}

const MAX_STRING_ARRAY_CHARS = 64 * 1024;

export function parseTomlStringArray(raw: string): readonly string[] | null {
  if (raw.length > MAX_STRING_ARRAY_CHARS) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[')) return null;
  const closeIdx = findMatchingClosingBracket(trimmed);
  if (closeIdx <= 0) return null;
  const trailing = stripTomlCommentOutsideQuotes(trimmed.slice(closeIdx + 1));
  if (trailing.length > 0) return null;
  const inner = trimmed.slice(1, closeIdx).trim();
  if (inner.length === 0) return [];
  let items: string[];
  try {
    items = splitInlineCollection(inner, true, true);
  } catch {
    return null;
  }
  const out: string[] = [];
  for (const item of items) {
    try {
      out.push(parseTomlStringValue(item));
    } catch {
      return null;
    }
  }
  return out;
}

function findMatchingClosingBracket(raw: string): number {
  let quote: '"' | "'" | '"""' | "'''" | null = null;
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] ?? '';
    if (quote === '"""') {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (raw.startsWith('"""', i)) {
        let extra = 0;
        while (extra < 2 && raw[i + 3 + extra] === '"') extra += 1;
        i += 2 + extra;
        quote = null;
      }
      continue;
    }
    if (quote === "'''") {
      if (raw.startsWith("'''", i)) {
        let extra = 0;
        while (extra < 2 && raw[i + 3 + extra] === "'") extra += 1;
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
    if (ch === '#') {
      const nl = raw.indexOf('\n', i);
      if (nl === -1) return -1;
      i = nl;
      continue;
    }
    if (raw.startsWith('"""', i)) {
      quote = '"""';
      i += 2;
    } else if (raw.startsWith("'''", i)) {
      quote = "'''";
      i += 2;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function parseInlineStatusLineTable(rawVal: string): {
  readonly command: string | null;
  readonly entries: readonly InlineStatusLineEntry[];
} {
  const uncommented = stripTomlCommentOutsideQuotes(rawVal);
  if (!uncommented.startsWith('{') || !uncommented.endsWith('}')) {
    throw new Error('Inline status_line table must be single-line and closed with "}"');
  }
  const inner = uncommented.slice(1, -1).trim();
  if (inner.length === 0) return { command: null, entries: [] };

  const rawEntries = splitInlineCollection(inner, false, false);
  const entries: InlineStatusLineEntry[] = [];
  const seen = new Set<string>();
  let command: string | null = null;
  for (const item of rawEntries) {
    const eqIdx = item.indexOf('=');
    if (eqIdx === -1) throw new Error('Invalid entry inside status_line inline table');
    const rawKey = item.slice(0, eqIdx).trim();
    const rawValue = item.slice(eqIdx + 1).trim();
    const normKey = normalizeTomlKeyPath(rawKey);
    if (seen.has(normKey)) throw new Error(`Duplicate key "${normKey}" inside status_line inline table`);
    seen.add(normKey);
    if (normKey === 'command') {
      command = parseTomlStringValue(rawValue);
    } else if (!validateInlineTomlValue(rawValue)) {
      throw new Error(`Invalid TOML value for "${normKey}" inside status_line inline table`);
    }
    entries.push({ rawKey, normKey, rawValue });
  }
  return { command, entries };
}
