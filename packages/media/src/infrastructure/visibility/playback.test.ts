import { describe, expect, test, vi } from "vitest";
import type { PlexBinding } from "#generated/prisma/client.ts";
import { visiblePlayback } from "./playback.ts";

type PlaybackTx = Parameters<typeof visiblePlayback>[0];
type PlaybackCoverageRow = Awaited<
  ReturnType<PlaybackTx["assetCoverage"]["findMany"]>
>[number];

function makeBinding(
  mediaId: string,
  assetId: string,
  sectionKey = "2",
): PlexBinding {
  return {
    id: `binding-${mediaId}`,
    mediaId,
    assetId,
    serverMachineId: "server-1",
    sectionKey,
    ratingKey: `rk-${mediaId}`,
    partKey: null,
    filePath: `/tv/${mediaId}.mkv`,
    verifiedAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
  };
}

function makeCoverageRow(input: {
  mediaId: string;
  assetId: string;
  version: number;
  owned: boolean;
  availability: "available" | "quarantined";
}): PlaybackCoverageRow {
  return {
    mediaId: input.mediaId,
    assetId: input.assetId,
    asset: {
      id: input.assetId,
      owned: input.owned,
      version: input.version,
      coverage: [
        {
          mediaId: input.mediaId,
          media: {
            id: input.mediaId,
            kind: "episode",
            availability: input.availability,
          },
        },
      ],
    },
  };
}

function unused(): never {
  throw new Error("Unused mock method");
}

function mockTx(coverageRows: PlaybackCoverageRow[], bindings: PlexBinding[]) {
  const findManyCoverage = vi.fn(() => Promise.resolve(coverageRows));
  const findManyBindings = vi.fn(
    (args: {
      where: { mediaId: { in: string[] }; serverMachineId?: string };
    }) =>
      Promise.resolve(
        bindings.filter(
          (binding) =>
            args.where.mediaId.in.includes(binding.mediaId) &&
            (args.where.serverMachineId === undefined ||
              binding.serverMachineId === args.where.serverMachineId),
        ),
      ),
  );
  const tx: PlaybackTx = {
    assetCoverage: { findMany: findManyCoverage },
    plexBinding: {
      upsert: unused,
      findUnique: unused,
      findFirst: unused,
      findMany: findManyBindings,
      deleteMany: unused,
    },
  };
  return { tx, findManyBindings };
}

describe("visiblePlayback", () => {
  test("batches PlexBinding lookups into one query across multiple owned assets", async () => {
    const ids = ["ep-1", "ep-2", "ep-3", "ep-4", "ep-5"];
    const coverageRows = ids.map((id, index) =>
      makeCoverageRow({
        mediaId: id,
        assetId: `asset-${String(index + 1)}`,
        version: index + 1,
        owned: true,
        availability: "available",
      }),
    );
    const bindings = [
      makeBinding("ep-1", "asset-1", "2"),
      makeBinding("ep-2", "asset-2", "2"),
      makeBinding("ep-3", "asset-3", "9"), // wrong section
      makeBinding("ep-4", "asset-other", "2"), // wrong asset
      // ep-5 missing binding
    ];
    const { tx, findManyBindings } = mockTx(coverageRows, bindings);

    const result = await visiblePlayback(
      tx,
      ids.map((id) => ({
        id,
        kind: "episode" as const,
        availability: "available" as const,
      })),
      { serverMachineId: "server-1", sectionId: "2", sectionType: "show" },
    );

    expect(findManyBindings).toHaveBeenCalledTimes(1);
    const queriedIds = findManyBindings.mock.calls[0]?.[0].where.mediaId.in;
    expect(queriedIds?.toSorted()).toEqual(ids);
    expect(result.playable).toEqual([
      { mediaId: "ep-1", asset: { id: "asset-1", version: 1 } },
      { mediaId: "ep-2", asset: { id: "asset-2", version: 2 } },
    ]);
    expect(result.association).toEqual({
      legacyUnverifiedItems: 0,
      reconciliationRequiredItems: 3,
    });
  });

  test("skips PlexBinding query when no owned available assets need verification", async () => {
    const coverageRows = [
      makeCoverageRow({
        mediaId: "ep-unowned",
        assetId: "asset-unowned",
        version: 1,
        owned: false,
        availability: "available",
      }),
      makeCoverageRow({
        mediaId: "ep-blocked",
        assetId: "asset-blocked",
        version: 1,
        owned: true,
        availability: "quarantined",
      }),
    ];
    const { tx, findManyBindings } = mockTx(coverageRows, []);

    const result = await visiblePlayback(
      tx,
      [
        { id: "ep-unowned", kind: "episode", availability: "available" },
        { id: "ep-blocked", kind: "episode", availability: "quarantined" },
      ],
      { serverMachineId: "server-1", sectionId: "2", sectionType: "show" },
    );

    expect(findManyBindings).not.toHaveBeenCalled();
    expect(result.playable).toEqual([]);
    expect(result.association).toEqual({
      legacyUnverifiedItems: 0,
      reconciliationRequiredItems: 2,
    });
  });
});
