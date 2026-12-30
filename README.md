# Turn Hush

**Let people browse a streaming answer while a separate status region reports the moments that need attention.**

A small TypeScript scheduler for agent chat UIs, with an offline browser lab and a Node trace replayer. It groups parallel tool updates, gives open permission requests priority, drops withdrawn requests before dispatch and restores old turns quietly.

The included example has **46 events, 34 text fragments and 4 status messages**. One permission request disappears before its slot. The next one still gets announced to the status region. No model, API key or runtime package is required.

![An event timeline above a browsable transcript and the four planned region updates](preview.png)

## Try it

Use Node.js 24.12 or later. Tested with Node 24.24.

```sh
git clone https://github.com/HENGXINMAO/turn-hush.git
cd turn-hush
node replay.ts example.ndjson
node --test hush.test.ts
node build.mjs
```

Open **lab.html** directly. The build uses Node's experimental type stripping API, which can print a warning. It refuses to overwrite an existing file. Use `node build.mjs another.html` for a fresh copy.

1. The initial history is a silent preview. Compare **With tool progress** with **Essentials only**. The latter omits intermediate tool counts.
2. Select **Run demo**. Type in the focus test field while the answer streams. A mock permission request becomes available for review. Enter in the field never answers it.
3. Activate **Continue demo** to finish. Try another run with **Simulate failure** or **Stop turn**. No tool is actually executed.
4. Use **Export trace** and run `node replay.ts turn.ndjson` from the downloaded file's directory with the appropriate script path. The trace contains event metadata and timing only. It excludes the answer and anything typed in the field.

## Put it in a chat UI

Keep a persistent, initially empty status node separate from the conversation. The transcript and visible permission controls must stay accessible to manual navigation. Avoid wrapping them in another live region.

```html
<article id="answer" aria-label="Assistant reply"></article>
<div id="turn-status" role="status" aria-atomic="true"></div>
```

Use a TypeScript-aware bundler or copy [hush.ts](hush.ts) into your app. This example expects the elements to be mounted already.

```ts
import { mount } from "./hush.ts";

const answer = document.querySelector<HTMLElement>("#answer")!;
const ui = mount(document.querySelector<HTMLElement>("#turn-status")!, {
  gap: 1200,
  progressLimit: 2,
});

ui.push({ seq: 1, kind: "start" });
ui.push({ seq: 2, kind: "tool-start", id: "lookup" });
answer.append("I found two entries.");
ui.push({ seq: 3, kind: "delta" });
ui.push({ seq: 4, kind: "tool-end", id: "lookup", ok: true });
ui.push({ seq: 5, kind: "request", id: "draft", operation: "save" });

// Render a real review control separately. After the host resolves the request:
function onResolved() {
  ui.push({ seq: 6, kind: "resolve", id: "draft" });
  ui.push({ seq: 7, kind: "done" });
}
```

The adapter never calls focus, authorizes a tool or inserts HTML. Render real consent details yourself. The demo returns focus to the text field when the user activates the disappearing Continue button. Keep the adapter mounted through its last scheduled write. Call `ui.dispose()` when leaving the turn to cancel its timer and clear the node.

### Input contract

Use one instance and one status region per active stream. Send plain metadata objects in order. Every new event advances `seq` by one, beginning at 1. Repeating an identical sequence and payload is harmless. Changed replays and sequence gaps throw. A duplicate can still provide a clock tick for an unrelated pending write.

| Kind | Extra fields | Behavior |
| --- | --- | --- |
| start | none | Opens the turn once |
| delta | none | Marks a visible update without passing its content |
| tool-start | id | Counts a new call |
| tool-end | id, ok | Finishes one running call with a boolean outcome |
| request | id, operation | Queues a review prompt in arrival order |
| resolve | id | Retires a prompt whether allowed, declined or withdrawn |
| done | none | Requires all calls and reviews to be settled |
| error, cancel | none | Close immediately and retire queued prompts and progress |

IDs are 1–48 ASCII letters, digits, underscores or hyphens. Use opaque IDs without private data. Operation labels are limited to `read`, `save`, `run` and `send`. Localize the text with the `format(message)` option. Do not pass tool output, command lines or raw model text to the formatter.

### Timing and history

- Nonempty writes are separated by at least `gap` milliseconds, 100–60,000 with 1,200 by default. The first tool change starts a fixed aggregation window. More tool events update the counts without extending that window.
- Open prompts take precedence over progress. Already delivered prompts suppress progress while still open. Clearing a displayed request removes its text, but cannot recall speech already queued by assistive technology.
- A terminal event replaces all queued notices. Its write still respects the gap. Tool counts describe the state at termination. `progressLimit` caps intermediate summaries at 0–20 per mount. The default is 2.
- `mount(node, { history })` or `Turn.restore(history)` treats the entire supplied prefix as acknowledged. Old requests remain in `pending` for visible review without another live announcement. Render that list on restoration. The clock, spacing and progress allowance restart. Only pass history you intend to silence.
- `Turn.step(at, event?)` is the deterministic core. Supply nondecreasing, nonnegative integer milliseconds. It applies any event before releasing at most one due message. Schedule another step at `turn.due` when non-null. `turn.closed` can be true while the final message is waiting.

## Replay a timing problem

The first NDJSON line is the options object. Each subsequent line is a sample with `at` and an optional event. An empty wake such as `{"at":100}` records a timer callback. For a fresh turn, collect the first argument of `mount`'s `observe(sample, write)` callback and prepend the options line.

```jsonl
{"gap":100,"progressLimit":0}
{"at":0,"event":{"seq":1,"kind":"start"}}
{"at":10,"event":{"seq":2,"kind":"request","id":"a","operation":"read"}}
{"at":150,"event":{"seq":3,"kind":"resolve","id":"a"}}
{"at":250,"event":{"seq":4,"kind":"done"}}
```

Recorded mode reproduces only actual wake opportunities. The request above was resolved before the next wake, so it never reached the region. Add `--ideal` to insert punctual timer wakes strictly before each next sample and drain remaining work at the end. The prompt then appears at 100 ms. An event arriving exactly at a deadline takes priority over a synthetic wake.

The CLI prints JSON with generated writes, tool counts, pending reviews and the next deadline. Exit 0 means closed and drained, 1 means open or waiting and 2 means invalid input or I/O failure. It accepts up to 100,000 samples and 8 MB. Use the CLI for one fresh turn per trace. It does not serialize restored history. The core retains sequence metadata for the life of a turn.

## Verification and limits

The tests cover 5,760 request interleavings and timing combinations, a 10,000-fragment stream, all 47 fixture prefixes, duplicate and conflicting events, late timers, cancellation and error paths. For optional type and browser checks in a disposable checkout, use pnpm 11 and Playwright.

```sh
pnpm install --frozen-lockfile
pnpm run check
pnpm add -D playwright@1.62.1
pnpm exec playwright install chromium
node browser.cjs
```

Build `lab.html` first. For installed Edge, set `HUSH_BROWSER=msedge` and skip the Chromium installation. The browser check compares five exports with the CLI, observes actual status mutations for three live runs and checks keyboard focus and browsable content during streaming.

**DOM writes are not proof of speech.** Browser throttling can delay updates. Assistive technologies may interrupt, combine or skip them. This project has not been tested by a human using NVDA, JAWS or VoiceOver. Before shipping, try the actual combinations you support, including navigating the reply mid-stream, resolving multiple prompts and returning to a restored turn.

Inspired by [OpenClaw's repeated token updates](https://github.com/openclaw/openclaw/issues/65538), [OpenCode's hidden in-progress content](https://github.com/anomalyco/opencode/issues/54652), [Claude Code tool feedback](https://github.com/anthropics/claude-code/issues/121181) and [Cubit permission prompts](https://github.com/Vistula-Dev/cubit/issues/218). See [W3C ARIA22](https://www.w3.org/WAI/WCAG22/Techniques/aria/ARIA22) for status region guidance.

[MIT license](LICENSE)
