import {
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { z } from "zod";
import {
  frozenImageRefreshShape,
  refineFrozenTargets,
} from "./image-refresh-frozen.ts";

/** Frozen, identity-bound authorization signed only after native Job/Pod verification. */
export const ImageRefreshAttestationPayloadSchema = z
  .object({
    version: z.literal(1),
    intentId: z.uuid(),
    sourceRevision: z.string().regex(/^[a-f0-9]{40}$/u),
    sourceCiUrl: z.url(),
    ...frozenImageRefreshShape,
    job: z
      .object({
        namespace: z.literal("delivery-image-refresh-jobs"),
        name: z.string().min(1),
        uid: z.string().min(1),
        specFingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
      })
      .strict(),
    podUid: z.string().min(1),
  })
  .strict()
  .superRefine(refineFrozenTargets);

export const SignedImageRefreshAttestationSchema = z
  .object({
    payload: ImageRefreshAttestationPayloadSchema,
    signature: z.string().regex(/^[\w-]+$/u),
  })
  .strict();
export type ImageRefreshAttestationPayload = z.infer<
  typeof ImageRefreshAttestationPayloadSchema
>;

/** Canonical object keys ensure different JSON serializers verify the same bytes. */
function canonical(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map((entry) => canonical(entry)).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** The caller must first independently verify the persisted intent, native Job and pod token. */
export function signImageRefreshAttestation(
  raw: unknown,
  privateKey: KeyObject | string,
) {
  const payload = ImageRefreshAttestationPayloadSchema.parse(raw);
  const key =
    typeof privateKey === "string" ? createPrivateKey(privateKey) : privateKey;
  if (key.asymmetricKeyType !== "ed25519")
    throw new Error("Image refresh attestation requires an Ed25519 key");
  return {
    payload,
    signature: sign(null, Buffer.from(canonical(payload)), key).toString(
      "base64url",
    ),
  };
}

export function verifyImageRefreshAttestation(
  raw: unknown,
  publicKey: KeyObject | string,
  expected: { intentId: string; podUid: string },
) {
  const signed = SignedImageRefreshAttestationSchema.parse(raw);
  const key =
    typeof publicKey === "string" ? createPublicKey(publicKey) : publicKey;
  if (
    key.asymmetricKeyType !== "ed25519" ||
    !verify(
      null,
      Buffer.from(canonical(signed.payload)),
      key,
      Buffer.from(signed.signature, "base64url"),
    )
  )
    throw new Error("Image refresh attestation signature is invalid");
  if (
    signed.payload.intentId !== expected.intentId ||
    signed.payload.podUid !== expected.podUid
  )
    throw new Error(
      "Image refresh attestation belongs to another Job invocation",
    );
  return signed.payload;
}
