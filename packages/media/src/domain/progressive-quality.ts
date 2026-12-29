import type { QualityProfile, ReleaseAttributes } from "#shared/contract.ts";
import { QUALITY_GUIDE_VARIANTS } from "#shared/quality-guide/contract.ts";
import type { ResolvedRelease, SourceQuality } from "./resolved-contract.ts";
import type { ResolvedEvidence } from "./resolved-evidence.ts";
import type { ReleaseEvaluation } from "./release-evaluation.ts";
import { bytesPerMinute } from "./resolved-quality.ts";
import {
  qualityDefinitions,
  cameraSource,
} from "./quality-guide/fallback-qualities.ts";
import { householdPlayback } from "./quality-guide/language.ts";

const MOVIE_MAX_BYTES = 100_000_000_000;
const EPISODE_MAX_BYTES = 20_000_000_000;

// Hard-reject guard reasons (`incompatible_dynamic_range`, `rejected_format_unknown`)
// are intentionally excluded so living-room-v1 never accepts an unverified reject format.
const SOFT_REASONS = new Set([
  "quality_rejected",
  "size_below_minimum",
  "size_above_maximum",
  "runtime_unknown",
  "score_below_minimum",
  "custom_format_unknown",
]);

export function isProgressiveQualityProfile(
  profile: Pick<QualityProfile, "managedGuide">,
) {
  // The first living-room snapshots predate selectable variants and use TRaSH.
  return profile.managedGuide?.preset === "living-room-v1";
}

export function progressiveSizeCeiling(
  profile: QualityProfile,
  itemCount: number,
) {
  return profile.managedGuide?.kind === "series"
    ? EPISODE_MAX_BYTES * itemCount
    : MOVIE_MAX_BYTES;
}

export function progressivePictureRank(
  profile: QualityProfile,
  qualityId: number,
) {
  if (profile.resolved === undefined) return null;
  const quality = qualityDefinitions(profile.resolved).find(
    (item) => item.quality.id === qualityId,
  )?.quality;
  return quality === undefined ? null : pictureRank(quality);
}

function pictureRank(quality: SourceQuality) {
  if (cameraSource(quality)) return 0;
  const remux = quality.modifier === "remux" || quality.source === "blurayRaw";
  return (
    quality.resolution * 10 + (remux ? 2 : quality.source === "bluray" ? 1 : 0)
  );
}

/** Keep guide-specific source ordering inside a resolution. A Standard 1080p
 * profile caps the preferred resolution while still allowing a larger fallback. */
export function progressiveRanking(
  profile: QualityProfile,
  release: ResolvedRelease,
) {
  const rank = progressivePictureRank(profile, release.qualityId);
  if (rank === null) return;
  const ceiling =
    profile.managedGuide?.variant === "standard-1080p" ? 1080 : 2160;
  const audio = householdPlayback({ ...release, fullEnglishSubtitles: true });
  return {
    pictureRank: Math.min(ceiling, Math.floor(rank / 10)),
    audioRank: audio === "original" ? 2 : audio === "dub" ? 1 : 0,
  };
}

const LEGACY_MEASURED_SOURCES: Readonly<Record<string, string>> = {
  bluray: "Bluray",
  blurayRaw: "Remux",
  tv: "HDTV",
  television: "HDTV",
  web: "WEB",
  webdl: "WEB",
  webRip: "WEBrip",
  webrip: "WEBrip",
};

function legacyMeasuredLabel(quality: SourceQuality) {
  if (quality.modifier === "remux")
    return `Remux-${String(quality.resolution)}p`;
  if (quality.modifier !== undefined && quality.modifier !== "none")
    return null;
  const source = LEGACY_MEASURED_SOURCES[quality.source];
  return source === undefined
    ? null
    : `${source}-${String(quality.resolution)}p`;
}

/** Older native files may have verified probe attributes without guide evidence. */
export function compareLegacyMeasuredPredecessor(input: {
  profile: QualityProfile;
  current: ReleaseAttributes;
  next: ResolvedRelease;
  evaluation: ReleaseEvaluation;
  mediaIds: readonly string[];
}) {
  const { profile, current, next, evaluation, mediaIds } = input;
  if (
    current.resolvedEvidence !== undefined ||
    current.videoCompatibility !== "compatible" ||
    current.identityConfidence !== "exact" ||
    mediaIds.some((id) => !current.mediaIds.includes(id)) ||
    evaluation.fallbackDistanceBytes !== undefined ||
    !isProgressiveQualityProfile(profile)
  )
    return "current_evidence_unknown";
  const prior = profile.resolved?.qualityDefinitions.filter(
    ({ quality }) => legacyMeasuredLabel(quality) === current.quality,
  );
  const [definition] = prior ?? [];
  const rank = progressivePictureRank(profile, next.qualityId);
  if (rank === null || definition === undefined || prior?.length !== 1)
    return "current_evidence_unknown";
  if (current.id === next.id) return "same_release";
  const picture = rank - pictureRank(definition.quality);
  if (picture < 0) return "quality_downgrade";
  if (picture > 0) return "quality_upgrade";
  const sizeFloor =
    bytesPerMinute(definition.minSize ?? 0) * (next.runtimeMinutes ?? 0);
  return current.sizeBytes > 0 && current.sizeBytes < sizeFloor
    ? "fallback_upgrade"
    : "no_fallback_improvement";
}

/** A historical handoff attested the physical resolution against its exact source quality.
 * Its missing playback field gives no basis for an equal-quality replacement. */
export function compareHistoricalHandoffPredecessor(input: {
  profile: QualityProfile;
  current: ReleaseAttributes;
  evidence: ResolvedEvidence | null;
  next: ResolvedRelease;
  evaluation: ReleaseEvaluation;
  mediaIds: readonly string[];
}) {
  const { profile, current, evidence, next, evaluation, mediaIds } = input;
  if (
    !isProgressiveQualityProfile(profile) ||
    current.providerId !== "migration" ||
    current.videoCompatibility !== undefined ||
    evidence?.parserVersion !== "handoff-v1" ||
    !evidence.release.identityConfirmed ||
    evidence.protectedReasons.length > 0 ||
    mediaIds.some((id) => !current.mediaIds.includes(id))
  )
    return null;
  if (current.id === next.id) return "same_release";
  const prior = progressivePictureRank(profile, evidence.release.qualityId);
  const successor = progressivePictureRank(profile, next.qualityId);
  if (prior === null || successor === null) return "current_evidence_unknown";
  if (successor < prior) return "quality_downgrade";
  return successor > prior && evaluation.fallbackDistanceBytes === undefined
    ? "quality_upgrade"
    : "current_evidence_unknown";
}

export function progressiveUpgrade(
  profile: QualityProfile,
  next: { release: ResolvedRelease; evaluation: ReleaseEvaluation },
  current: { release: ResolvedRelease; evaluation: ReleaseEvaluation },
) {
  const nextRank = progressivePictureRank(profile, next.release.qualityId);
  const currentRank = progressivePictureRank(
    profile,
    current.release.qualityId,
  );
  if (nextRank === null || currentRank === null)
    return "current_evidence_unknown";
  const picture = nextRank - currentRank;
  if (picture < 0) return "quality_downgrade";
  const audio = audioChange(next.evaluation, current.evaluation);
  if (audio !== null) return audio;
  const before = current.evaluation.fallbackDistanceBytes;
  const after = next.evaluation.fallbackDistanceBytes;
  if (
    !current.evaluation.accepted ||
    (before === undefined && after === undefined)
  )
    return null;
  if (before === undefined) return "no_fallback_improvement";
  if (after === undefined)
    return picture > 0 || next.evaluation.score >= current.evaluation.score
      ? "fallback_upgrade"
      : "no_fallback_improvement";
  // Provisional camera/SD fallbacks have no guide size floor (distance 0), so
  // any sharper release improves them; HD fallbacks must not regress distance.
  return picture > 0 && (after <= before || currentRank < 7200)
    ? "fallback_upgrade"
    : "no_fallback_improvement";
}

function audioChange(next: ReleaseEvaluation, current: ReleaseEvaluation) {
  if (!current.accepted) return null;
  const previousAudio = current.progressive?.audioRank;
  const candidateAudio = next.progressive?.audioRank;
  // Unknown titles can still be probed. A known dub cannot displace the
  // preferred original, and a same-picture original can improve a dub.
  if (previousAudio === 2 && candidateAudio === 1) return "audio_downgrade";
  if (
    previousAudio === 1 &&
    candidateAudio === 2 &&
    next.fallbackDistanceBytes === undefined
  )
    return "fallback_upgrade";
  return null;
}

/** A fallback may relax only a known quality preference. */
export function progressiveFallbackDistance(
  profile: QualityProfile,
  release: ResolvedRelease,
  reasons: readonly string[],
  hardCeiling: number,
): number | undefined {
  if (
    reasons.length === 0 ||
    reasons.some((reason) => !SOFT_REASONS.has(reason)) ||
    release.sizeBytes === null
  )
    return undefined;
  if (release.runtimeMinutes === null) return Number.MAX_SAFE_INTEGER;
  const definition = profile.resolved?.qualityDefinitions.find(
    (quality) => quality.quality.id === release.qualityId,
  );
  const variant = profile.managedGuide?.variant;
  const maximumPerMinute =
    (variant === undefined
      ? null
      : QUALITY_GUIDE_VARIANTS[variant].sizeTargetMiBPerMinute) ??
    definition?.maxSize;
  const maximum =
    maximumPerMinute == null || maximumPerMinute === 0
      ? hardCeiling
      : Math.min(
          hardCeiling,
          bytesPerMinute(maximumPerMinute) * release.runtimeMinutes,
        );
  const minimum = Math.min(
    maximum,
    bytesPerMinute(definition?.minSize ?? 0) * release.runtimeMinutes,
  );
  return Math.max(0, minimum - release.sizeBytes, release.sizeBytes - maximum);
}
