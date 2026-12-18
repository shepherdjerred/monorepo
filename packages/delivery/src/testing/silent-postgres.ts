import { createServer, type Socket } from "node:net";

/** How the peer answers one simple query: its command tag and the transaction status after it. */
export type Answer = { tag: string; status: "I" | "T" };

function frame(type: string, body: Buffer) {
  const header = Buffer.alloc(5);
  header.write(type, 0, "latin1");
  header.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([header, body]);
}
const ready = (status: Answer["status"]) => frame("Z", Buffer.from(status));
const authenticated = frame("R", Buffer.from([0, 0, 0, 0]));

/**
 * A PostgreSQL wire peer that goes silent the way a vanished pod does: no
 * reset, just no answer. With `greet` it completes startup and answers the
 * queries `answer` knows; every other query, and without `greet` even the
 * startup, waits forever.
 */
export async function silentPostgres(options: {
  greet: boolean;
  answer?: (sql: string) => Answer | undefined;
}) {
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
    let pending = Buffer.alloc(0);
    let started = false;
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        const offset = started ? 1 : 0;
        if (pending.length < offset + 4) return;
        const size = offset + pending.readInt32BE(offset);
        if (pending.length < size) return;
        const message = pending.subarray(0, size);
        pending = pending.subarray(size);
        if (!options.greet) continue;
        if (!started) {
          started = true;
          socket.write(Buffer.concat([authenticated, ready("I")]));
          continue;
        }
        if (message.toString("latin1", 0, 1) !== "Q") continue;
        const sql = message.toString("utf8", 5, message.length - 1);
        const answer = options.answer?.(sql);
        if (answer === undefined) continue;
        const tag = frame("C", Buffer.from(`${answer.tag}\0`));
        socket.write(Buffer.concat([tag, ready(answer.status)]));
      }
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("silent Postgres peer has no TCP address");
  return {
    url: `postgresql://smoke@127.0.0.1:${String(address.port)}/delivery`,
    connections: () => sockets.length,
    open: () => sockets.filter((socket) => !socket.destroyed).length,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => {
          resolve();
        });
      }),
  };
}

/** Wait until `condition` holds, or fail after `ms`. */
export async function eventually(condition: () => boolean, ms = 3000) {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition never held");
    await Bun.sleep(20);
  }
}
