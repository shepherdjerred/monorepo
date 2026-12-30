import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type StaticAsset = {
  bytes: Uint8Array<ArrayBuffer>;
  contentType: string;
  etag: string;
};

const JS = "text/javascript; charset=utf-8";

async function shortHash(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const full = await sha256Hex(bytes);
  return full.slice(0, 16);
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString(
    "hex",
  );
}

export type BridgeAssets = {
  /** What injected HTML references: `/_bridge/<content-hash>.js`. */
  src: string;
  /** Short hash of the bridge, part of every rewritten HTML ETag. */
  hash: string;
  get: (file: string) => StaticAsset | undefined;
};

async function finalizeBridge(
  raw: string,
  appOrigin: string,
): Promise<BridgeAssets> {
  const compiled = raw.replace(
    /["']__APP_ORIGIN__["']/u,
    JSON.stringify(appOrigin),
  );
  if (compiled.includes("__APP_ORIGIN__"))
    throw new Error("The bridge's app origin placeholder was not replaced");
  const bytes = new TextEncoder().encode(compiled);
  const hash = await shortHash(bytes);
  const asset: StaticAsset = { bytes, contentType: JS, etag: `"${hash}"` };
  const files = new Map([
    ["v1.js", asset],
    [`${hash}.js`, asset],
  ]);
  return {
    src: `/_bridge/${hash}.js`,
    hash: hash.slice(0, 8),
    get: (file) => files.get(file),
  };
}

/**
 * Bundles the bridge once at startup into a self-contained classic IIFE with
 * the app origin baked in, or loads the pre-built bundle when `bridgePath` (or
 * `ARTIFACTS_BRIDGE_PATH`) is set. Served as `v1.js` (a stable alias) and
 * `<hash>.js`.
 */
export async function buildBridge(
  appOrigin: string,
  bridgePath?: string,
): Promise<BridgeAssets> {
  const prebuiltPath =
    bridgePath ?? Bun.env["ARTIFACTS_BRIDGE_PATH"]?.trim() ?? "";
  if (prebuiltPath.length > 0) {
    const raw = await Bun.file(path.resolve(prebuiltPath)).text();
    return await finalizeBridge(raw, appOrigin);
  }
  const entry = fileURLToPath(new URL("../bridge/bridge.ts", import.meta.url));
  const result = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    minify: { whitespace: true, identifiers: false, syntax: false },
  });
  const output = result.outputs[0];
  if (output === undefined || !result.success) {
    throw new Error(
      `The bridge failed to build: ${result.logs.map(String).join("; ")}`,
    );
  }
  return await finalizeBridge(await output.text(), appOrigin);
}

export type ViewerAssets = {
  /** The Mermaid viewer's entry script path, building the bundle on first use. */
  mermaidEntry: () => Promise<string>;
  get: (file: string) => Promise<StaticAsset | undefined>;
};

const MERMAID_ENTRY = fileURLToPath(
  new URL("../viewer/mermaid-viewer.ts", import.meta.url),
);

/**
 * Bundles the self-hosted Mermaid viewer on first request (it is large) and
 * serves its chunks from `/_viewer/`. When `viewerDir` (or
 * `ARTIFACTS_VIEWER_DIR`) is set, serves the pre-built chunks from disk
 * instead of invoking `Bun.build` at runtime.
 */
export function createViewerAssets(viewerDir?: string): ViewerAssets {
  let built:
    | Promise<{ entry: string; files: Map<string, StaticAsset> }>
    | undefined;

  async function loadFromDir(dir: string) {
    const resolvedDir = path.resolve(dir);
    const entries = await readdir(resolvedDir, { withFileTypes: true });
    const files = new Map<string, StaticAsset>();
    let entry = "";
    for (const dirent of entries) {
      if (!dirent.isFile()) continue;
      const name = dirent.name;
      const file = Bun.file(path.join(resolvedDir, name));
      const bytes = new Uint8Array(await file.arrayBuffer());
      files.set(name, {
        bytes,
        contentType: name.endsWith(".js") ? JS : file.type,
        etag: `"${await shortHash(bytes)}"`,
      });
      if (/^mermaid-viewer-.*\.js$/u.test(name)) entry = name;
    }
    if (entry === "") {
      throw new Error(
        `No pre-built mermaid-viewer entry found in ${resolvedDir}`,
      );
    }
    return { entry, files };
  }

  async function build() {
    const prebuiltDir =
      viewerDir ?? Bun.env["ARTIFACTS_VIEWER_DIR"]?.trim() ?? "";
    if (prebuiltDir.length > 0) {
      return await loadFromDir(prebuiltDir);
    }
    const result = await Bun.build({
      entrypoints: [MERMAID_ENTRY],
      root: path.dirname(MERMAID_ENTRY),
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
    if (!result.success)
      throw new Error(
        `The Mermaid viewer failed to build: ${result.logs.map(String).join("; ")}`,
      );
    const files = new Map<string, StaticAsset>();
    let entry = "";
    for (const output of result.outputs) {
      const name = output.path.replace(/^\.\//u, "");
      const bytes = new Uint8Array(await output.arrayBuffer());
      files.set(name, {
        bytes,
        contentType: name.endsWith(".js") ? JS : output.type,
        etag: `"${await shortHash(bytes)}"`,
      });
      if (output.kind === "entry-point") entry = name;
    }
    if (entry === "")
      throw new Error("The Mermaid viewer build has no entry point");
    return { entry, files };
  }

  const ready = () => {
    built ??= build();
    return built;
  };
  return {
    mermaidEntry: async () => {
      const bundle = await ready();
      return `/_viewer/${bundle.entry}`;
    },
    get: async (file) => {
      const bundle = await ready();
      return bundle.files.get(file);
    },
  };
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * The page `/_t/<token>/` serves for a Mermaid artifact. It names the diagram
 * source as a relative path, so the fetch stays inside the token prefix.
 */
export function mermaidViewerHtml(options: {
  entryPath: string;
  viewerScript: string;
  bridgeSrc: string;
}): string {
  const source = `./${options.entryPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script src="${escapeAttribute(options.bridgeSrc)}"></script>
<title>Diagram</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #ffffff;
    --surface: #f8f8f4;
    --ink: #1a1b18;
    --muted: #5a5c53;
    --line: #dfe0d7;
    --accent: #176b4d;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #191a18;
      --surface: #1e201d;
      --ink: #ecede8;
      --muted: #a2a49a;
      --line: #2a2c28;
      --accent: #4cc393;
    }
  }
  html, body { height: 100%; }
  body {
    margin: 0;
    padding: 24px;
    box-sizing: border-box;
    background: var(--bg);
    color: var(--ink);
    font: 14px system-ui, sans-serif;
    overflow: hidden;
  }
  #diagram {
    width: 100%;
    height: 100%;
    display: grid;
    place-items: center;
    cursor: grab;
    touch-action: none;
  }
  #diagram:active { cursor: grabbing; }
  #diagram svg { display: block; height: auto; margin: 0 auto; }
  .error { color: #b72d26; white-space: pre-wrap; display: block; overflow: auto; }
  #zoom-controls {
    position: fixed;
    right: 14px;
    bottom: 14px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 6px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
    font-size: 12px;
    color: var(--muted);
  }
  #zoom-controls[hidden] { display: none; }
  #zoom-controls button {
    min-width: 26px;
    height: 26px;
    padding: 0 7px;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: var(--bg);
    color: var(--ink);
    font: 500 12px system-ui, sans-serif;
    cursor: pointer;
  }
  #zoom-controls button:hover { border-color: var(--accent); color: var(--accent); }
  #zoom-readout { min-width: 40px; text-align: center; font-variant-numeric: tabular-nums; }
</style>
</head>
<body data-source="${escapeAttribute(source)}">
<div id="diagram">Rendering...</div>
<div id="zoom-controls" role="group" aria-label="Diagram zoom" hidden>
  <button type="button" id="zoom-out" aria-label="Zoom out">&minus;</button>
  <span id="zoom-readout">100%</span>
  <button type="button" id="zoom-in" aria-label="Zoom in">+</button>
  <button type="button" id="zoom-fit">Fit</button>
</div>
<script type="module" src="${escapeAttribute(options.viewerScript)}"></script>
</body>
</html>
`;
}
