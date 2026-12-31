import type { Hono } from "hono";
import {
  MAP_PICTURES_API_PATH,
  PutMapPictureSchema,
} from "@shepherdjerred/storm-stats/shared/map-pictures.ts";
import { verifyBearerToken } from "@shepherdjerred/storm-stats/server/config.ts";
import { readBoundedBodyText } from "@shepherdjerred/storm-stats/server/http-body.ts";
import type { MapPictureRecords } from "./records.ts";

const FILE_PATTERN = /^([0-9a-f]{64})\.webp$/u;
/** Base64 adds a third, so this admits a picture of about 3 MiB. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** The list and the pictures themselves, for the public and staff listeners. */
export function registerMapPictureReads(
  app: Hono,
  mapPictures: MapPictureRecords,
): void {
  // A replaced picture's address stops answering, so a list is never reused
  // without asking again.
  app.get(MAP_PICTURES_API_PATH, (c) =>
    c.json({ pictures: mapPictures.listPublic() }, 200, {
      "Cache-Control": "no-cache",
    }),
  );
  app.get(`${MAP_PICTURES_API_PATH}/:file`, (c) => {
    const hash = FILE_PATTERN.exec(c.req.param("file"))?.[1];
    const webp = hash === undefined ? null : mapPictures.image(hash);
    if (webp === null) return c.json({ error: "Picture not found" }, 404);
    return c.body(new Uint8Array(webp), 200, {
      "Content-Type": "image/webp",
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    });
  });
}

function parsePicture(text: string) {
  try {
    return PutMapPictureSchema.safeParse(JSON.parse(text));
  } catch {
    return PutMapPictureSchema.safeParse(undefined);
  }
}

/** Whether the bytes are a WebP of exactly the size the job says it drew. */
async function isPicture(
  webp: Uint8Array,
  size: { readonly width: number; readonly height: number },
): Promise<boolean> {
  try {
    const actual = await new Bun.Image(webp).metadata();
    return (
      actual.format === "webp" &&
      actual.width === size.width &&
      actual.height === size.height
    );
  } catch {
    return false;
  }
}

/** Reads and writes for the Temporal map job, on the internal listener only. */
export function registerMapPictureIngest(
  app: Hono,
  mapPictures: MapPictureRecords,
  ingestToken: string,
): void {
  const authorized = (header: string | undefined) =>
    verifyBearerToken(header, ingestToken);

  app.get(MAP_PICTURES_API_PATH, (c) =>
    authorized(c.req.header("authorization"))
      ? c.json({ pictures: mapPictures.listStored() }, 200)
      : c.json({ error: "Unauthorized" }, 401),
  );

  app.put(`${MAP_PICTURES_API_PATH}/:id`, async (c) => {
    if (!authorized(c.req.header("authorization")))
      return c.json({ error: "Unauthorized" }, 401);
    const body = await readBoundedBodyText(c.req.raw, MAX_BODY_BYTES);
    if (body.kind === "too_large")
      return c.json({ error: "Payload exceeds maximum size limit" }, 413);
    const parsed = parsePicture(body.text);
    if (!parsed.success || parsed.data.id !== c.req.param("id"))
      return c.json({ error: "Invalid map picture" }, 400);
    const { webp: encoded, ...picture } = parsed.data;
    const webp = Uint8Array.fromBase64(encoded);
    if (!(await isPicture(webp, picture)))
      return c.json({ error: "Not a WebP of the stated size" }, 400);
    mapPictures.put(picture, webp);
    return c.body(null, 204);
  });

  app.delete(`${MAP_PICTURES_API_PATH}/:id`, (c) => {
    if (!authorized(c.req.header("authorization")))
      return c.json({ error: "Unauthorized" }, 401);
    mapPictures.remove(c.req.param("id"));
    return c.body(null, 204);
  });
}
