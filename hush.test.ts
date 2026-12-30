import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import {
  Turn,
  english,
  parseEvent,
  replay,
  mount,
  type Event,
  type Sample,
} from "./hush.ts";
import { audit, readTrace } from "./replay.ts";
const raw = readFileSync(new URL("example.ndjson", import.meta.url), "utf8");
const start: Event = { seq: 1, kind: "start" };
const request = (seq: number, id = "alpha"): Event => ({
  seq,
  kind: "request",
  id,
  operation: "save",
});
const resolve = (seq: number, id = "alpha"): Event => ({
  seq,
  kind: "resolve",
  id,
});
const tool: Event = { seq: 2, kind: "tool-start", id: "task" };
const short = { gap: 100 };
function running() {
  const t = new Turn(short);
  t.step(0, start);
  return t;
}

test("the recorded fixture is reproducible in both policies", () => {
  const expected = ["start", "tools", "request", "done"];
  for (const ideal of [false, true]) {
    const result = audit(raw, ideal);
    assert.deepEqual(
      result.writes.map((w) => w.message.kind),
      expected,
    );
    assert.deepEqual(
      result.writes.map((w) => w.at),
      [0, 1380, 3400, 6280],
    );
    assert.equal(
      result.writes[2].text,
      "Request 2. Permission needed to save a draft.",
    );
    assert.equal(result.uniqueEvents, 46);
    assert.deepEqual(result.counts, { total: 3, running: 0, failed: 1 });
  }
  const { samples } = readTrace(raw);
  assert.deepEqual(
    replay(samples, { progressLimit: 0 }).writes.map((w) => w.message.kind),
    ["start", "request", "done"],
  );
});

test("a long stream creates no token announcements", () => {
  const t = running();
  for (let i = 2; i <= 10001; i++)
    assert.equal(t.step(i, { kind: "delta", seq: i }), null);
  assert.equal(
    t.step(10002, { kind: "done", seq: 10002 })?.message.kind,
    "done",
  );
  assert.equal(t.due, null);
});

test("a withdrawn request loses its slot even at the exact deadline", () => {
  const t = running();
  t.step(50, request(2));
  assert.equal(t.due, 100);
  assert.equal(t.step(100, resolve(3)), null);
  assert.equal(t.due, null);
  assert.equal(t.step(200), null);
});

test("prompts take priority and block summaries until all resolve", () => {
  const t = running();
  t.step(5, tool);
  t.step(10, request(3));
  t.step(20, request(4, "beta"));
  assert.deepEqual(t.step(150)?.message, {
    kind: "request",
    id: "alpha",
    number: 1,
    operation: "save",
  });
  assert.equal(t.step(249), null);
  assert.equal(t.step(250)?.message.kind, "request");
  assert.equal(t.due, null);
  assert.equal(t.step(410, resolve(5)), null);
  assert.equal(t.step(420, resolve(6, "beta"))?.message.kind, "tools");
  assert.equal(t.due, null);
});

test("failed or cancelled turns retire queued requests and tools", () => {
  for (const kind of ["error", "cancel"] as const) {
    const t = running();
    t.step(10, tool);
    t.step(15, request(3));
    const closing = { kind, seq: 4 };
    assert.equal(t.step(80, closing), null);
    assert.deepEqual(t.pending, []);
    assert.equal(t.step(100)?.message.kind, kind);
    assert.equal(t.step(110, closing), null);
    assert.throws(() => t.step(120, { kind: "done", seq: 5 }), /ended/);
    assert.equal(t.due, null);
  }
});

test("tool changes coalesce, with a fixed cap independent of the terminal status", () => {
  const t = new Turn({ ...short, progressLimit: 1 });
  t.step(0, start);
  t.step(0, tool);
  t.step(50, { kind: "tool-start", seq: 3, id: "b" });
  t.step(80, { kind: "tool-end", seq: 4, id: "b", ok: false });
  assert.deepEqual(t.step(100)?.message, {
    kind: "tools",
    total: 2,
    running: 1,
    failed: 1,
  });
  t.step(200, { kind: "tool-end", seq: 5, id: "task", ok: true });
  assert.equal(t.due, null);
  const final = t.step(450, { kind: "done", seq: 6 });
  assert(final);
  assert.equal(
    english(final.message),
    "Response ready. 2 tool calls, 1 failed.",
  );
});

test("invalid transitions never consume the next sequence or advance time", () => {
  const t = running();
  assert.throws(() => t.step(100, { seq: 3, kind: "delta" }), /gap/);
  assert.throws(
    () => t.step(100, { kind: "tool-end", id: "x", ok: false, seq: 2 }),
    /running/,
  );
  t.step(20, tool);
  assert.throws(() => t.step(100, { ...tool, seq: 3 }), /duplicate tool/);
  assert.throws(() => t.step(100, { kind: "done", seq: 3 }), /remains/);
  t.step(25, request(3));
  assert.throws(() => t.step(100, request(4)), /duplicate request/);
  assert.throws(() => t.step(100, resolve(4, "beta")), /pending/);
  assert.equal(t.sequence, 3);
  assert.equal(t.step(30, resolve(4)), null);
});

test("history acknowledges old pending requests without losing their identity", () => {
  const t = Turn.restore([start, request(2)], short);
  const shadow = t.pending;
  shadow[0].operation = "run";
  assert.equal(t.pending[0].operation, "save");
  assert.equal(t.step(0), null);
  assert.equal(t.step(1, request(2)), null);
  assert.equal(t.step(2, resolve(3)), null);
  assert.deepEqual(t.step(3, request(4, "other"))?.message, {
    kind: "request",
    number: 2,
    id: "other",
    operation: "save",
  });
});

test("rehydration is silent at every example prefix, including closed history", () => {
  const events = readTrace(raw).samples.flatMap((s) =>
    s.event ? [s.event] : [],
  );
  for (let n = 0; n <= events.length; n++) {
    const prefix = events.slice(0, n);
    const t = Turn.restore(prefix);
    assert.equal(t.due, null);
    for (const e of prefix) assert.equal(t.step(1, e), null);
    assert.equal(t.step(9999), null);
    assert.equal(t.sequence, n);
    assert.equal(t.closed, n === events.length);
  }
});

test("reordering properties replays identically but altered contents fail", () => {
  const t = running();
  t.step(10, request(2));
  assert.equal(
    t.step(20, { operation: "save", kind: "request", id: "alpha", seq: 2 }),
    null,
  );
  assert.throws(() => t.step(30, request(2, "beta")), /conflicting/);
  assert.equal(t.step(100)?.message.kind, "request");
  assert.equal(t.step(300, request(2)), null);
});

test("reject free text, noncatalog operations, extra keys and malformed records", () => {
  for (const e of [
    null,
    [],
    {},
    { seq: 1, kind: "delta", text: "secret" },
    { seq: 2, kind: "request", operation: "constructor", id: "abc" },
    { kind: "tool-end", seq: 2, id: "a", ok: 1 },
    request(3, "bad id"),
    { kind: "unknown", seq: 1 },
    { kind: "delta", seq: 1.5 },
  ]) {
    assert.throws(() => parseEvent(e));
  }
  for (const bad of [
    "",
    "{",
    "{}\nnull",
    '{}\n{"at":1,"text":"body"}',
    '{"gap":0}',
    "[]",
    '{"unknown":true}',
    '{}\n{"at":2}\n{"at":1}',
  ])
    assert.throws(() => audit(bad));
});

test("reject invalid clock, options and starts", () => {
  assert.throws(() => new Turn({ gap: 1 }));
  assert.throws(() => new Turn({ progressLimit: 21 }));
  assert.throws(() => new Turn().step(0, { kind: "delta", seq: 1 }));
  const t = running();
  assert.throws(() => t.step(0, { kind: "start", seq: 2 }));
  for (const ts of [-1, Infinity, NaN, 0.2]) assert.throws(() => t.step(ts));
  t.step(50);
  assert.throws(() => t.step(10), /backwards/);
});

test("a late timer can change which notices are still useful", () => {
  const trace = [
    short,
    { at: 0, event: start },
    { at: 10, event: request(2) },
    { at: 150, event: resolve(3) },
    { at: 250, event: { seq: 4, kind: "done" } },
  ]
    .map((v) => JSON.stringify(v))
    .join("\n");
  assert.deepEqual(
    audit(trace).writes.map((w) => w.at),
    [0, 250],
  );
  assert.deepEqual(
    audit(trace, true).writes.map((w) => w.at),
    [0, 100, 250],
  );
});

test("all 90 legal three-request interleavings under 64 timing patterns", () => {
  let count = 0;
  function walk(order: string[]) {
    if (order.length < 6) {
      for (const id of "abcABC") {
        if (
          !order.includes(id) &&
          (id === id.toLowerCase() || order.includes(id.toLowerCase()))
        )
          walk([...order, id]);
      }
      return;
    }
    for (let mask = 0; mask < 64; mask++) {
      count++;
      const t = running();
      let at = 0,
        last = 0;
      const issued: string[] = [],
        closed = new Set<string>(),
        sent = new Set<string>();
      // A separate list oracle scans every prior request at each actual wake.
      function check(e?: Event) {
        const expected =
          at - last >= 100
            ? issued.find((k) => !closed.has(k) && !sent.has(k))
            : undefined;
        const actual = t.step(at, e)?.message;
        assert.equal(
          actual?.kind === "request" ? actual.id : actual?.kind,
          expected,
        );
        if (expected) {
          last = at;
          sent.add(expected);
        }
      }
      order.forEach((token, i) => {
        at += (mask >> i) & 1 ? 120 : 21;
        const id = token.toLowerCase();
        if (id === token) issued.push(id);
        else closed.add(id);
        check(id === token ? request(i + 2, id) : resolve(i + 2, id));
      });
      at += 500;
      check();
      assert.equal(t.due, null);
    }
  }
  walk([]);
  assert.equal(count, 5760);
});

test("adapter clears a stale request and cancels timers on disposal", async () => {
  const node = {
    isConnected: true,
    textContent: "previous",
    getAttribute: (k: string) => (k === "role" ? "status" : "true"),
  } as unknown as HTMLElement;
  const logged: Sample[] = [];
  const ui = mount(node, {
    ...short,
    history: [start],
    observe: (s) => logged.push(s),
  });
  assert.equal(node.textContent, "");
  ui.push(request(2));
  assert.match(node.textContent, /Permission/);
  ui.push(resolve(3));
  assert.equal(node.textContent, "");
  ui.push(request(4, "b"));
  ui.dispose();
  assert.throws(() => ui.push(resolve(5, "b")), /disposed/);
  await pause(140);
  assert.equal(node.textContent, "");
  assert.equal(logged.length, 3);
});

test("the CLI handles a closed and an invalid trace", () => {
  const run = (path: string) =>
    spawnSync(process.execPath, ["replay.ts", path], { encoding: "utf8" });
  const okay = run("example.ndjson");
  assert.equal(okay.status, 0);
  assert.equal(JSON.parse(okay.stdout).writes.length, 4);
  assert.equal(run("package.json").status, 2);
});
