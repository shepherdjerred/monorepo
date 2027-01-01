import { createServer, connect, type Server, type Socket } from "node:net";
import {
  decideEgress,
  type EgressDecision,
} from "#src/node/sandbox/egress-policy.ts";

/**
 * The only way out of the sandbox: an HTTP proxy on a loopback port. Seatbelt
 * blocks every other connection, so a program that ignores the proxy settings
 * gets no network at all. TLS is passed through unopened.
 */

const MAX_HEADER_BYTES = 64 * 1024;
const HEADER_TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 15_000;
const HEADER_END = Buffer.from("\r\n\r\n");

export type EgressProxy = {
  readonly port: number;
  readonly stop: () => Promise<void>;
};

/** `token` is the one the command was started with, when it sent it. */
type Decide = (
  host: string,
  port: number,
  token: string | null,
) => Promise<EgressDecision>;

type ProxyRequest = {
  readonly host: string;
  readonly port: number;
  /** Bytes for the destination; null for CONNECT, which answers first. */
  readonly forward: Buffer | null;
};

function respond(client: Socket, status: string, message: string): void {
  const body = `[iris] Blocked by the sandbox: ${message}\n`;
  client.end(
    `HTTP/1.1 ${status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${String(Buffer.byteLength(body))}\r\nConnection: close\r\nX-Iris-Sandbox: blocked\r\n\r\n${body}`,
  );
}

/** Reads a CONNECT or absolute-form request head. Null means it is neither. */
export function parseProxyRequest(head: string): ProxyRequest | null {
  const [requestLine = "", ...headerLines] = head.split("\r\n");
  const [method = "", target = "", version = ""] = requestLine.split(" ");
  if (!version.startsWith("HTTP/1.")) return null;
  if (method === "CONNECT") {
    const match = /^(?<host>\[[^\]]+\]|[^:]+):(?<port>\d+)$/u.exec(target);
    if (match?.groups === undefined) return null;
    return {
      host: match.groups["host"] ?? "",
      port: Number(match.groups["port"]),
      forward: null,
    };
  }
  if (!URL.canParse(target)) return null;
  const url = new URL(target);
  if (url.protocol !== "http:") return null;
  const headers = headerLines.filter(
    (line) => !/^(?:proxy-[\w-]+|connection|keep-alive|host):/iu.test(line),
  );
  const lines = [
    `${method} ${url.pathname}${url.search} HTTP/1.1`,
    `Host: ${url.host}`,
    // One request per connection: a second one could name another host.
    "Connection: close",
    ...headers,
  ];
  return {
    host: url.hostname,
    port: url.port === "" ? 80 : Number(url.port),
    forward: Buffer.from(`${lines.join("\r\n")}\r\n\r\n`, "latin1"),
  };
}

/** Programs take the token from the proxy address, as its password. */
export function readProxyToken(head: string): string | null {
  const encoded = /^proxy-authorization: *basic +(?<value>\S+) *$/imu.exec(head)
    ?.groups?.["value"];
  if (encoded === undefined) return null;
  const pair = Buffer.from(encoded, "base64").toString("utf8");
  const colon = pair.indexOf(":");
  return colon === -1 ? null : pair.slice(colon + 1);
}

function connectTo(address: string, port: number): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const socket = connect({ host: address, port });
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => {
      socket.destroy(new Error("connection timed out"));
    });
    socket.once("connect", () => {
      socket.setTimeout(0);
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

async function connectFirst(
  addresses: readonly string[],
  port: number,
): Promise<Socket> {
  let failure: unknown = new Error("no address accepted the connection");
  for (const address of addresses) {
    try {
      return await connectTo(address, port);
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

async function serve(
  client: Socket,
  head: string,
  rest: Buffer,
  decide: Decide,
): Promise<void> {
  const request = parseProxyRequest(head);
  if (request === null) {
    respond(client, "400 Bad Request", "unsupported proxy request");
    return;
  }
  const decision = await decide(
    request.host,
    request.port,
    readProxyToken(head),
  );
  if (!decision.ok) {
    respond(client, "403 Forbidden", decision.reason);
    return;
  }
  let upstream: Socket;
  try {
    upstream = await connectFirst(decision.addresses, request.port);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    respond(client, "502 Bad Gateway", `could not connect (${reason})`);
    return;
  }
  const closeBoth = () => {
    client.destroy();
    upstream.destroy();
  };
  upstream.on("error", closeBoth);
  client.on("error", closeBoth);
  client.on("close", closeBoth);
  if (client.destroyed) {
    upstream.destroy();
    return;
  }
  if (request.forward === null) {
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
  } else {
    upstream.write(request.forward);
  }
  if (rest.length > 0) upstream.write(rest);
  client.pipe(upstream);
  upstream.pipe(client);
}

async function serveSafely(...args: Parameters<typeof serve>): Promise<void> {
  try {
    await serve(...args);
  } catch {
    args[0].destroy();
  }
}

function acceptClient(
  client: Socket,
  onRequest: (head: string, rest: Buffer) => void,
): void {
  let buffered = Buffer.alloc(0);
  const timer = setTimeout(() => {
    client.destroy();
  }, HEADER_TIMEOUT_MS);
  client.on("error", () => {
    client.destroy();
  });
  client.on("close", () => {
    clearTimeout(timer);
  });
  const onData = (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    const end = buffered.indexOf(HEADER_END);
    if (end === -1) {
      if (buffered.length > MAX_HEADER_BYTES) client.destroy();
      return;
    }
    clearTimeout(timer);
    client.off("data", onData);
    client.pause();
    const head = buffered.subarray(0, end).toString("latin1");
    const rest = buffered.subarray(end + HEADER_END.length);
    onRequest(head, rest);
  };
  client.on("data", onData);
}

export async function startEgressProxy(
  decide: Decide = (host, port) => decideEgress(host, port),
): Promise<EgressProxy> {
  const clients = new Set<Socket>();
  const serving = new WeakMap<Socket, Promise<void>>();
  const server: Server = createServer((client) => {
    clients.add(client);
    client.once("close", () => {
      clients.delete(client);
    });
    acceptClient(client, (head, rest) => {
      serving.set(client, serveSafely(client, head, rest, decide));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  // The daemon's own servers keep it alive; the proxy must not.
  server.unref();
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("The egress proxy has no port");
  }
  return {
    port: address.port,
    stop: () =>
      new Promise<void>((resolve) => {
        for (const client of clients) client.destroy();
        server.close(() => {
          resolve();
        });
      }),
  };
}
