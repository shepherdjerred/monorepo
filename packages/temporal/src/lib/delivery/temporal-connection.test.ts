import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Connection } from "@temporalio/client";
import {
  connectInClusterTemporal,
  isolatedTemporalConnectionOptions,
} from "./temporal-connection.ts";

describe("isolatedTemporalConnectionOptions", () => {
  test("targets the in-cluster server with a local subchannel pool", () => {
    expect(isolatedTemporalConnectionOptions()).toEqual({
      address:
        "temporal-temporal-server-service.temporal.svc.cluster.local:7233",
      connectTimeout: "10 seconds",
      channelArgs: { "grpc.use_local_subchannel_pool": 1 },
    });
  });

  test("keeps the SDK keepalive defaults", async () => {
    const connection = Connection.lazy(isolatedTemporalConnectionOptions());
    try {
      expect(connection.options.connectTimeoutMs).toBe(10_000);
      expect(connection.options.channelArgs).toMatchObject({
        "grpc.keepalive_permit_without_calls": 1,
        "grpc.keepalive_time_ms": 30_000,
        "grpc.keepalive_timeout_ms": 15_000,
        "grpc.use_local_subchannel_pool": 1,
      });
    } finally {
      await connection.close();
    }
  });
});

async function waitFor(condition: () => boolean, description: string) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// A listener that accepts TCP and never answers the HTTP/2 preface leaves a
// channel's subchannel wedged in CONNECTING, as in the production outage.
describe("a wedged subchannel", () => {
  let server: Server | undefined;
  const sockets = new Set<Socket>();

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    const listener = server;
    server = undefined;
    if (listener !== undefined)
      await new Promise<void>((resolve) => {
        listener.close(() => {
          resolve();
        });
      });
  });

  async function blackHole() {
    const listener = createServer((socket) => {
      sockets.add(socket);
    });
    server = listener;
    await new Promise<void>((resolve) => {
      listener.listen(0, "127.0.0.1", resolve);
    });
    const address = listener.address();
    if (address === null || typeof address === "string")
      throw new Error("Black-hole listener has no TCP port");
    return `127.0.0.1:${String(address.port)}`;
  }

  const deadlineError = "Failed to connect before the deadline";

  test("is shared by a later default connection to the same target", async () => {
    const address = await blackHole();
    const wedged = Connection.lazy({ address, connectTimeout: "2 seconds" });
    try {
      const first = expect(wedged.ensureConnected()).rejects.toThrow(
        deadlineError,
      );
      await waitFor(() => sockets.size === 1, "first TCP connection");
      const second = Connection.lazy({ address, connectTimeout: "300 ms" });
      try {
        await expect(second.ensureConnected()).rejects.toThrow(deadlineError);
      } finally {
        await second.close();
      }
      expect(sockets.size).toBe(1);
      await first;
    } finally {
      await wedged.close();
    }
  });

  test("is not shared by a later isolated connection", async () => {
    const address = await blackHole();
    const wedged = Connection.lazy(
      isolatedTemporalConnectionOptions(address, "2 seconds"),
    );
    try {
      const first = expect(wedged.ensureConnected()).rejects.toThrow(
        deadlineError,
      );
      await waitFor(() => sockets.size === 1, "first TCP connection");
      const close = vi.spyOn(Connection.prototype, "close");
      await expect(
        connectInClusterTemporal({ address, connectTimeout: "300 ms" }),
      ).rejects.toThrow(deadlineError);
      expect(sockets.size).toBe(2);
      // The failed channel is closed, so it stops holding and retrying its
      // own subchannel instead of leaking until grpc-js idles it.
      expect(close).toHaveBeenCalledTimes(1);
      await first;
    } finally {
      await wedged.close();
    }
  });
});
