import { realpath } from "node:fs/promises";
import path from "node:path";

/** Packages that define how tracing starts; what they contain is no use of it. */
const TRACING_KITS = [
  "packages/bugsink-config/",
  "packages/console-server/",
  "packages/discord-plays-core/",
] as const;

/** A call that starts tracing, not the declaration of a function that does. */
const STARTS_TRACING =
  /(?<!function )\b(?:initServerTracing|initConsoleTracing|createConsoleServer|initializeGameObservability)\(|\bnew NodeSDK\(|\b(?:opentelemetry_otlp|tracing_opentelemetry)::|\bOtlpTraceExporter::from_config\(|\bHttpTracer::(?:from_env|start)\(/u;

/** `tracing: { enabled: false }`, which turns the console kit's tracing off. */
const TURNS_TRACING_OFF = /\btracing:\s*\{[^}]*\benabled:\s*false\b/u;

const TYPESCRIPT = /\.tsx?$/u;
// A JSX deprecation warning would otherwise fail the transform.
const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts", logLevel: "error" }),
  tsx: new Bun.Transpiler({ loader: "tsx", logLevel: "error" }),
};

/** `text` without its comments, so prose never counts as code. */
export function codeOf(relPath: string, text: string): string {
  return TYPESCRIPT.test(relPath)
    ? transpilers[relPath.endsWith("x") ? "tsx" : "ts"].transformSync(text)
    : text.replaceAll(/\/\*[\s\S]*?\*\/|\/\/.*$/gmu, "");
}

export type TracingUse = { readonly starts: boolean; readonly off: boolean };

function useIn(relPath: string, code: string): TracingUse {
  if (TRACING_KITS.some((kit) => relPath.startsWith(kit)))
    return { starts: false, off: false };
  return {
    starts: STARTS_TRACING.test(code),
    off: TURNS_TRACING_OFF.test(code),
  };
}

function combined(uses: readonly TracingUse[]): TracingUse {
  return {
    starts: uses.some(({ starts }) => starts),
    off: uses.some(({ off }) => off),
  };
}

async function readCode(root: string, relPath: string): Promise<string> {
  return codeOf(relPath, await Bun.file(path.join(root, relPath)).text());
}

/** What the files, comments aside, do about tracing. */
export async function tracingUse(
  root: string,
  relPaths: readonly string[],
): Promise<TracingUse> {
  return combined(
    await Promise.all(
      relPaths.map(async (relPath) =>
        useIn(relPath, await readCode(root, relPath)),
      ),
    ),
  );
}

/** The repository TypeScript file a specifier names, if it names one. */
async function resolveSource(
  root: string,
  directory: string,
  specifier: string,
): Promise<string | undefined> {
  let resolved: string;
  try {
    resolved = Bun.resolveSync(specifier, directory);
    // Workspaces are linked into `node_modules`.
    if (resolved.includes("node_modules")) resolved = await realpath(resolved);
  } catch {
    return;
  }
  const target = path.relative(root, resolved).replaceAll(path.sep, "/");
  const isSource =
    TYPESCRIPT.test(target) &&
    !target.startsWith("../") &&
    !target.includes("node_modules/");
  return isSource ? target : undefined;
}

export type Source = TracingUse & { readonly imports: readonly string[] };

async function readSource(root: string, relPath: string): Promise<Source> {
  const code = await readCode(root, relPath);
  const directory = path.dirname(path.join(root, relPath));
  const imports = await Promise.all(
    transpilers.ts
      .scanImports(code)
      .map((found) => resolveSource(root, directory, found.path)),
  );
  return {
    ...useIn(relPath, code),
    imports: imports.filter((target) => target !== undefined),
  };
}

/**
 * What `entry` and all it loads do about tracing, following static and dynamic
 * imports into other workspaces. Installed packages, and files a build has yet
 * to generate, are left out. `sources` keeps what was read between calls.
 */
export async function reachableTracingUse(
  root: string,
  entry: string,
  sources: Map<string, Source>,
): Promise<TracingUse> {
  const realRoot = await realpath(root);
  const reached = new Set([entry]);
  let wave = [entry];
  while (wave.length > 0) {
    const read = await Promise.all(
      wave.map(async (relPath) => {
        const source =
          sources.get(relPath) ?? (await readSource(realRoot, relPath));
        sources.set(relPath, source);
        return source;
      }),
    );
    const next = new Set(read.flatMap(({ imports }) => imports));
    wave = [...next].filter((relPath) => !reached.has(relPath));
    for (const relPath of wave) reached.add(relPath);
  }
  return combined(
    [...reached].flatMap((relPath) => sources.get(relPath) ?? []),
  );
}
