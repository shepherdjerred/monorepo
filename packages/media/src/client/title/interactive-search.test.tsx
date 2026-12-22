import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { MediaUser } from "#shared/contract.ts";
import type {
  InteractiveReleaseCandidate,
  InteractiveSearchResponse,
} from "#shared/interactive-search/contract.ts";
import {
  formatBytes,
  formatScore,
  sortReleaseRows,
} from "./interactive-search-helpers.ts";
import {
  InteractiveSearchButton,
  InteractiveSearchPanel,
} from "./interactive-search.tsx";

const owner: MediaUser = {
  id: "10000000-0000-4000-8000-000000000001",
  plexAccountId: "1",
  displayName: "Owner",
  role: "owner",
  restricted: false,
  version: 1,
};
const member: MediaUser = { ...owner, role: "member", displayName: "Member" };

const sampleCandidates: InteractiveReleaseCandidate[] = [
  {
    candidateId: "cand-privatehd",
    title: "Dune.Part.Two.2024.2160p.Remux.TrueHD.Atmos-FraMeSToR",
    tracker: "PrivateHD",
    providerId: "privatehd",
    providerName: "PrivateHD",
    providerTier: "preferred",
    quality: "Remux-2160p",
    qualityRank: 4,
    sizeBytes: 64_424_509_440,
    seeders: 45,
    leechers: 3,
    publishDate: "2026-12-20T00:00:00.000Z",
    infoHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    downloadUrl: "https://privatehd.to/dl/1",
    trashScore: 3000,
    matchedFormats: [
      { name: "Remux Tier 01", score: 1500 },
      { name: "TrueHD ATMOS", score: 1500 },
    ],
    rejected: false,
    rejectionReasons: [],
    variantMatch: { matched: true, confidence: 0.95, cached: true },
  },
  {
    candidateId: "cand-knaben",
    title: "Dune.Part.Two.2024.1080p.WEB-DL-NTb",
    tracker: "Knaben",
    providerId: "knaben",
    providerName: "Knaben",
    providerTier: "fallback",
    quality: "WEBDL-1080p",
    qualityRank: 2,
    sizeBytes: 8_589_934_592,
    seeders: 180,
    leechers: 12,
    publishDate: "2026-12-19T00:00:00.000Z",
    infoHash: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    downloadUrl: "magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    trashScore: 800,
    matchedFormats: [{ name: "WEB Tier 01", score: 800 }],
    rejected: false,
    rejectionReasons: [],
    variantMatch: null,
  },
  {
    candidateId: "cand-rejected",
    title: "Dune.Part.Two.2024.720p.HDCAM-BAD",
    tracker: "Knaben",
    providerId: "knaben",
    providerName: "Knaben",
    providerTier: "fallback",
    quality: "CAM-720p",
    qualityRank: 0,
    sizeBytes: 1_073_741_824,
    seeders: 5,
    leechers: 20,
    publishDate: null,
    infoHash: "cccccccccccccccccccccccccccccccccccccccc",
    downloadUrl: "magnet:?xt=urn:btih:cccccccccccccccccccccccccccccccccccccccc",
    trashScore: -10_000,
    matchedFormats: [{ name: "LQ", score: -10_000 }],
    rejected: true,
    rejectionReasons: ["resolved_quality_rejected"],
    variantMatch: { matched: false, confidence: 0.12, cached: false },
  },
];

const sampleResponse: InteractiveSearchResponse = {
  mediaId: "movie-1",
  searchedAt: "2026-12-22T00:00:00.000Z",
  providersQueried: ["privatehd", "knaben"],
  providerErrors: [{ providerName: "AvistaZ", message: "rate-limited" }],
  results: sampleCandidates,
};

function renderWithQuery(element: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>{element}</QueryClientProvider>,
  );
}

describe("InteractiveSearchButton and InteractiveSearchPanel", () => {
  test("renders InteractiveSearchButton only for owners", () => {
    const ownerHtml = renderWithQuery(
      <InteractiveSearchButton
        user={owner}
        target={{ mediaId: "movie-1", title: "Dune: Part Two" }}
      />,
    );
    expect(ownerHtml).toContain("Interactive Search");

    const memberHtml = renderWithQuery(
      <InteractiveSearchButton
        user={member}
        target={{ mediaId: "movie-1", title: "Dune: Part Two" }}
      />,
    );
    expect(memberHtml).toBe("");
  });

  test("renders AvistaZ Preferred badge, TRaSH matchedFormats pills, variant badge, provider warnings, and Grab/Force Grab actions", () => {
    const html = renderWithQuery(
      <InteractiveSearchPanel
        user={owner}
        target={{ mediaId: "movie-1", title: "Dune: Part Two" }}
        initialResult={sampleResponse}
      />,
    );
    expect(html).toContain("PrivateHD");
    expect(html).toContain("Preferred");
    expect(html).toContain("Remux Tier 01 (+1500)");
    expect(html).toContain("TrueHD ATMOS (+1500)");
    expect(html).toContain("LQ (-10000)");
    expect(html).toContain("Variant match (95%)");
    expect(html).toContain("Variant mismatch");
    expect(html).toContain(
      "Some trackers did not respond: AvistaZ: rate-limited",
    );
    expect(html).toContain("Show rejected releases");
    expect(html).toContain("Lock upgrades after grab");
    expect(html).toContain("Force Grab");
    expect(html).toContain(">Grab<");
    expect(html).toContain('aria-sort="ascending"');
  });

  test("sorts rows accurately by rank, TRaSH score, seeders, and size", () => {
    expect(
      sortReleaseRows(sampleCandidates, "score", "descending").map(
        (item) => item.candidateId,
      ),
    ).toEqual(["cand-privatehd", "cand-knaben", "cand-rejected"]);

    expect(
      sortReleaseRows(sampleCandidates, "seeders", "descending").map(
        (item) => item.candidateId,
      ),
    ).toEqual(["cand-knaben", "cand-privatehd", "cand-rejected"]);

    expect(
      sortReleaseRows(sampleCandidates, "size", "ascending").map(
        (item) => item.candidateId,
      ),
    ).toEqual(["cand-rejected", "cand-knaben", "cand-privatehd"]);

    expect(formatBytes(64_424_509_440)).toBe("60.00 GiB");
    expect(formatScore(1500)).toBe("+1500");
    expect(formatScore(-10_000)).toBe("-10000");
  });
});
