import type { ProfileExportBundle, ProfileExportFiles } from '../types.ts';
import { isPlainObject, stripUnsafeKeys } from './guards.ts';
import { findMultilineClosingIndex, stripTomlCommentOutsideQuotes, unescapeTomlBasicString } from './toml-helpers.ts';

export const REDACTED_SENTINEL: string = '__KIMI_HUD_REDACTED__';

const TOML_KEY_ASSIGN_RE =
  /^(\s*)((?:[A-Za-z0-9_-]+|"(?:\\.|[^"\\])+"|'[^']+')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"(?:\\.|[^"\\])+"|'[^']+'))*)(\s*=\s*)(.*)$/;

export function splitDottedTomlKey(rawKey: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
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
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '.') {
      if (cur.trim().length > 0) parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (quote !== null || escaped) throw new Error(`Unterminated quoted TOML key: ${rawKey}`);
  if (cur.trim().length > 0) parts.push(cur.trim());
  return parts;
}

function closesMultilineOnLine(line: string, delim: '"""' | "'''"): boolean {
  try {
    return findMultilineClosingIndex(line, delim, 0) !== null;
  } catch {
    return false;
  }
}

export function detectUnclosedMultilineDelim(rawVal: string): '"""' | "'''" | null {
  const t = rawVal.trim();
  if (t.startsWith('"""')) {
    try {
      return findMultilineClosingIndex(t, '"""', 3) === null ? '"""' : null;
    } catch {
      return null;
    }
  }
  if (t.startsWith("'''")) {
    try {
      return findMultilineClosingIndex(t, "'''", 3) === null ? "'''" : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function computeBracketDelta(line: string): number {
  const clean = stripTomlCommentOutsideQuotes(line);
  let delta = 0;
  let quote: '"' | "'" | '"""' | "'''" | null = null;
  let escaped = false;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i] ?? '';
    if (quote === '"""') {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (clean.startsWith('"""', i)) {
        i += 2;
        quote = null;
      }
      continue;
    }
    if (quote === "'''") {
      if (clean.startsWith("'''", i)) {
        i += 2;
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
    if (clean.startsWith('"""', i)) {
      quote = '"""';
      i += 2;
    } else if (clean.startsWith("'''", i)) {
      quote = "'''";
      i += 2;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[' || ch === '{') {
      delta += 1;
    } else if (ch === ']' || ch === '}') {
      delta -= 1;
    }
  }
  return delta;
}

export function splitTopLevelItems(inner: string): string[] {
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
        cur += '""';
        i += 2;
        quote = null;
      }
      continue;
    }
    if (quote === "'''") {
      cur += ch;
      if (inner.startsWith("'''", i)) {
        cur += "''";
        i += 2;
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
    if (ch === '#') {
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
      cur += ch;
    } else if (ch === ',' && depth === 0) {
      if (cur.trim().length > 0) items.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim().length > 0) items.push(cur.trim());
  return items;
}

function parseSectionScopeKey(line: string, arrayCounts: Map<string, number>): string | null {
  const m = /^\s*(\[\[?)\s*([^\]]+?)\s*(\]\]?)\s*(?:#.*)?$/.exec(line);
  if (!m?.[1] || !m[2]) return null;
  let normSec: string;
  try {
    normSec = splitDottedTomlKey(m[2].trim()).join('.');
  } catch {
    normSec = m[2].trim();
  }
  if (m[1] === '[[') {
    const next = (arrayCounts.get(normSec) ?? 0) + 1;
    arrayCounts.set(normSec, next);
    return `[[${normSec}]]#${String(next)}`;
  }
  return normSec;
}

function indexLocalTomlValues(existingLocalToml: string, eol: string): Map<string, string> {
  const localValues = new Map<string, string>();
  const arrayCounts = new Map<string, number>();
  const lines = existingLocalToml.split(/\r?\n/);
  let localSection = '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const secKey = parseSectionScopeKey(line, arrayCounts);
    if (secKey !== null) {
      localSection = secKey;
      continue;
    }
    const kvMatch = TOML_KEY_ASSIGN_RE.exec(line);
    if (!kvMatch?.[2] || kvMatch[4] === undefined) continue;
    let normalizedKey: string;
    try {
      normalizedKey = splitDottedTomlKey(kvMatch[2]).join('.');
    } catch {
      continue;
    }
    const firstVal = kvMatch[4];
    const unclosed = detectUnclosedMultilineDelim(firstVal);
    if (unclosed !== null) {
      const valLines: string[] = [firstVal];
      let closed = false;
      while (i + 1 < lines.length) {
        i += 1;
        const nextLine = lines[i] ?? '';
        valLines.push(nextLine);
        if (closesMultilineOnLine(nextLine, unclosed)) {
          closed = true;
          break;
        }
      }
      if (closed) localValues.set(`${localSection}::${normalizedKey}`, valLines.join(eol));
      continue;
    }
    const firstTrim = firstVal.trim();
    if (firstTrim.startsWith('[') || firstTrim.startsWith('{')) {
      let depth = computeBracketDelta(firstVal);
      if (depth > 0) {
        const valLines: string[] = [firstVal];
        while (i + 1 < lines.length && depth > 0) {
          i += 1;
          const nextLine = lines[i] ?? '';
          valLines.push(nextLine);
          depth += computeBracketDelta(nextLine);
        }
        if (depth === 0) localValues.set(`${localSection}::${normalizedKey}`, valLines.join(eol));
        continue;
      }
    }
    localValues.set(`${localSection}::${normalizedKey}`, firstVal);
  }
  return localValues;
}

function mergeTomlInlineValue(incomingVal: string, localVal: string): string {
  const inTrim = stripTomlCommentOutsideQuotes(incomingVal);
  const locTrim = stripTomlCommentOutsideQuotes(localVal);

  if (inTrim.startsWith('{') && inTrim.endsWith('}') && locTrim.startsWith('{') && locTrim.endsWith('}')) {
    const localMap = new Map<string, string>();
    for (const entry of splitTopLevelItems(locTrim.slice(1, -1))) {
      const eq = entry.indexOf('=');
      if (eq === -1) continue;
      try {
        localMap.set(splitDottedTomlKey(entry.slice(0, eq).trim()).join('.'), entry.slice(eq + 1).trim());
      } catch {
        // Ignore unparseable local inline key.
      }
    }
    const mergedEntries = splitTopLevelItems(inTrim.slice(1, -1)).map((entry) => {
      const eq = entry.indexOf('=');
      if (eq === -1) return entry;
      const kRaw = entry.slice(0, eq).trim();
      const vRaw = entry.slice(eq + 1).trim();
      if (!vRaw.includes(REDACTED_SENTINEL)) return `${kRaw} = ${vRaw}`;
      try {
        const norm = splitDottedTomlKey(kRaw).join('.');
        const locField = localMap.get(norm);
        if (locField !== undefined) return `${kRaw} = ${mergeTomlInlineValue(vRaw, locField)}`;
      } catch {
        // Keep incoming entry on key parse error.
      }
      return `${kRaw} = ${vRaw}`;
    });
    return `{ ${mergedEntries.join(', ')} }`;
  }

  if (inTrim.startsWith('[') && inTrim.endsWith(']') && locTrim.startsWith('[') && locTrim.endsWith(']')) {
    const inItems = splitTopLevelItems(inTrim.slice(1, -1));
    const locItems = splitTopLevelItems(locTrim.slice(1, -1));
    const mergedItems = inItems.map((item, idx) => {
      if (!item.includes(REDACTED_SENTINEL)) return item;
      const locItem = locItems[idx];
      return locItem !== undefined ? mergeTomlInlineValue(item, locItem) : item;
    });
    return `[${mergedItems.join(', ')}]`;
  }

  return incomingVal.includes(REDACTED_SENTINEL) ? localVal : incomingVal;
}

export function mergeRedactedConfigToml(incomingToml: string, existingLocalToml: string | null): string {
  if (existingLocalToml === null || existingLocalToml.trim().length === 0) return incomingToml;

  const eol = incomingToml.includes('\r\n') ? '\r\n' : '\n';
  const localValues = indexLocalTomlValues(existingLocalToml, eol);
  const arrayCounts = new Map<string, number>();

  let curSection = '';
  const mergedLines: string[] = [];
  const inLines = incomingToml.split(/\r?\n/);
  for (let i = 0; i < inLines.length; i += 1) {
    const line = inLines[i] ?? '';
    const secKey = parseSectionScopeKey(line, arrayCounts);
    if (secKey !== null) {
      curSection = secKey;
      mergedLines.push(line);
      continue;
    }
    const kvMatch = TOML_KEY_ASSIGN_RE.exec(line);
    if (kvMatch?.[2] && kvMatch[4] !== undefined) {
      let fullVal = kvMatch[4];
      let endIdx = i;
      const valTrim = fullVal.trim();
      const unclosed = detectUnclosedMultilineDelim(fullVal);
      if (unclosed !== null) {
        const buf: string[] = [fullVal];
        while (endIdx + 1 < inLines.length) {
          endIdx += 1;
          const nextLine = inLines[endIdx] ?? '';
          buf.push(nextLine);
          if (closesMultilineOnLine(nextLine, unclosed)) break;
        }
        fullVal = buf.join(eol);
      } else if (valTrim.startsWith('[') || valTrim.startsWith('{')) {
        let depth = computeBracketDelta(fullVal);
        if (depth > 0) {
          const buf: string[] = [fullVal];
          while (endIdx + 1 < inLines.length && depth > 0) {
            endIdx += 1;
            const nextLine = inLines[endIdx] ?? '';
            buf.push(nextLine);
            depth += computeBracketDelta(nextLine);
          }
          fullVal = buf.join(eol);
        }
      }
      if (fullVal.includes(REDACTED_SENTINEL)) {
        try {
          const normalizedKey = splitDottedTomlKey(kvMatch[2]).join('.');
          const localVal = localValues.get(`${curSection}::${normalizedKey}`);
          if (localVal !== undefined) {
            const mergedVal = mergeTomlInlineValue(fullVal, localVal);
            mergedLines.push(`${kvMatch[1] ?? ''}${kvMatch[2]}${kvMatch[3] ?? ' = '}${mergedVal}`);
            i = endIdx;
            continue;
          }
        } catch {
          // Leave untouched on key parse failure.
        }
      }
      if (endIdx > i) {
        for (let k = i; k <= endIdx; k += 1) mergedLines.push(inLines[k] ?? '');
        i = endIdx;
        continue;
      }
    }
    mergedLines.push(line);
  }
  return mergedLines.join(eol);
}

function mergeJsonPreservingSecrets(incoming: unknown, existing: unknown): unknown {
  if (
    typeof incoming === 'string' &&
    incoming.includes(REDACTED_SENTINEL) &&
    typeof existing === 'string' &&
    existing.length > 0
  ) {
    return existing;
  }
  if (Array.isArray(incoming)) {
    if (!Array.isArray(existing)) return incoming;
    return incoming.map((item, idx) => mergeJsonPreservingSecrets(item, existing[idx]));
  }
  if (!isPlainObject(incoming)) return incoming;

  const cleanIn = stripUnsafeKeys(incoming);
  const cleanEx = isPlainObject(existing) ? stripUnsafeKeys(existing) : null;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(cleanIn)) {
    out[key] = mergeJsonPreservingSecrets(val, cleanEx?.[key]);
  }
  return out;
}

export function mergeRedactedJsonConfig(incomingJson: string, existingLocalJson: string | null): string {
  const parsedIn: unknown = JSON.parse(incomingJson);
  if (!isPlainObject(parsedIn)) throw new Error('Incoming JSON profile entry must be an object');
  if (existingLocalJson === null || existingLocalJson.trim().length === 0) {
    return `${JSON.stringify(parsedIn, null, 2)}\n`;
  }
  const parsedEx: unknown = JSON.parse(existingLocalJson);
  return `${JSON.stringify(mergeJsonPreservingSecrets(parsedIn, parsedEx), null, 2)}\n`;
}

export function validateProfileExportBundle(raw: unknown): ProfileExportBundle {
  if (!isPlainObject(raw)) throw new Error('Profile bundle must be a JSON object');
  const clean = stripUnsafeKeys(raw);
  if (clean.schemaVersion !== 1)
    throw new Error(`Unsupported profile bundle schemaVersion: ${String(clean.schemaVersion)}`);
  if (typeof clean.exportedAt !== 'string' || clean.exportedAt.trim().length === 0) {
    throw new Error('Profile bundle missing exportedAt timestamp');
  }
  if (!isPlainObject(clean.files)) throw new Error('Profile bundle missing files object');

  const rawFiles = stripUnsafeKeys(clean.files);
  const allowedKeys: ReadonlySet<string> = new Set([
    'configToml',
    'tuiToml',
    'mcpJson',
    'hudConfigJson',
    'pluginsInstalledJson',
  ]);
  for (const key of Object.keys(rawFiles)) {
    if (!allowedKeys.has(key)) throw new Error(`Unexpected file entry in profile bundle: ${key}`);
    if (rawFiles[key] !== undefined && typeof rawFiles[key] !== 'string') {
      throw new Error(`Profile bundle file entry "${key}" must be a string`);
    }
  }

  const files: ProfileExportFiles = {
    ...(typeof rawFiles.configToml === 'string' ? { configToml: rawFiles.configToml } : {}),
    ...(typeof rawFiles.tuiToml === 'string' ? { tuiToml: rawFiles.tuiToml } : {}),
    ...(typeof rawFiles.mcpJson === 'string' ? { mcpJson: rawFiles.mcpJson } : {}),
    ...(typeof rawFiles.hudConfigJson === 'string' ? { hudConfigJson: rawFiles.hudConfigJson } : {}),
    ...(typeof rawFiles.pluginsInstalledJson === 'string'
      ? { pluginsInstalledJson: rawFiles.pluginsInstalledJson }
      : {}),
  };

  const redactedFields = Array.isArray(clean.redactedFields)
    ? clean.redactedFields.filter((v): v is string => typeof v === 'string')
    : [];

  return { schemaVersion: 1, exportedAt: clean.exportedAt, files, redactedFields };
}
