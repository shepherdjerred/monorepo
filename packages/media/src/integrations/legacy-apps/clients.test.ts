import { expect, test } from "vitest";
import type { FetchTransport } from "#integrations/http.ts";
import { RadarrClient, SonarrClient } from "./arr.ts";
import { MaintainerrClient } from "./maintainerr.ts";

const config = { baseUrl: "http://arr.fixture", apiKey: "fixture-key" };
type Call = { method: string; path: string; body: unknown };

const OBEDIENT = { obeys: true };

/** Answers by path and keeps each write, as the app would. */
function app(records: Record<string, unknown>, { obeys } = OBEDIENT) {
  const writes: Call[] = [];
  const transport: FetchTransport = (url, init) => {
    const path = url.pathname.replace(/^\/api\/(?:v3\/)?/u, "");
    if (init?.method !== undefined && init.method !== "GET") {
      const body: unknown =
        typeof init.body === "string" ? JSON.parse(init.body) : null;
      writes.push({ method: init.method, path, body });
      if (obeys) records[path] = body;
      return Promise.resolve(Response.json(body));
    }
    return Promise.resolve(Response.json(records[path]));
  };
  return { transport, writes };
}

const page = (records: unknown[]) => ({
  totalRecords: records.length,
  records,
});
const series = {
  id: 75,
  title: "Harbour",
  tmdbId: 900,
  monitored: true,
  ended: false,
  path: "/tv/Harbour",
  monitorNewItems: "all",
  seasons: [
    { seasonNumber: 1, monitored: true, statistics: { sizeOnDisk: 1 } },
    { seasonNumber: 2, monitored: true },
  ],
  statistics: { episodeFileCount: 3 },
};

test("Sonarr's titles carry what is queued and what is missing", async () => {
  const { transport } = app({
    series: [series, { ...series, id: 76, tmdbId: 0 }],
    queue: page([{ seriesId: 75 }]),
    "wanted/missing": page([
      { seriesId: 75, seasonNumber: 2, episodeNumber: 4 },
      { seriesId: 80, seasonNumber: 1, episodeNumber: 1 },
    ]),
  });
  expect(await new SonarrClient(config, transport).titles()).toEqual([
    {
      id: "sonarr:75",
      kind: "series",
      tmdbId: 900,
      title: "Harbour",
      monitored: true,
      continuing: true,
      queued: true,
      fileCount: 3,
      missing: [{ season: 2, episode: 4 }],
    },
  ]);
});

test("releasing a series turns off its seasons and new ones, and nothing else", async () => {
  const { transport, writes } = app({ "series/75": series });
  await new SonarrClient(config, transport).release(75);
  expect(writes).toEqual([
    {
      method: "PUT",
      path: "series/75",
      body: {
        ...series,
        monitored: false,
        monitorNewItems: "none",
        seasons: [
          { seasonNumber: 1, monitored: false, statistics: { sizeOnDisk: 1 } },
          { seasonNumber: 2, monitored: false },
        ],
      },
    },
  ]);
});

test("a release the app did not keep is an error", async () => {
  const movie = { id: 3, title: "Quay", tmdbId: 901, monitored: true };
  const { transport } = app({ "movie/3": movie }, { obeys: false });
  await expect(new RadarrClient(config, transport).release(3)).rejects.toThrow(
    "radarr: conflict",
  );
});

test("a queue too long for one page is refused, not cut short", async () => {
  const { transport } = app({
    movie: [],
    queue: { totalRecords: 1001, records: [] },
  });
  await expect(new RadarrClient(config, transport).titles()).rejects.toThrow(
    "radarr: invalid-response",
  );
});

test("Maintainerr excludes and includes one title", async () => {
  const writes: Call[] = [];
  const client = new MaintainerrClient("http://m.fixture", (url, init) => {
    writes.push({
      method: init?.method ?? "GET",
      path: url.pathname,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    });
    return Promise.resolve(Response.json({ code: 1, result: "Success" }));
  });
  await client.exclude("7728");
  await client.include("7728");
  expect(writes).toEqual([
    {
      method: "POST",
      path: "/api/rules/exclusion",
      body: { mediaId: 7728, action: 0 },
    },
    { method: "DELETE", path: "/api/rules/exclusions/7728", body: null },
  ]);
});

test("Maintainerr reports its own failures with a 200", async () => {
  const client = new MaintainerrClient("http://m.fixture", () =>
    Promise.resolve(Response.json({ code: 0, result: "Failed" })),
  );
  await expect(client.exclude("7728")).rejects.toThrow(
    "maintainerr: outcome-unknown",
  );
});
