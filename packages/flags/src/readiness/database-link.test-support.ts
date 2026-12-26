import { connect, createServer, type Socket } from "node:net";

/**
 * A TCP proxy in front of PostgreSQL whose link a test can stall (open
 * sockets that never answer, as in a network partition), drop (the same, but
 * only for the sockets open now) or cut.
 */
export async function databaseLink(databaseUrl: string) {
  const target = new URL(databaseUrl);
  let mode: "up" | "stalled" | "down" = "up";
  const sockets = new Set<Socket>();
  /** One per connection open now: stops it from ever answering again. */
  const drops = new Set<() => void>();
  let opened = 0;
  const server = createServer((client) => {
    if (mode === "down") {
      client.destroy();
      return;
    }
    opened += 1;
    const upstream = connect(Number(target.port), target.hostname);
    // A connection opened or used during a stall stays dead afterwards.
    let dead = false;
    const drop = () => {
      dead = true;
    };
    drops.add(drop);
    for (const [from, to] of [
      [client, upstream],
      [upstream, client],
    ] as const) {
      sockets.add(from);
      from.on("data", (chunk) => {
        dead ||= mode === "stalled";
        if (!dead) to.write(chunk);
      });
      from.on("error", () => {
        to.destroy();
      });
      from.on("close", () => {
        sockets.delete(from);
        drops.delete(drop);
        to.destroy();
      });
    }
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the database link did not bind a TCP port");
  }
  const url = new URL(databaseUrl);
  url.hostname = "127.0.0.1";
  url.port = String(address.port);
  const cut = () => {
    for (const socket of sockets) socket.destroy();
  };
  return {
    url: url.toString(),
    up: () => {
      mode = "up";
    },
    stall: () => {
      mode = "stalled";
    },
    drop: () => {
      for (const drop of drops) drop();
    },
    /** How many connections have been opened so far. */
    opened: () => opened,
    cut: () => {
      mode = "down";
      cut();
    },
    close: async () => {
      cut();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
