import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server as HttpServer } from "node:http";
import type { Server as SocketIoServer } from "socket.io";
import { io as ioClient, type Socket } from "socket.io-client";
import { WebSocket } from "ws";
import { z } from "zod";
import {
  DRIVER_FEED_PATH,
  DriverFeedInitSchema,
  type DriverFeedReport,
} from "#src/driver-feed/protocol.ts";
import {
  DriverFeedService,
  type DriverFeedAdmit,
} from "#src/driver-feed/service.ts";
import { createGameSocket } from "#src/webserver/socket.ts";
import { silentLogger } from "#src/logger.ts";

/**
 * A seat-style policy like Mario Kart's: the page names its controller socket
 * and only "active-driver" holds a seat.
 */
const admitActiveDriver: DriverFeedAdmit = (request) => {
  const socketId = URL.parse(
    request.url ?? "/",
    "http://localhost",
  )?.searchParams.get("driverSocketId");
  return socketId === "active-driver"
    ? { admitted: true, isStillAdmitted: () => true }
    : { admitted: false, reason: "an active driver seat is required" };
};

// The load-bearing claim this file exists to prove: a `ws` server mounted on
// /video and Socket.IO's engine.io can share one HTTP server. Attached mode
// (`new WebSocketServer({ server })`) destroys upgrades whose path does not
// match, which would silently break every controller connection — that is a
// production-only failure the unit tests cannot see.

type Harness = {
  readonly server: HttpServer;
  readonly io: SocketIoServer;
  readonly port: number;
};

const started: Harness[] = [];

async function startHarness(
  onPlaybackReport?: (report: DriverFeedReport) => void,
): Promise<Harness> {
  const server = createServer();
  // The production Socket.IO setup, so its upgrade policy is what is tested.
  const { io } = createGameSocket({
    server,
    isCorsEnabled: false,
    requestSchema: z.strictObject({ kind: z.literal("noop") }),
    ownedUpgradePaths: [DRIVER_FEED_PATH],
    logger: silentLogger,
  });
  const service = new DriverFeedService({
    config: {
      enabled: true,
      height: 480,
      bitrate_kbps: 2500,
      bitrate_max_kbps: 4000,
      keyframe_interval_frames: 30,
      max_client_buffer_bytes: 2 * 1024 * 1024,
      max_clients: 2,
    },
    video: {
      hardware_acceleration: false,
      vaapi_device: "/dev/dri/renderD128",
      encoder_async_depth: 1,
    },
    source: { width: 640, height: 480, fps: 30, pixelFormat: "bgra" },
    audio: { sampleRate: 26_800, channels: 2 },
    displayAspect: 4 / 3,
    logger: silentLogger,
    ...(onPlaybackReport === undefined ? {} : { onPlaybackReport }),
  });
  service.setAdmission(admitActiveDriver);
  service.attach(server);

  await new Promise<void>((resolve) => {
    server.listen(0, resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("expected an AddressInfo from a TCP listener");
  }
  const harness: Harness = { server, io, port: address.port };
  started.push(harness);
  return harness;
}

function openFeed(port: number, socketId = "active-driver"): WebSocket {
  const query = new URLSearchParams({ driverSocketId: socketId });
  return new WebSocket(
    `ws://127.0.0.1:${String(port)}${DRIVER_FEED_PATH}?${query.toString()}`,
  );
}

function openCrossOriginFeed(port: number): WebSocket {
  const query = new URLSearchParams({ driverSocketId: "active-driver" });
  return new WebSocket(
    `ws://127.0.0.1:${String(port)}${DRIVER_FEED_PATH}?${query.toString()}`,
    { headers: { Origin: "https://attacker.example" } },
  );
}

/** First message on a feed socket, which is always the JSON handshake. */
function firstMessage(socket: WebSocket): Promise<string> {
  return new Promise((resolve, reject) => {
    socket.once("message", (data: WebSocket.RawData) => {
      if (!Buffer.isBuffer(data)) {
        reject(
          new TypeError("expected the handshake as a single Buffer frame"),
        );
        return;
      }
      resolve(data.toString("utf8"));
    });
    // Persistent, not `once`: a failing socket can emit more than one error and
    // an unhandled second one aborts the test run.
    socket.on("error", reject);
  });
}

async function acknowledgeReady(socket: WebSocket): Promise<string> {
  const init = await firstMessage(socket);
  socket.send(JSON.stringify({ kind: "ready" }));
  return init;
}

afterEach(async () => {
  for (const harness of started.splice(0)) {
    // Kill live sockets first: both `io.close()` and `server.close()` otherwise
    // wait for connections to drain, and a feed socket never drains on its own.
    harness.server.closeAllConnections();
    await new Promise<void>((resolve) => {
      // `close()` also returns a promise; the callback is what we wait on.
      void harness.io.close(() => {
        resolve();
      });
    });
  }
});

/** Resolve once the client itself reports connected, not just the server. */
function clientConnected(client: Socket): Promise<void> {
  return new Promise((resolve, reject) => {
    client.once("connect", () => {
      resolve();
    });
    client.once("connect_error", reject);
  });
}

describe("driver feed HTTP attachment", () => {
  it("receives playback totals after an admitted browser is ready", async () => {
    const received = Promise.withResolvers<DriverFeedReport>();
    const { port } = await startHarness(received.resolve);
    const feed = openFeed(port);
    const report: DriverFeedReport = {
      kind: "playback",
      painted: 140,
      skipped: 10,
      resets: 1,
    };
    try {
      await acknowledgeReady(feed);
      feed.send(JSON.stringify(report));
      await expect(received.promise).resolves.toEqual(report);
    } finally {
      feed.close();
    }
  });

  it("keeps a feed client connected past engine.io's upgrade timeout", async () => {
    // engine.io ends any upgrade it does not own after `destroyUpgradeTimeout`
    // (1 s) unless the socket reports bytes written. Under Bun the upgraded
    // socket reports none, so before createSocket opted out, every driver's
    // feed dropped and resynced once a second.
    const { port } = await startHarness();
    const feed = openFeed(port);
    await acknowledgeReady(feed);
    const outcome = await Promise.race([
      new Promise<string>((resolve) => {
        feed.once("close", (code: number) => {
          resolve(`closed with ${String(code)}`);
        });
      }),
      Bun.sleep(1500).then(() => "open"),
    ]);
    expect(outcome).toBe("open");
    feed.close();
  });

  it("serves the handshake on /video", async () => {
    const { port } = await startHarness();
    const socket = openFeed(port);
    const raw = await firstMessage(socket);
    socket.close();

    const init = DriverFeedInitSchema.parse(JSON.parse(raw));
    expect(init.codec).toBe("avc1.4D4028");
    expect(init.width).toBe(640);
    expect(init.height).toBe(480);
    expect(init.frameRate).toBe(30);
  });

  it("leaves Socket.IO upgrades alone", async () => {
    const { port, io } = await startHarness();
    const connected = new Promise<void>((resolve) => {
      io.once("connection", () => {
        resolve();
      });
    });

    // Force the websocket transport: polling would succeed even if the upgrade
    // handler were stealing every socket, hiding the exact bug under test.
    const client: Socket = ioClient(`http://127.0.0.1:${String(port)}`, {
      transports: ["websocket"],
    });
    await Promise.all([connected, clientConnected(client)]);
    expect(client.connected).toBe(true);
    client.disconnect();
  });

  it("keeps both transports working at the same time", async () => {
    const { port, io } = await startHarness();
    const connected = new Promise<void>((resolve) => {
      io.once("connection", () => {
        resolve();
      });
    });

    const feed = openFeed(port);
    const client: Socket = ioClient(`http://127.0.0.1:${String(port)}`, {
      transports: ["websocket"],
    });
    const [raw] = await Promise.all([
      firstMessage(feed),
      connected,
      clientConnected(client),
    ]);

    expect(DriverFeedInitSchema.safeParse(JSON.parse(raw)).success).toBe(true);
    expect(client.connected).toBe(true);
    feed.close();
    client.disconnect();
  });

  it("rejects a client once the viewer cap is reached", async () => {
    const { port } = await startHarness();
    const first = openFeed(port);
    const second = openFeed(port);
    await Promise.all([acknowledgeReady(first), acknowledgeReady(second)]);

    const third = openFeed(port);
    const closed = new Promise<number>((resolve, reject) => {
      third.once("close", resolve);
      third.once("error", reject);
    });
    await firstMessage(third);
    third.send(JSON.stringify({ kind: "ready" }));
    const closeCode = await closed;

    // 1013 "try again later" — the cap is a bandwidth guard, not a protocol error.
    expect(closeCode).toBe(1013);
    first.close();
    second.close();
  });

  it("rejects a controller that does not hold an active seat", async () => {
    const { port } = await startHarness();
    const socket = openFeed(port, "idle-controller");
    const closeCode = await new Promise<number>((resolve, reject) => {
      socket.once("close", resolve);
      socket.once("error", reject);
    });

    expect(closeCode).toBe(1008);
  });

  it("rejects a cross-origin browser even when it presents an active socket id", async () => {
    const { port } = await startHarness();
    const socket = openCrossOriginFeed(port);
    const closeCode = await new Promise<number>((resolve, reject) => {
      socket.once("close", resolve);
      socket.once("error", reject);
    });

    expect(closeCode).toBe(1008);
  });

  it("does not claim upgrades on unrelated paths", async () => {
    const { port } = await startHarness();
    const stray = new WebSocket(`ws://127.0.0.1:${String(port)}/not-the-feed`);
    stray.on("error", () => {
      // Expected: the server ends this socket. Swallow so it is not unhandled.
    });
    const outcome = await new Promise<string>((resolve) => {
      stray.once("open", () => {
        resolve("open");
      });
      stray.once("close", () => {
        resolve("closed");
      });
    });

    // createSocket ends upgrades nobody serves. The assertion that matters is
    // that the feed did NOT hand back a handshake for a path it does not serve.
    expect(outcome).toBe("closed");
  });
});
