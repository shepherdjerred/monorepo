/**
 * A throwaway TLS server for `node-probe.test.ts`, run by `node` so both ends
 * of the handshake are the runtime the probe uses in production.
 *
 * Usage: node tls-fixture-server.ts <tls|smtp-starttls|postgres-sslrequest>
 *        <key PEM> <certificate PEM> <ecdhCurve>
 *
 * Prints `{"port":N}` once listening. `ecdhCurve` is the group list the server
 * accepts, e.g. `X25519MLKEM768:X25519` or `X25519` for a classical-only server.
 */
import net from "node:net";
import tls from "node:tls";

const mode = process.argv[2];
const key = process.argv[3];
const cert = process.argv[4];
const ecdhCurve = process.argv[5];
if (
  mode === undefined ||
  key === undefined ||
  cert === undefined ||
  ecdhCurve === undefined
) {
  throw new Error("missing arguments");
}
const secureContext = { key, cert, ecdhCurve };

/** A probe client may hang up mid-handshake; the fixture has nothing to say. */
function ignore(): void {
  // Nothing to do: the test asserts on the probe's output, not on this server.
}

function listen(server: net.Server): void {
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("no address");
    }
    process.stdout.write(`${JSON.stringify({ port: address.port })}\n`);
  });
}

function upgrade(socket: net.Socket): void {
  const secure = new tls.TLSSocket(socket, {
    ...secureContext,
    isServer: true,
  });
  secure.on("error", () => {
    secure.destroy();
  });
}

if (mode === "tls") {
  const server = tls.createServer(secureContext, (socket) => {
    socket.on("error", ignore);
    socket.end();
  });
  server.on("tlsClientError", ignore);
  listen(server);
} else if (mode === "smtp-starttls") {
  listen(
    net.createServer((socket) => {
      socket.on("error", ignore);
      socket.write("220 fixture ESMTP\r\n");
      socket.on("data", function onData(chunk: Buffer) {
        const line = chunk.toString("latin1");
        if (line.startsWith("EHLO")) {
          socket.write("250-fixture\r\n250-SIZE 1000\r\n250 STARTTLS\r\n");
        } else if (line.startsWith("STARTTLS")) {
          socket.off("data", onData);
          socket.write("220 ready\r\n", () => {
            upgrade(socket);
          });
        }
      });
    }),
  );
} else {
  listen(
    net.createServer((socket) => {
      socket.on("error", ignore);
      socket.once("data", () => {
        socket.write("S", () => {
          upgrade(socket);
        });
      });
    }),
  );
}
