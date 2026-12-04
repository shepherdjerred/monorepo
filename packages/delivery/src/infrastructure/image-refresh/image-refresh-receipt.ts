import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { ArtifactVersionSchema } from "#shared/artifact-contract.ts";
import { DeliveryError } from "#domain/error.ts";

const Digest = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const Image = z.string().regex(/^shepherdjerred\/[a-z0-9][a-z0-9-]*$/u);
const MARKER = "DELIVERY_JOB_RESULT_V1=";
const MAX_RECEIPT_BYTES = 1024 * 1024;

/** Parse the single final receipt from already bounded native Pod logs. */
export function parseImageRefreshReceiptLog(log: string): unknown {
  const lines = log.split("\n").filter((line) => line.startsWith(MARKER));
  if (lines.length !== 1)
    throw new DeliveryError(
      "INVALID",
      "Image refresh Job must emit exactly one receipt",
    );
  const data = lines[0]?.slice(MARKER.length);
  if (data === undefined || Buffer.byteLength(data) > MAX_RECEIPT_BYTES)
    throw new DeliveryError(
      "INVALID",
      "Image refresh Job receipt exceeds the size limit",
    );
  try {
    return JSON.parse(data) as unknown;
  } catch {
    throw new DeliveryError(
      "INVALID",
      "Image refresh Job receipt is invalid JSON",
    );
  }
}
const Receipt = z
  .object({
    requestId: z.uuid(),
    sourceRevision: z.string().regex(/^[a-f0-9]{40}$/u),
    targets: z.array(z.string()),
    digests: z.record(Image, Digest),
    retained: z.array(ArtifactVersionSchema),
    osScans: z.array(
      z
        .object({
          image: Image,
          digest: Digest,
          platform: z.literal("linux/amd64"),
          osDetected: z.boolean(),
          high: z.number().int().nonnegative(),
          critical: z.number().int().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();

/** Validate native Job output against frozen inputs. Caller must still authenticate its Pod and verify every registry digest. */
export function validateImageRefreshReceipt(
  raw: unknown,
  expected: {
    requestId: string;
    sourceRevision: string;
    targets: readonly string[];
    originalArtifacts: readonly z.infer<typeof ArtifactVersionSchema>[];
  },
) {
  const receipt = Receipt.parse(raw);
  const targets = [...expected.targets].toSorted();
  const images = targets.map((target) => `shepherdjerred/${target}`).toSorted();
  const actual = Object.keys(receipt.digests).toSorted();
  if (
    receipt.requestId !== expected.requestId ||
    receipt.sourceRevision !== expected.sourceRevision ||
    JSON.stringify(receipt.targets) !== JSON.stringify(targets)
  )
    throw new DeliveryError(
      "INVALID",
      "Image refresh receipt differs from frozen request",
    );
  const retainedImages = receipt.retained.map((artifact) => {
    if (
      !expected.originalArtifacts.some((original) =>
        isDeepStrictEqual(original, artifact),
      )
    )
      throw new DeliveryError(
        "INVALID",
        "Image refresh retained an artifact outside its frozen inventory",
      );
    return `shepherdjerred/${artifact.component.replace(/^image:/u, "")}`;
  });
  const covered = [...actual, ...retainedImages].toSorted();
  if (JSON.stringify(covered) !== JSON.stringify(images))
    throw new DeliveryError(
      "INVALID",
      "Image refresh candidates and retained images do not match the frozen target set",
    );
  const scanned = new Set<string>();
  const finalDigests = {
    ...receipt.digests,
    ...Object.fromEntries(
      receipt.retained.map((artifact) => [
        `shepherdjerred/${artifact.component.replace(/^image:/u, "")}`,
        artifact.digest,
      ]),
    ),
  };
  for (const scan of receipt.osScans) {
    if (scanned.has(scan.image) || finalDigests[scan.image] !== scan.digest)
      throw new DeliveryError(
        "INVALID",
        "Image refresh scan does not match a unique candidate digest",
      );
    scanned.add(scan.image);
  }
  if (scanned.size !== images.length)
    throw new DeliveryError(
      "INVALID",
      "Image refresh scan coverage is incomplete",
    );
  return receipt;
}
