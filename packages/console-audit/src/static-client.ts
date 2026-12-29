import path from "node:path";

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "../../..");

/** Serves a built single-page client, falling back to its index.html. */
export function serveStaticClient(
  directory: string,
  indexReplacements?: Record<string, string>,
): { readonly origin: string; readonly stop: () => Promise<void> } {
  const root = path.resolve(REPOSITORY_ROOT, directory, "dist/client");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/healthz" || pathname === "/readyz") {
        return new Response("Not Found", { status: 404 });
      }
      const file = Bun.file(path.join(root, path.normalize(pathname)));
      const found =
        pathname !== "/" && pathname !== "/index.html" && (await file.exists());
      if (found) return new Response(file);
      const index = Bun.file(path.join(root, "index.html"));
      if (indexReplacements === undefined) return new Response(index);
      let html = await index.text();
      for (const [token, value] of Object.entries(indexReplacements)) {
        html = html.replaceAll(token, value);
      }
      return new Response(html, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });
  return {
    origin: `http://127.0.0.1:${String(server.port)}`,
    stop: () => server.stop(true),
  };
}
