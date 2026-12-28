import { mkdir, rm } from "node:fs/promises";
import path from "node:path";

const packageRoot = path.resolve(import.meta.dir, "..");
const bridgeEntry = path.join(packageRoot, "src/bridge/bridge.ts");
const viewerEntry = path.join(packageRoot, "src/viewer/mermaid-viewer.ts");
const bridgeOutDir = path.join(packageRoot, "dist/bridge");
const viewerOutDir = path.join(packageRoot, "dist/viewer");

await Promise.all([
  rm(bridgeOutDir, { recursive: true, force: true }),
  rm(viewerOutDir, { recursive: true, force: true }),
]);
await Promise.all([
  mkdir(bridgeOutDir, { recursive: true }),
  mkdir(viewerOutDir, { recursive: true }),
]);

const bridgeResult = await Bun.build({
  entrypoints: [bridgeEntry],
  outdir: bridgeOutDir,
  target: "browser",
  format: "iife",
  minify: { whitespace: true, identifiers: false, syntax: false },
  naming: "bridge.js",
});
if (!bridgeResult.success) {
  throw new Error(
    `Failed to build artifacts bridge: ${bridgeResult.logs.map(String).join("; ")}`,
  );
}

const viewerResult = await Bun.build({
  entrypoints: [viewerEntry],
  root: path.dirname(viewerEntry),
  outdir: viewerOutDir,
  target: "browser",
  format: "esm",
  splitting: true,
  minify: true,
  naming: {
    entry: "mermaid-viewer-[hash].[ext]",
    chunk: "chunk-[hash].[ext]",
    asset: "asset-[hash].[ext]",
  },
});
if (!viewerResult.success) {
  throw new Error(
    `Failed to build artifacts mermaid viewer: ${viewerResult.logs.map(String).join("; ")}`,
  );
}
