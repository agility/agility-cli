/**
 * Progress events (`--events=<path>`).
 *
 * `--jsonSummary` says how a run ended; nothing says how it is going. A hosted runner, a CI job
 * or a UI that wants to show a live run has only the console, which is for people. This module
 * appends one JSON object per line (NDJSON) to a file while the run goes, so a reader can tail it.
 *
 * Events (every line has `v`, `seq`, `t` and `type`):
 * - `run-start`   command, source, target, cliVersion, options
 * - `step-start`  step, description, locale?
 * - `step-end`    step, description, locale?, status, successful, failed, skipped, elapsedMs
 * - `run-end`     success, exitCode, exitReason, totals, failures, warnings, elapsedMs
 *
 * `run-end` is always the last line when the CLI gets to report at all. A reader that sees the
 * process exit without one knows the run was killed.
 *
 * Like the JSON summary, this is a reporting artifact: a write failure warns once and never fails
 * the run, and the module stays free of the global state so it can be tested on its own.
 */
import * as fs from "fs";
import * as path from "path";
import { EXIT_CODES, Status } from "../api-runtime/outcome";

/** Bump when a field is removed or its meaning changes. Additions do not require a bump. */
export const EVENTS_SCHEMA_VERSION = 1;

export type RunEventType = "run-start" | "step-start" | "step-end" | "run-end";

let target: string | null = null;
let seq = 0;
let warned = false;
let ended = false;

/** Start a new event file at `filePath` (truncating it), or turn events off when it is empty. */
export function initEvents(filePath?: string): void {
  seq = 0;
  warned = false;
  ended = false;
  target = filePath ? path.resolve(filePath) : null;
  if (!target) return;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "");
  } catch (err: any) {
    warn(err);
    target = null;
  }
}

export function eventsEnabled(): boolean {
  return target !== null;
}

/** Append one event. A no-op when events are off; never throws. */
export function emitEvent(type: RunEventType, data: Record<string, unknown> = {}): void {
  if (!target) return;
  const line = JSON.stringify({ v: EVENTS_SCHEMA_VERSION, seq: ++seq, t: new Date().toISOString(), type, ...data });
  try {
    // Synchronous on purpose: events are few (one per step), and a sync write means a line is on
    // disk before the next step starts, so a reader never misses the step a crash happened in.
    fs.appendFileSync(target, line + "\n");
  } catch (err: any) {
    warn(err);
  }
}

function warn(err: any): void {
  if (warned) return;
  warned = true;
  console.warn(`⚠️  Could not write progress events to ${target}: ${err?.message || err}. The run continues.`);
}

/** The fields of a step that identify it: the same shape the JSON summary's phases use. */
export interface StepRef {
  operation: string;
  description: string;
  locale?: string;
}

export function emitStepStart(step: StepRef): void {
  emitEvent("step-start", {
    step: step.operation,
    description: step.description,
    ...(step.locale ? { locale: step.locale } : {}),
  });
}

export function emitStepEnd(
  step: StepRef & { successful: number; failed: number; skipped: number; status: string },
  elapsedMs?: number
): void {
  emitEvent("step-end", {
    step: step.operation,
    description: step.description,
    ...(step.locale ? { locale: step.locale } : {}),
    status: step.status,
    successful: step.successful,
    failed: step.failed,
    skipped: step.skipped,
    ...(elapsedMs !== undefined ? { elapsedMs } : {}),
  });
}

/** The name of an exit code, the same names `manage` uses (src/api-runtime/outcome.ts). */
export function exitReasonOf(exitCode: number): string {
  const found = (Object.keys(EXIT_CODES) as Status[]).find((k) => EXIT_CODES[k] === exitCode);
  return found ?? "error";
}

export function emitRunStart(data: {
  command: string;
  source?: string;
  target?: string;
  cliVersion?: string;
  options?: object;
}): void {
  emitEvent("run-start", data);
}

/** The last event of a run. */
export function emitRunEnd(data: {
  success: boolean;
  exitCode: number;
  totals?: { successful: number; failed: number; skipped: number };
  failures?: number;
  warnings?: number;
  operationErrors?: string[];
  elapsedMs?: number;
}): void {
  ended = true;
  emitEvent("run-end", { ...data, exitReason: exitReasonOf(data.exitCode) });
}

/** Whether this run has written its run-end, so a last-resort handler doesn't write a second. */
export function runEnded(): boolean {
  return ended;
}
