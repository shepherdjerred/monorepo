import { realpath } from "node:fs/promises";
import path from "node:path";
import { TRACE_ENTRY_POINTS } from "../../../packages/homelab/src/cdk8s/src/fleet-policy/trace-entry-points.ts";
import {
  anyFileMatches,
  recordAllowlistResult,
  resolveCdk8sPaths,
  scanFiles,
  type GateReport,
} from "./helpers.ts";
import {
  CAPABILITY_MATRIX,
  isHosted,
  type CapabilityMatrixEntry,
} from "./matrix.ts";
import {
  OTEL_LEGACY_DIALECT_ALLOWLIST,
  OTEL_MISSING_ENV_ALLOWLIST,
  OTEL_MISSING_INIT_ALLOWLIST,
  UNTRACED_ENTRY_POINT_ALLOWLIST,
} from "./rules.ts";

// What source code does about tracing.

/** Packages that define how tracing starts; what they contain is no use of it. */
const TRACING_KITS = [
  "packages/errors-config/",
  "packages/otel-ts/",
  "packages/console-server/",
  "packages/discord-plays-core/",
] as const;

/** A call that starts tracing, not the declaration of a function that does. */
const STARTS_TRACING =
  /(?<!function )\b(?:initServerTracing|initOtelTracing|initConsoleTracing|createConsoleServer|initializeGameObservability)\(|\bnew NodeSDK\(|\b(?:opentelemetry_otlp|tracing_opentelemetry)::|\bOtlpTraceExporter::from_config\(|\bHttpTracer::(?:from_env|start)\(/u;

/** `tracing: { enabled: false }`, which turns the console kit's tracing off. */
const TURNS_TRACING_OFF = /\btracing:\s*\{[^}]*\benabled:\s*false\b/u;

const TYPESCRIPT = /\.tsx?$/u;
// A JSX deprecation warning would otherwise fail the transform.
const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts", logLevel: "error" }),
  tsx: new Bun.Transpiler({ loader: "tsx", logLevel: "error" }),
};

/** `text` without its comments, so prose never counts as code. */
function codeOf(relPath: string, text: string): string {
  return TYPESCRIPT.test(relPath)
    ? transpilers[relPath.endsWith("x") ? "tsx" : "ts"].transformSync(text)
    : text.replaceAll(/\/\*[\s\S]*?\*\/|\/\/.*$/gmu, "");
}

type TracingUse = { readonly starts: boolean; readonly off: boolean };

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
async function tracingUse(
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

type Source = TracingUse & { readonly imports: readonly string[] };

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
async function reachableTracingUse(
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

// Per workspace: is it told where to send traces, and does its code send any.

/** What gives a workload the collector's address, called or written out. */
const OTEL_ENV_PATTERNS = [
  "otelEnv(",
  "telemetryEnv(",
  "temporalTelemetryEnvironment(",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
] as const;

const TELEMETRY_OFF = /\bTELEMETRY_ENABLED\b[^,;]*["']false["']/iu;

/** The workspace whose process runs the entry's code: itself, or its host. */
function processOf(
  entry: CapabilityMatrixEntry,
  matrix: readonly CapabilityMatrixEntry[],
): CapabilityMatrixEntry {
  if (entry.runsIn === undefined) return entry;
  const host = matrix.find(({ workspace }) => workspace === entry.runsIn);
  if (host === undefined)
    throw new Error(`${entry.workspace} runs in unknown ${entry.runsIn}`);
  return host;
}

/**
 * Whether a hosted workspace is told where to send traces and has code that
 * sends them. Reads source text per workspace, so it covers workloads no chart
 * renders yet, but one traced container hides another of the same workspace.
 * `TRACE_ENTRY_POINTS` covers each rendered container.
 */
export async function checkWorkloadTracing(
  root: string,
  entry: CapabilityMatrixEntry,
  matrix: readonly CapabilityMatrixEntry[] = CAPABILITY_MATRIX,
): Promise<"ok" | "missing-env" | "missing-init"> {
  const { workspace, cdk8sSource } = processOf(entry, matrix);
  const charts = await resolveCdk8sPaths(root, cdk8sSource ?? []);
  const chartMatches = (predicate: (code: string) => boolean) =>
    anyFileMatches(root, charts, (text) => predicate(codeOf("chart.ts", text)));
  const hasEnv = await chartMatches((code) =>
    OTEL_ENV_PATTERNS.some((pattern) => code.includes(pattern)),
  );
  if (!hasEnv || (await chartMatches((code) => TELEMETRY_OFF.test(code))))
    return "missing-env";
  const { starts, off } = await tracingUse(
    root,
    await scanFiles(root, `${workspace}/**/*.{ts,tsx,rs}`),
  );
  return starts && !off ? "ok" : "missing-init";
}

// Per container: does the file it starts load code that starts tracing.

/** The last script or binary a Dockerfile's final `CMD` names. */
function defaultCommand(dockerfile: string): string | undefined {
  const command = [...dockerfile.matchAll(/^CMD (.*)$/gmu)].at(-1)?.[1] ?? "";
  const script = [...command.matchAll(/[^\s"]+\.(?:ts|js)\b/gu)].at(-1)?.[0];
  // A bundle is built from the source of the same name.
  if (script !== undefined)
    return script.replace(/^dist\//u, "src/").replace(/\.js$/u, ".ts");
  return /"([^"]+)"\]$/u.exec(command)?.[1];
}

async function nearestDockerfile(root: string, source: string) {
  for (
    let directory = path.posix.dirname(source);
    directory !== ".";
    directory = path.posix.dirname(directory)
  ) {
    const file = Bun.file(path.join(root, directory, "Dockerfile"));
    if (await file.exists()) return { directory, text: await file.text() };
  }
  return;
}

/** Entry script compiled into `binary` by `bun build --compile`, if any. */
function compiledBunEntry(
  dockerfile: string,
  binary: string,
): string | undefined {
  const joined = dockerfile.replaceAll(/\\\r?\n/gu, " ");
  for (const [, line] of joined.matchAll(/\bbun\s+build\b([^\n;&|]+)/gu)) {
    if (line === undefined || !/\s--compile\b/u.test(line)) continue;
    const outfile = /--outfile(?:=|\s+)([^\s"']+)/u.exec(line)?.[1];
    if (outfile === undefined || path.posix.basename(outfile) !== binary)
      continue;
    return [...line.matchAll(/[^\s"']+\.(?:ts|js)\b/gu)].at(-1)?.[0];
  }
  return;
}

/** Whether the image, or the script the container names, runs `source`. */
async function runsSource(root: string, entry: string, source: string) {
  const [, script] = entry.split(" ", 2);
  if (script !== undefined) return `/${source}`.endsWith(`/${script}`);
  const dockerfile = await nearestDockerfile(root, source);
  if (dockerfile === undefined) return false;
  const command = defaultCommand(dockerfile.text);
  if (command === undefined) return false;
  if (source.endsWith(".rs")) {
    return (
      path.posix.basename(command) === path.posix.basename(dockerfile.directory)
    );
  }
  const compiled = compiledBunEntry(
    dockerfile.text,
    path.posix.basename(command),
  );
  return `/${source}`.endsWith(`/${compiled ?? command}`);
}

type EntryPointReport = {
  /** Entries whose container does not run the file they name. */
  readonly misnamed: readonly string[];
  /** Files that never start tracing, or that turn it off. */
  readonly untraced: readonly string[];
};

/**
 * Checks each traced container's entry point (`TRACE_ENTRY_POINTS`) against
 * the code. It proves that the entry point loads code that starts tracing, not
 * that the call runs: a runtime flag or a process role can still skip it.
 */
export async function checkTraceEntryPoints(
  root: string,
  entryPoints: ReadonlyMap<string, string>,
): Promise<EntryPointReport> {
  const misnamed: string[] = [];
  const untraced = new Set<string>();
  const sources = new Map<string, Source>();
  for (const [entry, source] of entryPoints) {
    if (!(await Bun.file(path.join(root, source)).exists())) {
      misnamed.push(`${entry} names ${source}, which does not exist`);
      continue;
    }
    if (!(await runsSource(root, entry, source)))
      misnamed.push(`${entry} does not run ${source}`);
    const { starts, off } = source.endsWith(".rs")
      ? await tracingUse(
          root,
          await scanFiles(root, `${path.posix.dirname(source)}/**/*.rs`),
        )
      : await reachableTracingUse(root, source, sources);
    if (!starts || off) untraced.add(source);
  }
  return { misnamed, untraced: [...untraced] };
}

// The gate.

export async function runOtelGate(root: string): Promise<GateReport> {
  const violations: string[] = [];
  const staleAllowlist: string[] = [];

  const nonHomelabFiles = await scanFiles(
    root,
    "packages/**/*.{ts,tsx,js,rs,go}",
    (relPath) => !relPath.startsWith("packages/homelab/"),
  );
  for (const relPath of nonHomelabFiles) {
    const text = await Bun.file(path.join(root, relPath)).text();
    if (text.includes("tempo.tempo.svc.cluster.local")) {
      violations.push(
        `Hardcoded tempo.tempo.svc.cluster.local bypass in ${relPath}; route through alloy-gateway:4318`,
      );
    }
  }

  const cdk8sFiles = await scanFiles(
    root,
    "packages/homelab/src/cdk8s/src/**/*.ts",
  );
  const legacyOtelFiles: string[] = [];
  for (const relPath of cdk8sFiles) {
    const text = await Bun.file(path.join(root, relPath)).text();
    if (/\bOTLP_ENDPOINT\b|\bTELEMETRY_ENABLED\b/u.test(text)) {
      legacyOtelFiles.push(relPath);
    }
  }
  let allowlistedCount = recordAllowlistResult({
    label: "legacy-otel-dialect",
    observed: legacyOtelFiles,
    allowlist: OTEL_LEGACY_DIALECT_ALLOWLIST,
    violations,
    staleAllowlist,
  });

  const missingOtelEnv: string[] = [];
  const missingOtelInit: string[] = [];
  let symmetricCount = 0;
  for (const entry of CAPABILITY_MATRIX) {
    if (!isHosted(entry)) continue;
    const status = await checkWorkloadTracing(root, entry);
    if (status === "ok") symmetricCount += 1;
    else if (status === "missing-env") missingOtelEnv.push(entry.workspace);
    else missingOtelInit.push(entry.workspace);
  }
  allowlistedCount += recordAllowlistResult({
    label: "otel-trace-env",
    observed: missingOtelEnv,
    allowlist: OTEL_MISSING_ENV_ALLOWLIST,
    violations,
    staleAllowlist,
  });
  allowlistedCount += recordAllowlistResult({
    label: "otel-source-init",
    observed: missingOtelInit,
    allowlist: OTEL_MISSING_INIT_ALLOWLIST,
    violations,
    staleAllowlist,
  });
  const { misnamed, untraced } = await checkTraceEntryPoints(
    root,
    TRACE_ENTRY_POINTS,
  );
  violations.push(...misnamed.map((entry) => `trace-entry-point: ${entry}`));
  allowlistedCount += recordAllowlistResult({
    label: "trace-entry-point",
    observed: untraced,
    allowlist: UNTRACED_ENTRY_POINT_ALLOWLIST,
    violations,
    staleAllowlist,
  });

  return {
    id: "otel",
    ok: violations.length === 0 && staleAllowlist.length === 0,
    violations,
    staleAllowlist,
    allowlistedCount,
    summary: `0 Tempo bypasses, ${String(symmetricCount)} CDK8s<->source OTel workloads and ${String(TRACE_ENTRY_POINTS.size)} container entry points verified, ${String(allowlistedCount)} allowlisted`,
  };
}
