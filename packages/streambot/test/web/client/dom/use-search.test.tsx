// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useSearch } from "@shepherdjerred/streambot/web/client/search/use-search.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RoomCapabilitiesSchema } from "@shepherdjerred/streambot/web/shared/contracts.ts";
import {
  advance,
  mount,
  perform,
  stubFetch,
  type Call,
  type Mounted,
} from "./harness.ts";

/** Only the groups every viewer has: the library and videos. */
const BASIC = RoomCapabilitiesSchema.parse(
  Object.fromEntries(
    RoomCapabilitiesSchema.keyof().options.map((key) => [key, false]),
  ),
);

let latest: ReturnType<typeof useSearch> | null = null;

function Probe(props: {
  query: string;
  guildId: string;
  capabilities: typeof BASIC;
}) {
  latest = useSearch(props.query, props.guildId, props.capabilities);
  return null;
}

/** The titles each group shows, by group. */
function shownTitles() {
  if (latest === null) throw new Error("The probe did not render");
  return Object.fromEntries(
    Object.entries(latest.groups).map(([key, state]) => [
      key,
      state.status === "done" || state.status === "degraded"
        ? state.data.items.map((item) => item.title)
        : [],
    ]),
  );
}

function rowsFor(query: string, kind: "library" | "videos") {
  return {
    kind,
    items: [
      {
        id: query + "-" + kind,
        kind: kind === "library" ? "library" : "video",
        title: query + " " + kind,
        actions: ["watch"],
      },
    ],
  };
}

/** Answers every request for `query` with that query's rows. */
async function answer(calls: readonly Call[], query: string) {
  await perform(() => {
    for (const call of calls) {
      const url = new URL(call.url, "https://streambot.test");
      const kind = url.searchParams.get("kind");
      if (url.searchParams.get("q") !== query) continue;
      if (kind === "library" || kind === "videos")
        call.answer(200, rowsFor(query, kind));
    }
  });
}

let view: Mounted;
let client: QueryClient;

function probe(query: string, guildId = "10", capabilities = BASIC) {
  return (
    <QueryClientProvider client={client}>
      <Probe query={query} guildId={guildId} capabilities={capabilities} />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  client = new QueryClient();
});

afterEach(async () => {
  await view.unmount();
  client.clear();
  latest = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function searchTwice() {
  view = await mount(probe("alpha"));
  await advance(250);
  await view.rerender(probe("beta"));
  await advance(250);
}

describe("useSearch", () => {
  test.each([
    [401, { code: "unauthorized", message: "" }],
    [403, { code: "forbidden", message: "" }],
    [404, { code: "playlist_missing", message: "" }],
  ])(
    "does not restore same-query data after denial %i and retry failure",
    async (status, body) => {
      const calls = stubFetch();
      view = await mount(probe("alpha"));
      await advance(250);
      await answer(calls, "alpha");
      await advance(0);
      expect(shownTitles()["library"]).toEqual(["alpha library"]);
      await perform(() => latest?.retry("library"));
      const current = () =>
        calls.findLast((call) => call.url.includes("kind=library"));
      await perform(() => current()?.answer(status, body));
      await advance(0);
      expect(latest?.groups.library?.status).toBe("error");
      expect(shownTitles()["library"]).toEqual([]);
      await perform(() => latest?.retry("library"));
      await perform(() => current()?.answer(503, {}));
      await advance(0);
      expect(latest?.groups.library?.status).toBe("error");
      expect(shownTitles()["library"]).toEqual([]);
      await perform(() => latest?.retry("library"));
      await perform(() => current()?.answer(200, rowsFor("alpha", "library")));
      await advance(0);
      expect(shownTitles()["library"]).toEqual(["alpha library"]);
    },
  );
  test("retains rows on transient failure and discards them after authorization denial", async () => {
    const calls = stubFetch();
    view = await mount(probe("alpha"));
    await advance(250);
    await answer(calls, "alpha");
    await advance(0);
    await view.rerender(probe("beta"));
    expect(shownTitles()["library"]).toEqual(["alpha library"]);
    await advance(250);
    await perform(() => {
      for (const call of calls.filter((item) => item.url.includes("q=beta")))
        call.answer(503, {});
    });
    await advance(0);
    expect(latest?.groups.library?.status).toBe("degraded");
    expect(shownTitles()["library"]).toEqual(["alpha library"]);
    await perform(() => latest?.retry("library"));
    const retry = calls.findLast(
      (call) =>
        call.url.includes("q=beta") && call.url.includes("kind=library"),
    );
    await perform(() => retry?.answer(403, {}));
    await advance(0);
    expect(latest?.groups.library?.status).toBe("error");
    expect(shownTitles()["library"]).toEqual([]);
    await perform(() => latest?.retry("library"));
    expect(shownTitles()["library"]).toEqual([]);
    const transientRetry = calls.findLast(
      (call) =>
        call.url.includes("q=beta") && call.url.includes("kind=library"),
    );
    await perform(() => transientRetry?.answer(503, {}));
    await advance(0);
    expect(latest?.groups.library?.status).toBe("error");
    expect(shownTitles()["library"]).toEqual([]);
  });
  test.each([
    {
      scope: "capabilities",
      guildId: "10",
      capabilities: { ...BASIC, sports: true },
    },
    { scope: "guild", guildId: "11", capabilities: BASIC },
  ])(
    "discards retained rows after a $scope change",
    async ({ guildId, capabilities }) => {
      const calls = stubFetch();
      view = await mount(probe("alpha"));
      await advance(250);
      await answer(calls, "alpha");
      await advance(0);
      expect(shownTitles()["library"]).toEqual(["alpha library"]);
      await view.rerender(probe("alpha", guildId, capabilities));
      expect(shownTitles()["library"]).toEqual([]);
    },
  );
  test("an older query that answers last never replaces the newer rows", async () => {
    const calls = stubFetch({ ignoreAbort: true });
    await searchTwice();
    expect(calls).toHaveLength(4);

    await answer(calls, "beta");
    await advance(0);
    await answer(calls, "alpha");

    expect(latest?.settled).toBe("beta");
    expect(shownTitles()).toEqual({
      library: ["beta library"],
      videos: ["beta videos"],
    });
  });

  test("a newer query aborts every request of the older one", async () => {
    const calls = stubFetch();
    await searchTwice();
    const older = calls.filter((call) => call.url.includes("q=alpha"));
    expect(older).toHaveLength(2);
    expect(older.every((call) => call.init?.signal?.aborted === true)).toBe(
      true,
    );

    await answer(calls, "beta");
    await advance(0);
    expect(shownTitles()).toEqual({
      library: ["beta library"],
      videos: ["beta videos"],
    });
  });

  test("an older answer that lands while the newer query is still waiting is dropped", async () => {
    const calls = stubFetch({ ignoreAbort: true });
    view = await mount(probe("alpha"));
    await advance(250);
    await view.rerender(probe("beta"));
    await answer(calls, "alpha");

    expect(shownTitles()).toEqual({
      library: [],
      videos: [],
    });
  });
});
