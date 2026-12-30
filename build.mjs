import { readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { audit } from "./replay.ts";

const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const trace = read("example.ndjson");
audit(trace);
const library = stripTypeScriptTypes(read("hush.ts"));
const html = read("index.html")
  .replace("<!--STYLE-->", () => read("lab.css"))
  .replace("<!--CODE-->", () =>
    [
      library,
      "const example = " +
        JSON.stringify(trace).replaceAll("<", "\\u003c") +
        ";",
      read("lab.js"),
    ].join("\n"),
  );
writeFileSync(process.argv[2] || "lab.html", html, { flag: "wx" });
console.log("Wrote", process.argv[2] || "lab.html");
