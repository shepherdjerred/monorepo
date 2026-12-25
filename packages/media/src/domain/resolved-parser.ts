import type {
  ResolvedProfile,
  ResolvedRelease,
  SourceQuality,
} from "./resolved-contract.ts";
import { qualityDefinitions } from "./quality-guide/fallback-qualities.ts";
import { releaseGroup, releaseRevision } from "./release-name/group.ts";
import { statedQuality, type StatedQuality } from "./release-name/quality.ts";

export type ParsedScene = {
  qualityId: number;
  releaseTitle: string | null;
  releaseGroup: string | null;
  revision: ResolvedRelease["revision"];
  reasons: string[];
};
export const UNREADABLE_SCENE: ParsedScene = {
  qualityId: 0,
  releaseTitle: null,
  releaseGroup: null,
  revision: null,
  reasons: ["source_parse_unsupported"],
};

const SONARR_SOURCES: Partial<Record<StatedQuality["source"], string>> = {
  bluray: "bluray",
  webdl: "web",
  webrip: "webrip",
  tv: "television",
  dvd: "dvd",
};

/** Sonarr counts a remux and a raw broadcast as sources, and has no cinema quality. */
function sonarrSource({ source, modifier }: StatedQuality): string | undefined {
  if (modifier === "remux" && source === "bluray") return "blurayraw";
  if (modifier === "rawhd") return "televisionraw";
  return SONARR_SOURCES[source];
}

/** Only Blu-ray has a 576p quality; smaller pictures count as 480p. */
function catalogResolution({ source, resolution }: StatedQuality): number {
  return resolution < 576 || (resolution === 576 && source !== "bluray")
    ? 480
    : resolution;
}

function isStated(
  quality: SourceQuality,
  catalog: ResolvedProfile["source"],
  stated: StatedQuality,
): boolean {
  const radarr = catalog === "radarr";
  const sized =
    ["bluray", "webdl", "webrip", "tv"].includes(stated.source) &&
    !(radarr && stated.modifier === "brdisk");
  return (
    quality.source.toLowerCase() ===
      (radarr ? stated.source : sonarrSource(stated)) &&
    (!radarr ||
      (quality.modifier ?? "none").toLowerCase() === stated.modifier) &&
    (!sized || quality.resolution === catalogResolution(stated))
  );
}

/** Reads the part after the title first, so a word in the title is never taken for a source. */
function readQuality(
  name: string,
  start: number,
  release: { film: boolean; oneFile: boolean },
): StatedQuality | null {
  const suffix = statedQuality(name.slice(start), release);
  if (suffix !== null && suffix.source !== "tv") return suffix;
  const whole = start === 0 ? null : statedQuality(name, release);
  return whole === null || (suffix !== null && whole.source === "tv")
    ? suffix
    : whole;
}

/** `start` is where the title ends: at the year, or the season and episode. */
export function readScene(
  profile: ResolvedProfile,
  input: {
    name: string;
    start: number;
    releaseTitle: string;
    oneFile?: boolean;
  },
): ParsedScene {
  if (input.name.length > 4096) return UNREADABLE_SCENE;
  const stated = readQuality(input.name, input.start, {
    film: profile.source === "radarr",
    oneFile: input.oneFile ?? false,
  });
  if (stated === null) return UNREADABLE_SCENE;
  const qualities = qualityDefinitions(profile).filter((definition) =>
    isStated(definition.quality, profile.source, stated),
  );
  const quality = qualities[0];
  if (quality === undefined || qualities.length !== 1) return UNREADABLE_SCENE;
  return {
    qualityId: quality.quality.id,
    releaseTitle: input.releaseTitle,
    releaseGroup: releaseGroup(input.name),
    revision: releaseRevision(input.name.slice(input.start)),
    // Sonarr calls a full disc an ordinary Blu-ray, but it holds no episode files.
    reasons:
      profile.source === "sonarr" && stated.modifier === "brdisk"
        ? ["full_disc_unsupported"]
        : [],
  };
}

const MARKERS = {
  radarr: /[ ._([](?:19|20)\d{2}(?=[ ._)\]]|$)/u,
  sonarr: /[ ._[(-](?:S\d{1,3}|\d{1,2}x\d{2,3}|Season[ ._]?\d)/iu,
} as const;

/** The quality, group and revision a release name states, under the profile's own quality list. */
export function parseResolvedScene(
  profile: ResolvedProfile,
  title: string,
): ParsedScene {
  const name = title.replace(/\.(?:mkv|mp4|avi|m4v|ts)$/iu, "");
  const start = Math.max(
    0,
    name.replaceAll("_", " ").search(MARKERS[profile.source]),
  );
  return readScene(profile, {
    name,
    start,
    oneFile: /\.(?:mkv|mp4|m4v)$/iu.test(title),
    // Custom formats must not match words of the film's own title.
    releaseTitle:
      profile.source === "radarr" && start > 0
        ? `${name.slice(0, start).includes(".") ? "A.Movie" : "A Movie"}${name.slice(start)}`
        : name,
  });
}
