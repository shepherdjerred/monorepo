import type {
  ResolvedProfile,
  SourceQuality,
} from "#domain/resolved-contract.ts";
import { GUIDE_PRESETS } from "./contract.ts";

export function cameraSource(quality: SourceQuality) {
  return quality.source === "cam" || quality.source === "telesync";
}

/** The size guide only covers HD. For household fallbacks, take exact SD and
 * camera identifiers from the pinned source catalog without fabricating sizes
 * or mutating a captured guide. The file ceiling still applies. */
export function qualityDefinitions(profile: ResolvedProfile) {
  const definitions = profile.qualityDefinitions;
  if (profile.householdPolicy === undefined) return definitions;
  const preset =
    GUIDE_PRESETS[profile.source === "radarr" ? "movie" : "series"];
  if (preset.sourceVersion !== profile.sourceVersion) return definitions;
  const extra = preset.qualities.filter(
    (quality) =>
      (cameraSource(quality) ||
        ((quality.resolution === 480 || quality.resolution === 576) &&
          ["webdl", "web", "webrip", "bluray"].includes(
            quality.source.toLowerCase(),
          ))) &&
      !definitions.some((row) => row.quality.id === quality.id),
  );
  return [
    ...definitions,
    ...extra.map((quality) => ({
      quality,
      title: quality.name,
      weight: quality.id,
    })),
  ];
}
