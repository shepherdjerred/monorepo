export const TECHNICAL_START =
  /\b(?:2160|1080|720|576|480)[pi]\b|\b(?:Blu[ ._-]?Ray|WEB[ ._-]?(?:DL|Rip)|HDTV|REMUX)\b/iu;

function range(first: string | undefined, last?: string): number[] {
  if (first === undefined) return [];
  const start = Number(first);
  const end = last === undefined ? start : Number(last);
  return !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    end < start ||
    end - start > 1000
    ? []
    : Array.from({ length: end - start + 1 }, (_, index) => start + index);
}

/**
 * "S02 Part 1", "S02.P1", "Season 2 (2023) | Part 1", "S02 Special …" and
 * "S01.02.03" do not hold every episode of the season.
 */
const PART_OF_SEASON =
  /(?:S|Season[ ._-]*)\d{1,3}(?:[ ._]*\((?:19|20)\d{2}\))?[ ._,()[\]|-]+(?:(?:Part|Pt?|Vol|Volume)[ ._-]*\d{1,2}\b|Special\b|\d{2}\.\d{2}\b)|\bSeason[ ._-]+Part[ ._-]*\d/iu;

/** "Season 2 - Junior Youth Hen - 22" and "S02 / 第二季 - 15" are one episode. */
const EPISODE_AFTER_NAME =
  /(?<![a-z\d])(?:S|Season[ ._-]*)\d{1,3} [^[(]*- \d{2,4}(?:v\d)?(?=\s?[[(]|$)/iu;

/** "S01-S04", "Seasons 1 to 4", "S1 S2" and "Season 1 2 3" hold more than one season; "S04 S04" does not. */
function severalSeasons(name: string): boolean {
  const seasons = new Set(
    [
      ...name.matchAll(
        /(?<![a-z\d])(?:S|Season[ ._-]*)(?<season>\d{1,3})(?![a-z\d])/giu,
      ),
    ].map(({ groups }) => Number(groups?.["season"])),
  );
  return (
    seasons.size > 1 ||
    // "Season 1 2 3 4"; and "Season 1.5" is none of the catalog's.
    /\b(?:S|Season[ ._-]*)\d{1,2}(?:(?: \d{1,2})+(?![^ ])|\.\d(?![\d ._]))/iu.test(
      name,
    ) ||
    /(?<![a-z\d])(?:S|Seasons?[ ._-]*)\d{1,2}[ ._]*(?:[-~&+,]|\bto\b)[ ._]*(?:S|Season[ ._]*)?\d{1,2}(?!\d|[ ._-]*bit)/iu.test(
      name,
    )
  );
}

/**
 * Anime numbered from its first episode: "- 07", "(01-12)", "001 ~ 293",
 * "EP1166". Only what stands before the technical part counts, so the size in
 * "BrRip x264 - 750 MB" is not an episode.
 */
function absoluteEvidence(name: string, anime: boolean) {
  // "- 01 - 10 VOSTFR" may be a range, "- 116 - 360 Degrees" an episode and its name.
  if (/\s-\s\d{2,4} - \d{2,4}\s(?![[(])/u.test(name)) return null;
  const technical = name.search(TECHNICAL_START);
  const forms = [
    // "Steins Gate 0 - 12" is episode 12 of "Steins Gate 0", so a spaced hyphen
    // joins only what brackets hold or numbers too long for a sequel.
    /(?:[\s([](?:Ep(?:isode)?s?[.:]?\s?)?(?=\d{1,4}(?:-|\s?~))|[([](?:Ep(?:isode)?s?[.:]?\s?)?|\s(?=\d{3,4}\s?-\s?\d{3})|\s-\s(?=\d{2} - \d{2}\b))(?<first>\d{1,4})\s?[-~]\s?(?<last>\d{2,4})(?:v\d)?(?=[\s)[\]]|$)/iu,
    // "Fairy Tail - 100 Years Quest - 15 (1080p)": the number that ends the name counts.
    /\sEp(?:isode)?s?[.:]?\s?(?<first>\d{1,4})\s?[-~]\s?(?<last>\d{1,4})(?=[\s)[\]]|$)/iu,
    /\s-\s(?:Ep(?:isode)?\s?)?(?<first>\d{1,4})(?:v\d+)?(?=\s?[[(]|$)/iu,
    /\s-\s(?:Ep(?:isode)?\s?)?(?<first>\d{1,4})(?:v\d+)?(?=\s(?!Years?\b)|$)/iu,
    /\bEp(?:isode)?[ ._]?(?<first>\d{1,4})(?:v\d+)?\b/iu,
    // "[HatSubs] One Piece 1180 (WEB 1080p)"
    ...(anime
      ? [
          /(?<!\b(?:part|vol|volume|season|chapter))\s(?<first>\d{2,4})(?:v\d+)?(?=\s[([])/iu,
        ]
      : []),
  ];
  for (const form of forms) {
    const found = form.exec(name);
    const first = found?.groups?.["first"];
    if (
      found === null ||
      first === undefined ||
      (technical !== -1 && found.index > technical)
    )
      continue;
    const last = found.groups?.["last"];
    const absoluteEpisodes = range(first, last);
    // "1986" and "2008-2013" are years.
    if (absoluteEpisodes.length > 0 && !/^(?:19|20)\d{2}$/u.test(last ?? first))
      return {
        index: found.index,
        season: null,
        episodes: [],
        absoluteEpisodes,
        seasonPack: false,
      };
  }
  return null;
}

/** The season and episodes a name states, and where in the name it states them. */
export function episodeEvidence(name: string, anime: boolean) {
  const standard =
    /\b(?:S|Season[ ._]?)(?<season>\d{1,3})[ .,_(-]*(?:EP?|x(?=\d{2}\b)|Episodes?)[ ._]?\(?(?<first>\d{1,4})(?:(?<separator>[ ._]*E|[ ._]*-[ ._]*E|-(?=\d{1,4}\b))(?<last>\d{1,4}))?/iu.exec(
      name,
    );
  const alternate =
    /\b(?<season>\d{1,2})x(?<first>\d{2,3})(?:-(?<last>\d{2,3}))?\b/iu.exec(
      name,
    );
  const found = standard ?? alternate;
  if (found?.groups !== undefined)
    return {
      index: found.index,
      season: Number(found.groups["season"]),
      episodes: matchedEpisodes(found, name),
      absoluteEpisodes: [],
      seasonPack: false,
    };
  // "[SubsPlease] One-Punch Man S3 - 06" is one episode, not the season.
  // Without a leading group, "Smallville S01 - 10" means ten seasons.
  const numbered =
    /\b(?:S|Season[ ._]?)(?<season>\d{1,2}) - (?<first>\d{2,3})(?:\s?~\s?(?<last>\d{2,3}))?(?:v\d)?(?![\dpix-]|\s?~)/iu.exec(
      name,
    );
  if (anime && numbered?.groups !== undefined)
    return {
      index: numbered.index,
      season: Number(numbered.groups["season"]),
      episodes: range(numbered.groups["first"], numbered.groups["last"]),
      absoluteEpisodes: [],
      seasonPack: false,
    };
  const pack =
    /(?<![a-z\d])(?:S(?<short>\d{1,3})|Season[ ._-]+(?<long>\d{1,3}))(?![a-z\d])/iu.exec(
      name,
    );
  const absolute = absoluteEvidence(name, anime);
  // "Bleach 393-406 (Season 17)" holds those episodes, not the whole season.
  if (
    pack?.groups !== undefined &&
    (absolute === null || absolute.index > pack.index)
  )
    return {
      index: pack.index,
      season: Number(pack.groups["short"] ?? pack.groups["long"]),
      episodes: [],
      absoluteEpisodes: [],
      seasonPack:
        !severalSeasons(name) &&
        !PART_OF_SEASON.test(name) &&
        !EPISODE_AFTER_NAME.test(name),
    };
  return (
    absolute ?? {
      index: -1,
      season: null,
      episodes: [],
      absoluteEpisodes: [],
      seasonPack: false,
    }
  );
}

function matchedEpisodes(found: RegExpExecArray, name: string): number[] {
  const groups = found.groups;
  if (
    groups === undefined ||
    /^[ ._-]*E\d/iu.test(name.slice(found.index + found[0].length)) ||
    // "S01E02.S01E03", "1x02.1x03" and "S01E01+02" hold more than the first.
    new Set(
      [...name.matchAll(/\b(?:S\d{1,3}E|\d{1,2}x)(\d{2,4})\b/giu)].map(
        ([, episode]) => Number(episode),
      ),
    ).size > 1 ||
    /^(?:\+|-)\d{2}\b/u.test(name.slice(found.index + found[0].length)) ||
    new Set(
      [...name.matchAll(/\bS(?<season>\d{1,3})(?=E\d|\b)/giu)].map((match) =>
        Number(match.groups?.["season"]),
      ),
    ).size > 1
  )
    return [];
  return groups["separator"] === undefined ||
    groups["separator"].includes("-") ||
    groups["last"] === undefined
    ? range(groups["first"], groups["last"])
    : [...range(groups["first"]), ...range(groups["last"])];
}
