import {
  QueryClient,
  QueryClientProvider,
  type Query,
} from "@tanstack/react-query";
import type { QueryOutcome } from "@shepherdjerred/loaded";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import type { MediaDetail } from "#shared/api.ts";
import type { Availability, MediaUser } from "#shared/contract.ts";
import type { DefaultTargetView } from "#shared/editions/target-view.ts";
import {
  ApiError,
  clearQueuedTitleCommand,
  markTitleCommandQueued,
  STALE_TIME,
} from "#client/api.ts";
import { CatalogTitlePage, MediaTitlePage } from "./page.tsx";

const member: MediaUser = {
  id: "10000000-0000-4000-8000-000000000001",
  plexAccountId: "plex-member",
  displayName: "Member",
  role: "member",
  restricted: false,
  version: 1,
};

function targetView(
  mediaId: string,
  availability: Availability,
): DefaultTargetView {
  return {
    schemaVersion: 2,
    access: "detail",
    scope: { mediaId, edition: "default" },
    expected: { mediaVersion: 1, targetVersion: 1 },
    target: { generation: 1, availability, lineage: "resolved" },
    ownRequests: [],
    allowedProtectiveActions: ["keep"],
  };
}

function protectionOnlyTarget(mediaId: string): DefaultTargetView {
  return {
    schemaVersion: 2,
    access: "protection_only",
    scope: { mediaId, edition: "default" },
    expected: { mediaVersion: 1, targetVersion: 1 },
    ownRequests: [],
    allowedProtectiveActions: ["keep"],
  };
}

function mediaOutcome(
  availability: Availability,
  catalogState?: "pending" | "ready",
): QueryOutcome<MediaDetail> {
  return {
    kind: "data",
    value: {
      id: "media-1",
      kind: "movie",
      title: "Dune",
      year: 2021,
      parentId: null,
      seasonNumber: null,
      episodeNumber: null,
      availability,
      ...(catalogState === undefined ? {} : { catalogState }),
      version: 1,
      rootMediaId: "media-1",
      rootTitle: "Dune",
      artwork: { posterPath: null, backdropPath: null },
      overview: null,
      runtimeMinutes: 155,
      catalog: { kind: "movie", externalId: 438_631 },
      policy: "temporary",
      libraryKeeping: null,
      followers: [],
      visibility: {
        playback: {
          scope: "title",
          playable: availability === "available",
          playableItems: availability === "available" ? 1 : 0,
          visibleItems: 1,
          association: {
            legacyUnverifiedItems: 0,
            reconciliationRequiredItems: 0,
          },
          currentAssetId: null,
          currentVersion: null,
          upgradeInProgress: false,
        },
        attempts: [],
        torrents: [],
        historyTruncated: false,
      },
      subtitlePolicies: [],
      children: [],
      intent: null,
      requests: [],
      holds: [],
      retention: [],
      watchStates: [],
      assets: [],
      events: [],
    },
  };
}

function renderMediaTitle(client: QueryClient, id: string) {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/media/${id}`]}>
        <Routes>
          <Route path="/media/:id" element={<MediaTitlePage user={member} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const RefetchIntervalSchema = z.custom<
  (query: Query) => number | false | undefined
>((value) => typeof value === "function");

function invokeRefetchInterval(
  query: Query | undefined,
): number | false | undefined {
  if (query === undefined) {
    throw new TypeError("Expected registered query in cache");
  }
  const interval = RefetchIntervalSchema.parse(
    Reflect.get(query.options, "refetchInterval"),
  );
  return interval(query);
}

describe("Title page caching and conditional polling", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("seeds title target initialData from ListedTargets cache without flashing skeleton", () => {
    vi.stubGlobal("history", { state: null });
    const id = "00000000-0000-4000-8000-0000000000aa";
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const cached = protectionOnlyTarget(id);
    client.setQueryData(["target", id], cached);

    const html = renderMediaTitle(client, id);
    expect(client.getQueryData(["target", id, "title"])).toEqual({
      kind: "data",
      value: cached,
    });
    expect(html).toContain("Your request");
    expect(html).toContain("Keep for 30 days");
  });

  test("polls /media/:id and /targets/default at 15s only for in-flight availability or pending catalogState", () => {
    const id = "00000000-0000-4000-8000-0000000000bb";
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    renderMediaTitle(client, id);

    const mediaQuery = client
      .getQueryCache()
      .find({ queryKey: ["media", id, "title"], exact: true });
    const targetQuery = client
      .getQueryCache()
      .find({ queryKey: ["target", id, "title"], exact: true });

    // No data yet: do not poll.
    expect(invokeRefetchInterval(mediaQuery)).toBe(false);
    expect(invokeRefetchInterval(targetQuery)).toBe(false);

    // Every in-flight availability polls at 15s.
    for (const state of [
      "wanted",
      "searching",
      "downloading",
      "validating",
      "importing",
    ] as const) {
      client.setQueryData(["media", id, "title"], mediaOutcome(state));
      client.setQueryData(["target", id, "title"], {
        kind: "data",
        value: targetView(id, state),
      });
      expect(invokeRefetchInterval(mediaQuery), state).toBe(15_000);
      expect(invokeRefetchInterval(targetQuery), state).toBe(15_000);
    }

    // Pending catalogState polls both media and target even when available.
    client.setQueryData(
      ["media", id, "title"],
      mediaOutcome("available", "pending"),
    );
    client.setQueryData(["target", id, "title"], {
      kind: "data",
      value: targetView(id, "available"),
    });
    expect(invokeRefetchInterval(mediaQuery)).toBe(15_000);
    expect(invokeRefetchInterval(targetQuery)).toBe(15_000);

    // Settled availability with ready/absent catalogState stops polling.
    for (const state of ["available", "quarantined", "removed"] as const) {
      client.setQueryData(["media", id, "title"], mediaOutcome(state, "ready"));
      client.setQueryData(["target", id, "title"], {
        kind: "data",
        value: targetView(id, state),
      });
      expect(invokeRefetchInterval(mediaQuery), state).toBe(false);
      expect(invokeRefetchInterval(targetQuery), state).toBe(false);
    }

    // Cached unavailability never polls.
    const denied = {
      kind: "unavailable" as const,
      error: new ApiError("forbidden", "Denied", 403),
    };
    client.setQueryData(["media", id, "title"], denied);
    client.setQueryData(["target", id, "title"], denied);
    expect(invokeRefetchInterval(mediaQuery)).toBe(false);
    expect(invokeRefetchInterval(targetQuery)).toBe(false);

    // A recently queued grab/profile command keeps polling an available title
    // until availability transitions in-flight or the window expires.
    client.setQueryData(["media", id, "title"], mediaOutcome("available"));
    client.setQueryData(["target", id, "title"], {
      kind: "data",
      value: targetView(id, "available"),
    });
    expect(invokeRefetchInterval(mediaQuery)).toBe(false);
    markTitleCommandQueued(id);
    expect(invokeRefetchInterval(mediaQuery)).toBe(15_000);
    expect(invokeRefetchInterval(targetQuery)).toBe(15_000);
    client.setQueryData(["media", id, "title"], mediaOutcome("searching"));
    expect(invokeRefetchInterval(mediaQuery)).toBe(15_000);
    // Once observed in-flight, the temporary queued marker clears so settling
    // back to available stops polling immediately.
    client.setQueryData(["media", id, "title"], mediaOutcome("available"));
    expect(invokeRefetchInterval(mediaQuery)).toBe(false);
    clearQueuedTitleCommand(id);
  });

  test("CatalogTitlePage uses 5-minute catalog staleTime", () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/catalog/movie/603"]}>
          <Routes>
            <Route
              path="/catalog/:kind/:id"
              element={<CatalogTitlePage user={member} />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const query = client
      .getQueryCache()
      .find({ queryKey: ["catalog-detail", "movie", "603"], exact: true });
    if (query === undefined) {
      throw new TypeError("Expected catalog-detail query in cache");
    }
    expect(Reflect.get(query.options, "staleTime")).toBe(STALE_TIME.catalog);
  });
});
