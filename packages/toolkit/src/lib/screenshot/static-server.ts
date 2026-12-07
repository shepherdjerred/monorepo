import path from "node:path";

async function resolveStaticFile(
  rootDir: string,
  pathname: string,
): Promise<{ filePath: string; status: number } | null> {
  const decoded = decodeURIComponent(pathname);
  const rel = decoded.replace(/^\/+/u, "");
  const candidate = path.resolve(rootDir, rel);
  const normalizedRoot = path.resolve(rootDir);
  if (
    candidate !== normalizedRoot &&
    !candidate.startsWith(`${normalizedRoot}${path.sep}`)
  ) {
    return null;
  }

  const probes =
    rel.length === 0 || decoded.endsWith("/")
      ? [path.join(candidate, "index.html")]
      : [candidate, path.join(candidate, "index.html")];

  for (const probe of probes) {
    const file = Bun.file(probe);
    if ((await file.exists()) && file.size >= 0) {
      // Bun.file().exists() is false for directories, so this matches regular files.
      return { filePath: probe, status: 200 };
    }
  }

  const notFound = path.join(normalizedRoot, "404.html");
  return (await Bun.file(notFound).exists())
    ? { filePath: notFound, status: 404 }
    : null;
}

/** Start an in-process Bun static file server for static-only packages (resume, webring). */
export function startStaticDirServer(params: {
  rootDir: string;
  port: number;
  registerCleanup?: ((cleanup: () => Promise<void>) => void) | undefined;
}): {
  baseUrl: string;
  port: number;
  stop: () => Promise<void>;
} {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: params.port,
    async fetch(request) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(null, {
          status: 405,
          headers: { Allow: "GET, HEAD" },
        });
      }
      const pathname = new URL(request.url).pathname;
      const resolved = await resolveStaticFile(params.rootDir, pathname);
      if (resolved === null) {
        return new Response("Not Found", { status: 404 });
      }
      return new Response(Bun.file(resolved.filePath), {
        status: resolved.status,
        headers: { "Cache-Control": "no-cache" },
      });
    },
  });

  const boundPort = server.port ?? params.port;
  const baseUrl = `http://127.0.0.1:${String(boundPort)}`;
  let stopPromise: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    stopPromise ??= (async () => {
      await server.stop(true);
    })();
    return stopPromise;
  };
  params.registerCleanup?.(stop);

  return { baseUrl, port: boundPort, stop };
}
