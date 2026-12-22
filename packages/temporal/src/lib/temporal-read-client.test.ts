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
import { createTemporalReadClient, withBoundedTemporalClient } from "#client";

beforeEach(() => {
  sdk.connect.mockReset();
  sdk.lazy.mockReset();
  sdk.client.mockReset();
});

it("bounds a requested initial connection without changing defaults or recreating a cached reader", async () => {
  sdk.connect.mockResolvedValue({});
  await createTemporalReadClient("prod", { connectTimeout: 4000 });
  expect(sdk.connect).toHaveBeenLastCalledWith(
    expect.objectContaining({ connectTimeout: 4000 }),
  );
  await createTemporalReadClient("prod", { connectTimeout: 1000 });
  expect(sdk.connect).toHaveBeenCalledTimes(1);
  await createTemporalReadClient("beta");
  expect(sdk.connect).toHaveBeenLastCalledWith({ address: expect.any(String) });
  expect(sdk.client).toHaveBeenCalledTimes(2);
});

it("withBoundedTemporalClient isolates subchannels, enforces a deadline, and closes on success or failure", async () => {
  const prevEnv = Bun.env["ENVIRONMENT"];
  const prevSha = Bun.env["GIT_SHA"];
  Bun.env["ENVIRONMENT"] = "prod";
  Bun.env["GIT_SHA"] = "0123456789abcdef0123456789abcdef01234567";
  try {
    const ensureConnected = vi.fn(() => Promise.resolve());
    const close = vi.fn(() => Promise.resolve());
    const withDeadline = vi.fn(
      async <T>(_deadline: number, fn: () => Promise<T>) => await fn(),
    );
    sdk.lazy.mockReturnValue({ ensureConnected, close, withDeadline });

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
