import type { ProgressAction, ProgressFile, ProgressJob, ProgressRun } from '../types.ts';
import { isFiniteNum, isPlainObject, nonEmptyStr } from './guards.ts';
import { sanitizeTerminalText } from './terminal-text.ts';

const MS_PER_SEC = 1_000;
const FORMAT_VERSION = 1;
// Rows cut text by columns, and zero-width characters have none, so length needs its own bound.
const MAX_LABEL_CHARS = 200;
// The largest pid any supported OS hands out; `kill` wraps or rejects larger numbers.
const MAX_PID = 2 ** 31 - 1;
// The last second a `Date` can hold, so converting to milliseconds stays exact.
const MAX_UNIX_SEC = 8.64e12;

const JOB_STATES = ['queued', 'running', 'success', 'failed', 'timeout', 'timeout_partial', 'cancelled'] as const;
const ACTION_KINDS = ['read', 'search', 'edit', 'run', 'tool', 'think', 'reply'] as const;

const QUIET_MS = 90_000;
const STALLED_MS = 300_000;
const LINGER_MS = 30_000;
const INTERRUPTED_LINGER_MS = 600_000;

function shownText(raw: string): string {
  return Array.from(sanitizeTerminalText(raw)).slice(0, MAX_LABEL_CHARS).join('');
}

function isUnixSec(raw: unknown): raw is number {
  return isFiniteNum(raw) && raw >= 0 && raw <= MAX_UNIX_SEC;
}

/** `undefined` marks a malformed action; `null` is a job that has none. */
function parseAction(raw: unknown): ProgressAction | null | undefined {
  if (raw === null) return null;
  if (!isPlainObject(raw) || typeof raw.target !== 'string') return undefined;
  const kind = ACTION_KINDS.find((k) => k === raw.kind);
  return kind === undefined ? undefined : { kind, target: shownText(raw.target) };
}

function parseJob(raw: unknown): ProgressJob | null {
  if (!isPlainObject(raw)) return null;
  const state = JOB_STATES.find((s) => s === raw.state);
  const { id, agent, name, title, reason, steps, started_at: startedAt, last_at: lastAt, ended_at: endedAt } = raw;
  const action = parseAction(raw.action);
  if (typeof id !== 'string' || typeof agent !== 'string') return null;
  if (state === undefined || typeof name !== 'string' || typeof title !== 'string' || typeof reason !== 'string') {
    return null;
  }
  if (typeof steps !== 'number' || !Number.isSafeInteger(steps) || steps < 0) return null;
  if (action === undefined || !isUnixSec(startedAt) || !isUnixSec(lastAt)) return null;
  const common = {
    name: shownText(name),
    title: shownText(title),
    startedAtMs: startedAt * MS_PER_SEC,
    lastAtMs: lastAt * MS_PER_SEC,
    action,
    steps,
    reason: shownText(reason),
  };
  if (common.name.length === 0) return null;
  if (state === 'queued' || state === 'running') return endedAt === null ? { ...common, state, endedAtMs: null } : null;
  return isUnixSec(endedAt) ? { ...common, state, endedAtMs: endedAt * MS_PER_SEC } : null;
}

/** Parses one untrusted Agent Progress v1 file; an unknown version or any malformed field rejects the whole file. */
export function parseAgentProgress(text: string): ProgressFile | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(raw) || raw.version !== FORMAT_VERSION || !Array.isArray(raw.jobs)) return null;
  const { pid, source, caller, session_id: sessionId, started_at: startedAt, closed_at: closedAt } = raw;
  if (typeof source !== 'string' || typeof caller !== 'string' || !isUnixSec(startedAt)) return null;
  if (sessionId !== undefined && typeof sessionId !== 'string') return null;
  const cwd = nonEmptyStr(raw.cwd);
  if (cwd === undefined || cwd.includes('\0') || !isFiniteNum(pid) || !Number.isInteger(pid)) return null;
  if (pid < 1 || pid > MAX_PID) return null;
  if (closedAt !== null && !isUnixSec(closedAt)) return null;
  const jobs = raw.jobs.map(parseJob);
  if (!jobs.every((job) => job !== null)) return null;
  const closedAtMs = closedAt === null ? null : closedAt * MS_PER_SEC;
  return { pid, caller, sessionId: nonEmptyStr(sessionId), cwd, closedAtMs, jobs };
}

export type ProgressPhase = 'active' | 'quiet' | 'stalled' | 'interrupted' | Exclude<ProgressJob['state'], 'running'>;

export interface ProgressRow {
  readonly phase: ProgressPhase;
  readonly job: ProgressJob;
  readonly elapsedMs: number;
  readonly silenceMs: number;
}

function isRunVisible(run: ProgressRun, nowMs: number): boolean {
  if (run.closedAtMs !== null) return nowMs - run.closedAtMs < LINGER_MS;
  if (run.isDispatcherAlive) return true;
  return run.jobs.some((job) => nowMs - job.lastAtMs < INTERRUPTED_LINGER_MS);
}

function phaseOf(job: ProgressJob, isAbandoned: boolean, silenceMs: number): ProgressPhase {
  if (job.endedAtMs !== null) return job.state;
  if (isAbandoned) return 'interrupted';
  if (job.state === 'queued') return 'queued';
  if (silenceMs >= STALLED_MS) return 'stalled';
  return silenceMs >= QUIET_MS ? 'quiet' : 'active';
}

function toRow(job: ProgressJob, run: ProgressRun, nowMs: number): ProgressRow {
  const silenceMs = Math.max(0, nowMs - job.lastAtMs);
  // A closed run owns no live job, whatever state its last write left behind.
  const phase = phaseOf(job, run.closedAtMs !== null || !run.isDispatcherAlive, silenceMs);
  const endMs = job.endedAtMs ?? (phase === 'interrupted' ? job.lastAtMs : nowMs);
  return { phase, job, elapsedMs: Math.max(0, endMs - job.startedAtMs), silenceMs };
}

function orderRank(phase: ProgressPhase): number {
  if (phase === 'active' || phase === 'quiet' || phase === 'stalled') return 0;
  return phase === 'queued' ? 1 : 2;
}

/** Visible jobs in display order: running by latest activity, then queued, then finished by latest end. */
export function agentProgressRows(runs: readonly ProgressRun[], nowMs: number): ProgressRow[] {
  const recency = ({ job }: ProgressRow): number => job.endedAtMs ?? job.lastAtMs;
  return runs
    .filter((run) => isRunVisible(run, nowMs))
    .flatMap((run) => run.jobs.map((job) => toRow(job, run, nowMs)))
    .sort((a, b) => orderRank(a.phase) - orderRank(b.phase) || recency(b) - recency(a));
}
