import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import legacy from "./fixtures/minecraft-status-v2.json";
import current from "./fixtures/minecraft-status.json";
import { parseMinecraftStatusCache } from "#src/minecraft-cache.ts";
import { readMinecraftStatus, refreshMinecraftStatus } from "#src/minecraft.ts";
import { QueryResultSchema } from "#src/minecraft-query.ts";

describe("Minecraft cache validation", () => {
  it("reads the v3 status cache and updates on refresh", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "storm-status-"));
    const cachePath = path.join(directory, "status.json");
    try {
      await Bun.write(cachePath, JSON.stringify(current));
      const previous = await readMinecraftStatus(cachePath);
      expect(previous).toEqual(current);
      const status = await refreshMinecraftStatus(
        {
          replicas: async () => ({ desired: 1, ready: 1 }),
          java: async () =>
            QueryResultSchema.parse({
              ...current.players,
              version: "26.2",
              games: current.games,
            }),
          bedrock: async () => ({ version: "26.51" }),
        },
        previous,
      );
      await Bun.write(cachePath, JSON.stringify(status));
      expect(await readMinecraftStatus(cachePath)).toEqual(status);
      expect(status.java.state).toBe("online");
      expect(status.players).toEqual(current.players);
    } finally {
      await rm(directory, { recursive: true });
    }
  });

  it.each([
    legacy,
    { ...legacy, schemaVersion: 4 },
    { ...legacy, unexpected: true },
    { ...legacy, players: null },
    { ...legacy, java: { state: "online" } },
    {
      state: "online",
      checkedAt: 1000,
      online: 2,
      maximum: 20,
    },
  ])(
    "rejects legacy or corrupt caches instead of treating them as absent (case %#)",
    (value) => {
      expect(() => parseMinecraftStatusCache(value)).toThrow();
    },
  );
});
