import { describe, expect, it } from "vitest";
import profiles from "#automation/resolved-evidence/fixtures/resolved-profiles.json";
import { importResolvedProfiles } from "#automation/resolved-evidence/profile-import.ts";
import { compareNames } from "./compare.ts";
import { ReleaseNamesSchema } from "./fixture.ts";
import raw from "./names.json";

const fixture = ReleaseNamesSchema.parse(raw);
function profileOf(source: "radarr" | "sonarr") {
  const profile = importResolvedProfiles(profiles).find(
    (report) => report.source === source,
  )?.profiles[0];
  if (profile === undefined) throw new Error(`No ${source} profile`);
  return profile;
}
const films = profileOf("radarr");
const series = profileOf("sonarr");
const differences = fixture.titles.flatMap((title) =>
  compareNames(
    title,
    title.kind === "movie" || title.kind === "anime-movie" ? films : series,
  ).map((difference) => ({ ...difference, kind: title.kind })),
);

describe("real release names, next to Radarr and Sonarr", () => {
  it("covers popular films, shows and anime from public and private trackers", () => {
    const kinds = new Set(fixture.titles.map((title) => title.kind));
    const sources = new Set(
      fixture.titles.flatMap((title) => title.names.map(([, from]) => from)),
    );
    expect([...kinds].sort()).toEqual(["anime", "anime-movie", "movie", "tv"]);
    expect([...sources]).toEqual(
      expect.arrayContaining(["knaben", "privatehd", "avistaz", "animez"]),
    );
  });

  it("never claims something else, except where it was reviewed and is right", () => {
    const claims = differences
      .filter((difference) => !difference.refused)
      .map(({ field, name, theirs, ours }) => ({
        key: `${field}|${name}`,
        theirs,
        ours,
      }));
    expect(
      claims.filter(({ key }) => fixture.reviewed[key] === undefined),
    ).toEqual([]);
    const claimed = new Set(claims.map(({ key }) => key));
    expect(
      Object.keys(fixture.reviewed).filter((key) => !claimed.has(key)),
      "These no longer differ; remove them from `reviewed`",
    ).toEqual([]);
  });

  it("does not refuse more names than before", () => {
    const refused = Object.groupBy(
      differences.filter((difference) => difference.refused),
      ({ kind, field }) => `${kind} ${field}`,
    );
    const counts = Object.fromEntries(
      Object.entries(refused).map(([key, rows]) => [key, rows?.length ?? 0]),
    );
    // Equal, not at most: a better reader must also lower the number.
    expect(counts).toEqual(fixture.refusals);
  });
});
