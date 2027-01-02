import { describe, expect, test } from "vitest";
import {
  buildTracksCatalog,
  parseTracksCatalog,
  TRACKS_CATALOG_FILE,
  TRACKS_SOURCES,
  THE_STORM,
} from "./tracks-source.ts";

const read = (file: string) => Bun.file(new URL(file, THE_STORM)).text();

async function realFiles() {
  return {
    tracks: await read(TRACKS_SOURCES.tracks),
    stargates: await read(TRACKS_SOURCES.stargates),
    copy: await read(TRACKS_SOURCES.copy),
  };
}

describe("the tracks catalog", () => {
  test("refuses a track it doesn't know and a missing level price", async () => {
    const files = await realFiles();
    expect(() =>
      parseTracksCatalog({
        ...files,
        tracks: files.tracks.replace("\n  governor:", "\n  farmer:"),
      }),
    ).toThrow();
    expect(() =>
      parseTracksCatalog({
        ...files,
        tracks: files.tracks.replace(
          "baseCosts: [200, 400, 1000, 2000, 4000]",
          "baseCosts: [200, 400]",
        ),
      }),
    ).toThrow();
  });

  test("the committed copy matches the server's files", async () => {
    // Out of date? Run `bun src/server/next/perks/generate-catalog.ts`.
    await expect(Bun.file(TRACKS_CATALOG_FILE).json()).resolves.toEqual(
      await buildTracksCatalog(),
    );
  });
});
