import { z } from "zod";
import {
  subtitleAccepted,
  type SubtitleQuality,
  type SubtitleVideo,
} from "#domain/subtitle-quality.ts";
import { embeddedStreamFacts } from "#shared/subtitles/stream-facts.ts";
import { householdPlayback } from "./language.ts";
import { profileQuality } from "#domain/resolved-quality.ts";
import { cutoffRank } from "#domain/resolved-upgrade.ts";
import type { ResolvedProfile } from "#domain/resolved-contract.ts";

const MeasuredTracks = z.object({
  audioLanguages: z.array(z.string()).optional(),
  videoCompatibility: z
    .enum(["compatible", "incompatible", "unknown"])
    .optional(),
  qualityFallback: z.boolean().optional(),
  resolvedEvidence: z
    .object({
      source: z.string(),
      sourceVersion: z.string(),
      protectedReasons: z.array(z.string()),
      release: z.object({ qualityId: z.int(), identityConfirmed: z.boolean() }),
    })
    .optional(),
});

type PublishedAsset = SubtitleVideo & {
  plexPublishedAt: Date | null;
  properties: unknown;
  subtitles: readonly SubtitleQuality[];
};

export type RequestPlayback =
  | { status: "absent" | "unverified" | "incompatible"; ready: false }
  | { status: "tracks_missing"; ready: false; missing: "audio" | "subtitles" }
  | {
      status: "watchable_upgrading" | "target_met";
      ready: true;
      path: "original" | "dub";
    };

function atGuideTarget(
  profile: ResolvedProfile | undefined,
  measured: z.infer<typeof MeasuredTracks>,
) {
  const evidence = measured.resolvedEvidence;
  if (
    profile === undefined ||
    evidence === undefined ||
    measured.qualityFallback === true ||
    evidence.source !== profile.source ||
    evidence.sourceVersion !== profile.sourceVersion ||
    evidence.protectedReasons.length > 0 ||
    !evidence.release.identityConfirmed
  )
    return false;
  const current = profileQuality(profile, evidence.release.qualityId);
  const cutoff = cutoffRank(profile);
  return current?.allowed === true && cutoff >= 0 && current.rank >= cutoff;
}

function hasFullSubtitle(
  asset: PublishedAsset,
  epoch: number,
  language: string,
): boolean {
  if (
    asset.subtitles.some((subtitle) =>
      subtitleAccepted({
        subtitle,
        asset,
        epoch,
        target: { language, forced: false },
      }),
    )
  )
    return true;
  const bitmapSubtitles =
    embeddedStreamFacts(asset.properties)?.bitmapStreams ?? [];
  return bitmapSubtitles.some(
    (stream) => stream.language === language && stream.forced === false,
  );
}

/** Callers establish the current Plex binding and exact cut/episode first.
 * Evaluate each request against this physical version, never a sibling or
 * another user's preferred captions. Legacy files can lack measured evidence. */
export function requestPlayback(input: {
  originalLanguage: string | null;
  profile?: ResolvedProfile | undefined;
  asset: PublishedAsset | null;
  epoch: number;
  subtitleLanguages: readonly string[];
}): RequestPlayback {
  const { asset, epoch } = input;
  if (
    asset?.state !== "published" ||
    !asset.owned ||
    asset.ownershipEpoch !== epoch ||
    asset.checksum === null ||
    asset.plexPublishedAt === null
  )
    return { status: "absent", ready: false };
  const measured = MeasuredTracks.parse(asset.properties);
  if (measured.videoCompatibility !== "compatible")
    return {
      status:
        measured.videoCompatibility === "incompatible"
          ? "incompatible"
          : "unverified",
      ready: false,
    };
  const full = (language: string) => hasFullSubtitle(asset, epoch, language);
  const audio = householdPlayback({
    originalLanguage: input.originalLanguage,
    audioLanguages: measured.audioLanguages ?? null,
    fullEnglishSubtitles: full("en"),
  });
  if (audio === "unknown") return { status: "unverified", ready: false };
  if (audio === "missing")
    return { status: "tracks_missing", ready: false, missing: "audio" };
  if (audio === "needs_subtitles" || !input.subtitleLanguages.every(full))
    return { status: "tracks_missing", ready: false, missing: "subtitles" };
  return {
    ready: true,
    status:
      audio === "original" && atGuideTarget(input.profile, measured)
        ? "target_met"
        : "watchable_upgrading",
    path: audio,
  };
}
