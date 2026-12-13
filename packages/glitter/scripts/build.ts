#!/usr/bin/env bun

import { currentRelationships, people } from "@shepherdjerred/glitter-context";
import { fileURLToPath } from "node:url";

const packageRoot = new URL("..", import.meta.url);
const publicRoot = new URL("public/", packageRoot);
const distRoot = new URL("dist/", packageRoot);

const contextScript = `globalThis.GLITTER_CONTEXT = Object.freeze(${JSON.stringify(
  {
    people,
    relationships: currentRelationships,
  },
)});
`;

const browser = await Bun.build({
  entrypoints: [fileURLToPath(new URL("browser-errors.ts", import.meta.url))],
  outdir: fileURLToPath(new URL("dist/", packageRoot)),
  target: "browser",
  naming: "errors.js",
  define: {
    "process.env.TURBO_HASH": JSON.stringify(process.env["TURBO_HASH"] ?? ""),
  },
});
if (!browser.success)
  throw new AggregateError(browser.logs, "Browser reporting build failed");

await Bun.write(
  new URL("index.html", distRoot),
  await Bun.file(new URL("index.html", publicRoot)).text(),
);
await Bun.write(
  new URL("link-layout.js", distRoot),
  await Bun.file(new URL("link-layout.js", publicRoot)).text(),
);
await Bun.write(new URL("context-data.js", distRoot), contextScript);
