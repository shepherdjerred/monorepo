import { z } from "zod";

const OptionalText = z
  .string()
  .nullish()
  .transform((value) => value ?? undefined);
const CreditSchema = z.array(z.object({ name: z.string() }));
export const SongRecordingSchema = z.object({
  "artist-credit": CreditSchema,
  releases: z
    .array(
      z.object({
        status: OptionalText,
        date: OptionalText,
        /** Present only when it differs from the recording's credit, e.g. "Various Artists". */
        "artist-credit": CreditSchema.optional(),
        "release-group": z
          .object({
            id: z.uuid(),
            "primary-type": OptionalText,
            "secondary-types": z.array(z.string()).nullish(),
          })
          .optional(),
      }),
    )
    .nullish(),
});
/** Releases that carry a song but not its own art: bootlegs, DJ mixes, compilations, remixes. */
const DERIVATIVE_TYPES = new Set([
  "Live",
  "Compilation",
  "DJ-mix",
  "Remix",
  "Mixtape/Street",
  "Karaoke",
  "Demo",
]);
const PLAIN_TYPES = new Set(["Album", "Single", "EP"]);

/**
 * Accent-, case- and punctuation-free, so "Beyoncé" matches "BEYONCE". A name that is only
 * punctuation (the band "!!!") keeps its trimmed lowercase form so it never collapses to "".
 */
function artistKey(value: string): string {
  const folded = value
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase();
  return folded.replaceAll(/[^\p{L}\p{N}]/gu, "") || folded.trim();
}

function creditMatches(
  credit: readonly { readonly name: string }[],
  artist: string,
): boolean {
  const credited = artistKey(credit.map((entry) => entry.name).join(" "));
  // An empty credit or artist must never match: "" is a substring of everything.
  return (
    credited !== "" &&
    artist !== "" &&
    (credited.includes(artist) || artist.includes(credited))
  );
}

type SongRelease = NonNullable<
  z.infer<typeof SongRecordingSchema>["releases"]
>[number];

/** How far a release is from the song's own studio album or single; lower is better. */
function releasePenalty(
  release: SongRelease,
  group: NonNullable<SongRelease["release-group"]>,
  artist: string,
): number {
  const credit = release["artist-credit"];
  const derivative = (group["secondary-types"] ?? []).some((type) =>
    DERIVATIVE_TYPES.has(type),
  );
  return (
    (release.status === "Official" ? 0 : 4) +
    (derivative ? 8 : 0) +
    (credit === undefined || creditMatches(credit, artist) ? 0 : 8) +
    (PLAIN_TYPES.has(group["primary-type"] ?? "") ? 0 : 2)
  );
}

/**
 * Ranks MusicBrainz recording-search releases so a song's own studio album or single comes first:
 * live bootlegs, DJ mixes, remixes and Various Artists compilations hold real covers, but not the
 * song's iconic art.
 * Only recordings credited to the artist count; ties go to the earliest release.
 */
export function rankSongReleaseGroups(
  recordings: readonly z.infer<typeof SongRecordingSchema>[],
  artist: string,
): string[] {
  const key = artistKey(artist);
  const ranked = recordings
    .filter((recording) => creditMatches(recording["artist-credit"], key))
    .flatMap((recording) => recording.releases ?? [])
    .flatMap((release) => {
      const group = release["release-group"];
      return group === undefined
        ? []
        : [
            {
              id: group.id,
              penalty: releasePenalty(release, group, key),
              // "~" sorts after every ISO date, so undated releases come last among equals.
              date:
                release.date === undefined || release.date === ""
                  ? "~"
                  : release.date,
            },
          ];
    });
  return [
    ...new Set(
      ranked
        .toSorted(
          (a, b) =>
            a.penalty - b.penalty ||
            (a.date < b.date ? -1 : a.date > b.date ? 1 : 0),
        )
        .map((entry) => entry.id),
    ),
  ];
}
