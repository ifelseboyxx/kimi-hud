import { agentProgressRows, type ProgressPhase, type ProgressRow } from '../core/agent-progress.ts';
import { formatDurationMs } from '../core/duration.ts';
import { truncatePlainText } from '../core/terminal-text.ts';
import type { AnsiColorMode, ProgressRun } from '../types.ts';
import { cyan, gray, green, magenta, red, yellow } from './ansi.ts';

const MAX_NAME_COLS = 16;
const MAX_TITLE_COLS = 24;
const SEC_PER_MIN = 60;
const SEC_PER_HOUR = 3_600;

const RUNNING_PHASES: ReadonlySet<ProgressPhase> = new Set(['active', 'quiet', 'stalled']);

const pad2 = (value: number): string => String(value).padStart(2, '0');

function formatClock(ms: number): string {
  const sec = Math.floor(ms / 1_000);
  const hours = Math.floor(sec / SEC_PER_HOUR);
  const rest = `${pad2(Math.floor((sec % SEC_PER_HOUR) / SEC_PER_MIN))}:${pad2(sec % SEC_PER_MIN)}`;
  return hours > 0 ? `${String(hours)}:${rest}` : rest;
}

function glyphOf(phase: ProgressPhase, color: AnsiColorMode): string {
  switch (phase) {
    case 'active':
      return cyan('◐', color);
    case 'quiet':
      return yellow('◌', color);
    case 'stalled':
      return yellow('!', color);
    case 'queued':
      return gray('○', color);
    case 'success':
      return green('✓', color);
    case 'cancelled':
      return gray('–', color);
    default:
      return red('✗', color);
  }
}

/** Words only where the glyph and the clock leave a question; a working agent needs none. */
function statusOf({ phase, silenceMs }: ProgressRow): string {
  switch (phase) {
    case 'active':
      return '';
    case 'quiet':
      return `quiet ${formatDurationMs(silenceMs)}`;
    case 'stalled':
      return `no activity ${formatDurationMs(silenceMs)}`;
    case 'success':
      return 'done';
    case 'timeout':
      return 'timed out';
    case 'timeout_partial':
      return 'timed out, partial';
    default:
      return phase;
  }
}

/** The longest-running agent: the latest active one would swap places on every refresh of this single slot. */
function featuredRow(rows: readonly ProgressRow[]): ProgressRow | undefined {
  const running = rows.filter((row) => RUNNING_PHASES.has(row.phase));
  return running.length === 0 ? rows[0] : running.reduce((a, b) => (b.job.startedAtMs < a.job.startedAtMs ? b : a));
}

/** One dispatched agent and the count of the others, or `null` when there is none to show. */
export function formatAgentProgressSegment(
  runs: readonly ProgressRun[],
  color: AnsiColorMode,
  nowMs: number,
): string | null {
  const rows = agentProgressRows(runs, nowMs);
  const row = featuredRow(rows);
  if (row === undefined) return null;
  const status = statusOf(row);
  return [
    glyphOf(row.phase, color),
    magenta(truncatePlainText(row.job.name, MAX_NAME_COLS), color),
    truncatePlainText(row.job.title, MAX_TITLE_COLS),
    gray(formatClock(row.elapsedMs), color),
    status.length > 0 ? gray(status, color) : '',
    rows.length > 1 ? gray(`+${String(rows.length - 1)}`, color) : '',
  ]
    .filter((text) => text.length > 0)
    .join(' ');
}
