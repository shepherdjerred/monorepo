import { anyFileMatches, resolveCdk8sPaths, scanFiles } from "./helpers.ts";
import { CAPABILITY_MATRIX, type CapabilityMatrixEntry } from "./matrix.ts";
import { codeOf, tracingUse } from "./trace-source.ts";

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
