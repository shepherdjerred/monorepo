import { describe, expect, test, vi } from "vitest";
import { LEGACY_PROBE_KIND, playbackProperties } from "./legacy-probe.ts";

describe("playbackProperties", () => {
  test("parses null or undefined asset.properties defensively without throwing", async () => {
    const findUnique = vi.fn(() => Promise.resolve(null));
    const db = { applicationEvent: { findUnique } };

    await expect(
      playbackProperties(db, {
        id: "asset-null",
        version: 0,
        checksum: null,
        properties: null,
      }),
    ).resolves.toEqual({});

    await expect(
      playbackProperties(db, {
        id: "asset-undef",
        version: 0,
        checksum: null,
        properties: undefined,
      }),
    ).resolves.toEqual({});

    expect(findUnique).not.toHaveBeenCalled();
  });

  test("preserves adopted asset properties and merges matching legacy probe evidence", async () => {
    const checksum = "a".repeat(64);
    const db = {
      applicationEvent: {
        findUnique: vi.fn(() =>
          Promise.resolve({
            kind: LEGACY_PROBE_KIND,
            payload: {
              schemaVersion: 1,
              assetId: "asset-1",
              version: 1,
              epoch: 0,
              checksum,
              measured: {
                quality: "Bluray-1080p",
                codec: "H264",
                audioLanguages: ["en"],
                videoCompatibility: "compatible",
                runtimeMs: 6_000_000,
              },
            },
          }),
        ),
      },
    };

    await expect(
      playbackProperties(db, {
        id: "asset-1",
        version: 1,
        checksum,
        properties: { relativePath: "Movies/Example (2020)/Example.mkv" },
      }),
    ).resolves.toMatchObject({
      relativePath: "Movies/Example (2020)/Example.mkv",
      videoCompatibility: "compatible",
      quality: "Bluray-1080p",
    });

    await expect(
      playbackProperties(db, {
        id: "asset-corrupt",
        version: 0,
        checksum: null,
        properties: "not-an-object",
      }),
    ).rejects.toThrow();
  });
});
