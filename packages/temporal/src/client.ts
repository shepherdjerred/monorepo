import { Client, Connection, type ConnectionOptions } from "@temporalio/client";
import { createTemporalClientTracingInterceptor } from "@shepherdjerred/temporal-observability/interceptors";
import {
  type TemporalNamespace,
  parseTemporalNamespace,
} from "#shared/infra/temporal-namespace.ts";
import type { WorkflowVisibilityClient } from "#shared/infra/workflow-visibility-client.ts";
import { parseTemporalBootstrapMetadata } from "./shared/execution-metadata.ts";
import { ExecutionMetadataClientInterceptor } from "./lib/execution-metadata-client-interceptor.ts";

const DEFAULT_ADDRESS = "temporal-server.temporal.svc.cluster.local:7233";

const cachedClients = new Map<TemporalNamespace, Client>();
const cachedVisibilityClients = new Map<TemporalNamespace, Client>();

function buildWorkflowInterceptors(): Client["options"]["interceptors"] {
  const bootstrapMetadata = parseTemporalBootstrapMetadata(
    Bun.env["ENVIRONMENT"],
    Bun.env["GIT_SHA"],
  );
  // worker.ts's main() sets this once at boot from the same
  // temporal-call-graph-tracing decision its own Worker uses, so an Activity
  // that calls createTemporalClient() to start another workflow (e.g.
  // deliverAgentTaskReport -> deliverReportWorkflow) propagates the active
  // trace context into it instead of silently starting a disconnected trace.
  const callGraphTracing = Bun.env["TEMPORAL_CALL_GRAPH_TRACING"] === "true";
  return {
    workflow: [
      new ExecutionMetadataClientInterceptor(bootstrapMetadata),
      ...(callGraphTracing ? [createTemporalClientTracingInterceptor()] : []),
    ],
  };
}

export async function createTemporalClient(
  namespace: TemporalNamespace = parseTemporalNamespace(
    Bun.env["TEMPORAL_NAMESPACE"],
  ),
): Promise<Client> {
  const cachedClient = cachedClients.get(namespace);
  if (cachedClient !== undefined) {
    return cachedClient;
  }

  const address = Bun.env["TEMPORAL_ADDRESS"] ?? DEFAULT_ADDRESS;
  const connection = await Connection.connect({
    address,
    connectTimeout: "10 seconds",
  });
  const client = new Client({
    connection,
    namespace,
    interceptors: buildWorkflowInterceptors(),
  });
  cachedClients.set(namespace, client);
  return client;
}

/**
 * Run `operation` against a short-lived Temporal `Client` whose gRPC channel
 * owns its subchannel pool and enforces a hard RPC deadline.
 *
 * Long-lived workers that share grpc-js's default subchannel pool can wedge on
 * a half-closed socket, hanging unbounded RPCs past an Activity's
 * `startToCloseTimeout` and permanently leaking worker slots until the worker
 * stops polling. Closing the isolated connection in `finally` ensures wedged
 * transport state cannot poison subsequent ticks.
 */
export async function withBoundedTemporalClient<T>(
  namespace: TemporalNamespace,
  deadlineMs: number,
  operation: (client: Client) => Promise<T>,
  options: {
    address?: string;
    connectTimeout?: ConnectionOptions["connectTimeout"];
  } = {},
): Promise<T> {
  const address =
    options.address ?? Bun.env["TEMPORAL_ADDRESS"] ?? DEFAULT_ADDRESS;
  const connection = Connection.lazy({
    address,
    connectTimeout: options.connectTimeout ?? "10 seconds",
    channelArgs: { "grpc.use_local_subchannel_pool": 1 },
  });
  try {
    await connection.ensureConnected();
    const client = new Client({
      connection,
      namespace,
      interceptors: buildWorkflowInterceptors(),
    });
    return await connection.withDeadline(
      Date.now() + deadlineMs,
      async () => await operation(client),
    );
  } finally {
    await connection.close();
  }
}

export async function createTemporalVisibilityClient(
  namespace: TemporalNamespace,
): Promise<WorkflowVisibilityClient> {
  const client = await createTemporalReadClient(namespace);
  return { workflow: client.workflow };
}

export async function createTemporalReadClient(
  namespace: TemporalNamespace,
  options: Pick<ConnectionOptions, "connectTimeout"> = {},
): Promise<Client> {
  const cachedClient = cachedVisibilityClients.get(namespace);
  if (cachedClient !== undefined) {
    return cachedClient;
  }

  const address = Bun.env["TEMPORAL_ADDRESS"] ?? DEFAULT_ADDRESS;
  const connection = await Connection.connect({ address, ...options });
  const client = new Client({ connection, namespace });
  cachedVisibilityClients.set(namespace, client);
  return client;
}
