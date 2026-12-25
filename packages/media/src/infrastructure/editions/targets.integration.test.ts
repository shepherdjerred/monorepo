import { afterAll, beforeAll, expect, test } from "vitest";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { defaultScope, defaultIntent } from "#shared/editions/scope.ts";
import {
  lockCanonicalMedia,
  lockDefaultScopes,
  lockExistingDefaultTargets,
} from "./locks.ts";
import { mirrorDefaultAvailability } from "./availability.ts";
import { targetWhere } from "./targets.ts";

let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;
beforeAll(async () => {
  cluster = await startMediaTestPostgres();
}, 60_000);
afterAll(async () => {
  await cluster.close();
});

test("metadata locks do not create targets; new direct-series episodes get the actual root", async () => {
  const db = cluster.database;
  const series = await db.mediaItem.create({
    data: { kind: "series", title: "Canonical" },
  });
  const episode = await db.mediaItem.create({
    data: { kind: "episode", title: "Direct child", parentId: series.id },
  });
  await db.$transaction(async (tx) => {
    await lockCanonicalMedia(tx, [episode.id]);
    await lockExistingDefaultTargets(tx, [episode.id]);
  });
  expect(await db.mediaIntent.count({ where: { mediaId: episode.id } })).toBe(
    0,
  );
  const targets = await db.$transaction((tx) =>
    lockDefaultScopes(tx, [defaultScope(episode.id)], { createMissing: true }),
  );
  expect(targets).toMatchObject([
    {
      existed: false,
      target: {
        lineage: "resolved",
        editionRootId: series.id,
        desiredPresence: false,
        monitoring: false,
        automationEpoch: -1,
      },
    },
  ]);
});

test("existing unresolved lineage stays unresolved and a changed non-null root is rejected", async () => {
  const db = cluster.database;
  const series = await db.mediaItem.create({
    data: { kind: "series", title: "Canonical" },
  });
  const episode = await db.mediaItem.create({
    data: { kind: "episode", title: "Historical orphan" },
  });
  await db.$transaction((tx) =>
    lockDefaultScopes(tx, [defaultScope(episode.id)], { createMissing: true }),
  );
  await db.mediaItem.update({
    where: { id: episode.id },
    data: { parentId: series.id },
  });
  const unresolved = await db.$transaction((tx) =>
    lockDefaultScopes(tx, [defaultScope(episode.id)], { createMissing: true }),
  );
  expect(unresolved[0]?.target).toMatchObject({
    lineage: "unresolved",
    editionRootId: null,
    automationEpoch: -1,
  });
  const second = await db.mediaItem.create({
    data: { kind: "series", title: "Other root" },
  });
  const bound = await db.mediaItem.create({
    data: { kind: "episode", title: "Bound", parentId: series.id },
  });
  await db.$transaction((tx) =>
    lockDefaultScopes(tx, [defaultScope(bound.id)], { createMissing: true }),
  );
  await db.mediaItem.update({
    where: { id: bound.id },
    data: { parentId: second.id },
  });
  await expect(
    db.$transaction((tx) =>
      lockDefaultScopes(tx, [defaultScope(bound.id)], { createMissing: false }),
    ),
  ).rejects.toMatchObject({ code: "lineage_unresolved" });
  expect(
    await db.mediaIntent.findUniqueOrThrow({
      where: targetWhere(defaultScope(bound.id)),
    }),
  ).toMatchObject({ editionRootId: series.id, automationEpoch: -1 });
});

test("a season's targets come back in id order with their own values, and one changed or missing target rejects them all", async () => {
  const db = cluster.database;
  const series = await db.mediaItem.create({
    data: { kind: "series", title: "Season targets" },
  });
  const episodes = await db.mediaItem.createManyAndReturn({
    data: Array.from({ length: 6 }, (_, index) => ({
      kind: "episode",
      title: `Episode ${String(index + 1)}`,
      parentId: series.id,
      version: index,
    })),
  });
  const ids = episodes.map((episode) => episode.id).toSorted();
  const scopes = ids.toReversed().map((id) => defaultScope(id));
  await db.$transaction((tx) =>
    lockDefaultScopes(tx, scopes, { createMissing: true }),
  );
  for (const [generation, id] of ids.entries())
    await db.mediaIntent.update({
      where: targetWhere(defaultScope(id)),
      data: { generation },
    });
  // Other editions sort on both sides of "default" and must never be returned.
  await db.mediaIntent.createMany({
    data: ids.flatMap((mediaId) =>
      ["another-inert", "future-inert"].map((edition) => ({
        mediaId,
        edition,
        editionRootId: series.id,
        generation: 99,
      })),
    ),
  });
  const lock = () =>
    db.$transaction((tx) =>
      lockDefaultScopes(tx, scopes, { createMissing: false }),
    );
  expect(await lock()).toMatchObject(
    ids.map((id, generation) => ({
      existed: true,
      target: {
        mediaId: id,
        scope: defaultScope(id),
        rootMediaId: series.id,
        generation,
        mediaVersion: episodes.find((episode) => episode.id === id)?.version,
      },
    })),
  );
  const other = await db.mediaItem.create({
    data: { kind: "series", title: "Another season's root" },
  });
  const changed = targetWhere(defaultScope(ids[3] ?? ""));
  await db.mediaIntent.update({
    where: changed,
    data: { editionRootId: other.id },
  });
  await expect(lock()).rejects.toMatchObject({ code: "lineage_unresolved" });
  await db.mediaIntent.delete({ where: changed });
  await expect(lock()).rejects.toThrow(
    "Expected default media target is missing",
  );
});

test("repeated ids lock and return each target once, and no ids return nothing", async () => {
  const db = cluster.database;
  const movies = await db.mediaItem.createManyAndReturn({
    data: ["First", "Second"].map((title) => ({ kind: "movie", title })),
  });
  const ids = movies.map((movie) => movie.id).toSorted();
  const lock = (mediaIds: readonly string[], createMissing: boolean) =>
    db.$transaction((tx) =>
      lockDefaultScopes(
        tx,
        mediaIds.map((id) => defaultScope(id)),
        { createMissing },
      ),
    );
  const repeated = [...ids.toReversed(), ...ids];
  for (const existed of [false, true]) {
    const locked = await lock(repeated, !existed);
    expect(
      locked.map((row) => ({ id: row.target.mediaId, existed: row.existed })),
    ).toEqual(ids.map((id) => ({ id, existed })));
  }
  expect(await db.mediaIntent.count({ where: { mediaId: { in: ids } } })).toBe(
    2,
  );
  for (const createMissing of [false, true])
    expect(await lock([], createMissing)).toEqual([]);
});

test("availability mirror changes only the default state and rolls back the original CAS if a target is absent", async () => {
  const db = cluster.database;
  const media = await db.mediaItem.create({
    data: { kind: "movie", title: "Mirror" },
  });
  await db.$transaction((tx) =>
    lockDefaultScopes(tx, [defaultScope(media.id)], { createMissing: true }),
  );
  await db.mediaIntent.create({
    data: {
      mediaId: media.id,
      edition: "future-inert",
      editionRootId: media.id,
      availability: "wanted",
      desiredPresence: false,
      monitoring: false,
      automationEpoch: -1,
    },
  });
  const before = await db.mediaIntent.findUniqueOrThrow({
    where: targetWhere(defaultScope(media.id)),
  });
  await db.$transaction(async (tx) => {
    await lockDefaultScopes(tx, [defaultScope(media.id)], {
      createMissing: false,
    });
    await tx.mediaItem.update({
      where: { id: media.id, version: 0 },
      data: { availability: "downloading", version: { increment: 1 } },
    });
    await mirrorDefaultAvailability(tx, [media.id], "downloading");
  });
  const all = await db.mediaIntent.findMany({ where: { mediaId: media.id } });
  expect(defaultIntent(all)).toMatchObject({
    availability: "downloading",
    version: before.version,
    generation: before.generation,
    automationEpoch: before.automationEpoch,
  });
  expect(all.find((row) => row.edition === "future-inert")?.availability).toBe(
    "wanted",
  );
  const absent = await db.mediaItem.create({
    data: { kind: "movie", title: "No target" },
  });
  await expect(
    db.$transaction(async (tx) => {
      await lockCanonicalMedia(tx, [absent.id]);
      await lockExistingDefaultTargets(tx, [absent.id]);
      await tx.mediaItem.update({
        where: { id: absent.id, version: 0 },
        data: { availability: "downloading", version: { increment: 1 } },
      });
      await mirrorDefaultAvailability(tx, [absent.id], "downloading");
    }),
  ).rejects.toThrow("requires every default");
  expect(
    await db.mediaItem.findUniqueOrThrow({ where: { id: absent.id } }),
  ).toMatchObject({ availability: "wanted", version: 0 });
  expect(await db.mediaIntent.count({ where: { mediaId: absent.id } })).toBe(0);
});
