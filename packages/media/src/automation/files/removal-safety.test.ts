import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { FileOperations } from "#filesystem/operations.ts";
import { createTempMediaRoots } from "#filesystem/fixtures/temp-roots.ts";
import { removeEntry } from "./removal.ts";
import { libraryLocation } from "./removal-plan.ts";
import {
  FileGuardError,
  type FileContext,
  type RemovalEntry,
} from "./types.ts";

const digestHex = (bytes: string): string =>
  createHash("sha256").update(bytes).digest("hex");

function makeLocationContext(
  moviesRoot: string,
  tvRoot: string,
): Pick<FileContext, "roots"> {
  return {
    roots: {
      movies: {
        downloads: path.join(moviesRoot, "downloads"),
        library: path.join(moviesRoot, "library"),
        control: path.join(moviesRoot, "control"),
      },
      tv: {
        downloads: path.join(tvRoot, "downloads"),
        library: path.join(tvRoot, "library"),
        control: path.join(tvRoot, "control"),
      },
    },
  };
}

describe("removal-plan libraryLocation path containment", () => {
  const ctx = makeLocationContext("/srv/movies", "/srv/tv");

  it("resolves valid movie and TV library paths to their relative location", () => {
    expect(
      libraryLocation(
        ctx,
        "/srv/movies/library/Paper Lantern (2024)/Paper Lantern (2024).mkv",
      ),
    ).toEqual({
      libraryKind: "movies",
      libraryPath: "Paper Lantern (2024)/Paper Lantern (2024).mkv",
    });
    expect(
      libraryLocation(
        ctx,
        "/srv/tv/library/Northern Lights/Season 01/Northern Lights - S01E01.mkv",
      ),
    ).toEqual({
      libraryKind: "tv",
      libraryPath: "Northern Lights/Season 01/Northern Lights - S01E01.mkv",
    });
  });

  it("rejects paths outside library roots, traversal escapes, and sibling prefixes", () => {
    const forbidden = [
      "/srv/movies/library",
      "/srv/movies/library/../control/quarantine/item-1",
      "/srv/movies/library-extra/Example.mkv",
      "/srv/movies/downloads/Example.mkv",
      "/srv/movies/control/rollback/item-1",
      "/srv/tv/library/../../etc/passwd",
      "/tmp/unowned.mkv",
    ];
    for (const candidate of forbidden) {
      expect(() => libraryLocation(ctx, candidate)).toThrow(FileGuardError);
      expect(() => libraryLocation(ctx, candidate)).toThrow(
        "asset_outside_library",
      );
    }
  });
});

describe("removeEntry destructive execution ordering and safety", () => {
  it("quarantines and purges sidecars strictly before the primary video asset", async () => {
    const dirs: string[] = [];
    const { directory, roots } = await createTempMediaRoots(
      "media-removal-order-",
      dirs,
    );
    try {
      const videoRel = "Paper Lantern (2024)/Paper Lantern (2024).mkv";
      const subEnRel = "Paper Lantern (2024)/Paper Lantern (2024).en.srt";
      const subEsRel = "Paper Lantern (2024)/Paper Lantern (2024).es.srt";
      const videoBytes = "primary-video-stream";
      const subEnBytes = "1\n00:00:01,000 --> 00:00:02,000\nHello\n";
      const subEsBytes = "1\n00:00:01,000 --> 00:00:02,000\nHola\n";

      await mkdir(path.join(roots.library, "Paper Lantern (2024)"), {
        recursive: true,
      });
      await writeFile(path.join(roots.library, videoRel), videoBytes);
      await writeFile(path.join(roots.library, subEnRel), subEnBytes);
      await writeFile(path.join(roots.library, subEsRel), subEsBytes);

      const entry: RemovalEntry = {
        assetId: "asset-1",
        assetVersion: 1,
        libraryKind: "movies",
        libraryPath: videoRel,
        checksum: digestHex(videoBytes),
        quarantineId: "vid-q1",
        mediaIds: ["media-1"],
        generations: { "media-1": 1 },
        sidecars: [
          {
            subtitleId: "sub-en",
            libraryPath: subEnRel,
            checksum: digestHex(subEnBytes),
            quarantineId: "sub-en-q1",
          },
          {
            subtitleId: "sub-es",
            libraryPath: subEsRel,
            checksum: digestHex(subEsBytes),
            quarantineId: "sub-es-q1",
          },
        ],
      };

      const quarantineOrder: string[] = [];
      const ops = new FileOperations(roots, {
        authorize: () => Promise.resolve(),
        minimumFreeBytes: 0,
      });
      const origQuarantine = ops.quarantine.bind(ops);
      const origPurge = ops.purge.bind(ops);
      vi.spyOn(ops, "quarantine").mockImplementation(async (input) => {
        quarantineOrder.push(input.quarantineId);
        return await origQuarantine(input);
      });
      vi.spyOn(ops, "purge").mockImplementation(async (input) => {
        quarantineOrder.push(input.quarantineId);
        return await origPurge(input);
      });

      await removeEntry(ops, entry, "op-1", false);
      expect(quarantineOrder).toEqual(["sub-en-q1", "sub-es-q1", "vid-q1"]);
      await expect(
        access(path.join(roots.library, videoRel)),
      ).rejects.toThrow();
      expect(
        await readFile(path.join(roots.control, "quarantine/vid-q1"), "utf8"),
      ).toBe(videoBytes);
      expect(
        await readFile(
          path.join(roots.control, "quarantine/sub-en-q1"),
          "utf8",
        ),
      ).toBe(subEnBytes);

      quarantineOrder.length = 0;
      await removeEntry(ops, entry, "op-2", true);
      expect(quarantineOrder).toEqual(["sub-en-q1", "sub-es-q1", "vid-q1"]);
      await expect(
        access(path.join(roots.control, "quarantine/vid-q1")),
      ).rejects.toThrow();
      await expect(
        access(path.join(roots.control, "quarantine/sub-en-q1")),
      ).rejects.toThrow();
      await expect(
        access(path.join(roots.control, "quarantine/sub-es-q1")),
      ).rejects.toThrow();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("leaves the primary video untouched when a sidecar fails checksum verification", async () => {
    const dirs: string[] = [];
    const { directory, roots } = await createTempMediaRoots(
      "media-removal-abort-",
      dirs,
    );
    try {
      const videoRel = "Paper Lantern (2024)/Paper Lantern (2024).mkv";
      const subRel = "Paper Lantern (2024)/Paper Lantern (2024).en.srt";
      const videoBytes = "untouched-video-bytes";

      await mkdir(path.join(roots.library, "Paper Lantern (2024)"), {
        recursive: true,
      });
      await writeFile(path.join(roots.library, videoRel), videoBytes);
      await writeFile(path.join(roots.library, subRel), "tampered-sub-bytes");

      const ops = new FileOperations(roots, {
        authorize: () => Promise.resolve(),
        minimumFreeBytes: 0,
      });
      const entry: RemovalEntry = {
        assetId: "asset-2",
        assetVersion: 1,
        libraryKind: "movies",
        libraryPath: videoRel,
        checksum: digestHex(videoBytes),
        quarantineId: "vid-q2",
        mediaIds: ["media-2"],
        generations: { "media-2": 1 },
        sidecars: [
          {
            subtitleId: "sub-1",
            libraryPath: subRel,
            checksum: digestHex("expected-sub-bytes"),
            quarantineId: "sub-q2",
          },
        ],
      };

      await expect(removeEntry(ops, entry, "op-bad", false)).rejects.toThrow();
      expect(await readFile(path.join(roots.library, videoRel), "utf8")).toBe(
        videoBytes,
      );
      await expect(
        access(path.join(roots.control, "quarantine/vid-q2")),
      ).rejects.toThrow();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
