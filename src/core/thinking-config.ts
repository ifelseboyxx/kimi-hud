import { nonEmptyStr } from './guards.ts';
import { detectUnclosedMultilineDelim, splitDottedTomlKey } from './profile-merge.ts';
import {
  parseTomlStringArray,
  scanTomlCollectionLine,
  splitInlineCollection,
  type CollectionScanState,
} from './toml-collections.ts';
import { findMultilineClosingIndex, parseTomlStringValue, stripTomlCommentOutsideQuotes } from './toml-helpers.ts';

const MAX_PENDING_COLLECTION_LINES = 256;
const MAX_PENDING_COLLECTION_CHARS = 64 * 1024;
const MAX_CONFIG_TOML_LINES = 8_192;
const MAX_THINKING_EFFORT_LEN = 32;

export interface ResolveThinkingEffortOptions {
  readonly model?: string | null;
  readonly modelAlias?: string | null;
  readonly envEffort?: string | null;
}

interface MutableThinkingSection {
  enabled?: boolean;
  effort?: string;
}

interface MutableModelFields {
  model?: string;
  displayName?: string;
  capabilities?: readonly string[];
  adaptiveThinking?: boolean;
  supportEfforts?: readonly string[];
  defaultEffort?: string;
}

interface MutableModelEntry {
  readonly base: MutableModelFields;
  readonly overrides: MutableModelFields;
}

interface EffectiveModelConfig {
  readonly model?: string;
  readonly displayName?: string;
  readonly capabilities: readonly string[];
  readonly adaptiveThinking: boolean;
  readonly supportEfforts: readonly string[];
  readonly defaultEffort?: string;
}

interface ParsedThinkingConfig {
  defaultModel?: string;
  readonly thinking: MutableThinkingSection;
  readonly models: Map<string, MutableModelEntry>;
}

interface PendingCollection {
  readonly section: readonly string[] | null;
  readonly key: string;
  readonly scanState: CollectionScanState;
  lines: string[];
  chars: number;
}

function normalizeEffort(value: string | null | undefined): string | undefined {
  const clean = nonEmptyStr(value);
  return clean !== undefined ? clean.slice(0, MAX_THINKING_EFFORT_LEN).toLowerCase() : undefined;
}

function splitTomlAssignment(line: string): { readonly key: string; readonly value: string } | null {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? '';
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
    if (ch === '#') return null;
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '=') {
      const key = line.slice(0, i).trim();
      const value = line.slice(i + 1).trim();
      return key.length > 0 && value.length > 0 ? { key, value } : null;
    }
  }
  return null;
}

function parseTomlBoolean(raw: string): boolean | null {
  const clean = stripTomlCommentOutsideQuotes(raw);
  if (clean === 'true') return true;
  if (clean === 'false') return false;
  return null;
}

function tryParseTomlString(raw: string): string | null {
  try {
    return parseTomlStringValue(raw);
  } catch {
    return null;
  }
}

function applyThinkingField(thinking: MutableThinkingSection, field: string, rawValue: string): void {
  if (field === 'enabled') {
    const val = parseTomlBoolean(rawValue);
    if (val !== null) thinking.enabled = val;
  } else if (field === 'effort') {
    const val = tryParseTomlString(rawValue);
    if (val !== null) thinking.effort = val;
  }
}

function forEachInlineTableEntry(raw: string, onField: (field: string, rawValue: string) => void): void {
  const cleaned = stripTomlCommentOutsideQuotes(raw);
  if (!cleaned.startsWith('{') || !cleaned.endsWith('}')) return;
  const inner = cleaned.slice(1, -1).trim();
  if (inner.length === 0) return;
  let entries: string[];
  try {
    entries = splitInlineCollection(inner, false, false);
  } catch {
    return;
  }
  for (const entry of entries) {
    const kv = splitTomlAssignment(entry);
    if (kv === null) continue;
    let keyParts: string[];
    try {
      keyParts = splitDottedTomlKey(kv.key);
    } catch {
      continue;
    }
    if (keyParts.length === 1 && keyParts[0] !== undefined) {
      onField(keyParts[0], kv.value);
    }
  }
}

function applyModelField(target: MutableModelFields, field: string, rawValue: string): void {
  switch (field) {
    case 'model': {
      const val = tryParseTomlString(rawValue);
      if (val !== null) target.model = val;
      return;
    }
    case 'display_name': {
      const val = tryParseTomlString(rawValue);
      if (val !== null) target.displayName = val;
      return;
    }
    case 'capabilities': {
      const arr = parseTomlStringArray(rawValue);
      if (arr !== null) target.capabilities = arr;
      return;
    }
    case 'adaptive_thinking': {
      const val = parseTomlBoolean(rawValue);
      if (val !== null) target.adaptiveThinking = val;
      return;
    }
    case 'support_efforts': {
      const arr = parseTomlStringArray(rawValue);
      if (arr !== null) target.supportEfforts = arr;
      return;
    }
    case 'default_effort': {
      const val = tryParseTomlString(rawValue);
      if (val !== null) target.defaultEffort = val;
      return;
    }
    default:
      return;
  }
}

function getOrCreateModelEntry(models: Map<string, MutableModelEntry>, alias: string): MutableModelEntry {
  const existing = models.get(alias);
  if (existing !== undefined) return existing;
  const created: MutableModelEntry = { base: {}, overrides: {} };
  models.set(alias, created);
  return created;
}

function applyParsedAssignment(
  parsed: ParsedThinkingConfig,
  section: readonly string[],
  rawKey: string,
  rawValue: string,
): void {
  let keyParts: string[];
  try {
    keyParts = splitDottedTomlKey(rawKey);
  } catch {
    return;
  }
  const path = [...section, ...keyParts];
  if (path.length === 0) return;

  if (path.length === 1) {
    if (path[0] === 'default_model') {
      const val = tryParseTomlString(rawValue);
      if (val !== null) parsed.defaultModel = val;
    } else if (path[0] === 'thinking') {
      forEachInlineTableEntry(rawValue, (field, value) => applyThinkingField(parsed.thinking, field, value));
    }
    return;
  }

  if (path[0] === 'thinking' && path.length === 2 && path[1] !== undefined) {
    applyThinkingField(parsed.thinking, path[1], rawValue);
    return;
  }

  if (path[0] === 'models' && path.length >= 3) {
    const alias = path[1];
    if (alias === undefined || alias.length === 0) return;
    if (path.length === 3 && path[2] === 'overrides') {
      const target = getOrCreateModelEntry(parsed.models, alias).overrides;
      forEachInlineTableEntry(rawValue, (field, value) => applyModelField(target, field, value));
    } else if (path.length === 3 && path[2] !== undefined) {
      applyModelField(getOrCreateModelEntry(parsed.models, alias).base, path[2], rawValue);
    } else if (path.length === 4 && path[2] === 'overrides' && path[3] !== undefined) {
      applyModelField(getOrCreateModelEntry(parsed.models, alias).overrides, path[3], rawValue);
    }
  }
}

function parseSectionHeader(trimmed: string): readonly string[] | null {
  if (trimmed.startsWith('[[')) return null;
  const clean = stripTomlCommentOutsideQuotes(trimmed);
  if (!clean.startsWith('[') || !clean.endsWith(']')) return null;
  try {
    return splitDottedTomlKey(clean.slice(1, -1).trim());
  } catch {
    return null;
  }
}

function parseKimiThinkingConfig(rawToml: string): ParsedThinkingConfig {
  const parsed: ParsedThinkingConfig = {
    thinking: {},
    models: new Map<string, MutableModelEntry>(),
  };
  let currentSection: readonly string[] | null = [];
  let pendingMultilineDelim: '"""' | "'''" | null = null;
  let pendingCollection: PendingCollection | null = null;
  let lineCount = 0;

  for (const line of rawToml.split(/\r?\n/)) {
    lineCount += 1;
    if (lineCount > MAX_CONFIG_TOML_LINES) break;
    if (pendingMultilineDelim !== null) {
      try {
        if (findMultilineClosingIndex(line, pendingMultilineDelim, 0) !== null) {
          pendingMultilineDelim = null;
        }
      } catch {
        pendingMultilineDelim = null;
      }
      continue;
    }

    if (pendingCollection !== null) {
      pendingCollection.lines.push(line);
      pendingCollection.chars += line.length + 1;
      const ok = scanTomlCollectionLine(line, pendingCollection.scanState);
      if (
        !ok ||
        pendingCollection.lines.length > MAX_PENDING_COLLECTION_LINES ||
        pendingCollection.chars > MAX_PENDING_COLLECTION_CHARS
      ) {
        pendingCollection = null;
        continue;
      }
      if (pendingCollection.scanState.depth === 0) {
        const completed = pendingCollection;
        pendingCollection = null;
        if (completed.section !== null) {
          applyParsedAssignment(parsed, completed.section, completed.key, completed.lines.join('\n'));
        }
      }
      continue;
    }

    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;

    if (trimmed.startsWith('[')) {
      currentSection = parseSectionHeader(trimmed);
      continue;
    }

    const kv = splitTomlAssignment(line);
    if (kv === null) continue;

    const unclosedDelim = detectUnclosedMultilineDelim(kv.value);
    if (unclosedDelim !== null) {
      pendingMultilineDelim = unclosedDelim;
      continue;
    }

    if (kv.value.startsWith('[') || kv.value.startsWith('{')) {
      const scanState: CollectionScanState = { quote: null, escaped: false, depth: 0 };
      const ok = scanTomlCollectionLine(kv.value, scanState);
      if (!ok) continue;
      if (scanState.depth > 0) {
        pendingCollection = {
          section: currentSection,
          key: kv.key,
          scanState,
          lines: [kv.value],
          chars: kv.value.length,
        };
        continue;
      }
    }

    if (currentSection !== null) {
      applyParsedAssignment(parsed, currentSection, kv.key, kv.value);
    }
  }

  return parsed;
}

function toEffectiveModelConfig(entry: MutableModelEntry): EffectiveModelConfig {
  const { base, overrides } = entry;
  const supportEfforts = overrides.supportEfforts ?? base.supportEfforts ?? [];
  let defaultEffort = overrides.defaultEffort ?? base.defaultEffort;
  if (overrides.supportEfforts !== undefined && overrides.defaultEffort === undefined && defaultEffort !== undefined) {
    const normalizedEfforts = supportEfforts.map((e) => e.trim().toLowerCase());
    const normalizedDefault = normalizeEffort(defaultEffort);
    if (normalizedDefault === undefined || !normalizedEfforts.includes(normalizedDefault)) {
      defaultEffort = undefined;
    }
  }
  return {
    model: overrides.model ?? base.model,
    displayName: overrides.displayName ?? base.displayName,
    capabilities: overrides.capabilities ?? base.capabilities ?? [],
    adaptiveThinking: overrides.adaptiveThinking ?? base.adaptiveThinking ?? false,
    supportEfforts,
    defaultEffort,
  };
}

function matchModelByIdentifier(
  parsed: ParsedThinkingConfig,
  effectiveModels: ReadonlyMap<string, EffectiveModelConfig>,
  identifier: string,
): EffectiveModelConfig | null {
  const exactAlias = effectiveModels.get(identifier);
  if (exactAlias !== undefined) return exactAlias;

  const defaultCfg = parsed.defaultModel !== undefined ? effectiveModels.get(parsed.defaultModel) : undefined;
  if (defaultCfg !== undefined && (defaultCfg.displayName === identifier || defaultCfg.model === identifier)) {
    return defaultCfg;
  }

  for (const cfg of effectiveModels.values()) {
    if (cfg.displayName === identifier) return cfg;
  }
  for (const cfg of effectiveModels.values()) {
    if (cfg.model === identifier) return cfg;
  }
  return null;
}

function findMatchingModel(
  parsed: ParsedThinkingConfig,
  effectiveModels: ReadonlyMap<string, EffectiveModelConfig>,
  options: ResolveThinkingEffortOptions,
): EffectiveModelConfig | null {
  const aliasQuery = nonEmptyStr(options.modelAlias);
  const modelQuery = nonEmptyStr(options.model);

  if (aliasQuery !== undefined) {
    const byAlias = effectiveModels.get(aliasQuery);
    if (byAlias !== undefined) {
      if (
        modelQuery === undefined ||
        aliasQuery === modelQuery ||
        byAlias.displayName === modelQuery ||
        byAlias.model === modelQuery
      ) {
        return byAlias;
      }
    } else if (modelQuery === undefined) {
      return matchModelByIdentifier(parsed, effectiveModels, aliasQuery);
    }
  }

  if (modelQuery !== undefined) {
    return matchModelByIdentifier(parsed, effectiveModels, modelQuery);
  }

  if (parsed.defaultModel !== undefined) {
    return effectiveModels.get(parsed.defaultModel) ?? null;
  }
  return null;
}

export function resolveThinkingEffortFromConfigToml(
  rawToml: string,
  options: ResolveThinkingEffortOptions = {},
): string | null {
  const parsed = parseKimiThinkingConfig(rawToml);
  const effectiveModels = new Map<string, EffectiveModelConfig>();
  for (const [alias, entry] of parsed.models.entries()) {
    effectiveModels.set(alias, toEffectiveModelConfig(entry));
  }

  const matched = findMatchingModel(parsed, effectiveModels, options);
  const envEffort = normalizeEffort(options.envEffort);
  const configEffort = normalizeEffort(parsed.thinking.effort);
  const explicitlyDisabled = parsed.thinking.enabled === false;

  if (matched === null) {
    if (envEffort !== undefined) return envEffort;
    if (explicitlyDisabled) return 'off';
    return configEffort ?? null;
  }

  const caps = new Set(matched.capabilities.map((c) => c.trim().toLowerCase()));
  const alwaysThinking = caps.has('always_thinking');
  const efforts = matched.supportEfforts.map((e) => e.trim().toLowerCase()).filter((e) => e.length > 0);
  const supportsThinking = alwaysThinking || matched.adaptiveThinking || caps.has('thinking') || efforts.length > 0;
  if (!supportsThinking) return null;

  const declaredDefault = normalizeEffort(matched.defaultEffort);
  const defaultEffortForModel =
    efforts.length > 0
      ? declaredDefault !== undefined && efforts.includes(declaredDefault)
        ? declaredDefault
        : (efforts[Math.floor(efforts.length / 2)] ?? 'on')
      : 'on';

  let effort: string;
  if (envEffort !== undefined) {
    effort = envEffort;
  } else if (explicitlyDisabled) {
    effort = 'off';
  } else {
    effort = configEffort ?? defaultEffortForModel;
  }

  if (effort === 'off' && alwaysThinking) {
    effort = configEffort !== undefined && configEffort !== 'off' ? configEffort : defaultEffortForModel;
  }

  if (effort === 'off') return 'off';
  if (efforts.length === 0) return 'on';
  if (effort === 'on' || !efforts.includes(effort)) return defaultEffortForModel;
  return effort;
}
