export type Operation = "read" | "save" | "run" | "send";
export type Event = { seq: number } & (
  | { kind: "start" | "delta" | "done" | "cancel" | "error" }
  | { kind: "tool-start"; id: string }
  | { kind: "tool-end"; id: string; ok: boolean }
  | { kind: "request"; id: string; operation: Operation }
  | { kind: "resolve"; id: string }
);
export type Options = { gap?: number; progressLimit?: number };
type Pending = { id: string; operation: Operation; number: number };
type Counts = { total: number; running: number; failed: number };
export type Message =
  | { kind: "start" }
  | ({ kind: "request" } & Pending)
  | ({ kind: "tools" | "done" | "cancel" | "error" } & Counts);
export type Write = { at: number; message: Message };
export type Sample = { at: number; event?: Event };

const words = {
  read: "read files",
  save: "save a draft",
  run: "run a task",
  send: "send a message",
};
const kinds = [
  "start",
  "delta",
  "done",
  "cancel",
  "error",
  "tool-start",
  "tool-end",
  "request",
  "resolve",
];
function requireThat(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason);
}
function checkTime(n: number) {
  requireThat(
    Number.isSafeInteger(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER - 60000,
    "invalid timestamp",
  );
}

export function parseEvent(input: unknown): Event {
  requireThat(
    input !== null && typeof input === "object" && !Array.isArray(input),
    "expected an event",
  );
  const e = input as Record<string, unknown>;
  requireThat(
    typeof e.seq === "number" && Number.isSafeInteger(e.seq) && e.seq > 0,
    "invalid sequence",
  );
  requireThat(
    typeof e.kind === "string" && kinds.includes(e.kind),
    "invalid event kind",
  );
  const keys = ["seq", "kind"];
  if (["tool-start", "tool-end", "request", "resolve"].includes(e.kind)) {
    requireThat(
      typeof e.id === "string" && /^[a-zA-Z0-9_-]{1,48}$/.test(e.id),
      "invalid id",
    );
    keys.push("id");
  }
  if (e.kind === "request") {
    requireThat(
      typeof e.operation === "string" && Object.hasOwn(words, e.operation),
      "unknown operation",
    );
    keys.push("operation");
  }
  if (e.kind === "tool-end") {
    requireThat(typeof e.ok === "boolean", "tool result needs ok");
    keys.push("ok");
  }
  requireThat(
    Object.keys(e).length === keys.length &&
      keys.every((k) => Object.hasOwn(e, k)),
    "unexpected event fields",
  );
  return Object.fromEntries(keys.map((k) => [k, e[k]])) as Event;
}

export function english(m: Message): string {
  switch (m.kind) {
    case "start":
      return "Response started.";
    case "request":
      return (
        "Request " +
        m.number +
        ". Permission needed to " +
        words[m.operation] +
        "."
      );
  }
  const calls = m.total + " tool call" + (m.total === 1 ? "" : "s");
  const errors = m.failed ? ", " + m.failed + " failed" : "";
  if (m.kind === "tools")
    return calls + ", " + m.running + " running" + errors + ".";
  const label = {
    done: "Response ready.",
    cancel: "Response stopped.",
    error: "Response failed.",
  }[m.kind];
  return label + (m.total ? " " + calls + errors + "." : "");
}

/** One instance per turn. The caller owns the monotonic clock. */
export class Turn {
  readonly #gap: number;
  readonly #limit: number;
  #clock = 0;
  #available = 0;
  #progressAt: number | null = null;
  #progressWrites = 0;
  #opening = false;
  #terminal: "done" | "error" | "cancel" | null = null;
  #closed = false;
  #seen: string[] = [];
  #tools = new Map<string, "running" | "ok" | "failed">();
  #failed = 0;
  #running = 0;
  #requests = new Set<string>();
  #pending = new Map<string, Pending>();
  #unsent = new Set<string>();

  constructor({ gap = 1200, progressLimit = 2 }: Options = {}) {
    requireThat(
      Number.isInteger(gap) && gap >= 100 && gap <= 60000,
      "gap must be 100..60000 ms",
    );
    requireThat(
      Number.isInteger(progressLimit) &&
        progressLimit >= 0 &&
        progressLimit <= 20,
      "progressLimit must be 0..20",
    );
    this.#gap = gap;
    this.#limit = progressLimit;
  }
  get counts(): Counts {
    return {
      total: this.#tools.size,
      running: this.#running,
      failed: this.#failed,
    };
  }
  get pending(): Pending[] {
    return Array.from(this.#pending.values(), (r) => ({ ...r }));
  }
  get sequence() {
    return this.#seen.length;
  }
  get closed() {
    return this.#closed;
  }

  // Return the first useful wake-up time. No polling and no timer per token.
  get due(): number | null {
    const soon = Math.max(this.#available, this.#clock);
    if (this.#terminal || this.#unsent.size || this.#opening) return soon;
    if (
      this.#pending.size ||
      this.#progressAt === null ||
      this.#progressWrites >= this.#limit
    )
      return null;
    return Math.max(this.#progressAt, soon);
  }

  #ingest(at: number, event: Event) {
    const e = parseEvent(event);
    const fingerprint = JSON.stringify(e);
    if (e.seq <= this.sequence) {
      requireThat(this.#seen[e.seq - 1] === fingerprint, "conflicting replay");
      return;
    }
    requireThat(e.seq === this.sequence + 1, "sequence gap");
    requireThat(!this.#closed, "turn already ended");
    requireThat(
      (this.sequence === 0) === (e.kind === "start"),
      "start must be first and unique",
    );
    switch (e.kind) {
      case "start":
        this.#opening = true;
        break;
      case "delta":
        break;
      case "tool-start":
        requireThat(!this.#tools.has(e.id), "duplicate tool");
        this.#tools.set(e.id, "running");
        this.#running++;
        this.#progressAt ??= at + this.#gap;
        break;
      case "tool-end":
        requireThat(this.#tools.get(e.id) === "running", "tool is not running");
        this.#tools.set(e.id, e.ok ? "ok" : "failed");
        this.#running--;
        if (!e.ok) this.#failed++;
        this.#progressAt ??= at + this.#gap;
        break;
      case "request":
        requireThat(!this.#requests.has(e.id), "duplicate request");
        this.#requests.add(e.id);
        this.#pending.set(e.id, {
          id: e.id,
          operation: e.operation,
          number: this.#requests.size,
        });
        this.#unsent.add(e.id);
        break;
      case "resolve":
        requireThat(this.#pending.has(e.id), "request is not pending");
        this.#pending.delete(e.id);
        this.#unsent.delete(e.id);
        break;
      case "cancel":
      case "error":
      case "done":
        requireThat(
          e.kind !== "done" || (!this.#pending.size && !this.#running),
          "work remains",
        );
        this.#opening = false;
        this.#progressAt = null;
        this.#pending.clear();
        this.#unsent.clear();
        this.#terminal = e.kind;
        this.#closed = true;
        break;
    }
    this.#seen.push(fingerprint);
  }

  /** Hydrate acknowledged history without dispatching it a second time. */
  static restore(events: readonly Event[], options?: Options) {
    const turn = new Turn(options);
    for (const e of events) turn.#ingest(0, e);
    turn.#unsent.clear();
    turn.#progressAt = null;
    turn.#terminal = null;
    turn.#opening = false;
    return turn;
  }

  /** Apply new information before deciding whether the next write is still useful. */
  step(at: number, event?: Event): Write | null {
    checkTime(at);
    requireThat(at >= this.#clock, "clock moved backwards");
    if (event !== undefined) this.#ingest(at, event);
    this.#clock = at;
    const due = this.due;
    if (due === null || due > at) return null;
    let message: Message;
    if (this.#terminal) {
      message = { kind: this.#terminal, ...this.counts };
      this.#terminal = null;
    } else if (this.#unsent.size) {
      const id = this.#unsent.values().next().value!;
      this.#unsent.delete(id);
      message = { kind: "request", ...this.#pending.get(id)! };
    } else if (this.#opening) {
      this.#opening = false;
      message = { kind: "start" };
    } else {
      this.#progressWrites++;
      this.#progressAt = null;
      message = { kind: "tools", ...this.counts };
    }
    this.#available = at + this.#gap;
    return { at, message };
  }
}

export function replay(
  samples: readonly Sample[],
  options?: Options,
  history: readonly Event[] = [],
) {
  const turn = Turn.restore(history, options);
  const writes: Write[] = [];
  for (const sample of samples) {
    const write = turn.step(sample.at, sample.event);
    if (write) writes.push(write);
  }
  return {
    writes,
    due: turn.due,
    pending: turn.pending,
    counts: turn.counts,
    closed: turn.closed,
  };
}

export type Settings = Options & {
  history?: readonly Event[];
  format?: (message: Message) => string;
  observe?: (sample: Sample, write: Write | null) => void;
};

/** Mount on an existing status node outside the browsable transcript. */
export function mount(node: HTMLElement, settings: Settings = {}) {
  requireThat(
    node.isConnected &&
      node.getAttribute("role") === "status" &&
      node.getAttribute("aria-atomic") === "true",
    "mount an atomic status region first",
  );
  const turn = Turn.restore(settings.history ?? [], settings);
  if (node.textContent) node.textContent = "";
  const format = settings.format ?? english;
  const observe = settings.observe;
  const origin = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let scheduled: number | null = null;
  let shownRequest: string | undefined;
  function tick(event?: Event) {
    requireThat(!disposed, "announcer disposed");
    const at = Math.floor(performance.now() - origin);
    const write = turn.step(at, event);
    if (turn.due !== scheduled) {
      clearTimeout(timer);
      scheduled = turn.due;
      if (scheduled !== null)
        timer = setTimeout(() => {
          scheduled = null;
          tick();
        }, scheduled - at);
    }
    if (write) {
      shownRequest =
        write.message.kind === "request" ? write.message.id : undefined;
      node.textContent = format(write.message);
    } else if (
      shownRequest !== undefined &&
      (turn.closed || (event?.kind === "resolve" && event.id === shownRequest))
    ) {
      node.textContent = "";
      shownRequest = undefined;
    }
    observe?.(event ? { at, event: parseEvent(event) } : { at }, write);
    return write;
  }
  return {
    push: (event: Event) => tick(event),
    get pending() {
      return turn.pending;
    },
    get due() {
      return turn.due;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      node.textContent = "";
    },
  };
}
