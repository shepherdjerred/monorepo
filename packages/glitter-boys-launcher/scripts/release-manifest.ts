import {
  createHash,
  createPublicKey,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { z } from "zod";

const EnvelopeSchema = z.strictObject({
  payload: z
    .string()
    .refine((payload) => Buffer.byteLength(payload) <= 16 * 1024),
  signature: z.string().regex(/^[a-f0-9]{128}$/i),
});
const ReleaseSchema = z.strictObject({
  schema: z.literal(1),
  version: z.string(),
  channel: z.string(),
  target: z.literal("x86_64-pc-windows-msvc"),
  minimum_bootstrap: z.number().int().min(0).max(1),
  expires: z.number().int().positive(),
  expanded_bytes: z
    .number()
    .int()
    .positive()
    .max(512 * 1024 * 1024),
  executable_sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  artifact: z.strictObject({
    file: z.literal("launcher.zip"),
    url: z.string(),
    bytes: z
      .number()
      .int()
      .positive()
      .max(256 * 1024 * 1024),
    sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  }),
});

export type Envelope = z.infer<typeof EnvelopeSchema>;

export function parseEnvelope(raw: unknown): Envelope {
  const envelope = EnvelopeSchema.safeParse(raw);
  if (!envelope.success) throw new Error("Release envelope is invalid");
  return envelope.data;
}
export type Release = z.infer<typeof ReleaseSchema>;
export const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
export function versionParts(value: string): number[] {
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(value))
    throw new Error(
      "Release version must have three numeric components without leading zeroes",
    );
  const parts = value.split(".").map(Number);
  if (!parts.every((part) => Number.isSafeInteger(part)))
    throw new Error("Release version is too large");
  return parts;
}
export function compareVersions(a: string, b: string): number {
  const left = versionParts(a);
  const right = versionParts(b);
  for (const [index, leftPart] of left.entries()) {
    const rightPart = right[index];
    if (rightPart === undefined) throw new Error("Release versions differ");
    const difference = leftPart - rightPart;
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}
/** Sign an already serialized release payload. */
export function signPayload(payload: string, key: KeyObject): Envelope {
  return {
    payload,
    signature: sign(
      null,
      Buffer.from(`glitter-boys-release-v1\n${payload}`),
      key,
    ).toString("hex"),
  };
}
export function signRelease(release: Release, key: KeyObject): Envelope {
  return signPayload(JSON.stringify(release), key);
}
function authenticates(envelope: Envelope, keys: string[]): boolean {
  return keys.some((key) =>
    verify(
      null,
      Buffer.from(`glitter-boys-release-v1\n${envelope.payload}`),
      createPublicKey({
        key: Buffer.concat([
          Buffer.from("302a300506032b6570032100", "hex"),
          Buffer.from(key, "hex"),
        ]),
        format: "der",
        type: "spki",
      }),
      Buffer.from(envelope.signature, "hex"),
    ),
  );
}
export function verifyPublication(
  raw: unknown,
  keys: string[],
  channel: string,
  allowExpired = false,
): Release {
  const envelope = parseEnvelope(raw);
  if (!authenticates(envelope, keys))
    throw new Error("Release signature is invalid");
  const parsed = ReleaseSchema.safeParse(JSON.parse(envelope.payload));
  if (!parsed.success)
    throw new Error("Release metadata is invalid or expired");
  const release = parsed.data;
  versionParts(release.version);
  if (
    release.channel !== channel ||
    (!allowExpired && release.expires <= Date.now() / 1000) ||
    release.artifact.url !==
      `https://glitter-boys.com/launcher/releases/${release.version}/launcher.zip`
  )
    throw new Error("Release metadata is invalid or expired");
  return release;
}
export function renewManifest(
  envelope: Envelope,
  keys: string[],
  channel: string,
  key: KeyObject,
): Envelope {
  const release = verifyPublication(envelope, keys, channel, true);
  const renewed = signRelease(
    { ...release, expires: Math.floor(Date.now() / 1000) + 90 * 86_400 },
    key,
  );
  verifyPublication(renewed, keys, channel);
  return renewed;
}
