import { Client, Connection, type ConnectionOptions } from "@temporalio/client";
import { temporalConnectionOptions } from "#lib/temporal-connection.ts";
import { parseTemporalNamespace } from "#shared/infra/temporal-namespace.ts";

export const DEFAULT_TEMPORAL_ADDRESS =
  "temporal-server.temporal.svc.cluster.local:7233";

export const ISOLATED_TEMPORAL_CHANNEL_ARGS = {
  "grpc.use_local_subchannel_pool": 1,
} as const;

export type TemporalClientOptions = {
  readonly address?: string;
  readonly defaultAddress?: string;
  readonly requireAddress?: boolean;
  readonly namespace?: string;
  readonly connectTimeout?: ConnectionOptions["connectTimeout"];
  readonly environment?: Readonly<Record<string, string | undefined>>;
};

/**
 * Connect to Temporal with an isolated gRPC subchannel pool; the caller must
 * close the returned connection. Closes the channel if the initial connect fails.
 */
export async function connectIsolatedTemporal(
  options: ConnectionOptions,
): Promise<Connection> {
  const connection = Connection.lazy({
    ...options,
    channelArgs: {
      ...ISOLATED_TEMPORAL_CHANNEL_ARGS,
      ...options.channelArgs,
    },
  });
  try {
    await connection.ensureConnected();
  } catch (error) {
    await connection.close();
    throw error;
  }
  return connection;
}

export function createTemporalClientForConnection(
  connection: Connection,
  namespace: string,
  interceptors?: Client["options"]["interceptors"],
): Client {
  return new Client({
    connection,
    namespace,
    ...(interceptors === undefined ? {} : { interceptors }),
  });
}

function resolveAddress(
  options: TemporalClientOptions,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  if (options.address !== undefined && options.address.length > 0) {
    return options.address;
  }
  const configured = environment["TEMPORAL_ADDRESS"];
  if (configured !== undefined && configured.length > 0) {
    return configured;
  }
  if (options.requireAddress === true) {
    throw new Error("TEMPORAL_ADDRESS is required");
  }
  return options.defaultAddress ?? DEFAULT_TEMPORAL_ADDRESS;
}

/**
 * Canonical scoped Temporal client for operator CLIs and one-shot jobs.
 *
 * Self-contained within `@shepherdjerred/temporal` (never imports non-image
 * tooling workspaces such as `@shepherdjerred/script-kit`) so container-run
 * jobs (`scripts/jobs/*`) resolve cleanly in the `temporal-worker` image.
 *
 * Resolves `TEMPORAL_ADDRESS` / `TEMPORAL_TLS` / `TEMPORAL_API_KEY` and
 * `TEMPORAL_NAMESPACE` consistently, isolates the gRPC subchannel pool, and
 * guarantees `connection.close()` in `finally` even when connect or `operation`
 * throws.
 */
export async function withTemporalClient<T>(
  options: TemporalClientOptions,
  operation: (client: Client, connection: Connection) => Promise<T>,
): Promise<T> {
  const environment = options.environment ?? Bun.env;
  const address = resolveAddress(options, environment);
  const connectionOptions = temporalConnectionOptions({
    environment: { ...environment, TEMPORAL_ADDRESS: address },
    defaultAddress: address,
  });
  const namespace =
    options.namespace ??
    parseTemporalNamespace(environment["TEMPORAL_NAMESPACE"]);
  const connection = await connectIsolatedTemporal({
    ...connectionOptions,
    connectTimeout: options.connectTimeout ?? "10 seconds",
  });
  try {
    const client = createTemporalClientForConnection(connection, namespace);
    return await operation(client, connection);
  } finally {
    await connection.close();
  }
}
