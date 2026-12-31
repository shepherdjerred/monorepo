import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";

const REQUEST_TIMEOUT_MS = 30_000;

// Storm Stats owns this contract (`storm-stats/src/shared/map-pictures.ts`).
const StoredPictureSchema = z.object({
  id: z.string(),
  kind: z.enum(["world", "town"]),
  map: z.string(),
  name: z.string(),
  bounds: z.object({
    minX: z.number(),
    minZ: z.number(),
    maxX: z.number(),
    maxZ: z.number(),
  }),
  width: z.number(),
  height: z.number(),
  capturedAt: z.string(),
  sourceDigest: z.string(),
  coverage: z.number(),
});
export type StoredPicture = z.infer<typeof StoredPictureSchema>;
const StoredPicturesSchema = z.object({
  pictures: z.array(StoredPictureSchema),
});

/** Where finished pictures are kept and served from. */
export type PictureStore = {
  readonly list: () => Promise<StoredPicture[]>;
  readonly put: (picture: StoredPicture, webp: Uint8Array) => Promise<void>;
  readonly remove: (id: string) => Promise<void>;
};

/** Storm Stats' internal listener, which the infra worker can already reach. */
export function stormStatsPictures(options: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetchFn: typeof fetch;
  readonly signal: AbortSignal;
}): PictureStore {
  const required = (name: string): string => {
    const value = options.env[name]?.trim() ?? "";
    if (value === "")
      throw ApplicationFailure.nonRetryable(
        `${name} is required to store map pictures`,
        "StormMapPicturesConfigError",
      );
    return value;
  };
  const request = async (
    method: string,
    path = "",
    body?: unknown,
  ): Promise<Response> => {
    const response = await options.fetchFn(
      `${required("STORM_STATS_INGEST_URL")}/api/v1/map-pictures${path}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${required("STORM_STATS_INGEST_TOKEN")}`,
          "Content-Type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.any([
          options.signal,
          AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        ]),
      },
    );
    if (response.ok) return response;
    const problem = `Storm Stats answered ${method} map picture with HTTP ${String(response.status)}`;
    if (response.status < 500)
      throw ApplicationFailure.nonRetryable(
        problem,
        "StormMapPicturesRefusedError",
      );
    throw new Error(problem);
  };
  return {
    async list() {
      const response = await request("GET");
      return StoredPicturesSchema.parse(await response.json()).pictures;
    },
    async put(picture, webp) {
      await request("PUT", `/${picture.id}`, {
        ...picture,
        webp: Buffer.from(webp).toString("base64"),
      });
    },
    async remove(id) {
      await request("DELETE", `/${id}`);
    },
  };
}
