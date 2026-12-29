import { QueryClient } from "@tanstack/react-query";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { MediaUser } from "#shared/contract.ts";
import { ApiError, sessionBoundary } from "#client/api.ts";
import { SessionBoundary } from "#client/session.ts";
import { calendarRead, type CalendarReadData } from "./reads.ts";

const USER_A: MediaUser = {
  id: "10000000-0000-4000-8000-000000000001",
  plexAccountId: "plex-a",
  displayName: "Alice",
  role: "member",
  restricted: false,
  version: 1,
};

const USER_B: MediaUser = {
  id: "10000000-0000-4000-8000-000000000002",
  plexAccountId: "plex-b",
  displayName: "Bob",
  role: "member",
  restricted: false,
  version: 1,
};

const MARCH = { from: "2026-03-01", to: "2026-03-31" } as const;
const APRIL = { from: "2026-04-01", to: "2026-04-30" } as const;
const MAY = { from: "2026-05-01", to: "2026-05-31" } as const;
const HOME_WEEK = { from: "2026-03-08", to: "2026-03-14" } as const;

function calendarEvent(id: string, date: string) {
  return {
    id,
    mediaId: `media-${id}`,
    rootMediaId: `root-${id}`,
    artwork: { posterPath: null, backdropPath: null },
    title: `Title ${id}`,
    seriesTitle: null,
    seasonNumber: null,
    episodeNumber: null,
    kind: "digital" as const,
    region: "US" as const,
    date,
    precision: "day" as const,
    availability: "wanted" as const,
    observedAt: null,
  };
}

function loadedFromCache(
  client: QueryClient,
  queryKey: readonly unknown[],
): Loaded<CalendarReadData> {
  const data = client.getQueryData<QueryOutcome<CalendarReadData>>(queryKey);
  const state = client.getQueryState(queryKey);
  return Loaded.fromQueryOutcome({
    data,
    error: state?.error ?? null,
    isFetching: state?.fetchStatus === "fetching",
  });
}

function expectApiError(
  outcome: Loaded<CalendarReadData>,
  expected: { status?: number; code?: string },
) {
  expect(outcome.status).toBe("error");
  if (outcome.status !== "error") return;
  const first = outcome.errors[0].error;
  expect(first).toBeInstanceOf(ApiError);
  if (!(first instanceof ApiError)) return;
  if (expected.status !== undefined) expect(first.status).toBe(expected.status);
  if (expected.code !== undefined) expect(first.code).toBe(expected.code);
}

describe("calendarRead library-access denial propagation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionBoundary.publish(
      null,
      sessionBoundary.getSnapshot().generation,
      "logout",
    );
  });

  test("propagates 403 across all cached calendar and Home week ranges, holds through 500, and recovers on 200", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    let mode: "ok" | "deny" | "error" = "ok";
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL | Request) => {
        const url = new URL(
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url,
          "http://media.test",
        );
        if (mode === "deny") {
          return Promise.resolve(
            Response.json(
              {
                error: {
                  code: "plex_library_access_required",
                  message: "Refresh your library access",
                },
              },
              { status: 403 },
            ),
          );
        }
        if (mode === "error") {
          return Promise.resolve(
            Response.json(
              { error: { code: "internal", message: "Internal error" } },
              { status: 500 },
            ),
          );
        }
        const from = url.searchParams.get("from") ?? "2026-03-01";
        return Promise.resolve(
          Response.json({
            events: [calendarEvent(`ev-${from}`, from)],
            nextCursor: null,
            totalCount: 1,
            tbaCount: 0,
          }),
        );
      }),
    );

    const marchOpts = calendarRead({ kind: "all", status: "all" }, MARCH);
    const aprilOpts = calendarRead({ kind: "all", status: "all" }, APRIL);
    const weekOpts = calendarRead({ kind: "all", status: "all" }, HOME_WEEK);
    const mayOpts = calendarRead({ kind: "all", status: "all" }, MAY);

    // Warm Calendar March, Calendar April, and Home's week strip.
    await client.query(marchOpts);
    await client.query(aprilOpts);
    await client.query(weekOpts);
    expect(loadedFromCache(client, marchOpts.queryKey).status).toBe("done");
    expect(loadedFromCache(client, aprilOpts.queryKey).status).toBe("done");
    expect(loadedFromCache(client, weekOpts.queryKey).status).toBe("done");

    // Authoritative 403 on March propagates to April and Home's week strip immediately.
    mode = "deny";
    const marchDenied = await client.query({ ...marchOpts, staleTime: 0 });
    expect(marchDenied.kind).toBe("unavailable");
    for (const key of [
      marchOpts.queryKey,
      aprilOpts.queryKey,
      weekOpts.queryKey,
    ]) {
      expectApiError(loadedFromCache(client, key), {
        status: 403,
        code: "plex_library_access_required",
      });
    }

    // Subsequent transient 500 on Home week AND on an uncached range (May) holds the cached 403 denial.
    mode = "error";
    await expect(
      client.query({ ...weekOpts, staleTime: 0 }),
    ).rejects.toMatchObject({ status: 500 });
    await expect(client.query(mayOpts)).rejects.toMatchObject({
      status: 500,
    });
    for (const key of [weekOpts.queryKey, mayOpts.queryKey]) {
      expectApiError(loadedFromCache(client, key), {
        status: 403,
        code: "plex_library_access_required",
      });
    }

    // 200 recovery on Home week clears the denial and evicts/invalidates all other denied ranges.
    mode = "ok";
    const weekRecovered = await client.query({
      ...weekOpts,
      staleTime: 0,
    });
    expect(weekRecovered.kind).toBe("data");
    expect(client.getQueryData(["calendar-access"])).toBeUndefined();
    expect(client.getQueryData(marchOpts.queryKey)).toBeUndefined();
    expect(client.getQueryData(aprilOpts.queryKey)).toBeUndefined();
    expect(client.getQueryData(mayOpts.queryKey)).toBeUndefined();

    // After recovery, a fresh 500 reports the 500 rather than a stale 403.
    mode = "error";
    await expect(client.query(marchOpts)).rejects.toMatchObject({
      status: 500,
    });
    expectApiError(loadedFromCache(client, marchOpts.queryKey), {
      status: 500,
    });
  });

  test("SessionBoundary wipes the cached library-access denial cleanly on session switch", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const boundary = new SessionBoundary(client);
    boundary.publish(USER_A, boundary.getSnapshot().generation, "login");

    let status = 403;
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json(
            status === 403
              ? {
                  error: {
                    code: "plex_library_access_required",
                    message: "Refresh your library access",
                  },
                }
              : { error: { code: "internal", message: "Internal error" } },
            { status },
          ),
        ),
      ),
    );

    const marchOpts = calendarRead({ kind: "all", status: "all" }, MARCH);
    await client.query(marchOpts);
    expect(client.getQueryData(["calendar-access"])).toBeInstanceOf(ApiError);

    // Switching to another user wipes both calendar ranges and the cached denial.
    boundary.publish(USER_B, boundary.getSnapshot().generation, "login");
    expect(client.getQueryData(["calendar-access"])).toBeUndefined();
    expect(client.getQueryData(marchOpts.queryKey)).toBeUndefined();

    // A 500 for User B must never inherit User A's 403 denial.
    status = 500;
    await expect(client.query(marchOpts)).rejects.toMatchObject({
      status: 500,
    });
    expectApiError(loadedFromCache(client, marchOpts.queryKey), {
      status: 500,
    });
  });
});
