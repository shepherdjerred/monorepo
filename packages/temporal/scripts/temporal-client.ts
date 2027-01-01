import type { Client, Connection, ConnectionOptions } from "@temporalio/client";
import { withTemporalOperatorClient } from "@shepherdjerred/script-kit/temporal-replay.ts";
import { parseTemporalNamespace } from "#shared/infra/temporal-namespace.ts";

export const DEFAULT_TEMPORAL_ADDRESS =
  "temporal-server.temporal.svc.cluster.local:7233";

export type TemporalClientOptions = {
  readonly address?: string;
  readonly defaultAddress?: string;
  readonly requireAddress?: boolean;
  readonly namespace?: string;
  readonly connectTimeout?: ConnectionOptions["connectTimeout"];
  readonly environment?: Readonly<Record<string, string | undefined>>;
};

/**
 * Canonical scoped Temporal client for operator CLIs and one-shot jobs.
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
  const resolvedEnvironment =
    options.address === undefined
      ? environment
      : { ...environment, TEMPORAL_ADDRESS: options.address };
  const defaultAddress =
    options.requireAddress === true
      ? undefined
      : (options.defaultAddress ?? DEFAULT_TEMPORAL_ADDRESS);
  const namespace =
    options.namespace ??
    parseTemporalNamespace(environment["TEMPORAL_NAMESPACE"]);
  return await withTemporalOperatorClient(
    {
      environment: resolvedEnvironment,
      ...(defaultAddress === undefined ? {} : { defaultAddress }),
      namespace,
      connectTimeout: options.connectTimeout ?? "10 seconds",
    },
    operation,
  );
}
