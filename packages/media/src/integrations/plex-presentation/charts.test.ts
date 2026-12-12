import { expect, test, vi } from "vitest";
import { chartDefinitions, chartTitles } from "./charts.ts";
import { PresentationClient } from "./client.ts";

const signal = new AbortController().signal;
const path = { provider: "tmdb", path: "trending/movie/week" } as const;

const page = async (_path: string, index: number) => ({
  page: index,
  total_pages: 12,
  total_results: 234 + index,
  results: Array.from({ length: 20 }, (_, offset) => ({
    id: index * 19 + offset,
  })),
});
test("TMDb compares the same 100 ranks across independent cache snapshots and rejects entire missing pages", async () => {
  const result = await chartTitles(path, { chartPage: page }, signal);
  expect(result.size).toBe(96);
  await expect(
    chartTitles(path, { chartPage: () => page("", 1) }, signal),
  ).rejects.toThrow("invalid-response");
  expect(chartDefinitions("movie").size).toBe(5);
  expect(chartDefinitions("show").size).toBe(7);
});

test("IMDb rejects partial, repeated or error-bearing charts", async () => {
  const chart = { provider: "imdb", path: "TOP_RATED_TV_SHOWS" } as const;
  const rows = Array.from({ length: 250 }, (_, i) => ({
    node: { id: "tt" + String(1_000_000 + i) },
  }));
  const read = (edges: typeof rows, errors?: string[]) =>
    chartTitles(
      chart,
      { chartPage: vi.fn() },
      signal,
      async (_url, request) => {
        expect(request.body).toContain("TOP_RATED_TV_SHOWS");
        return Response.json({
          data: { chartTitles: { total: 250, edges } },
          errors,
        });
      },
    );
  const result = await read(rows);
  expect(result.size).toBe(250);
  await expect(read(rows.slice(0, 249))).rejects.toThrow("invalid-response");
  await expect(
    read([...rows.slice(0, 249), ...rows.slice(0, 1)]),
  ).rejects.toThrow("invalid-response");
  await expect(read(rows, ["unavailable"])).rejects.toThrow("invalid-response");
});

test("Plex rejects cross-server thumbnail references and incomplete inventory", async () => {
  const transport = vi.fn(async () =>
    Response.json({ MediaContainer: { size: 0, totalSize: 1 } }),
  );
  const client = new PresentationClient(
    {
      baseUrl: "https://plex.invalid",
      token: "fake",
      clientIdentifier: "test",
    },
    transport,
  );
  await expect(
    client.readPoster(
      {
        ratingKey: "1",
        guid: "guid",
        type: "movie",
        thumb: "//outside.invalid/thumbnail",
      },
      signal,
    ),
  ).rejects.toThrow("unsupported-target");
  expect(transport).not.toHaveBeenCalled();
  await expect(
    client.library({ sectionId: "1", sectionType: "movie" }, signal),
  ).rejects.toThrow("conflict");
});
