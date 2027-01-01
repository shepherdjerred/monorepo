import path from "node:path";
import type { Hono } from "hono";

const YEAR = "public, max-age=31536000, immutable";
const HOUR = "public, max-age=3600";

/** Reads a built page. Null if the build is missing. */
export async function clientPage(
  clientRoot: string,
  name: "index.html" | "next.html" | "page.html",
): Promise<string | null> {
  const file = Bun.file(path.resolve(clientRoot, name));
  return (await file.exists()) ? file.text() : null;
}

/** Serves the built scripts and styles, and the shared Storm theme's files. */
export function addClientFiles(app: Hono, clientRoot: string): void {
  // Each part starts with a letter or digit, so no path can leave the folder.
  app.get(
    "/:dir{assets|storm}/:rest{[A-Za-z0-9][A-Za-z0-9_.-]*(/[A-Za-z0-9][A-Za-z0-9_.-]*)*}",
    async (c) => {
      const { dir, rest } = c.req.param();
      const file = Bun.file(path.resolve(clientRoot, dir, rest));
      if (!(await file.exists())) return c.notFound();
      // Only the build's own files have a new name when they change.
      c.header("Cache-Control", dir === "assets" ? YEAR : HOUR);
      return c.body(file);
    },
  );
  app.get("/site.webmanifest", async (c) => {
    const file = Bun.file(path.resolve(clientRoot, "site.webmanifest"));
    if (!(await file.exists())) return c.notFound();
    c.header("Content-Type", "application/manifest+json");
    c.header("Cache-Control", HOUR);
    return c.body(await file.text());
  });
}
