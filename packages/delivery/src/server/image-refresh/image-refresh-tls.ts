// Kubernetes rotates projected secrets by atomic symlink replacement.
import { readFile, realpath, watch } from "node:fs/promises";
import { createServer, type Server } from "node:https";
import path from "node:path";
import { createHash } from "node:crypto";

const HOST = "delivery-attestation.delivery.svc.cluster.local";
const ROUTE =
  /^\/api\/v1\/image-refresh\/intents\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/authorized-job$/u;

/** Read one consistent projected-secret revision, not a mixed key/cert rotation. */
export async function readProjectedCertificate(
  directory: string,
  io?: {
    resolve: (path: string) => Promise<string>;
    read: (path: string) => Promise<Buffer>;
  },
) {
  const operations = io ?? { resolve: realpath, read: readFile };
  const projection = path.join(directory, "..data");
  for (;;) {
    const revision = await operations.resolve(projection);
    try {
      const [key, cert] = await Promise.all([
        operations.read(path.join(revision, "tls.key")),
        operations.read(path.join(revision, "tls.crt")),
      ]);
      if ((await operations.resolve(projection)) !== revision) continue;
      return { key, cert };
    } catch (error: unknown) {
      if ((await operations.resolve(projection)) !== revision) continue;
      throw error;
    }
  }
}
function fingerprint(value: { key: Buffer; cert: Buffer }) {
  return createHash("sha256")
    .update(value.key)
    .update(value.cert)
    .digest("hex");
}

/** Narrow TLS ingress for projected Job tokens; ordinary Delivery endpoints remain inaccessible. */
export async function startImageRefreshTls(input: {
  directory: string;
  port: number;
  hostname?: string;
  dispatch: (request: Request) => Promise<Response>;
  onRotationFailure: (error: unknown) => void;
  onCertificateReload?: () => void;
  onInitialCertificateRead?: () => Promise<void>;
  readCertificate?: () => Promise<{ key: Buffer; cert: Buffer }>;
}): Promise<{
  server: Server;
  close: () => Promise<void>;
}> {
  const handler: Parameters<typeof createServer>[1] = (req, res) => {
    void handle(req, res);
  };
  async function handle(
    req: Parameters<NonNullable<Parameters<typeof createServer>[1]>>[0],
    res: Parameters<NonNullable<Parameters<typeof createServer>[1]>>[1],
  ) {
    const host = req.headers.host?.split(":")[0];
    let url: URL;
    try {
      url = new URL(req.url ?? "/", `https://${HOST}`);
    } catch {
      res.writeHead(404).end();
      return;
    }
    if (
      host !== HOST ||
      req.method !== "GET" ||
      url.search !== "" ||
      url.origin !== `https://${HOST}` ||
      !ROUTE.test(url.pathname)
    ) {
      res.writeHead(404).end();
      return;
    }
    try {
      const headers = new Headers();
      if (req.headers.authorization !== undefined)
        headers.set("authorization", req.headers.authorization);
      const response = await input.dispatch(
        new Request(url, { method: "GET", headers }),
      );
      res.writeHead(response.status, {
        "content-type":
          response.headers.get("content-type") ?? "application/json",
        "cache-control": "no-store",
      });
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(503).end();
    }
  }
  async function listen(server: Server, port: number) {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, input.hostname ?? "0.0.0.0", () => {
        server.off("error", reject);
        resolve();
      });
    });
  }
  async function stop(server: Server) {
    if (server.listening)
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) resolve();
          else reject(error);
        });
        server.closeAllConnections();
      });
  }
  const abort = new AbortController();
  let server: Server | undefined;
  let currentFingerprint = "";
  let port = input.port;
  const initialized = Promise.withResolvers<undefined>();
  const readCertificate =
    input.readCertificate ?? (() => readProjectedCertificate(input.directory));
  async function reload() {
    try {
      const next = await readCertificate();
      const nextFingerprint = fingerprint(next);
      if (nextFingerprint === currentFingerprint && server?.listening === true)
        return;
      const replacement = createServer(next, handler);
      if (server !== undefined) await stop(server);
      await listen(replacement, port);
      server = replacement;
      currentFingerprint = nextFingerprint;
      input.onCertificateReload?.();
    } catch (error: unknown) {
      try {
        if (server !== undefined) await stop(server);
      } finally {
        input.onRotationFailure(error);
      }
    }
  }
  const watching = (async () => {
    try {
      for await (const _event of watch(input.directory, {
        signal: abort.signal,
      })) {
        await initialized.promise;
        if (abort.signal.aborted) break;
        await reload();
      }
    } catch (error: unknown) {
      if (!abort.signal.aborted) {
        try {
          if (server !== undefined) await stop(server);
        } finally {
          input.onRotationFailure(error);
        }
      }
    }
  })();
  try {
    const initialCertificate = await readCertificate();
    await input.onInitialCertificateRead?.();
    currentFingerprint = fingerprint(initialCertificate);
    server = createServer(initialCertificate, handler);
    await listen(server, input.port);
    const address = server.address();
    if (address === null || typeof address === "string")
      throw new Error("TLS listener did not bind a TCP port");
    port = address.port;
  } catch (error: unknown) {
    abort.abort();
    initialized.resolve(undefined);
    await watching;
    if (server !== undefined) await stop(server);
    throw error;
  }
  initialized.resolve(undefined);
  return {
    get server() {
      if (server === undefined) throw new Error("TLS listener is unavailable");
      return server;
    },
    close: async () => {
      abort.abort();
      await watching;
      if (server !== undefined) await stop(server);
    },
  };
}
