import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMainEntry } from '../src/core/fs-utils.ts';
import { DEFAULT_HUD_CONFIG } from '../src/core/hud-config.ts';
import { visibleWidth } from '../src/render/ansi.ts';
import { createPreviewQuota, formatStatusLine, PREVIEW_PAYLOAD } from '../src/render/format-statusline.ts';
import type { GitRepoStatus, KimiStatusLinePayload, ProgressRun, SessionMetrics } from '../src/types.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Fixed clock so the committed asset is reproducible.
const PREVIEW_NOW_MS = Date.UTC(2026, 10, 28, 12, 0, 0);
const LINE_HEIGHT_PX = 24;
const PAD_TOP_PX = 58;
const PAD_BOTTOM_PX = 24;
const SVG_WIDTH_PX = 1440;
// The terminal theme the HUD is used in, so the asset looks like a real session.
const BACKGROUND_FILL = '#272a31';
const BORDER_STROKE = '#3a3e46';
const DEFAULT_FILL = '#e2e8f0';
const DIM_FILL = '#64748b';
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const OSC_RE = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, 'g');
const SGR_RE = new RegExp(`${ESC}\\[([0-9;]*)m`, 'g');
const SGR_FILLS: Readonly<Record<string, string>> = {
  '32': '#4ade80',
  '33': '#facc15',
  '35': '#c084fc',
  '36': '#22d3ee',
  '90': '#94a3b8',
  '91': '#f87171',
  '92': '#4ade80',
  '93': '#facc15',
  '94': '#60a5fa',
  '95': '#c084fc',
  '96': '#38bdf8',
  '97': '#f1f5f9',
};

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function createPreviewFixture(nowMs: number): {
  readonly payload: KimiStatusLinePayload;
  readonly session: SessionMetrics;
  readonly git: GitRepoStatus;
} {
  const payload: KimiStatusLinePayload = {
    ...PREVIEW_PAYLOAD,
    model: 'K3.1 Pro',
    sessionId: 'ses-20261128',
  };
  const session: SessionMetrics = {
    sessionId: 'ses-20261128',
    sessionDir: null,
    workDir: payload.cwd,
    title: null,
    modelAlias: 'kimi-code/k3.1-pro',
    thinkingEffort: 'high',
    permissionMode: 'auto',
    usage: {
      inputOther: 18_000,
      output: 10_000,
      inputCacheRead: 120_000,
      inputCacheCreation: 0,
      totalInput: 138_000,
      totalTokens: 148_000,
      cacheHitRate: 120_000 / 138_000,
    },
    cost: {
      model: 'kimi-code/k3.1-pro',
      usd: 0.185,
      cny: 1.34,
      knownModel: true,
      estimated: true,
    },
    perf: {
      lastTtftMs: 410,
      avgTtftMs: 430,
      lastThroughputTokPerSec: 86,
      avgThroughputTokPerSec: 78,
      lastTurnDurationMs: 31_000,
      totalTurnDurationMs: 1_033_000,
      turnCount: 6,
      sampleCount: 8,
    },
    contextTokens: 110_000,
    compacting: false,
    compaction: { count: 0, last: null },
    turnActive: true,
    turnStartedAt: nowMs - 84_000,
    retryingAttempt: null,
    lastError: null,
    swarmMode: false,
    towerMode: false,
    activeTools: [],
    recentTools: [],
    toolCallCount: 6,
    skills: [],
    mcps: [],
    agentsMdFiles: [],
    subagents: [],
    todos: { total: 4, done: 2, inProgress: 1, pending: 1, activeTitle: null, items: [] },
    pendingApprovals: [],
    backgroundTasks: [],
    wireFilesScanned: 1,
    updatedAt: nowMs,
  };
  const git: GitRepoStatus = {
    branch: 'main',
    detached: false,
    dirty: true,
    changedFiles: 2,
    conflictedCount: 0,
    stagedCount: 1,
    unstagedCount: 1,
    untrackedCount: 0,
    ahead: 1,
    behind: 0,
    addedLines: 48,
    deletedLines: 12,
    repoRoot: payload.cwd,
    collectedAt: nowMs,
  };
  return { payload, session, git };
}

/** Fictional dispatched agents, so the asset needs no screenshot of a real session. */
function dispatchedRun(nowMs: number): ProgressRun {
  const job = (name: string, title: string, ageSec: number): ProgressRun['jobs'][number] => ({
    name,
    title,
    state: 'running',
    startedAtMs: nowMs - ageSec * 1000,
    lastAtMs: nowMs - 1000,
    endedAtMs: null,
    action: null,
    steps: 7,
    reason: '',
  });
  return {
    pid: 1,
    caller: 'kimi',
    sessionId: undefined,
    cwd: '/Users/me/work/kimi-hud',
    closedAtMs: null,
    isDispatcherAlive: true,
    jobs: [job('CodeBuddy', 'Review docs', 139), job('Codex', 'Fix the parser', 82)],
  };
}

/** Converts one ANSI-colored line into SVG tspans, preserving truecolor, SGR 16, bold, and dim. */
function ansiLineToTspans(rawLine: string): string {
  const line = rawLine.replace(OSC_RE, '');
  let fg: string | null = null;
  let bold = false;
  let dim = false;
  let out = '';
  let cursor = 0;

  const flush = (text: string): void => {
    if (text.length === 0) return;
    const fill = fg ?? (dim ? DIM_FILL : DEFAULT_FILL);
    const weightAttr = bold ? ' font-weight="700"' : '';
    const opacityAttr = dim && fg !== null ? ' opacity="0.65"' : '';
    out += `<tspan fill="${fill}"${weightAttr}${opacityAttr}>${escapeXml(text)}</tspan>`;
  };

  for (const match of line.matchAll(SGR_RE)) {
    flush(line.slice(cursor, match.index));
    cursor = match.index + match[0].length;
    const codes = (match[1] ?? '').split(';');
    for (let i = 0; i < codes.length; i += 1) {
      const code = codes[i] ?? '';
      if (code === '' || code === '0') {
        fg = null;
        bold = false;
        dim = false;
      } else if (code === '1') {
        bold = true;
      } else if (code === '2') {
        dim = true;
      } else if (code === '22') {
        bold = false;
        dim = false;
      } else if (code === '39') {
        fg = null;
      } else if (code === '38' && codes[i + 1] === '2' && i + 4 < codes.length) {
        const r = codes[i + 2] ?? '226';
        const g = codes[i + 3] ?? '232';
        const b = codes[i + 4] ?? '240';
        fg = `rgb(${r},${g},${b})`;
        i += 4;
      } else {
        const mapped = SGR_FILLS[code];
        if (mapped !== undefined) fg = mapped;
      }
    }
  }
  flush(line.slice(cursor));
  return out;
}

export function buildPreviewSvg(): string {
  const { payload, session, git } = createPreviewFixture(PREVIEW_NOW_MS);
  const quota = createPreviewQuota(PREVIEW_NOW_MS);

  const statusLine = formatStatusLine(payload, {
    color: true,
    colorMode: 'truecolor',
    config: DEFAULT_HUD_CONFIG,
    session,
    git,
    quota,
    agentProgress: [dispatchedRun(PREVIEW_NOW_MS)],
    snapshotUrl: 'file:///tmp/kimi_hud_snapshot_preview.md',
    nowMs: PREVIEW_NOW_MS,
  });

  const hostLeft = 'ctrl+o expand';
  const hostRight = 'context: 42% (110k/262k)';
  const statusCols = visibleWidth(statusLine);
  const hostGap = Math.max(4, statusCols - hostLeft.length - hostRight.length);
  const hostLine2 = `${ESC}[2m${hostLeft}${' '.repeat(hostGap)}${hostRight}${ESC}[22m`;

  const displayLines: readonly string[] = [statusLine, hostLine2];
  const width = SVG_WIDTH_PX;
  const height = PAD_TOP_PX + displayLines.length * LINE_HEIGHT_PX + PAD_BOTTOM_PX;
  const textNodes = displayLines
    .map((line, i) => {
      const y = PAD_TOP_PX + (i + 1) * LINE_HEIGHT_PX;
      return `  <text x="28" y="${y}" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="13" xml:space="preserve">${ansiLineToTspans(line)}</text>`;
    })
    .join('\n');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="kimi-hud single-line terminal status bar preview">`,
    `  <rect width="${width}" height="${height}" rx="12" fill="${BACKGROUND_FILL}" stroke="${BORDER_STROKE}" stroke-width="1.5"/>`,
    '  <circle cx="24" cy="22" r="5.5" fill="#f87171"/>',
    '  <circle cx="42" cy="22" r="5.5" fill="#facc15"/>',
    '  <circle cx="60" cy="22" r="5.5" fill="#4ade80"/>',
    `  <text x="${width / 2}" y="26" text-anchor="middle" fill="#94a3b8" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="12">kimi-hud — Kimi Code CLI single-line status HUD</text>`,
    `  <line x1="0" y1="40" x2="${width}" y2="40" stroke="${BORDER_STROKE}" stroke-width="1"/>`,
    textNodes,
    '</svg>',
    '',
  ].join('\n');
}

if (isMainEntry(import.meta.url)) {
  const outPath = path.join(REPO_ROOT, 'assets', 'preview.svg');
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, buildPreviewSvg(), 'utf8');
  process.stdout.write(`[OK] wrote ${outPath}\n`);
}
