import { describe, expect, it } from "vitest";
import type { PlexBinding } from "#generated/prisma/client.ts";
import { PlexBindingProtection } from "./errors.ts";
import {
  clearPlexBinding,
  clearPlexBindingsForAsset,
  findPlexBindingByRatingKey,
  findPlexBindingForMedia,
  findPlexBindingsForMediaIds,
  upsertPlexBinding,
  type PlexBindingClient,
} from "./store.ts";

function keyFor(mediaId: string, serverMachineId: string): string {
  return `${mediaId}::${serverMachineId}`;
}

function matchesWhere(
  row: PlexBinding,
  where?: {
    mediaId?: string | { in: string[] };
    serverMachineId?: string;
    ratingKey?: string;
    assetId?: string;
  },
): boolean {
  if (where === undefined) return true;
  if (typeof where.mediaId === "string" && row.mediaId !== where.mediaId)
    return false;
  if (
    typeof where.mediaId === "object" &&
    !where.mediaId.in.includes(row.mediaId)
  )
    return false;
  if (
    where.serverMachineId !== undefined &&
    row.serverMachineId !== where.serverMachineId
  )
    return false;
  if (where.ratingKey !== undefined && row.ratingKey !== where.ratingKey)
    return false;
  if (where.assetId !== undefined && row.assetId !== where.assetId)
    return false;
  return true;
}

function createInMemoryPlexBindingClient() {
  const rows = new Map<string, PlexBinding>();
  const client: PlexBindingClient = {
    plexBinding: {
      upsert: (args) => {
        const key = keyFor(
          args.where.mediaId_serverMachineId.mediaId,
          args.where.mediaId_serverMachineId.serverMachineId,
        );
        const existing = rows.get(key);
        const now = new Date();
        const next: PlexBinding =
          existing === undefined
            ? { id: crypto.randomUUID(), ...args.create, updatedAt: now }
            : { ...existing, ...args.update, updatedAt: now };
        rows.set(key, next);
        return Promise.resolve(next);
      },
      findUnique: (args) => {
        const key = keyFor(
          args.where.mediaId_serverMachineId.mediaId,
          args.where.mediaId_serverMachineId.serverMachineId,
        );
        return Promise.resolve(rows.get(key) ?? null);
      },
      findFirst: (args) => {
        const found = [...rows.values()]
          .filter((row) => matchesWhere(row, args.where))
          .sort((a, b) => b.verifiedAt.getTime() - a.verifiedAt.getTime());
        return Promise.resolve(found[0] ?? null);
      },
      findMany: (args) =>
        Promise.resolve(
          [...rows.values()]
            .filter((row) => matchesWhere(row, args.where))
            .sort((a, b) => a.mediaId.localeCompare(b.mediaId)),
        ),
      deleteMany: (args) => {
        let count = 0;
        for (const [key, row] of rows.entries()) {
          if (matchesWhere(row, args.where)) {
            rows.delete(key);
            count++;
          }
        }
        return Promise.resolve({ count });
      },
    },
  };
  return { client, rows };
}

describe("PlexBinding store helpers", () => {
  it("upserts, updates in place on (mediaId, serverMachineId), and looks up by mediaId and ratingKey", async () => {
    const { client } = createInMemoryPlexBindingClient();
    const t1 = new Date("2026-12-01T00:00:00Z");
    const first = await upsertPlexBinding(client, {
      mediaId: "media-1",
      assetId: "asset-1",
      serverMachineId: "srv-a",
      sectionKey: "1",
      ratingKey: "100",
      partKey: "500",
      filePath: "/movies/Film (2024)/Film.mkv",
      verifiedAt: t1,
    });
    expect(first.ratingKey).toBe("100");
    expect(first.partKey).toBe("500");

    const t2 = new Date("2026-12-02T00:00:00Z");
    const updated = await upsertPlexBinding(client, {
      mediaId: "media-1",
      assetId: "asset-2",
      serverMachineId: "srv-a",
      sectionKey: "1",
      ratingKey: "101",
      partKey: "501",
      filePath: "/movies/Film (2024)/Film-4K.mkv",
      verifiedAt: t2,
    });
    expect(updated.id).toBe(first.id);
    expect(updated.ratingKey).toBe("101");
    expect(updated.assetId).toBe("asset-2");

    expect(
      await findPlexBindingForMedia(client, "media-1", "srv-a"),
    ).toMatchObject({ ratingKey: "101", partKey: "501" });
    expect(await findPlexBindingForMedia(client, "media-1")).toMatchObject({
      ratingKey: "101",
    });
    expect(
      await findPlexBindingByRatingKey(client, "101", "srv-a"),
    ).toMatchObject({ mediaId: "media-1" });
    expect(await findPlexBindingByRatingKey(client, "100", "srv-a")).toBeNull();
  });

  it("supports batch lookup and clearing by mediaId or assetId", async () => {
    const { client } = createInMemoryPlexBindingClient();
    expect(await findPlexBindingsForMediaIds(client, [])).toEqual([]);

    await upsertPlexBinding(client, {
      mediaId: "ep-1",
      assetId: "asset-pack",
      serverMachineId: "srv-a",
      sectionKey: "2",
      ratingKey: "201",
      filePath: "/tv/Show/S01E01E02.mkv",
    });
    await upsertPlexBinding(client, {
      mediaId: "ep-2",
      assetId: "asset-pack",
      serverMachineId: "srv-a",
      sectionKey: "2",
      ratingKey: "202",
      filePath: "/tv/Show/S01E01E02.mkv",
    });
    await upsertPlexBinding(client, {
      mediaId: "movie-1",
      assetId: "asset-movie",
      serverMachineId: "srv-a",
      sectionKey: "1",
      ratingKey: "300",
      filePath: "/movies/Other.mkv",
    });

    const batch = await findPlexBindingsForMediaIds(
      client,
      ["ep-1", "ep-2"],
      "srv-a",
    );
    expect(batch.map((row) => row.mediaId)).toEqual(["ep-1", "ep-2"]);

    expect(await clearPlexBindingsForAsset(client, "asset-pack")).toBe(2);
    expect(await findPlexBindingsForMediaIds(client, ["ep-1", "ep-2"])).toEqual(
      [],
    );
    expect(await findPlexBindingForMedia(client, "movie-1")).not.toBeNull();

    expect(await clearPlexBinding(client, "movie-1")).toBe(1);
    expect(await findPlexBindingForMedia(client, "movie-1")).toBeNull();
  });

  it("formats PlexBindingProtection as a 409 MediaError", () => {
    const error = new PlexBindingProtection("missing_binding");
    expect(error.code).toBe("missing_binding");
    expect(error.reason).toBe("missing_binding");
    expect(error.status).toBe(409);
  });
});
