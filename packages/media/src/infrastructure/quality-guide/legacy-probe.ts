import { z } from "zod";
import { LegacyEpochSchema } from "#shared/legacy-markers.ts";

export const LEGACY_PROBE_KIND = "media_playback_evidence_v1";

type PlaybackProbeReader = {
  applicationEvent: {
    findUnique: (args: {
      where: { dedupeKey: string };
      select: { kind: true; payload: true };
    }) => PromiseLike<{ kind: string; payload: unknown } | null>;
  };
};

export const LegacyProbeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  assetId: z.string(),
  version: z.int().nonnegative(),
  epoch: LegacyEpochSchema,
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
  checksum: string | null;
};

export function legacyProbeKey(asset: PhysicalIdentity) {
  return [
    LEGACY_PROBE_KIND,
    asset.id,
    asset.version,
    // The key keeps the marker its stored rows were written with.
    0,
    asset.checksum,
  ].join(":");
}

/** A projection for selection and playback only. Original asset properties and
 * acquisition journals remain byte-for-byte authoritative for recovery. */
export async function playbackProperties(
  db: PlaybackProbeReader,
  asset: PhysicalIdentity & { properties: unknown },
) {
  const properties = z
    .record(z.string(), z.json())
    .parse(asset.properties ?? {});
  if (properties["videoCompatibility"] !== undefined || asset.checksum === null)
    return properties;
  const observation = await db.applicationEvent.findUnique({
    where: { dedupeKey: legacyProbeKey(asset) },
    select: { kind: true, payload: true },
  });
  if (observation === null) return properties;
  const proof = LegacyProbeSchema.parse(observation.payload);
  if (
    observation.kind !== LEGACY_PROBE_KIND ||
    proof.assetId !== asset.id ||
    proof.version !== asset.version ||
    proof.checksum !== asset.checksum
  )
    throw new Error("Playback probe belongs to another physical version");
  return { ...properties, ...proof.measured };
}
