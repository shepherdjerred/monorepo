import { expect, test, vi } from "vitest";
import { createNotificationActivities } from "#automation/notifications.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { readStuckRequests } from "#infrastructure/stuck-requests/read.ts";
import { noticeStuckRequests } from "./stuck-notice.ts";

const harness = automationTestHarness();
const now = new Date("2026-12-24T20:00:00.000Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);

/** A series someone asked for, its episodes tried and given up on. */
async function series(episodes: number, asked = daysAgo(2)) {
  const db = harness.database();
  const owner =
    (await db.mediaUser.findFirst({ where: { role: "owner" } })) ??
    (await db.mediaUser.create({
      data: {
        plexAccountId: crypto.randomUUID(),
        displayName: "Owner",
        role: "owner",
      },
    }));
  const root = await db.mediaItem.create({
    data: { kind: "series", title: "Sherlock" },
  });
  const ids: string[] = [];
  for (let episode = 1; episode <= episodes; episode++) {
    const item = await db.mediaItem.create({
      data: {
        kind: "episode",
        title: `Episode ${String(episode)}`,
        parentId: root.id,
        seasonNumber: 1,
        episodeNumber: episode,
        airDate: new Date("2010-07-25"),
      },
    });
    await db.mediaIntent.create({
      data: { mediaId: item.id, desiredPresence: true, monitoring: true },
    });
    await db.mediaRequest.create({
      data: { userId: owner.id, mediaId: item.id, interestRenewedAt: asked },
    });
    await db.operation.create({
      data: {
        kind: "reconcile_media",
        targetId: item.id,
        payload: {},
        status: "completed",
        result: { reason: "no_acceptable_release" },
      },
    });
    ids.push(item.id);
  }
  return { root, ids, owner };
}

function notices(mediaId: string) {
  return harness.database().notificationDelivery.findMany({
    where: { event: { mediaId }, channel: "in_app" },
  });
}

const notify = () =>
  noticeStuckRequests({ db: harness.database(), now: () => now });

function stuckAmong(ids: string[]) {
  return harness
    .database()
    .$transaction((tx) => readStuckRequests(tx, now, ids));
}

test("a series that never found a download tells the owner once, and why", async () => {
  const { root, ids } = await series(12);

  await notify();
  await notify();

  const sent = await notices(root.id);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    title: "Sherlock is stuck",
    body: expect.stringContaining("fits its quality profile"),
  });
  const stuck = await stuckAmong(ids);
  expect(stuck.size).toBe(12);
});

test("the owner also gets it by email, though it is about a whole series", async () => {
  const { root, owner } = await series(2);
  const db = harness.database();
  await db.mediaUser.update({
    where: { id: owner.id },
    data: { email: "owner@example.com", emailVerifiedAt: now },
  });
  await db.notificationPreference.upsert({
    where: { userId: owner.id },
    create: { userId: owner.id, emailEnabled: true },
    update: { emailEnabled: true },
  });
  await notify();
  const email = await db.notificationDelivery.findFirstOrThrow({
    where: { event: { mediaId: root.id }, channel: "email" },
  });
  const context = harness.context();
  const send = vi.fn<typeof context.notify>(() =>
    Promise.resolve({ receipt: "accepted-1" }),
  );
  context.notify = send;

  await createNotificationActivities(context).deliverMediaNotification({
    operationId: crypto.randomUUID(),
    notificationId: email.id,
  });

  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]?.[0]).toMatchObject({
    channel: "email",
    subject: "Media: Sherlock is stuck",
  });
});

test("another episode getting stuck is news again", async () => {
  const { root, ids, owner } = await series(1);
  await notify();
  const db = harness.database();
  const later = await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Episode 2",
      parentId: root.id,
      seasonNumber: 1,
      episodeNumber: 2,
      airDate: daysAgo(3),
    },
  });
  await db.mediaIntent.create({ data: { mediaId: later.id } });
  await db.mediaRequest.create({
    data: {
      userId: owner.id,
      mediaId: later.id,
      interestRenewedAt: daysAgo(2),
    },
  });
  expect(await stuckAmong([...ids, later.id])).toEqual(
    new Map([
      [
        ids[0],
        { reason: "no_acceptable_release", since: daysAgo(2).toISOString() },
      ],
      [later.id, { reason: "not_started", since: daysAgo(2).toISOString() }],
    ]),
  );
  await notify();
  expect(await notices(root.id)).toHaveLength(2);
});

test.each([
  { why: "asked for today", change: { request: daysAgo(0) } },
  { why: "not out yet", change: { airDate: daysAgo(-3) } },
  { why: "already here", change: { availability: "available" as const } },
  { why: "only handed over", change: { origin: "handover" } },
])("a title is not stuck when it is $why", async ({ change }) => {
  const { ids } = await series(1);
  const db = harness.database();
  const where = { mediaId: { in: ids } };
  if (change.request !== undefined)
    await db.mediaRequest.updateMany({
      where,
      data: { interestRenewedAt: change.request },
    });
  if (change.origin !== undefined)
    await db.mediaRequest.updateMany({
      where,
      data: { origin: change.origin },
    });
  if (change.airDate !== undefined)
    await db.mediaItem.updateMany({
      where: { id: { in: ids } },
      data: { airDate: change.airDate },
    });
  if (change.availability !== undefined)
    await db.mediaIntent.updateMany({
      where,
      data: { availability: change.availability },
    });
  expect(await stuckAmong(ids)).toEqual(new Map());
});

test("a film waits for its home release", async () => {
  const db = harness.database();
  const { owner } = await series(0);
  const film = await db.mediaItem.create({
    data: { kind: "movie", title: "New film", year: 2026 },
  });
  await db.mediaIntent.create({ data: { mediaId: film.id } });
  await db.mediaRequest.create({
    data: { userId: owner.id, mediaId: film.id, interestRenewedAt: daysAgo(9) },
  });
  const release = (kind: string, date: string) =>
    db.mediaReleaseDate.create({
      data: {
        id: crypto.randomUUID(),
        mediaId: film.id,
        region: "US",
        kind,
        date,
        precision: "day",
        observedAt: now,
      },
    });
  await release("theatrical", "2026-11-01");
  expect(await stuckAmong([film.id])).toEqual(new Map());
  await release("digital", "2026-12-20");
  const stuck = await stuckAmong([film.id]);
  expect(stuck.has(film.id)).toBe(true);
});

/** A finished download of these titles whose import ended a while ago. */
async function download(
  ids: string[],
  ended: Date,
  status: "reconciling" | "running",
  retry?: "reconciling" | "running",
) {
  const db = harness.database();
  const operation = await db.operation.create({
    data: {
      kind: "reconcile_media",
      targetId: ids[0] ?? "",
      payload: {},
      status,
      result: { reason: "coordinate_unmapped" },
    },
  });
  await db.$executeRaw`UPDATE "Operation" SET "updatedAt" = ${ended} WHERE id = ${operation.id}`;
  const again =
    retry === undefined
      ? null
      : await db.operation.create({
          data: {
            kind: "reconcile_media",
            targetId: ids[0] ?? "",
            payload: {},
            status: retry,
            result: { reason: "coordinate_unmapped" },
          },
        });
  const release = await db.releaseCandidate.create({
    data: {
      providerId: "fixture",
      providerReleaseId: crypto.randomUUID(),
      title: "Sherlock S01",
      mediaIds: ids,
      attributes: {},
      evaluation: {},
    },
  });
  await db.mediaIntent.updateMany({
    where: { mediaId: { in: ids } },
    data: { availability: "downloading" },
  });
  await db.acquisitionAttempt.create({
    data: {
      releaseId: release.id,
      mediaIds: ids,
      generations: {},
      state: "downloading",
      operationId: operation.id,
      coordinatorOperationId: again?.id ?? operation.id,
      reservations: {
        create: ids.map((mediaId) => ({ mediaId, generation: 1 })),
      },
    },
  });
}

test("a download whose import stopped a day ago is stuck, and says why", async () => {
  const { root, ids } = await series(3);
  await download(ids, daysAgo(2), "reconciling");
  const stuck = await stuckAmong(ids);
  expect(stuck.size).toBe(3);
  await notify();
  expect(await notices(root.id)).toMatchObject([
    { body: expect.stringContaining("the catalog does not know") },
  ]);
});

test.each([
  { why: "stopped today", ended: daysAgo(0), status: "reconciling" as const },
  { why: "is still going", ended: daysAgo(2), status: "running" as const },
])(
  "a download is not stuck when its import $why",
  async ({ ended, status }) => {
    const { ids } = await series(1);
    await download(ids, ended, status);
    expect(await stuckAmong(ids)).toEqual(new Map());
  },
);

test("a retry that stops again does not start the day over", async () => {
  const { ids } = await series(1);
  await download(ids, daysAgo(2), "reconciling", "reconciling");
  const stuck = await stuckAmong(ids);
  expect(stuck.size).toBe(1);
});

test("a download is not stuck while a retry of its import runs", async () => {
  const { ids } = await series(1);
  await download(ids, daysAgo(2), "reconciling", "running");
  expect(await stuckAmong(ids)).toEqual(new Map());
});

test("scoped stuck-request reads ignore unrelated stopped imports and short-circuit on empty ids", async () => {
  const { ids: stoppedIds } = await series(1);
  const { ids: wantedIds } = await series(1);
  await download(stoppedIds, daysAgo(2), "reconciling");

  expect(await stuckAmong([])).toEqual(new Map());
  const onlyWanted = await stuckAmong(wantedIds);
  expect([...onlyWanted.keys()]).toEqual(wantedIds);
  expect(onlyWanted.get(wantedIds[0] ?? "")?.reason).toBe(
    "no_acceptable_release",
  );
});
