import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InRouter } from "#client/in-router.test-support.tsx";
import type {
  ViewerWatch,
  WatchedCatalogItem,
} from "#shared/watch-history/contract.ts";
import {
  formatWatchedDetail,
  WatchedBadge,
  WatchedCardBadge,
} from "./badge.tsx";
import { WatchedPage } from "./page.tsx";
import {
  isWatchedFiltered,
  readWatchedView,
  WATCHED_DEFAULT,
  watchedItemHref,
  watchedItemNote,
  watchedSearch,
} from "./view.ts";

const movieWatch: ViewerWatch = {
  watched: true,
  watchCount: 3,
  episodesWatched: 0,
  firstWatchedAt: "2020-05-01T00:00:00.000Z",
  lastWatchedAt: "2024-03-19T00:00:00.000Z",
};

const breakingBadWatch: ViewerWatch = {
  watched: true,
  watchCount: 62,
  episodesWatched: 62,
  firstWatchedAt: "2018-02-11T00:00:00.000Z",
  lastWatchedAt: "2024-03-19T00:00:00.000Z",
};

describe("WatchedBadge", () => {
  it("formats concise watched detail strings for movies and off-disk series", () => {
    expect(
      formatWatchedDetail(movieWatch, {
        kind: "movie",
        onDisk: true,
        locale: "en-US",
      }),
    ).toBe("You watched this · 3× · Last watched Mar 2024");

    expect(
      formatWatchedDetail(
        { ...movieWatch, watchCount: 1 },
        { kind: "movie", onDisk: false, locale: "en-US" },
      ),
    ).toBe("You watched this · Last watched Mar 2024 · Not currently on disk");

    expect(
      formatWatchedDetail(breakingBadWatch, {
        kind: "series",
        onDisk: false,
        locale: "en-US",
      }),
    ).toBe(
      "You watched this · 62 episodes · Last watched Mar 2024 · Not currently on disk",
    );
  });

  it("renders accessible card pill and title detail badge", () => {
    const pill = renderToStaticMarkup(<WatchedCardBadge id="card-watched" />);
    expect(pill).toContain("Watched");
    expect(pill).toContain('id="card-watched"');
    expect(pill).toContain('aria-hidden="true"');

    const detail = renderToStaticMarkup(
      <WatchedBadge watch={breakingBadWatch} kind="series" onDisk={false} />,
    );
    expect(detail).toContain("You watched this");
    expect(detail).toContain("62 episodes");
    expect(detail).toContain("Not currently on disk");
  });
});

describe("Watched page view helpers", () => {
  it("round-trips query parameters and detects active filters", () => {
    expect(isWatchedFiltered(WATCHED_DEFAULT)).toBe(false);
    const params = new URLSearchParams(
      "q=breaking&kind=series&onDisk=off_disk&sort=most_watched",
    );
    const view = readWatchedView(params);
    expect(view).toEqual({
      q: "breaking",
      kind: "series",
      onDisk: "off_disk",
      sort: "most_watched",
    });
    expect(isWatchedFiltered(view)).toBe(true);
    expect(watchedSearch(view)).toBe(
      "?q=breaking&kind=series&onDisk=off_disk&sort=most_watched",
    );
  });

  it("links on-disk items to /media/:id and off-disk items to /catalog/:kind/:tmdbId", () => {
    const offDisk: WatchedCatalogItem = {
      kind: "series",
      tmdbId: 1396,
      title: "Breaking Bad",
      year: 2008,
      posterPath: null,
      watchCount: 62,
      episodesWatched: 62,
      firstWatchedAt: "2018-02-11T00:00:00.000Z",
      lastWatchedAt: "2024-03-19T00:00:00.000Z",
      source: "plex",
      onDisk: false,
      mediaId: null,
    };
    const onDisk: WatchedCatalogItem = {
      ...offDisk,
      kind: "movie",
      tmdbId: 693_134,
      title: "Dune: Part Two",
      watchCount: 3,
      episodesWatched: 0,
      onDisk: true,
      mediaId: "media-dune-2",
    };

    expect(watchedItemHref(offDisk)).toBe("/catalog/series/1396");
    expect(watchedItemHref(onDisk)).toBe("/media/media-dune-2");
    expect(watchedItemNote(offDisk, "en-US")).toBe("62 eps · Mar 2024");
    expect(watchedItemNote(onDisk, "en-US")).toBe("3× · Mar 2024");
  });

  it("renders the Watched page shell with semantic search landmark and filters", () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <InRouter address="/watched?kind=series&onDisk=off_disk">
          <WatchedPage />
        </InRouter>
      </QueryClientProvider>,
    );
    expect(html).toContain("<h1");
    expect(html).toContain("Watched");
    expect(html).toContain("<search");
    expect(html).toContain('href="/history"');
    expect(html).toContain("Search watched titles");
  });
});
