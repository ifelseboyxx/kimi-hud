import type { TomlStatusLineState, TomlValidationResult } from '../types.ts';
import {
  decodeTomlMultilineBody,
  escapeTomlBasicString,
  findMultilineClosingIndex,
  normalizeTomlKeyPath,
  parseInlineStatusLineTable,
  parseTomlStringValue,
  scanTomlCollectionLine,
  stripTomlCommentOutsideQuotes,
  validateInlineTomlValue,
  validateSimpleTomlValue,
  type CollectionScanState,
} from './toml-helpers.ts';

export {
  detectWindowsCmdQuoteHazard,
  hasUnquotedShellMetachar,
  isKimiHudStatusLineCommand,
} from './statusline-command.ts';
export { escapeTomlBasicString } from './toml-helpers.ts';

const SECTION_HEADER_RE = /^\s*(\[\[?)\s*([^\]]+?)\s*(\]\]?)\s*(?:#.*)?$/;
const KEY_ASSIGN_RE =
  /^\s*((?:[A-Za-z0-9_-]+|"(?:\\.|[^"\\])+"|'[^']+')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"(?:\\.|[^"\\])+"|'[^']+'))*)\s*=\s*(.*)$/;

interface PendingMultilineState {
  readonly delim: '"""' | "'''";
  readonly startLine: number;
  readonly isCommand: boolean;
  readonly isDottedRoot: boolean;
  readonly chunks: string[];
}

interface PendingCollectionState {
  readonly startLine: number;
  readonly keyName: string;
  readonly chunks: string[];
  readonly scan: CollectionScanState;
}

export function inspectTuiTomlStatusLine(content: string): TomlValidationResult {
  const emptyState: TomlStatusLineState = {
    command: null,
    commandLineIndex: null,
    commandEndLineIndex: null,
    sectionHeaderIndex: null,
    sectionEndIndex: null,
    isDottedRootKey: false,
    isInlineTable: false,
    hasDottedStatusLineKeys: false,
    lastDottedStatusLineIndex: null,
  };

  if (content.includes('\0')) {
    return { valid: false, error: 'NUL byte detected in TOML file', state: emptyState };
  }

  const lines = content.split(/\r?\n/);
  let currentSection = '';
  let sectionInstance = 0;
  let sectionHeaderIndex: number | null = null;
  let sectionEndIndex: number | null = null;
  let command: string | null = null;
  let commandLineIndex: number | null = null;
  let commandEndLineIndex: number | null = null;
  let isDottedRootKey = false;
  let isInlineTable = false;
  let hasDottedStatusLineKeys = false;
  let lastDottedStatusLineIndex: number | null = null;
  let pendingCollection: PendingCollectionState | null = null;
  let pendingMultiline: PendingMultilineState | null = null;
  const seenTables = new Set<string>();
  const implicitRootTables = new Set<string>();
  const seenKeys = new Set<string>();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (pendingMultiline !== null) {
      let found;
      try {
        found = findMultilineClosingIndex(line, pendingMultiline.delim, 0);
      } catch (err: unknown) {
        return {
          valid: false,
          error: `Invalid multiline string at line ${String(i + 1)}: ${err instanceof Error ? err.message : String(err)}`,
          state: emptyState,
        };
      }
      if (found === null) {
        pendingMultiline.chunks.push(line);
        continue;
      }
      const trailing = stripTomlCommentOutsideQuotes(line.slice(found.delimEnd));
      if (trailing.length > 0) {
        return {
          valid: false,
          error: `Unexpected tokens after multiline string at line ${String(i + 1)}`,
          state: emptyState,
        };
      }
      pendingMultiline.chunks.push(line.slice(0, found.contentEnd));
      let decoded: string;
      try {
        decoded = decodeTomlMultilineBody(pendingMultiline.delim, pendingMultiline.chunks.join('\n'));
      } catch (err: unknown) {
        return {
          valid: false,
          error: `Invalid multiline string ending at line ${String(i + 1)}: ${err instanceof Error ? err.message : String(err)}`,
          state: emptyState,
        };
      }
      if (pendingMultiline.isCommand) {
        if (commandLineIndex !== null) {
          return {
            valid: false,
            error: `Duplicate status_line.command at line ${String(pendingMultiline.startLine + 1)}`,
            state: emptyState,
          };
        }
        command = decoded;
        commandLineIndex = pendingMultiline.startLine;
        commandEndLineIndex = i;
        isDottedRootKey = pendingMultiline.isDottedRoot;
      }
      pendingMultiline = null;
      continue;
    }

    if (pendingCollection !== null) {
      if (!scanTomlCollectionLine(line, pendingCollection.scan)) {
        return { valid: false, error: `Invalid multiline array at line ${String(i + 1)}`, state: emptyState };
      }
      pendingCollection.chunks.push(line);
      if (pendingCollection.scan.depth === 0 && pendingCollection.scan.quote === null) {
        const joined = pendingCollection.chunks.join('\n');
        if (!validateInlineTomlValue(joined, 0, true)) {
          return {
            valid: false,
            error: `Invalid TOML array for key "${pendingCollection.keyName}" at line ${String(pendingCollection.startLine + 1)}`,
            state: emptyState,
          };
        }
        pendingCollection = null;
      }
      continue;
    }

    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;

    if (trimmed.startsWith('[')) {
      const headerMatch = SECTION_HEADER_RE.exec(line);
      if (!headerMatch?.[1] || !headerMatch[2] || !headerMatch[3]) {
        return { valid: false, error: `Invalid TOML table header at line ${String(i + 1)}`, state: emptyState };
      }
      const open = headerMatch[1];
      const close = headerMatch[3];
      if ((open === '[' && close !== ']') || (open === '[[' && close !== ']]')) {
        return {
          valid: false,
          error: `Mismatched brackets in TOML header at line ${String(i + 1)}`,
          state: emptyState,
        };
      }
      let sectionName: string;
      try {
        sectionName = normalizeTomlKeyPath(headerMatch[2].trim());
      } catch (err: unknown) {
        return {
          valid: false,
          error: `Invalid TOML header key at line ${String(i + 1)}: ${err instanceof Error ? err.message : String(err)}`,
          state: emptyState,
        };
      }
      const isArrayTable = open === '[[';
      if (isArrayTable && sectionName === 'status_line') {
        return {
          valid: false,
          error: `Array table [[status_line]] at line ${String(i + 1)} is invalid`,
          state: emptyState,
        };
      }
      if (
        !isArrayTable &&
        (seenTables.has(sectionName) || seenKeys.has(`ROOT::${sectionName}`) || implicitRootTables.has(sectionName))
      ) {
        return {
          valid: false,
          error: `Duplicate TOML table [${sectionName}] at line ${String(i + 1)}`,
          state: emptyState,
        };
      }
      if (!isArrayTable) seenTables.add(sectionName);
      if (currentSection === 'status_line' && sectionEndIndex === null) sectionEndIndex = i;
      if (sectionName === 'status_line') sectionHeaderIndex = i;
      currentSection = sectionName;
      sectionInstance += 1;
      continue;
    }

    const kvMatch = KEY_ASSIGN_RE.exec(line);
    if (!kvMatch?.[1] || kvMatch[2] === undefined) {
      return { valid: false, error: `Invalid TOML statement at line ${String(i + 1)}`, state: emptyState };
    }
    let normalizedKey: string;
    try {
      normalizedKey = normalizeTomlKeyPath(kvMatch[1].trim());
    } catch (err: unknown) {
      return {
        valid: false,
        error: `Invalid TOML key at line ${String(i + 1)}: ${err instanceof Error ? err.message : String(err)}`,
        state: emptyState,
      };
    }

    const scopedKey = `${currentSection}#${String(sectionInstance)}::${normalizedKey}`;
    const fullPath = currentSection.length > 0 ? `${currentSection}.${normalizedKey}` : normalizedKey;
    if (seenKeys.has(scopedKey) || (!currentSection.includes('[') && seenKeys.has(`ROOT::${fullPath}`))) {
      return { valid: false, error: `Duplicate TOML key "${fullPath}" at line ${String(i + 1)}`, state: emptyState };
    }
    seenKeys.add(scopedKey);
    if (seenTables.has(currentSection) || currentSection === '') {
      seenKeys.add(`ROOT::${fullPath}`);
    }
    if (currentSection === '' && normalizedKey.includes('.')) {
      const segs = normalizedKey.split('.');
      for (let s = 1; s < segs.length; s += 1) {
        implicitRootTables.add(segs.slice(0, s).join('.'));
      }
      if (segs[0] === 'status_line') {
        hasDottedStatusLineKeys = true;
        lastDottedStatusLineIndex = i;
      }
    }

    const rawVal = kvMatch[2].trim();

    if (fullPath === 'status_line') {
      if (commandLineIndex !== null || seenTables.has('status_line') || implicitRootTables.has('status_line')) {
        return { valid: false, error: `Duplicate status_line definition at line ${String(i + 1)}`, state: emptyState };
      }
      try {
        const inlineParsed = parseInlineStatusLineTable(rawVal);
        command = inlineParsed.command;
        commandLineIndex = i;
        commandEndLineIndex = i;
        isDottedRootKey = true;
        isInlineTable = true;
        if (command !== null) seenKeys.add('ROOT::status_line.command');
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          valid: false,
          error: `Invalid inline status_line at line ${String(i + 1)}: ${msg}`,
          state: emptyState,
        };
      }
      continue;
    }

    if (rawVal.startsWith('"""') || rawVal.startsWith("'''")) {
      const delim: '"""' | "'''" = rawVal.startsWith('"""') ? '"""' : "'''";
      let sameLineClose;
      try {
        sameLineClose = findMultilineClosingIndex(rawVal, delim, 3);
      } catch (err: unknown) {
        return {
          valid: false,
          error: `Invalid multiline string at line ${String(i + 1)}: ${err instanceof Error ? err.message : String(err)}`,
          state: emptyState,
        };
      }
      if (sameLineClose === null) {
        pendingMultiline = {
          delim,
          startLine: i,
          isCommand: fullPath === 'status_line.command',
          isDottedRoot: currentSection === '',
          chunks: [rawVal.slice(3)],
        };
        continue;
      }
    }

    const uncommented = stripTomlCommentOutsideQuotes(rawVal);
    if (uncommented.startsWith('{')) {
      if (!validateInlineTomlValue(rawVal, 0, false)) {
        return {
          valid: false,
          error: `Invalid TOML inline table for key "${normalizedKey}" at line ${String(i + 1)}`,
          state: emptyState,
        };
      }
    } else if (uncommented.startsWith('[')) {
      const scan: CollectionScanState = { quote: null, escaped: false, depth: 0 };
      if (!scanTomlCollectionLine(rawVal, scan)) {
        return { valid: false, error: `Unbalanced brackets at line ${String(i + 1)}`, state: emptyState };
      }
      if (scan.depth === 0 && scan.quote === null) {
        if (!validateInlineTomlValue(rawVal, 0, false)) {
          return {
            valid: false,
            error: `Invalid TOML array for key "${normalizedKey}" at line ${String(i + 1)}`,
            state: emptyState,
          };
        }
      } else {
        pendingCollection = { startLine: i, keyName: normalizedKey, chunks: [rawVal], scan };
      }
    } else if (!validateSimpleTomlValue(rawVal)) {
      return {
        valid: false,
        error: `Invalid TOML value for key "${normalizedKey}" at line ${String(i + 1)}`,
        state: emptyState,
      };
    }

    if (fullPath === 'status_line.command') {
      if (commandLineIndex !== null) {
        return { valid: false, error: `Duplicate status_line.command at line ${String(i + 1)}`, state: emptyState };
      }
      try {
        command = parseTomlStringValue(rawVal);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          valid: false,
          error: `Invalid [status_line].command at line ${String(i + 1)}: ${msg}`,
          state: emptyState,
        };
      }
      commandLineIndex = i;
      commandEndLineIndex = i;
      isDottedRootKey = currentSection === '';
    }
  }

  if (pendingMultiline !== null || pendingCollection !== null) {
    return { valid: false, error: 'Unterminated multiline value or array in TOML file', state: emptyState };
  }
  if (sectionHeaderIndex !== null && sectionEndIndex === null) sectionEndIndex = lines.length;

  return {
    valid: true,
    error: null,
    state: {
      command,
      commandLineIndex,
      commandEndLineIndex,
      sectionHeaderIndex,
      sectionEndIndex,
      isDottedRootKey,
      isInlineTable,
      hasDottedStatusLineKeys,
      lastDottedStatusLineIndex,
    },
  };
}

export function setTuiTomlStatusLineCommand(content: string, newCommand: string): string {
  const inspected = inspectTuiTomlStatusLine(content);
  if (!inspected.valid) throw new Error(inspected.error ?? 'Invalid tui.toml');

  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const encodedLine = `command = ${escapeTomlBasicString(newCommand)}`;
  if (content.trim().length === 0) return `[status_line]${eol}${encodedLine}${eol}`;

  const hasTrailingNewline = content.endsWith('\n');
  const lines = content.split(/\r?\n/);
  if (hasTrailingNewline && lines[lines.length - 1] === '') lines.pop();

  const { state } = inspected;
  if (state.commandLineIndex !== null) {
    const span = (state.commandEndLineIndex ?? state.commandLineIndex) - state.commandLineIndex + 1;
    if (state.isInlineTable === true) {
      const existingLine = lines[state.commandLineIndex] ?? '';
      const eqIdx = existingLine.indexOf('=');
      const parsed = parseInlineStatusLineTable(existingLine.slice(eqIdx + 1));
      const kept = parsed.entries.filter((e) => e.normKey !== 'command').map((e) => `${e.rawKey} = ${e.rawValue}`);
      kept.push(`command = ${escapeTomlBasicString(newCommand)}`);
      lines.splice(state.commandLineIndex, span, `status_line = { ${kept.join(', ')} }`);
    } else {
      const replacement = state.isDottedRootKey
        ? `status_line.command = ${escapeTomlBasicString(newCommand)}`
        : encodedLine;
      lines.splice(state.commandLineIndex, span, replacement);
    }
  } else if (state.sectionHeaderIndex !== null) {
    lines.splice(state.sectionHeaderIndex + 1, 0, encodedLine);
  } else if (state.hasDottedStatusLineKeys === true) {
    const insertIdx = (state.lastDottedStatusLineIndex ?? 0) + 1;
    lines.splice(insertIdx, 0, `status_line.command = ${escapeTomlBasicString(newCommand)}`);
  } else {
    if (lines.length > 0 && (lines[lines.length - 1] ?? '').trim().length > 0) lines.push('');
    lines.push('[status_line]', encodedLine);
  }

  const result = `${lines.join(eol)}${eol}`;
  const recheck = inspectTuiTomlStatusLine(result);
  if (!recheck.valid) throw new Error(`Generated invalid tui.toml: ${recheck.error ?? 'validation failed'}`);
  return result;
}

export function removeTuiTomlStatusLineCommand(content: string): string {
  const inspected = inspectTuiTomlStatusLine(content);
  if (!inspected.valid) throw new Error(inspected.error ?? 'Invalid tui.toml');
  const { state } = inspected;
  if (state.commandLineIndex === null || state.command === null) return content;

  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const hasTrailingNewline = content.endsWith('\n');
  const lines = content.split(/\r?\n/);
  if (hasTrailingNewline && lines[lines.length - 1] === '') lines.pop();

  const span = (state.commandEndLineIndex ?? state.commandLineIndex) - state.commandLineIndex + 1;
  if (state.isInlineTable === true) {
    const existingLine = lines[state.commandLineIndex] ?? '';
    const eqIdx = existingLine.indexOf('=');
    const parsed = parseInlineStatusLineTable(existingLine.slice(eqIdx + 1));
    const kept = parsed.entries.filter((e) => e.normKey !== 'command').map((e) => `${e.rawKey} = ${e.rawValue}`);
    if (kept.length > 0) {
      lines.splice(state.commandLineIndex, span, `status_line = { ${kept.join(', ')} }`);
    } else {
      lines.splice(state.commandLineIndex, span);
    }
  } else {
    lines.splice(state.commandLineIndex, span);
  }

  if (state.sectionHeaderIndex !== null && !state.isDottedRootKey) {
    const headerIdx = state.sectionHeaderIndex;
    const endIdx = (state.sectionEndIndex ?? lines.length + span) - span;
    let hasOtherContent = false;
    for (let i = headerIdx + 1; i < endIdx && i < lines.length; i += 1) {
      if ((lines[i] ?? '').trim().length > 0) {
        hasOtherContent = true;
        break;
      }
    }
    if (!hasOtherContent) {
      lines.splice(headerIdx, 1);
      let idx = headerIdx;
      while (
        idx > 0 &&
        idx < lines.length &&
        (lines[idx - 1] ?? '').trim() === '' &&
        (lines[idx] ?? '').trim() === ''
      ) {
        lines.splice(idx - 1, 1);
        idx -= 1;
      }
    }
  }

  while (lines.length > 0 && (lines[lines.length - 1] ?? '').trim() === '') lines.pop();
  const result = lines.length > 0 ? `${lines.join(eol)}${eol}` : '';
  if (result.length > 0) {
    const recheck = inspectTuiTomlStatusLine(result);
    if (!recheck.valid) throw new Error(`Generated invalid tui.toml: ${recheck.error ?? 'validation failed'}`);
  }
  return result;
}
