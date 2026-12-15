import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { run, type Result } from "webring";

vi.mock("webring", () => ({ run: vi.fn() }));

const loadFeeds = vi.mocked(run);
const firstPage = new Date("2024-07-01");
const secondPage = new Date("2025-05-01");

beforeEach(() => {
  vi.resetModules();
  loadFeeds.mockReset();
  vi.stubEnv("DEV", false);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

test("prerendered pages share one in-flight refresh and retain partial feed results", async () => {
  const pending = Promise.withResolvers<Result>();
  loadFeeds.mockReturnValueOnce(pending.promise);
  const { getPosts } = await import("./webring.ts");

  const first = getPosts(firstPage);
  const second = getPosts(secondPage);
  expect(loadFeeds).toHaveBeenCalledTimes(1);
  const config = loadFeeds.mock.calls[0]?.[0];
  expect(config?.sources.length).toBeGreaterThan(1);
  const source = config?.sources[0];
  if (source === undefined) throw new Error("Expected a live feed source");
  const partial = [
    { title: "Latest update", url: source.url, date: secondPage, source },
  ];
  pending.resolve(partial);

  await expect(first).resolves.toEqual(partial);
  await expect(second).resolves.toEqual(partial);
  await expect(getPosts(secondPage)).resolves.toEqual(partial);
  expect(loadFeeds).toHaveBeenCalledTimes(1);
});

test("unexpected exceptions propagate and the next call can retry", async () => {
  const error = new Error("Cache write failed");
  loadFeeds.mockRejectedValueOnce(error).mockResolvedValueOnce([]);
  const { getPosts } = await import("./webring.ts");

  await expect(getPosts(firstPage)).rejects.toBe(error);
  await expect(getPosts(secondPage)).resolves.toEqual([]);
  expect(loadFeeds).toHaveBeenCalledTimes(2);
});

test("development rechecks the feed cache on each render", async () => {
  vi.stubEnv("DEV", true);
  loadFeeds.mockResolvedValue([]);
  const { getPosts } = await import("./webring.ts");

  await getPosts(firstPage);
  await getPosts(secondPage);
  expect(loadFeeds).toHaveBeenCalledTimes(2);
});
