import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type { MediaUser } from "#shared/contract.ts";
import {
  UpgradeLockToggle,
  VariantBadge,
  VariantPicker,
} from "./variant-picker.tsx";

const owner: MediaUser = {
  id: "10000000-0000-4000-8000-000000000001",
  plexAccountId: "1",
  displayName: "Owner",
  role: "owner",
  restricted: false,
  version: 1,
};
const member: MediaUser = { ...owner, role: "member", displayName: "Member" };

function renderWithQuery(
  element: React.ReactElement,
  cachedSuggestions?: {
    kind: "movie" | "series";
    tmdbId: number;
    suggestions: {
      label: string;
      sampleTitle: string;
      releaseCount: number;
      trackers: string[];
      plexEditionLabel: string | null;
    }[];
  },
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (cachedSuggestions !== undefined) {
    client.setQueryData(
      ["catalog-variants", cachedSuggestions.kind, cachedSuggestions.tmdbId],
      {
        kind: cachedSuggestions.kind,
        tmdbId: cachedSuggestions.tmdbId,
        cached: true,
        scannedAt: "2026-12-21T00:00:00.000Z",
        suggestions: cachedSuggestions.suggestions,
      },
    );
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>{element}</QueryClientProvider>,
  );
}

describe("VariantPicker", () => {
  test("renders tracker suggestion chips, plaintext input, and movie Plex {edition-...} preview", () => {
    const html = renderWithQuery(
      <VariantPicker
        kind="movie"
        tmdbId={78}
        title="Blade Runner"
        year={1982}
        variant="Final Cut"
        plexEditionLabel="Final Cut"
        onVariantChange={vi.fn()}
        onPlexEditionLabelChange={vi.fn()}
      />,
      {
        kind: "movie",
        tmdbId: 78,
        suggestions: [
          {
            label: "Final Cut",
            sampleTitle: "Blade.Runner.1982.Final.Cut.2160p",
            releaseCount: 5,
            trackers: ["privatehd", "knaben"],
            plexEditionLabel: "Final Cut",
          },
          {
            label: "Director's Cut",
            sampleTitle: "Blade.Runner.1982.Directors.Cut.1080p",
            releaseCount: 2,
            trackers: ["knaben"],
            plexEditionLabel: "Director's Cut",
          },
        ],
      },
    );

    expect(html).toContain("Available on trackers");
    expect(html).toContain("Final Cut");
    expect(html).toContain("Director&#x27;s Cut");
    expect(html).toContain(
      "e.g. Peacock Superfan episodes, Director&#x27;s Cut, IMAX...",
    );
    expect(html).toContain("Plex edition label (optional)");
    expect(html).toContain("{edition-Final Cut}");
  });

  test("renders TV variant picker with chips and freeform input without movie Plex edition box", () => {
    const html = renderWithQuery(
      <VariantPicker
        kind="series"
        tmdbId={2316}
        title="The Office"
        year={2005}
        variant="Peacock Superfan episodes"
        plexEditionLabel=""
        onVariantChange={vi.fn()}
        onPlexEditionLabelChange={vi.fn()}
      />,
      {
        kind: "series",
        tmdbId: 2316,
        suggestions: [
          {
            label: "Peacock Superfan",
            sampleTitle: "The.Office.US.S01.Peacock.Superfan.1080p",
            releaseCount: 9,
            trackers: ["knaben"],
            plexEditionLabel: null,
          },
        ],
      },
    );

    expect(html).toContain("Peacock Superfan");
    expect(html).toContain("Peacock Superfan episodes");
    expect(html).not.toContain("Plex edition label (optional)");
  });
});

describe("VariantBadge and UpgradeLockToggle", () => {
  test("renders active variant badge with optional Plex tag", () => {
    const html = renderToStaticMarkup(
      <VariantBadge variant="Final Cut" plexEditionLabel="Final Cut" />,
    );
    expect(html).toContain("Variant: Final Cut");
    expect(html).toContain("{edition-Final Cut}");
    expect(renderToStaticMarkup(<VariantBadge variant={null} />)).toBe("");
  });

  test("renders UpgradeLockToggle only for owners", () => {
    const ownerHtml = renderWithQuery(
      <UpgradeLockToggle user={owner} mediaId="m-1" upgradeLocked />,
    );
    expect(ownerHtml).toContain("Upgrade lock");
    expect(ownerHtml).toContain("Automatic upgrades are locked");

    const memberHtml = renderWithQuery(
      <UpgradeLockToggle user={member} mediaId="m-1" upgradeLocked />,
    );
    expect(memberHtml).toBe("");
  });
});
