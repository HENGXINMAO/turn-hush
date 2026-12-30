import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  parseEvent,
  Turn,
  english,
  type Write,
  type Sample,
  type Options,
} from "./hush.ts";

export function readTrace(raw: string) {
  if (Buffer.byteLength(raw) > 8_000_000) throw new Error("trace exceeds 8 MB");
  const lines = raw.trim().split(/\r?\n/);
  if (lines.length > 100001) throw new Error("too many samples");
  function line(index: number, allowed: string[]) {
    let obj;
    try {
      obj = JSON.parse(lines[index]);
    } catch {
      throw new Error("invalid JSON at line " + (index + 1));
    }
    if (
      !obj ||
      typeof obj !== "object" ||
      Array.isArray(obj) ||
      Object.keys(obj).some((k) => !allowed.includes(k))
    )
      throw new Error("invalid fields at line " + (index + 1));
    return obj;
  }
  const options: Options = line(0, ["gap", "progressLimit"]);
  const samples: Sample[] = [];
  for (let i = 1; i < lines.length; i++) {
    const sample = line(i, ["at", "event"]);
    if (!Number.isSafeInteger(sample.at))
      throw new Error("missing or invalid at on line " + (i + 1));
    samples.push(
      sample.event === undefined
        ? { at: sample.at }
        : { at: sample.at, event: parseEvent(sample.event) },
    );
  }
  return { options, samples };
}

/** Recorded mode reproduces actual scheduling opportunities, including delayed timers.
 * Ideal mode supplies punctual timer wakes between samples and after the last one. */
export function audit(raw: string, ideal = false) {
  const { options, samples } = readTrace(raw);
  const turn = new Turn(options);
  const writes: (Write & { text: string })[] = [];
  function apply({ at, event }: Sample) {
    const w = turn.step(at, event);
    if (w) writes.push({ ...w, text: english(w.message) });
  }
  function wake(before: number) {
    while (turn.due !== null && turn.due < before) apply({ at: turn.due });
  }
  for (const sample of samples) {
    if (ideal) wake(sample.at);
    apply(sample);
  }
  if (ideal) wake(Infinity);
  return {
    mode: ideal ? "ideal" : "recorded",
    uniqueEvents: turn.sequence,
    writes,
    counts: turn.counts,
    pending: turn.pending,
    due: turn.due,
    closed: turn.closed,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const [file, mode, ...rest] = process.argv.slice(2);
    if (!file || rest.length || (mode !== undefined && mode !== "--ideal"))
      throw new Error("usage: node replay.ts FILE [--ideal]");
    if (statSync(file).size > 8_000_000) throw new Error("trace exceeds 8 MB");
    const result = audit(readFileSync(file, "utf8"), !!mode);
    console.log(JSON.stringify(result, null, 2));
    if (!result.closed || result.due !== null) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : "invalid trace");
    process.exitCode = 2;
  }
}
