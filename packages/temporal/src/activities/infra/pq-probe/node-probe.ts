/**
 * Negotiated TLS key-exchange group of one endpoint, run by `node` (not Bun).
 *
 * Bun 1.4.x offers X25519MLKEM768 but `getEphemeralKeyInfo()` returns `{}`, so
 * it cannot say what was negotiated; Node reports `{ type: "TLSGroup", name }`.
 * The worker image already carries a pinned Node for Renovate, so the Activity
 * spawns this file with it. Node strips the types itself, so this file uses
 * erasable TypeScript only and imports nothing from the workspace.
 *
 * Usage: node node-probe.ts <tls|smtp-starttls|postgres-sslrequest> <host> <port>
 *
 * Prints one JSON line. A refused or timed-out connection is a result
 * (`ok: false`), not a crash; only a bad invocation exits non-zero.
 *
 * Certificates are not verified: this measures the key exchange, which is
 * settled before any certificate is checked, and the in-cluster endpoints
 * (kube-apiserver, Talos, mail, PostgreSQL) use private CAs.
 */
import net from "node:net";
import tls from "node:tls";

const TIMEOUT_MS = 10_000;
const POSTGRES_SSL_REQUEST = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);
const PROTOCOLS = ["tls", "smtp-starttls", "postgres-sslrequest"] as const;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

if ("bun" in process.versions) {
  fail(
    "node-probe.ts must run under Node: Bun cannot report the negotiated group",
  );
}

const protocol = PROTOCOLS.find((candidate) => candidate === process.argv[2]);
const host = process.argv[3];
const port = Number(process.argv[4]);
if (
  protocol === undefined ||
  host === undefined ||
  !Number.isInteger(port) ||
  port < 1 ||
  port > 65_535
) {
  fail(
    "usage: node-probe.ts <tls|smtp-starttls|postgres-sslrequest> <host> <port>",
  );
}

function report(result: Record<string, unknown>): never {
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exit(0);
}

const deadline = setTimeout(() => {
  report({ ok: false, error: `timed out after ${String(TIMEOUT_MS)} ms` });
}, TIMEOUT_MS);
deadline.unref();

/** Read from a plain socket until `done` accepts the buffered bytes. */
function readUntil(
  socket: net.Socket,
  done: (buffered: Buffer) => boolean,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let buffered = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      buffered = Buffer.concat([buffered, chunk]);
      if (done(buffered)) {
        cleanup();
        resolve(buffered);
      }
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const onClose = (): void => {
      cleanup();
      reject(new Error("connection closed before the server answered"));
    };
    const cleanup = (): void => {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };
    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
  });
}

/** A complete SMTP reply: its last line has a space after the status code. */
function smtpReplyComplete(buffered: Buffer): boolean {
  const lines = buffered.toString("latin1").split("\r\n");
  const last = lines.at(-2);
  return lines.at(-1) === "" && last !== undefined && /^\d{3} /u.test(last);
}

function smtpStatus(reply: Buffer): number {
  return Number(reply.toString("latin1").slice(0, 3));
}

function connectPlain(): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    socket.once("connect", () => {
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

async function upgradeSmtp(socket: net.Socket): Promise<void> {
  const banner = await readUntil(socket, smtpReplyComplete);
  if (smtpStatus(banner) !== 220) {
    throw new Error(
      `unexpected SMTP banner: ${banner.toString("latin1").trim()}`,
    );
  }
  socket.write("EHLO pq-probe.invalid\r\n");
  const capabilities = await readUntil(socket, smtpReplyComplete);
  if (smtpStatus(capabilities) !== 250) {
    throw new Error("EHLO was refused");
  }
  if (!/^250[ -]STARTTLS\r?$/imu.test(capabilities.toString("latin1"))) {
    throw new Error("server does not advertise STARTTLS");
  }
  socket.write("STARTTLS\r\n");
  const ready = await readUntil(socket, smtpReplyComplete);
  if (smtpStatus(ready) !== 220) {
    throw new Error(`STARTTLS was refused: ${ready.toString("latin1").trim()}`);
  }
}

async function upgradePostgres(socket: net.Socket): Promise<void> {
  socket.write(POSTGRES_SSL_REQUEST);
  const answer = await readUntil(socket, (buffered) => buffered.length > 0);
  if (answer.toString("latin1", 0, 1) !== "S") {
    throw new Error("PostgreSQL server does not accept SSL");
  }
}

function handshake(socket: net.Socket | undefined): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const options: tls.ConnectionOptions = {
      // The SNI name is the host unless it is an IP, which SNI forbids.
      ...(net.isIP(host ?? "") === 0 ? { servername: host } : {}),
      rejectUnauthorized: false,
      ...(socket === undefined ? { host, port } : { socket }),
    };
    const secure = tls.connect(options, () => {
      resolve(secure);
    });
    secure.once("error", reject);
  });
}

/** The group name from `getEphemeralKeyInfo()`, which Node types as `object`. */
function negotiatedGroup(
  info: unknown,
): { name: string; type: string | undefined } | undefined {
  if (typeof info !== "object" || info === null) return undefined;
  const name: unknown = Reflect.get(info, "name");
  const type: unknown = Reflect.get(info, "type");
  if (typeof name !== "string" || name === "") return undefined;
  return { name, type: typeof type === "string" ? type : undefined };
}

try {
  let plain: net.Socket | undefined;
  if (protocol === "smtp-starttls") {
    plain = await connectPlain();
    await upgradeSmtp(plain);
  } else if (protocol === "postgres-sslrequest") {
    plain = await connectPlain();
    await upgradePostgres(plain);
  }
  const secure = await handshake(plain);
  const group = negotiatedGroup(secure.getEphemeralKeyInfo());
  const tlsProtocol = secure.getProtocol();
  secure.destroy();
  if (group === undefined) {
    report({
      ok: false,
      error: `${tlsProtocol ?? "unknown protocol"} reported no key-exchange group`,
    });
  }
  report({
    ok: true,
    protocol: tlsProtocol,
    group: group.name,
    groupType: group.type,
  });
} catch (error: unknown) {
  report({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  });
}
