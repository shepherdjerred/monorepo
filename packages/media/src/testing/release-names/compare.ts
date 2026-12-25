import { matchRelease } from "#domain/release-parser.ts";
import { parseResolvedScene } from "#domain/resolved-parser.ts";
import type { ResolvedProfile } from "#domain/resolved-contract.ts";
import type { ReleaseNameTitle } from "./fixture.ts";

export type Difference = {
  name: string;
  field: "title" | "quality" | "episodes";
  /** Refusing is safe; claiming something else could download the wrong file. */
  refused: boolean;
  theirs: string;
  ours: string;
};

const IDENTITY = /mismatch|conflict|year|contains/u;

function episodesText(value: {
  season: number | null;
  episodes: readonly number[];
  absolute: readonly number[];
  pack: boolean;
}): string {
  if (value.absolute.length > 0 && value.episodes.length === 0)
    return `#${span(value.absolute)}`;
  if (value.season === null) return "none";
  return value.pack
    ? `S${String(value.season)}`
    : `S${String(value.season)}E${span(value.episodes)}`;
}
function span(numbers: readonly number[]): string {
  const sorted = [...numbers].sort((left, right) => left - right);
  return sorted.length < 2
    ? sorted.join("")
    : `${String(sorted[0])}-${String(sorted.at(-1))}`;
}

/** How Media reads one title's release names, next to what Radarr or Sonarr answered. */
export function compareNames(
  title: ReleaseNameTitle,
  profile: ResolvedProfile,
): Difference[] {
  const film = title.kind === "movie" || title.kind === "anime-movie";
  return title.names.flatMap(([name, , quality, episodes]) => {
    const { parsed, reasons } = matchRelease({
      id: "name",
      providerId: "knaben",
      title: name,
      sizeBytes: 1,
      media: {
        id: "title",
        kind: film ? "movie" : "series",
        title: title.title,
        year: title.year,
        aliases: title.aliases,
        ...(title.year === null ? {} : { seriesYear: title.year }),
        seriesTitleDistinct: true,
      },
    });
    const differences: Difference[] = [];
    const wrong = reasons.filter((reason) => IDENTITY.test(reason));
    if (wrong.length > 0)
      differences.push({
        name,
        field: "title",
        refused: true,
        theirs: title.title,
        ours: wrong.join(", "),
      });
    const scene = parseResolvedScene(profile, name);
    if (scene.qualityId !== quality)
      differences.push({
        name,
        field: "quality",
        refused: scene.qualityId === 0,
        theirs: String(quality),
        ours: String(scene.qualityId),
      });
    if (episodes === null) return differences;
    const ours = episodesText({
      season: parsed.season,
      episodes: parsed.episodes,
      absolute: parsed.absoluteEpisodes,
      pack: parsed.seasonPack,
    });
    if (ours !== episodes)
      differences.push({
        name,
        field: "episodes",
        refused: /^(?:none|S\d+E)$/u.test(ours),
        theirs: episodes,
        ours,
      });
    return differences;
  });
}
