import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Hono } from "hono";
import { baseMediaType } from "#src/server/attachments.ts";

const AVATAR_CANDIDATES = [
  { file: "avatar.jpg", mediaType: "image/jpeg" },
  { file: "avatar.png", mediaType: "image/png" },
  { file: "avatar.webp", mediaType: "image/webp" },
] as const;

const AVATAR_EXT_BY_TYPE: Readonly<Record<string, string>> = {
  "image/jpeg": "avatar.jpg",
  "image/jpg": "avatar.jpg",
  "image/png": "avatar.png",
  "image/webp": "avatar.webp",
};

const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

export function registerAvatarRoutes(app: Hono, irisHome: string): void {
  app.get("/api/avatar", async (c) => {
    for (const candidate of AVATAR_CANDIDATES) {
      const file = Bun.file(path.join(irisHome, candidate.file));
      if (await file.exists()) {
        return new Response(file, {
          headers: {
            "Content-Type": candidate.mediaType,
            "Cache-Control": "no-cache",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
    }
    return c.body(null, 404);
  });

  app.post("/api/avatar", async (c) => {
    const rawType = baseMediaType(c.req.header("Content-Type") ?? "");
    const targetFile = AVATAR_EXT_BY_TYPE[rawType];
    if (targetFile === undefined) {
      return c.json({ error: "Avatar must be JPEG, PNG, or WebP" }, 415);
    }
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_AVATAR_BYTES) {
      return c.json({ error: "Avatar must be between 1 byte and 5 MiB" }, 413);
    }
    for (const candidate of AVATAR_CANDIDATES) {
      if (candidate.file !== targetFile) {
        await rm(path.join(irisHome, candidate.file), { force: true });
      }
    }
    await writeFile(path.join(irisHome, targetFile), bytes);
    return c.json({ ok: true, updatedAt: new Date().toISOString() });
  });
}
