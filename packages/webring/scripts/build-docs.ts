import { fileURLToPath } from "node:url";

const browser = await Bun.build({
  entrypoints: [fileURLToPath(new URL("docs-browser.ts", import.meta.url))],
  outdir: fileURLToPath(
    new URL("../node_modules/.cache/webring-docs", import.meta.url),
  ),
  naming: "browser.js",
  format: "iife",
  target: "browser",
  define: {
    "process.env.TURBO_HASH": JSON.stringify(process.env["TURBO_HASH"] ?? ""),
  },
});
if (!browser.success)
  throw new AggregateError(browser.logs, "Documentation browser bundle failed");
const child = Bun.spawn(
  [
    "bun",
    "x",
    "--no-install",
    "typedoc",
    "src/index.ts",
    "--customJs",
    "node_modules/.cache/webring-docs/browser.js",
  ],
  { stdout: "inherit", stderr: "inherit", windowsHide: true },
);
if ((await child.exited) !== 0) throw new Error("TypeDoc failed");
