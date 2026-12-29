import { describe, expect, test } from "vitest";
import { resolveCapacityFileRoots } from "./files.ts";

describe("resolveCapacityFileRoots", () => {
  test("maps matching movies and tv download roots to a single downloads role", () => {
    expect(
      resolveCapacityFileRoots({
        movies: { library: "/data/movies", downloads: "/downloads" },
        tv: { library: "/data/tv", downloads: "/downloads" },
      }),
    ).toEqual({
      movies: "/data/movies",
      tv: "/data/tv",
      downloads: "/downloads",
    });
  });

  test("fails loudly when movies and tv download roots disagree", () => {
    expect(() =>
      resolveCapacityFileRoots({
        movies: { library: "/data/movies", downloads: "/downloads/movies" },
        tv: { library: "/data/tv", downloads: "/downloads/tv" },
      }),
    ).toThrow(/matching movies and tv download roots/u);
  });
});
