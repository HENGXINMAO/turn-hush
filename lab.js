const $ = (id) => document.getElementById(id);
const [config, ...recording] = example
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const pieces = [
  "I",
  "checked",
  "the",
  "three",
  "workshop",
  "notes.",
  "The",
  "team",
  "chose",
  "the",
  "courtyard",
  "for",
  "Saturday’s",
  "print",
  "exchange.",
  "The",
  "backup",
  "calendar",
  "did",
  "not",
  "load,",
  "so",
  "I",
  "left",
  "the",
  "start",
  "time",
  "open.",
  "The",
  "draft",
  "is",
  "ready",
  "for",
  "review.",
];
const labels = {
  start: "Started",
  tools: "Tool progress",
  request: "Permission",
  done: "Completed",
  cancel: "Stopped",
  error: "Failed",
};
const tools = { agenda: "Agenda", calendar: "Calendar", notes: "Notes" };
let actor,
  timer,
  samples,
  options,
  finished,
  sequence,
  wordIndex,
  url,
  waiting,
  requestCount,
  announced,
  marks;
function seconds(at) {
  return (at / 1000).toFixed(2) + "s";
}
function text(id, content) {
  $(id).textContent = content;
}
function disable(id, flag) {
  $(id).setAttribute("aria-disabled", String(flag));
}
function plot() {
  const extent = Math.max(
    6500,
    Math.ceil((samples.at(-1)?.at || 0) / 500) * 500,
  );
  text("mid", seconds(extent / 2));
  text("end", seconds(extent));
  for (const el of marks)
    el.style.left = (Number(el.dataset.at) / extent) * 100 + "%";
}
function mark(id, at, title, big) {
  const item = document.createElement("i");
  item.dataset.at = at;
  if (big) item.dataset.big = "true";
  item.title = seconds(at) + " · " + title;
  $(id).append(item);
  marks.push(item);
}
function drawEvent(event) {
  sequence = event.seq;
  if (event.kind === "delta") {
    $("answer").append((wordIndex ? " " : "") + pieces[wordIndex++]);
  }
  if (event.kind === "tool-start" || event.kind === "tool-end") {
    const id = "tool-" + event.id;
    let el = $(id);
    if (!el) {
      el = document.createElement("li");
      el.id = id;
      $("tools").append(el);
    }
    el.textContent =
      tools[event.id] +
      (event.kind === "tool-start"
        ? " · running"
        : event.ok
          ? " · done"
          : " · failed");
    el.className = event.ok === false ? "failed" : "";
  }
  if (event.kind === "request") requestCount++;
}
function observe(sample, write) {
  samples.push(sample);
  if (sample.event) {
    drawEvent(sample.event);
    mark("raw", sample.at, sample.event.kind, sample.event.kind !== "delta");
  }
  if (write) {
    const { message, at } = write;
    const li = document.createElement("li");
    li.className = message.kind;
    const time = document.createElement("time");
    time.textContent = seconds(at);
    const content = document.createElement("div");
    const heading = document.createElement("b");
    heading.textContent = labels[message.kind];
    content.append(heading, english(message));
    li.append(time, content);
    $("messages").append(li);
    mark("sent", at, labels[message.kind], true);
    if (message.kind === "request") announced++;
    if (["done", "error", "cancel"].includes(message.kind))
      end(labels[message.kind]);
  }
  text("total", sequence);
  text("writes", $("messages").childElementCount);
  text("suppressed", wordIndex + " text updates outside the live region");
  const skipped = requestCount - announced;
  text(
    "silence",
    !finished
      ? "The transcript remains available while the response streams."
      : skipped === 1
        ? "One request ended before its scheduled update."
        : skipped + " requests ended before their scheduled updates.",
  );
  plot();
  if (url) URL.revokeObjectURL(url);
  url = URL.createObjectURL(
    new Blob(
      [[options, ...samples].map((x) => JSON.stringify(x)).join("\n") + "\n"],
      { type: "application/x-ndjson" },
    ),
  );
  $("download").href = url;
}
function end(label) {
  finished = true;
  $("decision").hidden = true;
  waiting = false;
  $("mode").disabled = false;
  text("phase", label);
  disable("play", false);
  disable("stop", true);
  disable("fail", true);
}
function reset() {
  clearTimeout(timer);
  actor?.dispose();
  actor = null;
  options = { ...config, progressLimit: Number($("mode").value) };
  sequence = wordIndex = requestCount = announced = 0;
  marks = [];
  samples = [];
  finished = waiting = false;
  for (const id of ["status", "answer", "messages", "tools", "raw", "sent"])
    $(id).replaceChildren();
  text(
    "policy",
    options.progressLimit ? "Tool progress on" : "Essentials only",
  );
  $("decision").hidden = true;
}
function preview() {
  reset();
  const offline = new Turn(options);
  for (const sample of recording)
    observe(sample, offline.step(sample.at, sample.event));
  text("phase", "Recorded example");
}
function launch() {
  if (!finished) return;
  reset();
  disable("play", true);
  disable("fail", false);
  disable("stop", false);
  $("mode").disabled = true;
  text("phase", "Streaming");
  actor = mount($("status"), { ...options, observe });
  advance(0);
}
function advance(index) {
  const { event, at } = recording[index];
  if (event?.kind === "done") {
    disable("stop", true);
    disable("fail", true);
    text("phase", "Ending turn");
  }
  if (event) actor.push(event);
  if (event?.id === "draft" && event.kind === "request") {
    text("phase", "Waiting for review");
    $("decision").hidden = false;
    waiting = true;
    return;
  }
  const next = recording[index + 1];
  if (next) timer = setTimeout(() => advance(index + 1), next.at - at);
}
function leaveWaiting() {
  if (document.activeElement === $("continue"))
    $("note").focus({ preventScroll: true });
  waiting = false;
  $("decision").hidden = true;
}
function interrupt(kind) {
  if (!actor || finished || $("stop").getAttribute("aria-disabled") === "true")
    return;
  clearTimeout(timer);
  leaveWaiting();
  disable("stop", true);
  disable("fail", true);
  text("phase", "Ending turn");
  actor.push({ kind, seq: sequence + 1 });
}
$("mode").onchange = preview;
$("play").onclick = launch;
$("continue").onclick = () => {
  if (!waiting) return;
  leaveWaiting();
  text("phase", "Streaming");
  advance(
    recording.findIndex(
      (s) => s.event?.kind === "resolve" && s.event.id === "draft",
    ),
  );
};
$("stop").onclick = () => interrupt("cancel");
$("fail").onclick = () => interrupt("error");
preview();
