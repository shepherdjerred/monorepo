import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";

export const LEGACY_PROBE_KIND = "media_playback_evidence_v1";

export const LegacyProbeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  assetId: z.string(),
  version: z.int().nonnegative(),
  epoch: z.int().nonnegative(),
  checksum: z.string().regex(/^[a-f0-9]{64}$/u),
  measured: z.strictObject({
    quality: z.string(),
    codec: z.string(),
    audioLanguages: z.array(z.string()),
    videoCompatibility: z.enum(["compatible", "incompatible", "unknown"]),
    runtimeMs: z.int().positive(),
  }),
});

type PhysicalIdentity = {
  id: string;
  version: number;
  ownershipEpoch: number;
  checksum: string | null;
};

export function legacyProbeKey(asset: PhysicalIdentity) {
  return [
    LEGACY_PROBE_KIND,
    asset.id,
    asset.version,
    asset.ownershipEpoch,
    asset.checksum,
  ].join(":");
}

/** A projection for selection and playback only. Original asset properties and
 * acquisition journals remain byte-for-byte authoritative for recovery. */
export async function playbackProperties(
  db: Pick<Prisma.TransactionClient, "applicationEvent">,
  asset: PhysicalIdentity & { properties: unknown },
  budget?: PublicationAuthorityReadBudget,
) {
  const properties = z.record(z.string(), z.json()).parse(asset.properties);
  if (properties["videoCompatibility"] !== undefined || asset.checksum === null)
    return properties;
  const observation = await db.applicationEvent.findUnique({
    where: { dedupeKey: legacyProbeKey(asset) },
    select: { kind: true, payload: true },
  });
  budget?.consume(1);
  if (observation === null) return properties;
  const proof = LegacyProbeSchema.parse(observation.payload);
  if (
    observation.kind !== LEGACY_PROBE_KIND ||
    proof.assetId !== asset.id ||
    proof.version !== asset.version ||
    proof.checksum !== asset.checksum ||
    proof.epoch !== asset.ownershipEpoch
  )
    throw new Error("Playback probe belongs to another physical version");
  return { ...properties, ...proof.measured };
}
