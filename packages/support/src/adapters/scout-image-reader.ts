import {
  MAX_SCOUT_SCREENSHOT_BYTES,
  ScoutScreenshotTypeSchema,
  type LinkedScoutImage,
} from "@shepherdjerred/ops-model/support/scout-attachments.ts";
import {
  caseId,
  type Environment,
} from "@shepherdjerred/ops-model/support/contract.ts";

export function createScoutImageReader(
  targets: Partial<Record<Environment, { origin: string; token: string }>>,
  fetcher: typeof fetch = fetch,
) {
  return async (image: LinkedScoutImage) => {
    const { environment, id, caseNumber, requesterId, digest } = image;
    const size = Number(image.size);
    const contentType = ScoutScreenshotTypeSchema.parse(image.contentType);
    const target = targets[environment];
    if (
      target === undefined ||
      size < 1 ||
      size > MAX_SCOUT_SCREENSHOT_BYTES ||
      !requesterId.startsWith("discord:")
    )
      throw new Error("Scout image storage is unavailable");
    const response = await fetcher(
      new URL(
        `/api/internal/support/screenshots/${encodeURIComponent(id)}`,
        target.origin,
      ),
      {
        redirect: "error",
        headers: {
          authorization: `Bearer ${target.token}`,
          "x-scout-support-case": caseId(caseNumber),
          "x-scout-support-requester": requesterId.slice("discord:".length),
        },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (
      !response.ok ||
      response.body === null ||
      response.headers.get("content-type") !== contentType
    ) {
      await response.body?.cancel();
      throw new Error("Scout image storage is unavailable");
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > size) throw new Error("Scout image integrity mismatch");
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks, total);
    if (
      total !== size ||
      new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== digest
    )
      throw new Error("Scout image integrity mismatch");
    return { bytes, contentType };
  };
}
