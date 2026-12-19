import { Connection, type ConnectionOptions } from "@temporalio/client";

type ConnectTimeout = NonNullable<ConnectionOptions["connectTimeout"]>;

/**
 * Options for a short-lived connection that owns its gRPC subchannels.
 *
 * grpc-js shares subchannels process-wide between channels with the same
 * target, arguments, and credentials. A subchannel wedged in CONNECTING then
 * fails every later `Connection.connect` in a long-lived worker while a fresh
 * process connects. A local subchannel pool gives each channel its own
 * subchannels, and closing the connection releases them. The SDK merges
 * `channelArgs` over its keepalive defaults, so those defaults still apply.
 */
export function isolatedTemporalConnectionOptions(
  address = "temporal-temporal-server-service.temporal.svc.cluster.local:7233",
  connectTimeout: ConnectTimeout = "10 seconds",
): ConnectionOptions {
  return {
    address,
    connectTimeout,
    channelArgs: { "grpc.use_local_subchannel_pool": 1 },
  };
}

/**
 * Connect to the in-cluster Temporal server; the caller must close it.
 *
 * `Connection.connect` leaves the channel open when its first call fails, and
 * that channel keeps reconnecting until grpc-js idles it. This closes it.
 */
export async function connectInClusterTemporal(
  options: { address?: string; connectTimeout?: ConnectTimeout } = {},
): Promise<Connection> {
  const connection = Connection.lazy(
    isolatedTemporalConnectionOptions(options.address, options.connectTimeout),
  );
  try {
    await connection.ensureConnected();
  } catch (error) {
    await connection.close();
    throw error;
  }
  return connection;
}
