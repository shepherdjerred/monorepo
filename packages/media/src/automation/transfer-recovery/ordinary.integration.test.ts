import { randomBytes } from "node:crypto";
import { expect, test } from "vitest";
import { z } from "zod";
import { automationTestHarness } from "#testing/automation.ts";
import { createAcquisitionActivities } from "#automation/acquisition.ts";
import { StoredCandidateSchema } from "#automation/providers.ts";
import { queueOperation } from "#automation/store.ts";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import guide from "#domain/quality-guide/guide-fixture.json";
import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import { heldTransferHashes } from "./reservation.ts";
import { transferWire } from "./transfer.test-fixture.ts";

const h = automationTestHarness();
const minute = 60_000;

async function fixture(pack: boolean) {
  const db = h.database();
  const f = await h.fixture("123", { kind: "episode" });
  if (f.series === null) throw new Error("Missing series fixture");
  const series = await db.mediaItem.update({
    where: { id: f.series.id },
    data: { year: 2020, originalLanguage: "en" },
  });
  await db.mediaItem.update({
    where: { id: f.media.id },
    data: { runtimeMinutes: 50, originalLanguage: "en" },
  });
  const mediaIds = [f.media.id];
  if (pack) {
    const sibling = await db.mediaItem.create({
      data: {
        kind: "episode",
        title: "Episode two",
        parentId: series.id,
        seasonNumber: 1,
        episodeNumber: 2,
        runtimeMinutes: 50,
        originalLanguage: "en",
      },
    });
    mediaIds.push(sibling.id);
  }
  const { rules } = compileQualityGuide("series", {
    revision: guide.revision,
    committedAt: guide.committedAt,
    ...guide.sources.series,
  });
  const profile = await db.qualityProfile.create({
    data: {
      name: "Recovery fixture",
      rules,
      versions: { create: { version: 0, rules } },
    },
  });
  const scope = defaultScope(f.media.id);
  await db.mediaIntent.update({
    where: targetWhere(scope),
    data: { profileId: profile.id },
  });
  const payload = { mediaId: f.media.id, generation: f.input.generation };
  const operationId = await queueOperation(db, {
    kind: "reconcile_media",
    targetId: f.media.id,
    key: crypto.randomUUID(),
    payload,
  });
  const span = pack ? "S01" : "S01E01";
  const source = (hash: string, step: string, marker = span) =>
    StoredCandidateSchema.parse({
      ...f.source,
      providerReleaseId: crypto.randomUUID(),
      title: `${series.title}.2020.${marker}.${step}.WEB-DL.H264.English-MEDIA`,
      infoHash: hash,
      download: { kind: "magnet", value: `magnet:?xt=urn:btih:${hash}` },
      sizeBytes: 4_000_000_000 * mediaIds.length,
    });
  const first = source(f.source.infoHash, "2160p");
  const next = source(randomBytes(20).toString("hex"), "1080p");
  const relisted = source(first.infoHash, "2160p");
  const partial = source(randomBytes(20).toString("hex"), "2160p", "S01E01");
  const wire = transferWire(first.sizeBytes);
  const context = h.context(wire.transport);
  let listings = [first];
  context.providers = {
    withProvider: async (_id, work) =>
      work({ search: () => Promise.resolve(listings) }),
  };
  const acquisition = createAcquisitionActivities(context);
  const reserved = await acquisition.reconcileMediaIntent({
    ...payload,
    operationId,
  });
  expect(reserved.status).toBe("acquire");
  const attemptId = z.uuid().parse(reserved.attemptId);
  const command = { operationId, attemptId };
  expect(await acquisition.submitMediaTorrent(command)).toMatchObject({
    status: "submitted",
  });
  // Start synthetic time after the database has timestamped the first listing.
  const clock = { at: Date.now() };
  context.now = () => new Date(clock.at);
  const where = { attemptId };
  expect(await db.acquisitionReservation.count({ where })).toBe(
    mediaIds.length,
  );
  listings = pack ? [relisted, partial, next] : [relisted, next];
  return {
    db,
    scope,
    clock,
    wire,
    acquisition,
    command,
    where,
    mediaIds,
    first,
    next,
    observe: () => acquisition.observeMediaAcquisition(command),
  };
}

async function stalled(f: Awaited<ReturnType<typeof fixture>>) {
  for (let i = 0; i <= 29; i++) {
    expect(await f.observe()).toMatchObject({ status: "downloading" });
    f.clock.at += minute;
  }
  const read = () =>
    f.db.transferRecovery.findUniqueOrThrow({ where: f.where });
  expect(await read()).toMatchObject({
    health: { highWater: 0.74856 },
    searchOperationId: null,
  });
  expect(await f.observe()).toMatchObject({ status: "downloading" });
  const recovery = await read();
  expect(recovery.health).toMatchObject({
    phase: "stalled",
    replace: true,
    idleMs: 30 * minute,
  });
  const operation = await f.db.operation.findUniqueOrThrow({
    where: { id: z.uuid().parse(recovery.searchOperationId) },
  });
  expect(operation).toMatchObject({
    kind: "reconcile_media",
    targetId: f.scope.mediaId,
  });
  expect(await heldTransferHashes(f.db, f.scope)).toContain(f.first.infoHash);
  return z
    .object({ operationId: z.uuid(), mediaId: z.uuid(), generation: z.int() })
    .parse(operation.payload);
}

test("a client-wide failure is held until the affected transfer is isolated twice", async () => {
  const f = await fixture(false);
  f.wire.control.state = "missingFiles";
  f.wire.control.progress = 1;
  const read = () =>
    f.db.transferRecovery.findUniqueOrThrow({ where: f.where });
  for (const peer of ["error", "error", "uploading"]) {
    f.wire.control.peer = peer;
    expect(await f.observe()).toMatchObject({ status: "downloading" });
    expect(await read()).toMatchObject({
      health: { phase: "missing", replace: false },
      searchOperationId: null,
    });
    f.clock.at += minute;
  }
  await f.observe();
  expect(await read()).toMatchObject({
    health: { replace: true },
    searchOperationId: expect.any(String),
  });
});

test("a late completion cannot overwrite a newer partial observation or start Files", async () => {
  const f = await fixture(false);
  const where = { infoHash: f.first.infoHash };
  await f.observe();
  const before = await f.db.torrent.findUniqueOrThrow({ where });
  f.clock.at -= minute;
  f.wire.control.progress = 1;
  expect(await f.observe()).toMatchObject({ status: "downloading" });
  expect(await f.db.torrent.findUniqueOrThrow({ where })).toEqual(before);
});

test("a disconnected qBittorrent contributes no active stall time", async () => {
  const f = await fixture(false);
  f.wire.control.connected = false;
  for (let i = 0; i <= 30; i++) {
    expect(await f.observe()).toMatchObject({ status: "downloading" });
    f.clock.at += minute;
  }
  expect(
    await f.db.transferRecovery.findUniqueOrThrow({ where: f.where }),
  ).toMatchObject({
    health: { phase: "unavailable", idleMs: 0 },
    searchOperationId: null,
  });
  f.wire.control.connected = true;
  await stalled(f);
  expect(await f.db.acquisitionReservation.count({ where: f.where })).toBe(1);
});

test.each(["resumed", "stale", "episode", "pack"])(
  "TV recovery at 74.856 percent retains a single owner through a %s observation",
  async (outcome) => {
    const f = await fixture(outcome === "pack");
    const input = await stalled(f);
    if (outcome === "stale") f.clock.at += 3 * minute;
    else {
      if (outcome === "resumed") f.wire.control.progress = 0.75;
      f.clock.at += minute;
      expect(await f.observe()).toMatchObject({ status: "downloading" });
    }
    expect(
      await f.db.operation.count({
        where: {
          idempotencyKey: {
            startsWith: `transfer-recovery:${f.command.attemptId}:`,
          },
        },
      }),
    ).toBe(1);
    const replacement = await f.acquisition.reconcileMediaIntent(input);
    const existing = await f.db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: f.command.attemptId },
      include: { reservations: true },
    });
    const recovery = await f.db.transferRecovery.findUniqueOrThrow({
      where: f.where,
    });
    if (outcome === "stale" || outcome === "resumed") {
      expect(replacement).toMatchObject({ status: "waiting", attemptId: null });
      expect(existing.state).toBe("downloading");
      expect(existing.reservations).toHaveLength(1);
      expect(recovery.successorId).toBeNull();
      expect(f.wire.hashes()).toEqual([f.first.infoHash]);
      return;
    }
    expect(replacement).toMatchObject({ status: "acquire" });
    const successor = z.uuid().parse(replacement.attemptId);
    expect(recovery.successorId).toBe(successor);
    expect(existing.state).toBe("obsolete");
    expect(existing.reservations).toHaveLength(0);
    const moved = await f.db.acquisitionReservation.findMany({
      where: { attemptId: successor },
    });
    expect(moved.map((row) => row.mediaId).sort()).toEqual(
      f.mediaIds.toSorted(),
    );
    expect(await f.observe()).toMatchObject({ status: "obsolete" });
    expect(
      await f.acquisition.submitMediaTorrent({
        operationId: input.operationId,
        attemptId: successor,
      }),
    ).toMatchObject({ status: "submitted" });
    expect(f.wire.hashes()).toEqual([f.first.infoHash, f.next.infoHash]);
  },
);
