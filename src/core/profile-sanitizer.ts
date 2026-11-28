import { isPlainObject, stripUnsafeKeys } from './guards.ts';
import {
  computeBracketDelta,
  detectUnclosedMultilineDelim,
  REDACTED_SENTINEL,
  splitDottedTomlKey,
  splitTopLevelItems,
} from './profile-merge.ts';
import { findMultilineClosingIndex, stripTomlCommentOutsideQuotes } from './toml-helpers.ts';

export {
  mergeRedactedConfigToml,
  mergeRedactedJsonConfig,
  REDACTED_SENTINEL,
  validateProfileExportBundle,
} from './profile-merge.ts';

const SECRET_KEY_RE =
  /(?:^|[-_.])(?:api[-_]?key|apikey|access[-_]?key(?:[-_]?id)?|secret(?:[-_]?access)?[-_]?key(?:[-_]?id)?|session[-_]?key|client[-_]?secret|access[-_]?token|refresh[-_]?token|auth[-_]?token|bearer[-_]?token|private[-_]?key|secret|token|password|passwd|authorization|cookie|credential|x-api-key)$/i;

const HEADER_CONTAINER_RE = /^(?:custom[_-]?headers|headers)$/i;
const JSON_SECRET_CONTAINER_RE = /^(?:env|headers|custom[_-]?headers)$/i;
const ARG_SECRET_FLAG_RE =
  /(?:api[-_]?key|apikey|access[-_]?key|token|secret|password|passwd|auth|bearer|header|cookie|credential)/i;
const ARG_ENV_FLAG_RE = /^(?:-e|--env)$/i;
const ARG_HEADER_FLAG_RE = /^(?:-H|--header)$/i;
const ARG_USER_FLAG_RE = /^(?:-u|--user)$/i;
const AUTH_SCHEME_VALUE_RE = /\b(Bearer|Basic|Token)\s+([^\s"']+)/gi;
const PEM_PRIVATE_KEY_RE = /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----/;
const URL_CREDENTIALS_RE = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]*:[^/\s@]+)@/gi;
const URL_SECRET_PARAM_RE =
  /([?&][^&=\s"']*?(?:api[-_]?key|apikey|access[-_]?key|token|secret|password|passwd|auth|credential|key)[^&=\s"']*=)([^&\s"']+)/gi;
const INLINE_CMD_KV_RE = /\b([A-Za-z_][A-Za-z0-9_.-]*)=("[^"]*"|'[^']*'|[^\s"'`;&|]+)/g;
const INLINE_CMD_FLAG_RE = /(^|\s)(--?[A-Za-z0-9_-]+)(=|\s+)("[^"]*"|'[^']*'|[^\s"'`;&|]+)/g;

function sanitizeUrlAndAuthSecrets(value: string, label: string, redacted: Set<string>): string {
  if (PEM_PRIVATE_KEY_RE.test(value)) {
    redacted.add(`${label}:pem_private_key`);
    return `"${REDACTED_SENTINEL}"`;
  }
  let out = value;
  if (URL_CREDENTIALS_RE.test(out)) {
    redacted.add(`${label}:url_credentials`);
    out = out.replace(URL_CREDENTIALS_RE, `$1${REDACTED_SENTINEL}@`);
  }
  if (URL_SECRET_PARAM_RE.test(out)) {
    redacted.add(`${label}:url_query_secret`);
    out = out.replace(URL_SECRET_PARAM_RE, `$1${REDACTED_SENTINEL}`);
  }
  if (AUTH_SCHEME_VALUE_RE.test(out)) {
    redacted.add(`${label}:auth_scheme`);
    out = out.replace(AUTH_SCHEME_VALUE_RE, `$1 ${REDACTED_SENTINEL}`);
  }
  return out;
}

function sanitizeInlineTomlValue(
  rawVal: string,
  fieldPath: string,
  forceAllValues: boolean,
  redacted: Set<string>,
): string {
  const trimmed = stripTomlCommentOutsideQuotes(rawVal);
  if (trimmed.startsWith('{')) {
    return sanitizeInlineTomlTable(trimmed, fieldPath, forceAllValues, redacted);
  }
  if (trimmed.startsWith('[')) {
    return sanitizeInlineTomlArray(trimmed, fieldPath, forceAllValues, redacted);
  }
  if (forceAllValues) {
    redacted.add(fieldPath);
    return `"${REDACTED_SENTINEL}"`;
  }
  return sanitizeUrlAndAuthSecrets(trimmed, fieldPath, redacted);
}

function sanitizeInlineTomlArray(
  rawVal: string,
  fieldPath: string,
  forceAllValues: boolean,
  redacted: Set<string>,
): string {
  const trimmed = stripTomlCommentOutsideQuotes(rawVal);
  const openIdx = trimmed.indexOf('[');
  const closeIdx = trimmed.lastIndexOf(']');
  if (openIdx !== 0 || closeIdx <= openIdx) {
    throw new Error(`Malformed TOML array at ${fieldPath}`);
  }
  const inner = trimmed.slice(1, closeIdx).trim();
  if (inner.length === 0) return '[]';
  const items = splitTopLevelItems(inner).map((item, idx) =>
    sanitizeInlineTomlValue(item, `${fieldPath}[${String(idx)}]`, forceAllValues, redacted),
  );
  return `[${items.join(', ')}]`;
}

function sanitizeInlineTomlTable(
  rawVal: string,
  fieldPath: string,
  forceAllValues: boolean,
  redacted: Set<string>,
): string {
  const trimmed = stripTomlCommentOutsideQuotes(rawVal);
  const openIdx = trimmed.indexOf('{');
  const closeIdx = trimmed.lastIndexOf('}');
  if (openIdx !== 0 || closeIdx <= openIdx) {
    throw new Error(`Malformed TOML inline table at ${fieldPath}`);
  }
  const inner = trimmed.slice(1, closeIdx).trim();
  if (inner.length === 0) return '{}';

  const entries = splitTopLevelItems(inner);
  const outEntries = entries.map((entry) => {
    const eqIdx = entry.indexOf('=');
    if (eqIdx === -1) throw new Error(`Invalid entry inside TOML inline table at ${fieldPath}`);
    const kRaw = entry.slice(0, eqIdx).trim();
    const vRaw = entry.slice(eqIdx + 1).trim();
    const kParts = splitDottedTomlKey(kRaw);
    const childPath = `${fieldPath}.${kParts.join('.')}`;
    const isHeader = kParts.some((p) => HEADER_CONTAINER_RE.test(p));
    const isSecret = forceAllValues || isHeader || kParts.some((p) => SECRET_KEY_RE.test(p));
    if (vRaw.startsWith('{') || vRaw.startsWith('[')) {
      return `${kRaw} = ${sanitizeInlineTomlValue(vRaw, childPath, isSecret, redacted)}`;
    }
    if (isSecret) {
      redacted.add(childPath);
      return `${kRaw} = "${REDACTED_SENTINEL}"`;
    }
    return `${kRaw} = ${sanitizeUrlAndAuthSecrets(vRaw, childPath, redacted)}`;
  });

  return `{ ${outEntries.join(', ')} }`;
}

function lineClosesMultiline(line: string, delim: '"""' | "'''"): boolean {
  try {
    return findMultilineClosingIndex(line, delim, 0) !== null;
  } catch {
    return false;
  }
}

export function sanitizeConfigToml(content: string): {
  readonly sanitized: string;
  readonly redacted: readonly string[];
} {
  const redacted = new Set<string>();
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);
  let currentSection = '';
  let inHeadersSection = false;
  let skippingMultilineDelim: '"""' | "'''" | null = null;
  let skippingBracketDepth = 0;
  let pendingMultiline: {
    readonly delim: '"""' | "'''";
    readonly prefix: string;
    readonly fieldPath: string;
    readonly lines: string[];
  } | null = null;
  let pendingCollection: {
    readonly prefix: string;
    readonly fieldPath: string;
    readonly forceAll: boolean;
    depth: number;
    readonly lines: string[];
  } | null = null;
  const outLines: string[] = [];

  for (const line of lines) {
    if (skippingMultilineDelim !== null) {
      if (lineClosesMultiline(line, skippingMultilineDelim)) skippingMultilineDelim = null;
      continue;
    }
    if (skippingBracketDepth > 0) {
      skippingBracketDepth += computeBracketDelta(line);
      if (skippingBracketDepth < 0) throw new Error('Unbalanced brackets in config.toml');
      continue;
    }
    if (pendingCollection !== null) {
      pendingCollection.lines.push(line);
      pendingCollection.depth += computeBracketDelta(line);
      if (pendingCollection.depth < 0) throw new Error(`Unbalanced collection at ${pendingCollection.fieldPath}`);
      if (pendingCollection.depth === 0) {
        const joined = pendingCollection.lines.join('\n');
        const cleaned = sanitizeInlineTomlValue(
          joined,
          pendingCollection.fieldPath,
          pendingCollection.forceAll,
          redacted,
        );
        outLines.push(`${pendingCollection.prefix}${cleaned}`);
        pendingCollection = null;
      }
      continue;
    }
    if (pendingMultiline !== null) {
      pendingMultiline.lines.push(line);
      if (lineClosesMultiline(line, pendingMultiline.delim)) {
        const joined = pendingMultiline.lines.join('\n');
        if (PEM_PRIVATE_KEY_RE.test(joined)) {
          redacted.add(`${pendingMultiline.fieldPath}:pem_private_key`);
          outLines.push(`${pendingMultiline.prefix}"${REDACTED_SENTINEL}"`);
        } else {
          for (let i = 0; i < pendingMultiline.lines.length; i += 1) {
            const rawLine = pendingMultiline.lines[i]!;
            const cleaned = sanitizeUrlAndAuthSecrets(rawLine, pendingMultiline.fieldPath, redacted);
            outLines.push(i === 0 ? `${pendingMultiline.prefix}${cleaned}` : cleaned);
          }
        }
        pendingMultiline = null;
      }
      continue;
    }

    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      outLines.push(line);
      continue;
    }

    const secMatch = /^\s*\[+([^\]]+)\]+/.exec(line);
    if (secMatch?.[1]) {
      currentSection = secMatch[1].trim();
      const secParts = splitDottedTomlKey(currentSection);
      inHeadersSection = secParts.some((p) => HEADER_CONTAINER_RE.test(p));
      outLines.push(line);
      continue;
    }

    const kvMatch =
      /^(\s*)((?:[A-Za-z0-9_-]+|"(?:\\.|[^"\\])+"|'[^']+')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"(?:\\.|[^"\\])+"|'[^']+'))*)(\s*=\s*)(.*)$/.exec(
        line,
      );
    if (!kvMatch?.[2] || kvMatch[4] === undefined) {
      outLines.push(line);
      continue;
    }

    const indent = kvMatch[1] ?? '';
    const rawKey = kvMatch[2];
    const eq = kvMatch[3] ?? ' = ';
    const rawVal = kvMatch[4];
    const keyParts = splitDottedTomlKey(rawKey);
    const joinedKey = keyParts.join('.');
    const fieldPath =
      currentSection.length > 0 ? `config.toml:${currentSection}.${joinedKey}` : `config.toml:${joinedKey}`;

    const isHeaderKey = keyParts.some((p) => HEADER_CONTAINER_RE.test(p));
    const isSecretKey = inHeadersSection || keyParts.some((p) => SECRET_KEY_RE.test(p));
    const unclosedDelim = detectUnclosedMultilineDelim(rawVal);
    const valTrim = rawVal.trim();
    const startsCollection = valTrim.startsWith('{') || valTrim.startsWith('[');
    const bracketDelta = startsCollection ? computeBracketDelta(rawVal) : 0;

    if (isHeaderKey && valTrim.startsWith('{')) {
      if (bracketDelta > 0) {
        pendingCollection = {
          prefix: `${indent}${rawKey}${eq}`,
          fieldPath,
          forceAll: true,
          depth: bracketDelta,
          lines: [rawVal],
        };
      } else {
        outLines.push(`${indent}${rawKey}${eq}${sanitizeInlineTomlTable(rawVal, fieldPath, true, redacted)}`);
      }
      continue;
    }

    if (isSecretKey || isHeaderKey) {
      redacted.add(fieldPath);
      if (unclosedDelim !== null) skippingMultilineDelim = unclosedDelim;
      else if (bracketDelta > 0) skippingBracketDepth = bracketDelta;
      outLines.push(`${indent}${rawKey}${eq}"${REDACTED_SENTINEL}"`);
      continue;
    }

    if (startsCollection) {
      if (bracketDelta < 0) throw new Error(`Unbalanced collection at ${fieldPath}`);
      if (bracketDelta > 0) {
        pendingCollection = {
          prefix: `${indent}${rawKey}${eq}`,
          fieldPath,
          forceAll: false,
          depth: bracketDelta,
          lines: [rawVal],
        };
      } else {
        outLines.push(`${indent}${rawKey}${eq}${sanitizeInlineTomlValue(rawVal, fieldPath, false, redacted)}`);
      }
      continue;
    }

    if (unclosedDelim !== null) {
      pendingMultiline = { delim: unclosedDelim, prefix: `${indent}${rawKey}${eq}`, fieldPath, lines: [rawVal] };
      continue;
    }
    outLines.push(`${indent}${rawKey}${eq}${sanitizeUrlAndAuthSecrets(rawVal, fieldPath, redacted)}`);
  }

  if (
    skippingMultilineDelim !== null ||
    pendingMultiline !== null ||
    pendingCollection !== null ||
    skippingBracketDepth > 0
  ) {
    throw new Error('Unterminated multiline value or collection in config.toml');
  }

  return { sanitized: outLines.join(eol), redacted: [...redacted].sort() };
}

function redactQuotedOrRaw(val: string): string {
  if (val.startsWith('"') && val.endsWith('"')) return `"${REDACTED_SENTINEL}"`;
  if (val.startsWith("'") && val.endsWith("'")) return `'${REDACTED_SENTINEL}'`;
  return REDACTED_SENTINEL;
}

function sanitizeInlineCommandSecrets(item: string, itemPath: string, redacted: Set<string>): string {
  let out = sanitizeUrlAndAuthSecrets(item, itemPath, redacted);
  out = out.replace(INLINE_CMD_KV_RE, (full, key: string, val: string) => {
    if (!SECRET_KEY_RE.test(key) && !ARG_SECRET_FLAG_RE.test(key)) return full;
    redacted.add(itemPath);
    return `${key}=${redactQuotedOrRaw(val)}`;
  });
  out = out.replace(INLINE_CMD_FLAG_RE, (full, lead: string, flag: string, sep: string, val: string) => {
    if (!ARG_SECRET_FLAG_RE.test(flag) && !ARG_USER_FLAG_RE.test(flag) && !ARG_HEADER_FLAG_RE.test(flag)) {
      return full;
    }
    redacted.add(itemPath);
    return `${lead}${flag}${sep}${redactQuotedOrRaw(val)}`;
  });
  return out;
}

function sanitizeMcpArgs(args: readonly unknown[], pathLabel: string, redacted: Set<string>): unknown[] {
  const out: unknown[] = [];
  let redactNextMode: 'none' | 'secret' | 'env' | 'header' = 'none';

  for (let i = 0; i < args.length; i += 1) {
    const item = args[i];
    const itemPath = `${pathLabel}[${String(i)}]`;
    if (typeof item !== 'string') {
      redactNextMode = 'none';
      out.push(item);
      continue;
    }
    if (redactNextMode === 'secret') {
      redactNextMode = 'none';
      redacted.add(itemPath);
      out.push(REDACTED_SENTINEL);
      continue;
    }
    if (redactNextMode === 'header') {
      redactNextMode = 'none';
      redacted.add(itemPath);
      const hdrMatch = /^([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(item);
      out.push(hdrMatch?.[1] ? `${hdrMatch[1]}: ${REDACTED_SENTINEL}` : REDACTED_SENTINEL);
      continue;
    }
    if (redactNextMode === 'env') {
      redactNextMode = 'none';
      const eqPos = item.indexOf('=');
      redacted.add(itemPath);
      out.push(eqPos > 0 ? `${item.slice(0, eqPos)}=${REDACTED_SENTINEL}` : REDACTED_SENTINEL);
      continue;
    }
    if (ARG_ENV_FLAG_RE.test(item)) {
      redactNextMode = 'env';
      out.push(item);
      continue;
    }
    if (ARG_HEADER_FLAG_RE.test(item)) {
      redactNextMode = 'header';
      out.push(item);
      continue;
    }
    if (ARG_USER_FLAG_RE.test(item)) {
      redactNextMode = 'secret';
      out.push(item);
      continue;
    }
    const envEqMatch = /^(--env|-e)=([^=]+)=(.*)$/i.exec(item);
    if (envEqMatch?.[1] && envEqMatch[2]) {
      redacted.add(itemPath);
      out.push(`${envEqMatch[1]}=${envEqMatch[2]}=${REDACTED_SENTINEL}`);
      continue;
    }
    const flagEqMatch = /^(--?[A-Za-z0-9_-]+)=(.+)$/.exec(item);
    if (
      flagEqMatch?.[1] &&
      flagEqMatch[2] !== undefined &&
      (ARG_SECRET_FLAG_RE.test(flagEqMatch[1]) || ARG_USER_FLAG_RE.test(flagEqMatch[1]))
    ) {
      redacted.add(itemPath);
      out.push(`${flagEqMatch[1]}=${REDACTED_SENTINEL}`);
      continue;
    }
    if (/^--?[A-Za-z0-9_-]+$/.test(item) && ARG_SECRET_FLAG_RE.test(item)) {
      redactNextMode = 'secret';
      out.push(item);
      continue;
    }
    const bareKvMatch = /^([A-Za-z_][A-Za-z0-9_.-]*)=(.+)$/.exec(item);
    if (bareKvMatch?.[1] && (SECRET_KEY_RE.test(bareKvMatch[1]) || ARG_SECRET_FLAG_RE.test(bareKvMatch[1]))) {
      redacted.add(itemPath);
      out.push(`${bareKvMatch[1]}=${REDACTED_SENTINEL}`);
      continue;
    }
    const headerInline = /^([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(item);
    if (headerInline?.[1] && SECRET_KEY_RE.test(headerInline[1])) {
      redacted.add(itemPath);
      out.push(`${headerInline[1]}: ${REDACTED_SENTINEL}`);
      continue;
    }
    out.push(sanitizeInlineCommandSecrets(item, itemPath, redacted));
  }
  return out;
}

function sanitizeJsonValue(
  value: unknown,
  pathLabel: string,
  redacted: Set<string>,
  forceRedactStrings = false,
): unknown {
  if (typeof value === 'string') {
    if (forceRedactStrings || PEM_PRIVATE_KEY_RE.test(value)) {
      redacted.add(pathLabel);
      return REDACTED_SENTINEL;
    }
    return sanitizeUrlAndAuthSecrets(value, pathLabel, redacted);
  }
  if (Array.isArray(value)) {
    return value.map((item, idx) =>
      sanitizeJsonValue(item, `${pathLabel}[${String(idx)}]`, redacted, forceRedactStrings),
    );
  }
  if (!isPlainObject(value)) return value;

  const clean = stripUnsafeKeys(value);
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(clean)) {
    const childPath = `${pathLabel}.${key}`;
    if (forceRedactStrings || SECRET_KEY_RE.test(key)) {
      if (typeof val === 'string' && val.length > 0) {
        redacted.add(childPath);
        out[key] = REDACTED_SENTINEL;
      } else {
        out[key] = sanitizeJsonValue(val, childPath, redacted, true);
      }
      continue;
    }
    if (JSON_SECRET_CONTAINER_RE.test(key)) {
      out[key] = sanitizeJsonValue(val, childPath, redacted, true);
      continue;
    }
    if (key === 'args' && Array.isArray(val)) {
      out[key] = sanitizeMcpArgs(val, childPath, redacted);
      continue;
    }
    out[key] = sanitizeJsonValue(val, childPath, redacted, false);
  }
  return out;
}

export function sanitizeMcpJson(content: string): { readonly sanitized: string; readonly redacted: readonly string[] } {
  const parsed: unknown = JSON.parse(content);
  if (!isPlainObject(parsed)) throw new Error('mcp.json must contain a JSON object');
  const redacted = new Set<string>();
  const sanitizedObj = sanitizeJsonValue(parsed, 'mcp.json', redacted, false);
  return { sanitized: `${JSON.stringify(sanitizedObj, null, 2)}\n`, redacted: [...redacted].sort() };
}

export function sanitizeJsonConfigGeneric(
  content: string,
  fileName: string,
): { readonly sanitized: string; readonly redacted: readonly string[] } {
  const parsed: unknown = JSON.parse(content);
  if (!isPlainObject(parsed)) throw new Error(`${fileName} must contain a JSON object`);
  const redacted = new Set<string>();
  const sanitizedObj = sanitizeJsonValue(parsed, fileName, redacted, false);
  return { sanitized: `${JSON.stringify(sanitizedObj, null, 2)}\n`, redacted: [...redacted].sort() };
}
