import { captureCommand } from "#activities/command-runner.ts";
import { createActivityObservability } from "#activities/activity-observability.ts";
import { resolveNodeBinary } from "./node-binary.ts";
import { PQ_PROBE_ENDPOINTS } from "#config/pq-probe-endpoints.ts";
import {
  pqProbeExpectedPostQuantum,
  pqProbeLastRunTimestamp,
  pqProbeNegotiatedGroup,
  pqProbePostQuantum,
  pqProbeSuccess,
} from "#observability/metrics-pq-probe.ts";
import {
  isPostQuantumGroup,
  NodeProbeOutputSchema,
  type NodeProbeOutput,
  type PqProbeEndpoint,
  type PqProbeReport,
  type PqProbeResult,
} from "#shared/pq-probe/types.ts";

const { jsonLog } = createActivityObservability("pq-probe", "pqProbe");

/** Probes in flight at once; each is a short-lived `node` process. */
const CONCURRENCY = 6;

const NODE_PROBE_PATH = import.meta.url.startsWith("file:///$bunfs/")
  ? "/app/packages/temporal/src/activities/infra/pq-probe/node-probe.ts"
  : new URL("node-probe.ts", import.meta.url).pathname;

/**
 * Bun's `tls` returns `{}` from `getEphemeralKeyInfo()`, so the negotiated
 * group comes from the Node binary the worker image carries for Renovate.
 * `node-probe.ts` enforces its own 10 s deadline; this is the backstop.
 */
export type NodeProbeRunner = (
  endpoint: PqProbeEndpoint,
) => Promise<NodeProbeOutput>;

export const runNodeProbe: NodeProbeRunner = async (endpoint) => {
  const abort = AbortSignal.timeout(30_000);
  const { stdout, stderr, exitCode } = await captureCommand(
    [
      resolveNodeBinary(),
      NODE_PROBE_PATH,
      endpoint.protocol,
      endpoint.host,
      String(endpoint.port),
    ],
    { cwd: "/", signal: abort },
  );
  if (exitCode !== 0) {
    throw new Error(
      `node-probe exited ${String(exitCode)} for ${endpoint.id}: ${stderr.trim()}`,
    );
  }
  return NodeProbeOutputSchema.parse(JSON.parse(stdout));
};

export function resultFor(
  endpoint: PqProbeEndpoint,
  output: NodeProbeOutput,
): PqProbeResult {
  const group = output.ok ? output.group : undefined;
  const postQuantum = group !== undefined && isPostQuantumGroup(group);
  return {
    id: endpoint.id,
    expectation: endpoint.expectation,
    group,
    postQuantum,
    error: output.ok ? undefined : output.error,
    regression: endpoint.expectation === "post-quantum" && !postQuantum,
  };
}

/**
 * Probe every endpoint with bounded concurrency. An unreachable endpoint is a
 * result; a probe that cannot run at all (no `node`, malformed output) throws
 * and fails the Activity.
 */
export async function probeEndpoints(
  endpoints: readonly PqProbeEndpoint[],
  probe: NodeProbeRunner,
): Promise<PqProbeReport> {
  const results: PqProbeResult[] = [];
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const index = next;
      next += 1;
      const endpoint = endpoints[index];
      if (endpoint === undefined) return;
      results[index] = resultFor(endpoint, await probe(endpoint));
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, endpoints.length) }, worker),
  );
  return {
    results,
    regressions: results
      .filter((result) => result.regression)
      .map((result) => result.id),
  };
}

/** Replace every series in one synchronous block so a scrape sees one run. */
export function recordPqProbeMetrics(
  report: PqProbeReport,
  nowSeconds: number,
): void {
  pqProbeExpectedPostQuantum.reset();
  pqProbeSuccess.reset();
  pqProbePostQuantum.reset();
  pqProbeNegotiatedGroup.reset();
  pqProbeLastRunTimestamp.reset();
  for (const result of report.results) {
    const labels = { probe_endpoint: result.id };
    pqProbeExpectedPostQuantum.set(
      labels,
      result.expectation === "post-quantum" ? 1 : 0,
    );
    pqProbeSuccess.set(labels, result.group === undefined ? 0 : 1);
    pqProbePostQuantum.set(labels, result.postQuantum ? 1 : 0);
    if (result.group !== undefined) {
      pqProbeNegotiatedGroup.set({ ...labels, group: result.group }, 1);
    }
    pqProbeLastRunTimestamp.set(labels, nowSeconds);
  }
}

export type PqProbeActivities = typeof pqProbeActivities;

export const pqProbeActivities = {
  async probePostQuantumEndpoints(): Promise<PqProbeReport> {
    const report = await probeEndpoints(PQ_PROBE_ENDPOINTS, runNodeProbe);
    recordPqProbeMetrics(report, Date.now() / 1000);
    for (const result of report.results) {
      jsonLog(
        result.regression || result.error !== undefined ? "warning" : "info",
        `Key-exchange probe: ${result.id}`,
        {
          endpoint: result.id,
          expectation: result.expectation,
          group: result.group,
          postQuantum: result.postQuantum,
          error: result.error,
        },
      );
    }
    return report;
  },
};
