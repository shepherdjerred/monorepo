import { beforeEach, expect, it, vi } from "vitest";
const sdk = vi.hoisted(() => ({
  connect: vi.fn(),
  lazy: vi.fn(),
  client: vi.fn(),
}));
vi.mock("@temporalio/client", async (original) => ({
  ...(await original<object>()),
  Connection: { connect: sdk.connect, lazy: sdk.lazy },
  Client: vi.fn(function (options: unknown) {
    sdk.client(options);
  }),
}));
import {
  withBoundedTemporalClient,
  withBoundedTemporalReadClient,
} from "#client";
import { withTemporalClient } from "#scripts/temporal-client.ts";

beforeEach(() => {
  sdk.connect.mockReset();
  sdk.lazy.mockReset();
  sdk.client.mockReset();
});

function stubLazyConnection() {
  const ensureConnected = vi.fn(() => Promise.resolve());
  const close = vi.fn(() => Promise.resolve());
  const withDeadline = vi.fn(
    async <T>(_deadline: number, fn: () => Promise<T>) => await fn(),
  );
  sdk.lazy.mockReturnValue({ ensureConnected, close, withDeadline });
  return { ensureConnected, close, withDeadline };
}

it("withBoundedTemporalClient isolates subchannels, enforces a deadline, and closes on success or failure", async () => {
  const prevEnv = Bun.env["ENVIRONMENT"];
  const prevSha = Bun.env["GIT_SHA"];
  Bun.env["ENVIRONMENT"] = "prod";
  Bun.env["GIT_SHA"] = "0123456789abcdef0123456789abcdef01234567";
  try {
    const { ensureConnected, close, withDeadline } = stubLazyConnection();

    const result = await withBoundedTemporalClient(
      "prod",
      90_000,
      async () => "ok",
    );
    expect(result).toBe("ok");
    expect(sdk.lazy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        connectTimeout: "10 seconds",
        channelArgs: { "grpc.use_local_subchannel_pool": 1 },
      }),
    );
    expect(ensureConnected).toHaveBeenCalledTimes(1);
    expect(withDeadline).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);

    ensureConnected.mockRejectedValueOnce(new Error("wedged connect"));
    await expect(
      withBoundedTemporalClient("prod", 90_000, async () => "unreachable"),
    ).rejects.toThrow("wedged connect");
    expect(close).toHaveBeenCalledTimes(2);

    await expect(
      withBoundedTemporalClient("prod", 90_000, async () => {
        throw new Error("rpc deadline exceeded");
      }),
    ).rejects.toThrow("rpc deadline exceeded");
    expect(close).toHaveBeenCalledTimes(3);
  } finally {
    if (prevEnv === undefined) delete Bun.env["ENVIRONMENT"];
    else Bun.env["ENVIRONMENT"] = prevEnv;
    if (prevSha === undefined) delete Bun.env["GIT_SHA"];
    else Bun.env["GIT_SHA"] = prevSha;
  }
});

it("withBoundedTemporalReadClient isolates subchannels without workflow interceptors and always closes", async () => {
  const { ensureConnected, close, withDeadline } = stubLazyConnection();

  const result = await withBoundedTemporalReadClient(
    "beta",
    4000,
    async () => "read-ok",
    { connectTimeout: 4000 },
  );
  expect(result).toBe("read-ok");
  expect(sdk.lazy).toHaveBeenLastCalledWith(
    expect.objectContaining({
      connectTimeout: 4000,
      channelArgs: { "grpc.use_local_subchannel_pool": 1 },
    }),
  );
  expect(sdk.client).toHaveBeenLastCalledWith({
    connection: expect.any(Object),
    namespace: "beta",
  });
  expect(ensureConnected).toHaveBeenCalledTimes(1);
  expect(withDeadline).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);

  ensureConnected.mockRejectedValueOnce(new Error("read connect timeout"));
  await expect(
    withBoundedTemporalReadClient("beta", 4000, async () => "unreachable"),
  ).rejects.toThrow("read connect timeout");
  expect(close).toHaveBeenCalledTimes(2);

  await expect(
    withBoundedTemporalReadClient("beta", 4000, async () => {
      throw new Error("read rpc deadline exceeded");
    }),
  ).rejects.toThrow("read rpc deadline exceeded");
  expect(close).toHaveBeenCalledTimes(3);
});

it("withTemporalClient resolves TLS/API key/namespace from env, isolates subchannels, and closes on success or failure", async () => {
  const { ensureConnected, close } = stubLazyConnection();

  const value = await withTemporalClient(
    {
      environment: {
        TEMPORAL_ADDRESS: "temporal.tailnet.example:443",
        TEMPORAL_TLS: "true",
        TEMPORAL_API_KEY: "test-key",
        TEMPORAL_NAMESPACE: "prod",
      },
    },
    async (_client, connection) => {
      expect(connection).toBeDefined();
      return "operator-ok";
    },
  );
  expect(value).toBe("operator-ok");
  expect(sdk.lazy).toHaveBeenLastCalledWith({
    address: "temporal.tailnet.example:443",
    tls: true,
    apiKey: "test-key",
    connectTimeout: "10 seconds",
    channelArgs: { "grpc.use_local_subchannel_pool": 1 },
  });
  expect(sdk.client).toHaveBeenLastCalledWith({
    connection: expect.any(Object),
    namespace: "prod",
  });
  expect(ensureConnected).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);

  await expect(
    withTemporalClient(
      { requireAddress: true, environment: {}, namespace: "prod" },
      async () => "unreachable",
    ),
  ).rejects.toThrow("TEMPORAL_ADDRESS is required");

  ensureConnected.mockRejectedValueOnce(new Error("dial refused"));
  await expect(
    withTemporalClient(
      { address: "127.0.0.1:7233", environment: {}, namespace: "dev" },
      async () => "unreachable",
    ),
  ).rejects.toThrow("dial refused");
  expect(close).toHaveBeenCalledTimes(2);

  await expect(
    withTemporalClient(
      { address: "127.0.0.1:7233", environment: {}, namespace: "dev" },
      async () => {
        throw new Error("operation failed");
      },
    ),
  ).rejects.toThrow("operation failed");
  expect(close).toHaveBeenCalledTimes(3);
});
