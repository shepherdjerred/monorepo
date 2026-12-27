import { expect, test } from "vitest";
import { parseCutEvidence } from "./parse.ts";
import { evaluateDefaultCut } from "./selection.ts";

function evidence(title: string, rawText: string, member = false) {
  return parseCutEvidence({
    canonical: {
      rootMediaId: "eval-movie",
      title,
      aliases: [],
      digest: "a".repeat(64),
    },
    source: member
      ? { kind: "member", attemptId: "attempt-1", torrentFileIndex: 0 }
      : { kind: "provider", providerId: "p", providerReleaseId: "r" },
    sourceDigest: "b".repeat(64),
    attribution: member ? "torrent_member" : "provider_texts",
    texts: [
      { text: rawText, provenance: { kind: "release-title", field: "title" } },
    ],
  });
}

// Ported from Radarr's ParserTests/EditionParserFixture.cs + real tracker corpus edge cases.
const RADARR_EDITION_CASES: readonly [string, string][] = [
  ["Movie Title", "Movie Title 2012 Directors Cut"],
  ["Movie Title", "Movie Title 1999 (Despecialized).mkv"],
  [
    "Movie Title",
    "Movie Title.2012.(Special.Edition.Remastered).[Bluray-1080p].mkv",
  ],
  ["Movie Title", "Movie Title 2012 Extended"],
  ["Movie Title", "Movie Title 2012 Extended Directors Cut Fan Edit"],
  ["Movie Title", "Movie Title 2012 Director's Cut"],
  [
    "Movie Title",
    "Movie Title.2012.(Extended.Theatrical.Version.IMAX).BluRay.1080p.mkv",
  ],
  ["2021 A Movie", "2021 A Movie (1968) Director's Cut .mkv"],
  ["Movie Title", "Movie Title 2012 50th Anniversary Edition.mkv"],
  ["Movie", "Movie 2012 2in1.mkv"],
  ["Movie", "Movie 2012 IMAX.mkv"],
  ["Movie", "Movie 2012 Restored.mkv"],
  ["Fake Movie", "Fake Movie 2016 Final Cut"],
  ["My Movie", "My.Movie.GERMAN.Extended.Cut.2016"],
  [
    "My Movie",
    "My.Movie.Assembly.Cut.1992.REPACK.1080p.BluRay.DD5.1.x264-Group",
  ],
  ["Movie", "Movie.1987.Ultimate.Hunter.Edition.1080p.BluRay.x264-GROUP"],
  ["Movie", "Movie.1950.Diamond.Edition.1080p.BluRay.x264-GROUP"],
  [
    "Movie Title",
    "Movie.Title.1971.Signature.Edition.1080p.BluRay.FLAC.2.0.x264-GROUP",
  ],
  ["Movie", "Movie.1997.Open.Matte.1080p.BluRay.x264.DTS-GROUP"],
  [
    "Movie Title",
    "Movie.Title.2019.Encore.2160p.WEB-DL.DDP5.1.Atmos.H.265-GROUP",
  ],
  ["Movie Title", "Movie.Title.1979.Redux.1080p.BluRay.DTS.x264-GROUP"],
  [
    "Example Film",
    "Example Film 2001 Theatrical 2160p UHD BluRay REMUX HDR HEVC",
  ],
  [
    "Example Film",
    "Example.Film.2001.Theatrical.Cut.2160p.UHD.BluRay.REMUX.mkv",
  ],
  ["Example Film", "Example Film 2009 edition-Theatrical 1080p BluRay"],
  ["Example Film", "Example Film 2009 {edition-Theatrical} 1080p BluRay"],
  ["Example Film", "Example Film 2004 UNRATED 1080p Bluray REMUX"],
  ["Example Film", "Example Film 2016 UNCUT UHD 2160p REMUX"],
  ["Example Film", "Example Film 1985 DC 2160p UHD BluRay REMUX"],
  ["Example Film", "Example Film 2019 Black and White Version 1080p BluRay"],
  [
    "Example Film",
    String.raw`Example Film (1979) Director\'s Cut 1080p BluRay`,
  ],
];

test.each(RADARR_EDITION_CASES)(
  "Radarr-like default edition policy accepts unmarked request for %s (%s)",
  (title, releaseName) => {
    const candidate = evidence(title, releaseName, false);
    const member = evidence(title, `${releaseName}.mkv`, true);
    expect(
      evaluateDefaultCut({ candidate, current: [], members: [member] })
        .accepted,
    ).toBe(true);
  },
);

test("accepts mismatched release title (Theatrical) and MKV filename (Theatrical.Cut)", () => {
  const candidate = evidence(
    "Example Film",
    "Example Film 2001 Theatrical 2160p UHD BluRay REMUX",
    false,
  );
  const member = evidence(
    "Example Film",
    "Example.Film.2001.Theatrical.Cut.2160p.UHD.BluRay.REMUX.mkv",
    true,
  );
  expect(
    evaluateDefaultCut({ candidate, current: [], members: [member] }).accepted,
  ).toBe(true);
});

const RADARR_NON_EDITION_TITLES: readonly [string, string][] = [
  [
    "Movie Holiday Special",
    "Movie.Holiday.Special.1978.DVD.REMUX.DD.2.0-GROUP",
  ],
  ["Directors Cut", "Directors.Cut.German.2006.COMPLETE.PAL.DVDR-GROUP"],
  ["Uncut Movie", "Uncut.Movie.2019.720p.BluRay.x264-GROUP"],
  ["The Christmas Edition", "The.Christmas.Edition.1941.720p.HDTV.x264-GROUP"],
];

test.each(RADARR_NON_EDITION_TITLES)(
  "title containing edition words is accepted as standard unmarked: %s",
  (title, releaseName) => {
    const ev = evidence(title, releaseName, false);
    expect(ev.conclusion).toEqual({ kind: "standard_unmarked" });
    expect(evaluateDefaultCut({ candidate: ev, current: [] }).accepted).toBe(
      true,
    );
  },
);

test("still rejects a multi-file pack mixing two conflicting named cuts", () => {
  const unmarked = evidence("Example Film", "Example Film 2020 2160p BluRay");
  const extended = evidence(
    "Example Film",
    "Example.Film.2020.Extended.Cut.2160p.mkv",
    true,
  );
  const theatrical = evidence(
    "Example Film",
    "Example.Film.2020.Theatrical.Cut.2160p.mkv",
    true,
  );
  const decision = evaluateDefaultCut({
    candidate: unmarked,
    current: [],
    members: [extended, theatrical],
  });
  expect(decision.accepted).toBe(false);
  expect(decision.reasons).toContain("edition_evidence_conflict");
});
