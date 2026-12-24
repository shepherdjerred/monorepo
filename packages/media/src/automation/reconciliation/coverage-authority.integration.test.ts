import { expect, test } from "vitest";
import { createTestDefaultTarget } from "#testing/editions.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { createCoverageActivities } from "./coverage.ts";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";
import { householdRetentionState } from "#infrastructure/request-interest/protection.ts";
import { followingCoverageFixture } from "./coverage-following/test-fixture.ts";
import { requestLeaves } from "#infrastructure/request-interest/fact-scope.ts";
import { z } from "zod";

const harness = automationTestHarness();
test("observe-mode bootstrap projects metadata without granting or downgrading leaf authority", async () => {
  const f = await setup();
  await f.db.mediaRuntimeState.update({
    where: { id: "singleton" },
    data: { mode: "paused" },
  });
  await f.db.mediaIntent.update({
    where: { mediaId_edition: { mediaId: f.series.id, edition: "default" } },
    data: { automationEpoch: -1 },
  });
  const root = await f.db.mediaRequest.update({
    where: { id: f.root.id },
    data: { version: { increment: 1 }, coverageCompletedAt: null },
  });
  const future = await f.db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Metadata-only episode",
      parentId: f.series.id,
      seasonNumber: 1,
      episodeNumber: 2,
    },
  });
  expect(
    await f.activity.expandMediaRequest({
      ...f.input,
      requestVersion: root.version,
    }),
  ).toMatchObject({ processed: 2 });
  expect(
    await f.db.mediaRequest.findUniqueOrThrow({
      where: {
        userId_mediaId_edition: {
          userId: f.user.id,
          mediaId: future.id,
          edition: "default",
        },
      },
    }),
  ).toMatchObject({ active: true, direct: false });
  expect(
    await f.db.mediaIntent.findUniqueOrThrow({
      where: { mediaId_edition: { mediaId: future.id, edition: "default" } },
    }),
  ).toMatchObject({ automationEpoch: -1, monitoring: true });
  expect(
    await f.db.mediaIntent.findUniqueOrThrow({
      where: { mediaId_edition: { mediaId: f.episode.id, edition: "default" } },
    }),
  ).toMatchObject({ automationEpoch: 0 });
  expect(
    await f.db.mediaRequest.findUniqueOrThrow({ where: { id: root.id } }),
  ).toMatchObject({ coverageCompletedAt: expect.any(Date) });
  await f.db.mediaIntent.update({
    where: { mediaId_edition: { mediaId: f.series.id, edition: "default" } },
    data: { automationEpoch: 0 },
  });
  await advanceRecoveryEpochForEpisode(f.db, f.episode.id);
  expect(
    await f.activity.expandMediaRequest({
      ...f.input,
      requestVersion: root.version,
    }),
  ).toEqual({ processed: 0, nextCursor: null });
  await f.db.mediaIntent.update({
    where: { mediaId_edition: { mediaId: f.series.id, edition: "default" } },
    data: { automationEpoch: -1 },
  });
  const renewed = await f.db.mediaRequest.update({
    where: { id: root.id },
    data: { version: { increment: 1 } },
  });
  expect(
    await f.activity.expandMediaRequest({
      ...f.input,
      requestVersion: renewed.version,
    }),
  ).toMatchObject({ processed: 2 });
  expect(
    await f.db.mediaIntent.findUniqueOrThrow({
      where: { mediaId_edition: { mediaId: f.episode.id, edition: "default" } },
    }),
  ).toMatchObject({ automationEpoch: 1 });
  expect(
    await f.db.mediaIntent.findUniqueOrThrow({
      where: { mediaId_edition: { mediaId: future.id, edition: "default" } },
    }),
  ).toMatchObject({ automationEpoch: -1 });
});

async function setup() {
  const base = await harness.fixture();
  const db = harness.database();
  const series = await db.mediaItem.create({
    data: {
      kind: "series",
      title: "Restored series",
    },
  });
  await createTestDefaultTarget(db, series.id, { automationEpoch: 0 });
  const root = await db.mediaRequest.create({
    data: {
      userId: base.user.id,
      mediaId: series.id,
      includeFutureEpisodes: true,
    },
  });
  const episode = await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Selected episode",
      parentId: series.id,
      seasonNumber: 1,
      episodeNumber: 1,
    },
  });
  const activity = createCoverageActivities({ db });
  const input = {
    requestId: root.id,
    requestVersion: root.version,
    operationId: crypto.randomUUID(),
    cursor: null,
  };
  await activity.expandMediaRequest(input);
  return { db, series, root, episode, activity, input, user: base.user };
}

test("catalog expansion cannot renew an old root or its leaves after runtime recovery", async () => {
  const f = await setup();
  const before = await f.db.mediaIntent.findUniqueOrThrow({
    where: { mediaId_edition: { mediaId: f.episode.id, edition: "default" } },
  });
  await f.db.mediaRuntimeState.update({
    where: { id: "singleton" },
    data: { recoveryEpoch: 1 },
  });
  const future = await f.db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Future episode",
      parentId: f.series.id,
      seasonNumber: 1,
      episodeNumber: 2,
    },
  });
  expect(await f.activity.expandMediaRequest(f.input)).toEqual({
    processed: 0,
    nextCursor: null,
  });
  expect(
    await f.db.mediaIntent.findUniqueOrThrow({
      where: { mediaId_edition: { mediaId: f.episode.id, edition: "default" } },
    }),
  ).toEqual(before);
  expect(
    await f.db.mediaIntent.findUnique({
      where: { mediaId_edition: { mediaId: future.id, edition: "default" } },
    }),
  ).toBeNull();
  expect(await f.db.mediaRequest.count({ where: { mediaId: future.id } })).toBe(
    0,
  );
});

test("negative leaf declarations survive fresh root versions and future episodes without epoch renewal", async () => {
  const f = await setup();
  await f.db.mediaRequest.update({
    where: {
      userId_mediaId_edition: {
        userId: f.user.id,
        mediaId: f.episode.id,
        edition: "default",
      },
    },
    data: {
      direct: true,
      excluded: true,
      active: false,
      version: { increment: 1 },
    },
  });
  await f.db.mediaIntent.update({
    where: { mediaId_edition: { mediaId: f.episode.id, edition: "default" } },
    data: { automationEpoch: -1, monitoring: false },
  });
  const root = await f.db.mediaRequest.update({
    where: { id: f.root.id },
    data: { version: { increment: 1 } },
  });
  const future = await f.db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Future episode",
      parentId: f.series.id,
      seasonNumber: 1,
      episodeNumber: 2,
    },
  });
  await f.activity.expandMediaRequest({
    ...f.input,
    requestVersion: root.version,
  });
  expect(
    await f.db.mediaRequest.findUniqueOrThrow({
      where: {
        userId_mediaId_edition: {
          userId: f.user.id,
          mediaId: f.episode.id,
          edition: "default",
        },
      },
    }),
  ).toMatchObject({ direct: true, excluded: true, active: false });
  expect(
    await f.db.mediaIntent.findUniqueOrThrow({
      where: { mediaId_edition: { mediaId: f.episode.id, edition: "default" } },
    }),
  ).toMatchObject({ automationEpoch: -1, monitoring: false });
  expect(
    await f.db.mediaIntent.findUniqueOrThrow({
      where: { mediaId_edition: { mediaId: future.id, edition: "default" } },
    }),
  ).toMatchObject({
    automationEpoch: 0,
    desiredPresence: true,
    monitoring: true,
  });
  expect(
    await f.db.mediaRequest.findUniqueOrThrow({ where: { id: root.id } }),
  ).toMatchObject({
    version: root.version,
    includeFutureEpisodes: true,
    active: true,
  });
});

async function advanceRecoveryEpochForEpisode(
  db: ReturnType<typeof harness.database>,
  episodeId: string,
) {
  await db.mediaRuntimeState.update({
    where: { id: "singleton" },
    data: { recoveryEpoch: 1 },
  });
  await db.mediaIntent.update({
    where: { mediaId_edition: { mediaId: episodeId, edition: "default" } },
    data: { automationEpoch: 1 },
  });
}

test("old-root cancellation can remove inherited authority without downgrading a current direct leaf", async () => {
  const f = await setup();
  await advanceRecoveryEpochForEpisode(f.db, f.episode.id);
  await f.db.mediaRequest.update({
    where: {
      userId_mediaId_edition: {
        userId: f.user.id,
        mediaId: f.episode.id,
        edition: "default",
      },
    },
    data: { direct: true },
  });
  const cancelled = await f.db.mediaRequest.update({
    where: { id: f.root.id },
    data: {
      active: false,
      excluded: true,
      direct: false,
      version: { increment: 1 },
    },
  });
  await f.activity.expandMediaRequest({
    ...f.input,
    requestVersion: cancelled.version,
  });
  expect(
    await f.db.mediaIntent.findUniqueOrThrow({
      where: { mediaId_edition: { mediaId: f.episode.id, edition: "default" } },
    }),
  ).toMatchObject({ automationEpoch: 1, monitoring: true });
  expect(
    await f.db.requestCoverage.findUniqueOrThrow({
      where: {
        rootRequestId_mediaId: {
          rootRequestId: f.root.id,
          mediaId: f.episode.id,
        },
      },
    }),
  ).toMatchObject({ active: false });
});

test("a following series sponsors a real pack through an independently finished direct episode", async () => {
  const f = await followingCoverageFixture(harness);
  const ids = f.episodes.map((episode) => episode.id).sort();
  expect(
    await f.db.mediaRequest.count({
      where: {
        userId: f.user.id,
        mediaId: { in: ids },
        ...effectiveRequestWhere,
      },
    }),
  ).toBe(2);
  expect(
    await f.db.$transaction((tx) => householdRetentionState(tx, f.episode.id)),
  ).toMatchObject({ reason: "requester_still_following" });
  const attemptId = z.uuid().parse(await f.reserve());
  const attempt = await f.db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: attemptId },
  });
  expect(attempt).toMatchObject({
    state: "reserved",
    sponsorRequestId: f.finished.id,
  });
  expect([...attempt.mediaIds].sort()).toEqual(ids);
  expect(attempt.identityEvidence).toMatchObject({
    schemaVersion: 1,
    sponsorRequestId: f.finished.id,
    sponsorAuthority: {
      userId: f.user.id,
      actorId: f.user.id,
      serverMachineId: "fixture-server",
    },
  });
  expect(
    await f.db.acquisitionReservation.count({ where: { attemptId } }),
  ).toBe(2);
  expect(
    await f.db.requestCoverage.count({
      where: { rootRequestId: f.root.id, mediaId: { in: ids }, active: true },
    }),
  ).toBe(2);
  expect(
    await f.db.requestCoverage.count({
      where: { rootRequestId: f.finished.id },
    }),
  ).toBe(0);
  await expect(f.recheck(attemptId)).resolves.toMatchObject({
    schemaVersion: 1,
  });
  await expectFinishedDeclaration(f);
});

test.each(["root_drop", "root_cancel", "leaf_excluded", "restricted"] as const)(
  "following-parent acquisition retains its live boundary at %s",
  async (mode) => {
    const f = await followingCoverageFixture(harness);
    const attemptId = z.uuid().parse(await f.reserve());
    if (mode === "root_drop") await f.change(f.root.id, "drop");
    else if (mode === "restricted") {
      const user = await f.db.mediaUser.findUniqueOrThrow({
        where: { id: f.user.id },
      });
      await f.commands.restrictUser(f.owner, crypto.randomUUID(), user.id, {
        expectedVersion: user.version,
        restricted: true,
      });
    } else {
      const requestId = mode === "root_cancel" ? f.root.id : f.finished.id;
      const request = await f.db.mediaRequest.findUniqueOrThrow({
        where: { id: requestId },
      });
      await f.commands.cancelRequest(
        f.user,
        crypto.randomUUID(),
        requestId,
        request.version,
      );
    }
    // No paginated coverage cleanup is run: the live root and leaf masks decide now.
    expect(
      await f.db.requestCoverage.count({
        where: { rootRequestId: f.root.id, active: true },
      }),
    ).toBe(2);
    expect(
      await f.db.mediaRequest.count({
        where: { id: f.finished.id, ...effectiveRequestWhere },
      }),
    ).toBe(mode === "restricted" ? 1 : 0);
    await expect(f.recheck(attemptId)).rejects.toMatchObject({
      code:
        mode === "restricted"
          ? "requests_restricted"
          : "acquisition_sponsor_changed",
    });
    await expectFinishedDeclaration(f);
  },
);

async function expectFinishedDeclaration(
  f: Awaited<ReturnType<typeof followingCoverageFixture>>,
) {
  expect(
    await f.db.mediaRequest.findUniqueOrThrow({ where: { id: f.finished.id } }),
  ).toMatchObject({
    interestState: "finished",
    interestReleaseReason: "finished_manually",
    interestRevision: f.finished.interestRevision,
    interestReleasedAt: f.finished.interestReleasedAt,
    interestRenewedAt: f.finished.interestRenewedAt,
    lastMeaningfulProgressAt: f.finished.lastMeaningfulProgressAt,
  });
}

test("only-new requests claim episodes from their first day on, and undated ones", async () => {
  const base = await harness.fixture();
  const db = harness.database();
  const series = await db.mediaItem.create({
    data: { kind: "series", title: "Already seen" },
  });
  await createTestDefaultTarget(db, series.id, { automationEpoch: 0 });
  const root = await db.mediaRequest.create({
    data: {
      userId: base.user.id,
      mediaId: series.id,
      includeFutureEpisodes: true,
      newEpisodesFrom: new Date("2026-12-24T00:00:00.000Z"),
    },
  });
  const addEpisode = (episodeNumber: number, airDate: string | null) =>
    db.mediaItem.create({
      data: {
        kind: "episode",
        title: `Episode ${String(episodeNumber)}`,
        parentId: series.id,
        seasonNumber: 1,
        episodeNumber,
        airDate: airDate === null ? null : new Date(airDate),
      },
    });
  const expand = () =>
    createCoverageActivities({ db }).expandMediaRequest({
      requestId: root.id,
      requestVersion: root.version,
      operationId: crypto.randomUUID(),
      cursor: null,
    });
  const claimed = async () => {
    const claims = await db.mediaRequest.findMany({
      where: { userId: base.user.id, direct: false, active: true },
      select: { media: { select: { episodeNumber: true } } },
      orderBy: { media: { episodeNumber: "asc" } },
    });
    return claims.map((claim) => claim.media.episodeNumber);
  };

  await addEpisode(1, "2026-12-23");
  await expand();
  expect(await claimed()).toEqual([]);

  // The season arrives in the catalog after the first pass has completed.
  await addEpisode(2, "2026-12-24");
  const undated = await addEpisode(3, null);
  await expand();
  expect(await claimed()).toEqual([2, 3]);
  const current = await db.mediaRequest.findUniqueOrThrow({
    where: { id: root.id },
  });
  const leaves = await db.$transaction((tx) =>
    requestLeaves(tx, series, current),
  );
  expect(new Set(leaves.map((leaf) => leaf.episodeNumber))).toEqual(
    new Set([2, 3]),
  );

  await db.mediaItem.update({
    where: { id: undated.id },
    data: { airDate: new Date("2020-01-01") },
  });
  await expand();
  expect(await claimed()).toEqual([2]);
});
