const { chromium } = require("playwright"),
  assert = require("node:assert/strict"),
  { pathToFileURL } = require("node:url"),
  path = require("node:path"),
  fs = require("node:fs"),
  cp = require("node:child_process");
(async () => {
  const b = await chromium.launch({
    channel: process.env.HUSH_BROWSER || undefined,
    headless: true,
  });
  try {
    const p = await b.newPage({
      viewport: { width: 1340, height: 1000 },
      acceptDownloads: true,
    });
    p.setDefaultTimeout(7000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (!r.url().startsWith("file:") && !r.url().startsWith("blob:"))
        errors.push(r.url());
    });
    const text = (id) => p.locator("#" + id).innerText();
    await p.goto(pathToFileURL(path.resolve("lab.html")).href);
    assert.deepEqual(errors, []);
    assert.equal(await text("phase"), "Recorded example");
    assert.equal(await text("total"), "46");
    assert.equal(await text("writes"), "4");
    assert.equal(await text("status"), "");
    assert.equal(
      await p
        .locator("[role=status],[aria-live],[role=alert],[role=log]")
        .count(),
      1,
    );
    const download = async (name, live = true) => {
      const save = p.waitForEvent("download");
      await p.click("#download");
      const d = await save;
      const file = await d.path();
      assert(!fs.readFileSync(file, "utf8").includes("PRIVATE"));
      const r = JSON.parse(
        cp.execFileSync(process.execPath, ["replay.ts", file], {
          encoding: "utf8",
        }),
      );
      const list = await p.locator("#messages li").allTextContents();
      assert.equal(r.writes.length, list.length, name);
      r.writes.forEach((w, i) => assert(list[i].includes(w.text)));
      if (live)
        assert.deepEqual(
          r.writes.map((w) => w.text),
          await p.evaluate(() => window.changes),
        );
      return r;
    };
    await download("initial", false);
    await p.selectOption("#mode", "0");
    assert.equal(await text("writes"), "3");
    await download("quiet", false);
    await p.selectOption("#mode", "2");
    await p.evaluate(() => {
      window.changes = [];
      const node = document.querySelector("#status");
      new MutationObserver(() => {
        if (node.textContent) window.changes.push(node.textContent);
      }).observe(node, { subtree: true, childList: true, characterData: true });
    });
    await p.focus("#play");
    await p.keyboard.press("Enter");
    await p.fill("#note", "PRIVATE scratchpad");
    await p.waitForFunction(
      () => document.querySelector("#answer").innerText.length > 30,
    );
    const ax = await p
      .locator('section[aria-labelledby="transcript"]')
      .ariaSnapshot();
    assert(
      ax.includes("I checked the") && ax.includes("Calendar · failed"),
      ax,
    );
    assert(
      await p.locator("#note").evaluate((n) => document.activeElement === n),
    );
    await p.waitForFunction(() =>
      document.querySelector("#status").innerText.includes("save a draft"),
    );
    assert(
      await p.locator("#note").evaluate((n) => document.activeElement === n),
    );
    await p.keyboard.press("Enter");
    assert(await p.locator("#decision").isVisible());
    await p.focus("#continue");
    await p.keyboard.press("Space");
    assert(
      await p.locator("#note").evaluate((n) => document.activeElement === n),
    );
    await p.waitForFunction(
      () => document.querySelector("#phase").innerText === "Completed",
    );
    assert(
      await p.locator("#note").evaluate((n) => document.activeElement === n),
    );
    let full = await download("complete");
    assert.equal(
      full.writes.filter((w) => w.message.kind === "request").length,
      1,
    );
    for (let [button, end] of [
      ["stop", "Stopped"],
      ["fail", "Failed"],
    ]) {
      await p.evaluate(() => {
        window.changes = [];
      });
      await p.selectOption("#mode", "0");
      await p.click("#play");
      if (button === "stop")
        await p.waitForFunction(() =>
          document.querySelector("#status").innerText.includes("save a draft"),
        );
      await p.click("#" + button);
      await p.waitForFunction(
        (s) => document.querySelector("#phase").innerText === s,
        end,
      );
      assert(
        await p
          .locator("#" + button)
          .evaluate((n) => document.activeElement === n),
      );
      const data = await download(button);
      assert.equal(
        data.writes.at(-1).message.kind,
        button === "stop" ? "cancel" : "error",
      );
    }
    await p.selectOption("#mode", "2");
    await p.fill("#note", "");
    for (let width of [1100, 920, 860, 590, 420, 375, 320]) {
      await p.setViewportSize({ width, height: 850 });
      assert.equal(
        await p.evaluate(() => document.documentElement.scrollWidth),
        width,
      );
    }
    assert.deepEqual(errors, []);
    console.log(
      "PASS browser, 5 CLI round trips including 3 observed live DOM traces, streaming accessibility snapshot, keyboard, focus, 320–1340px, no network.",
    );
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
