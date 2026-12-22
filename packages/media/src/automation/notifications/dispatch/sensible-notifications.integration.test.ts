import { afterAll, beforeEach, expect, test } from "vitest";
import { rm } from "node:fs/promises";
import { automationTestHarness } from "#testing/automation.ts";
import { verifiedPublicationFixture } from "#automation/publication-proof/verified.test-fixture.ts";
import { grantTestRequesterAccess } from "#testing/authority.ts";
import {
  queueLifecycleNotifications,
  queuePublicationNotifications,
} from "#automation/notifications/events.ts";
import { emitRequestStalledNotification } from "./stalled.ts";
import { queueSharedPublication } from "#automation/notifications/shared.ts";
import { createNotificationActivities } from "#automation/notifications.ts";
import {
  createMediaIssue,
  updateMediaIssue,
} from "#infrastructure/issues/service.ts";
import { PrismaMediaApplication } from "#infrastructure/media-service.ts";
import { PrismaNotificationApplication } from "#infrastructure/notification-service.ts";
import { readNotificationList } from "#infrastructure/notifications/list.ts";
import { unreadCount } from "#client/notifications/model.ts";
import { SUBTITLE_BATCH_WINDOW_MS } from "./subtitle-batch.ts";

const { database, context, cipher } = automationTestHarness();
const directories: string[] = [];

beforeEach(async () => {
  await database().mediaRuntimeState.update({
    where: { id: "singleton" },
    data: { mode: "active", recoveryEpoch: 0 },
  });
});

afterAll(async () => {
  for (const directory of directories) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function createUser(input: {
  displayName: string;
  role: "owner" | "member";
  email?: string;
  preference?: {
    inAppEnabled?: boolean;
    emailEnabled?: boolean;
    subtitlesReady?: boolean;
    issues?: boolean;
    requestStalled?: boolean;
    newRequests?: boolean;
  };
}) {
  const db = database();
  return db.mediaUser.create({
    data: {
      plexAccountId: crypto.randomUUID(),
      displayName: input.displayName,
      role: input.role,
      ...(input.email === undefined
        ? {}
        : { email: input.email, emailVerifiedAt: new Date() }),
      ...(input.preference === undefined
        ? {}
        : { notificationPreference: { create: input.preference } }),
    },
  });
}

test("8 episodes of a season completing subtitles_ready within 60s coalesce into 1 notification", async () => {
  const db = database();
  const user = await createUser({
    displayName: "Batch Watcher",
    role: "member",
    email: "batch@example.com",
    preference: {
      emailEnabled: true,
      inAppEnabled: true,
      subtitlesReady: true,
    },
  });
  const series = await db.mediaItem.create({
    data: {
      kind: "series",
      title: "The Bear",
      tmdbId: Math.floor(Math.random() * 1_000_000) + 10_000,
    },
  });
  const season = await db.mediaItem.create({
    data: {
      kind: "season",
      title: "Season 1",
      parentId: series.id,
      seasonNumber: 1,
    },
  });
  const start = new Date("2026-12-21T12:00:00.000Z");

  for (let episodeNum = 1; episodeNum <= 8; episodeNum++) {
    const episode = await db.mediaItem.create({
      data: {
        kind: "episode",
        title: `Episode ${String(episodeNum)}`,
        parentId: season.id,
        seasonNumber: 1,
        episodeNumber: episodeNum,
        availability: "available",
        intents: { create: { generation: 1, automationEpoch: 0 } },
        requests: {
          create: { userId: user.id, subtitleLanguages: ["en"] },
        },
      },
    });
    const asset = await db.libraryAsset.create({
      data: {
        path: `/library/the-bear-s01e0${String(episodeNum)}-${episode.id}.mkv`,
        sizeBytes: 100,
        checksum: "a".repeat(64),
        owned: true,
        ownershipEpoch: 0,
        state: "published",
        plexPublishedAt: start,
        properties: {},
        coverage: { create: { mediaId: episode.id, current: true } },
      },
    });
    const subtitle = await db.subtitleAsset.create({
      data: {
        assetId: asset.id,
        language: "en",
        providerId: "opensubtitles",
        state: "installed",
        qualityStatus: "accepted",
        storageKind: "sidecar",
        ownershipEpoch: 0,
        videoChecksum: asset.checksum,
        videoVersion: asset.version,
        checksum: "b".repeat(64),
        provenance: {},
        matchingEvidence: {},
      },
    });
    await db.$transaction((tx) =>
      queueLifecycleNotifications(tx, {
        key: `subtitle-installed:${subtitle.id}:0`,
        kind: "subtitles_ready",
        epoch: 0,
        now: new Date(start.getTime() + (episodeNum - 1) * 5000),
        items: [
          {
            mediaId: episode.id,
            generation: 1,
            assetId: asset.id,
            assetVersion: 0,
            assetChecksum: asset.checksum ?? "",
            subtitleId: subtitle.id,
            language: "en",
          },
        ],
      }),
    );
  }

  const emailDeliveries = await db.notificationDelivery.findMany({
    where: {
      userId: user.id,
      channel: "email",
      event: { kind: "subtitles_ready" },
    },
    include: { event: true },
  });
  const inAppDeliveries = await db.notificationDelivery.findMany({
    where: {
      userId: user.id,
      channel: "in_app",
      event: { kind: "subtitles_ready" },
    },
  });
  expect(emailDeliveries).toHaveLength(1);
  expect(inAppDeliveries).toHaveLength(1);
  expect(inAppDeliveries[0]).toMatchObject({
    state: "accepted",
    readAt: null,
    title: "The Bear Season 1 has requested subtitles ready (8 episodes)",
    body: "Episodes: E01, E02, E03, E04, E05, E06, E07, E08",
    href: `/media/${series.id}`,
  });

  const outbox = await db.outboxCommand.findFirstOrThrow({
    where: {
      kind: "deliver_notification",
      operation: { targetId: emailDeliveries[0]?.id ?? "" },
    },
  });
  expect(outbox.availableAt.getTime()).toBe(
    start.getTime() + SUBTITLE_BATCH_WINDOW_MS,
  );

  // Episode arriving after the 60s window opens a fresh batch.
  const ep9 = await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Episode 9",
      parentId: season.id,
      seasonNumber: 1,
      episodeNumber: 9,
      availability: "available",
      intents: { create: { generation: 1, automationEpoch: 0 } },
      requests: { create: { userId: user.id, subtitleLanguages: ["en"] } },
    },
  });
  const asset9 = await db.libraryAsset.create({
    data: {
      path: `/library/the-bear-s01e09-${ep9.id}.mkv`,
      sizeBytes: 100,
      checksum: "c".repeat(64),
      owned: true,
      ownershipEpoch: 0,
      state: "published",
      plexPublishedAt: start,
      properties: {},
      coverage: { create: { mediaId: ep9.id, current: true } },
    },
  });
  const sub9 = await db.subtitleAsset.create({
    data: {
      assetId: asset9.id,
      language: "en",
      providerId: "opensubtitles",
      state: "installed",
      qualityStatus: "accepted",
      storageKind: "sidecar",
      ownershipEpoch: 0,
      videoChecksum: asset9.checksum,
      videoVersion: asset9.version,
      checksum: "d".repeat(64),
      provenance: {},
      matchingEvidence: {},
    },
  });
  await db.$transaction((tx) =>
    queueLifecycleNotifications(tx, {
      key: `subtitle-installed:${sub9.id}:0`,
      kind: "subtitles_ready",
      epoch: 0,
      now: new Date(start.getTime() + SUBTITLE_BATCH_WINDOW_MS + 5000),
      items: [
        {
          mediaId: ep9.id,
          generation: 1,
          assetId: asset9.id,
          assetVersion: 0,
          assetChecksum: asset9.checksum ?? "",
          subtitleId: sub9.id,
          language: "en",
        },
      ],
    }),
  );
  expect(
    await db.notificationDelivery.count({
      where: {
        userId: user.id,
        channel: "email",
        event: { kind: "subtitles_ready" },
      },
    }),
  ).toBe(2);
});

test("in_app bell populates without email/Discord and supports mark-read and mark-all-read", async () => {
  const db = database();
  const member = await createUser({
    displayName: "Bell Member",
    role: "member",
  });
  const mutedMember = await createUser({
    displayName: "Muted Member",
    role: "member",
    preference: { inAppEnabled: false },
  });
  const movie = await db.mediaItem.create({
    data: {
      kind: "movie",
      title: "Arrival",
      availability: "available",
      intents: { create: { generation: 1, automationEpoch: 0 } },
      requests: {
        create: [{ userId: member.id }, { userId: mutedMember.id }],
      },
    },
  });
  await db.$transaction(async (tx) => {
    await queueLifecycleNotifications(tx, {
      key: `inapp-ready:${movie.id}`,
      kind: "media_available",
      epoch: 0,
      items: [{ mediaId: movie.id, generation: 1 }],
    });
    await emitRequestStalledNotification(tx, {
      mediaId: movie.id,
      reason: "stalled",
      attemptId: crypto.randomUUID(),
      epoch: 0,
    });
  });

  // Muted member gets 0 in-app rows.
  expect(await readNotificationList(db, mutedMember)).toHaveLength(0);

  // Default member (no preference row!) gets 2 unread in-app rows and 0 email rows.
  const initial = await readNotificationList(db, member);
  expect(initial).toHaveLength(2);
  expect(initial.every((row) => row.channel === "in_app")).toBe(true);
  expect(initial.every((row) => row.state === "accepted")).toBe(true);
  expect(initial.every((row) => row.readAt === null)).toBe(true);
  expect(unreadCount(initial)).toBe(2);

  const service = new PrismaNotificationApplication(db, cipher, null, {
    publicOrigin: "https://media.fixture",
  });
  const first = initial[0];
  if (first === undefined) throw new Error("Expected first notification");
  await service.acknowledgeRead(
    member,
    crypto.randomUUID(),
    first.id,
    first.version,
  );
  const afterOne = await readNotificationList(db, member);
  expect(unreadCount(afterOne)).toBe(1);

  await service.acknowledgeAllRead(member, crypto.randomUUID());
  const afterMarkAll = await readNotificationList(db, member);
  expect(unreadCount(afterMarkAll)).toBe(0);
  expect(afterMarkAll.every((row) => row.readAt !== null)).toBe(true);
});

test("issue_reported notifies owners and issue_updated/issue_resolved notify reporter (never self)", async () => {
  const db = database();
  const owner = await createUser({
    displayName: "Issue Owner",
    role: "owner",
    email: "owner-issues@example.com",
    preference: { emailEnabled: true, issues: true },
  });
  const quietOwner = await createUser({
    displayName: "Quiet Owner",
    role: "owner",
    email: "quiet-owner@example.com",
    preference: { emailEnabled: true, issues: false },
  });
  const reporter = await createUser({
    displayName: "Issue Reporter",
    role: "member",
    email: "reporter@example.com",
    preference: { emailEnabled: true, issues: true },
  });
  const movie = await db.mediaItem.create({
    data: {
      kind: "movie",
      title: "Dune: Part Two",
      availability: "available",
      intents: { create: { generation: 1, automationEpoch: 0 } },
    },
  });

  const issue = await createMediaIssue(db, {
    actor: reporter,
    mediaId: movie.id,
    request: {
      category: "subtitles",
      description: "English subtitles drift by two seconds",
    },
  });

  const ownerDeliveries = await db.notificationDelivery.findMany({
    where: { userId: owner.id, event: { kind: "issue_reported" } },
  });
  expect(ownerDeliveries.map((d) => d.channel).sort()).toEqual([
    "email",
    "in_app",
  ]);
  const ownerInApp = ownerDeliveries.find((d) => d.channel === "in_app");
  expect(ownerInApp).toMatchObject({
    href: "/manage/issues",
    state: "accepted",
    readAt: null,
  });
  expect(
    await db.notificationDelivery.count({
      where: { userId: quietOwner.id, event: { kind: "issue_reported" } },
    }),
  ).toBe(0);

  const ownerEmail = ownerDeliveries.find((d) => d.channel === "email");
  if (ownerEmail === undefined) throw new Error("Missing owner email");
  const sent: { subject: string; text: string }[] = [];
  const activities = createNotificationActivities({
    ...context(),
    notify: async (message) => {
      sent.push({ subject: message.subject, text: message.text });
      return { receipt: `fixture:${crypto.randomUUID()}` };
    },
  });
  const ownerOp = await db.operation.findFirstOrThrow({
    where: { kind: "deliver_notification", targetId: ownerEmail.id },
  });
  expect(
    await activities.deliverMediaNotification({
      operationId: ownerOp.id,
      notificationId: ownerEmail.id,
    }),
  ).toMatchObject({ status: "accepted" });
  expect(sent[0]?.text).toContain("/manage/issues");

  await updateMediaIssue(db, {
    actor: owner,
    issueId: issue.id,
    request: {
      state: "resolved",
      resolutionSummary: "Replaced with synced English SRT",
    },
  });

  const reporterDeliveries = await db.notificationDelivery.findMany({
    where: { userId: reporter.id, event: { kind: "issue_resolved" } },
  });
  expect(reporterDeliveries.map((d) => d.channel).sort()).toEqual([
    "email",
    "in_app",
  ]);
  const reporterInApp = reporterDeliveries.find((d) => d.channel === "in_app");
  expect(reporterInApp).toMatchObject({
    href: "/issues",
    state: "accepted",
    readAt: null,
  });
  expect(reporterInApp?.body).toContain("Replaced with synced English SRT");

  const reporterEmail = reporterDeliveries.find((d) => d.channel === "email");
  if (reporterEmail === undefined) throw new Error("Missing reporter email");
  const reporterOp = await db.operation.findFirstOrThrow({
    where: { kind: "deliver_notification", targetId: reporterEmail.id },
  });
  expect(
    await activities.deliverMediaNotification({
      operationId: reporterOp.id,
      notificationId: reporterEmail.id,
    }),
  ).toMatchObject({ status: "accepted" });
  expect(sent[1]?.text).toContain("/issues");

  // Reporter updating/reopening their own issue does not self-notify.
  await updateMediaIssue(db, {
    actor: reporter,
    issueId: issue.id,
    request: { state: "open", note: "Still slightly off in act 3" },
  });
  expect(
    await db.notificationDelivery.count({
      where: { userId: reporter.id, event: { kind: "issue_updated" } },
    }),
  ).toBe(0);
});

test("new_request notifies only owners who opted into newRequests", async () => {
  const db = database();
  const defaultOwner = await createUser({
    displayName: "Default Owner",
    role: "owner",
    email: "default-owner@example.com",
    preference: { emailEnabled: true },
  });
  const optInOwner = await createUser({
    displayName: "Opt-in Owner",
    role: "owner",
    email: "optin-owner@example.com",
    preference: { emailEnabled: true, newRequests: true },
  });
  const member = await createUser({
    displayName: "Requesting Member",
    role: "member",
  });
  await grantTestRequesterAccess(db, member.id, "fixture-server");
  const movie = await db.mediaItem.create({
    data: {
      kind: "movie",
      title: "Parasite",
      tmdbId: Math.floor(Math.random() * 1_000_000) + 20_000,
    },
  });
  const app = new PrismaMediaApplication(db, {
    keepDays: 7,
    serverMachineId: "fixture-server",
    movieSectionId: "1",
  });
  await app.createRequest(member, crypto.randomUUID(), {
    mediaId: movie.id,
    subtitleLanguages: [],
    includeSpecials: false,
  });

  expect(
    await db.notificationDelivery.count({
      where: { userId: defaultOwner.id, event: { kind: "new_request" } },
    }),
  ).toBe(0);
  const optInDeliveries = await db.notificationDelivery.findMany({
    where: { userId: optInOwner.id, event: { kind: "new_request" } },
  });
  expect(optInDeliveries.map((d) => d.channel).sort()).toEqual([
    "email",
    "in_app",
  ]);
  expect(optInDeliveries.find((d) => d.channel === "in_app")).toMatchObject({
    href: `/media/${movie.id}`,
    title: "Requesting Member requested Parasite",
  });
});

test("movie publication emits discord_shared for media_available and media_upgraded when enabled", async () => {
  const db = database();
  const produced = await verifiedPublicationFixture(db, context());
  directories.push(produced.files.directory);
  await db.mediaIntent.update({
    where: {
      mediaId_edition: { mediaId: produced.files.media.id, edition: "default" },
    },
    data: { automationEpoch: 0 },
  });
  await db.mediaUser.update({
    where: { id: produced.files.user.id },
    data: { role: "owner" },
  });
  const intent = await db.mediaIntent.findUniqueOrThrow({
    where: {
      mediaId_edition: { mediaId: produced.files.media.id, edition: "default" },
    },
  });
  const predecessor = await db.libraryAsset.create({
    data: {
      path: `/rollback/movie-upgrade-${produced.files.media.id}.mkv`,
      sizeBytes: 50,
      checksum: "e".repeat(64),
      owned: true,
      state: "superseded",
      plexPublishedAt: new Date(),
      supersededByAssetId: produced.asset.id,
      properties: {},
      coverage: {
        create: { mediaId: produced.files.media.id, current: false },
      },
    },
  });
  const op = await db.operation.create({
    data: {
      kind: "reconcile_media",
      targetId: produced.files.media.id,
      payload: { mediaId: produced.files.media.id },
    },
  });
  const claim = await db.mediaRequest.findFirstOrThrow({
    where: { mediaId: produced.files.media.id },
  });
  const attempt = await db.acquisitionAttempt.create({
    data: {
      releaseId: produced.published.attempt.releaseId,
      sponsorRequestId: claim.id,
      mediaIds: [produced.files.media.id],
      generations: { [produced.files.media.id]: intent.generation },
      state: "publishing",
      operationId: op.id,
      recoveryEpoch: 0,
      filePlan: [
        {
          assetId: produced.asset.id,
          mediaIds: [produced.files.media.id],
          generations: { [produced.files.media.id]: intent.generation },
          checksum: produced.asset.checksum,
          previousAssetId: predecessor.id,
        },
      ],
    },
  });
  const settingsNoUpgrades = {
    enabled: true,
    upgrades: false,
    available: true,
    channelId: "channel-movies",
  };
  const settingsWithUpgrades = { ...settingsNoUpgrades, upgrades: true };
  await db.$transaction(async (tx) => {
    await queuePublicationNotifications(tx, attempt.id);
    await queueSharedPublication(tx, attempt.id, settingsNoUpgrades);
    expect(
      await tx.notificationDelivery.count({
        where: {
          channel: "discord_shared",
          event: {
            dedupeKey: { startsWith: `shared:${attempt.id}:media_upgraded:` },
          },
        },
      }),
    ).toBe(0);
    await queueSharedPublication(tx, attempt.id, settingsWithUpgrades);
  });

  const shared = await db.notificationDelivery.findFirstOrThrow({
    where: {
      channel: "discord_shared",
      event: {
        dedupeKey: { startsWith: `shared:${attempt.id}:media_upgraded:` },
      },
    },
  });
  const delivered: { subject: string; text: string }[] = [];
  expect(
    await createNotificationActivities({
      ...context(),
      sharedAnnouncements: async () => settingsWithUpgrades,
      notify: async (message) => {
        delivered.push({ subject: message.subject, text: message.text });
        return { receipt: "discord:movies:upgrade" };
      },
    }).deliverMediaNotification({
      operationId: op.id,
      notificationId: shared.id,
    }),
  ).toMatchObject({ status: "accepted" });
  expect(delivered[0]).toMatchObject({
    subject: "Plex library upgrades",
  });
  expect(delivered[0]?.text).toContain(produced.files.media.title);
});

test("request_stalled notifies owner and affected requester once and respects requestStalled opt-out", async () => {
  const db = database();
  const owner = await createUser({
    displayName: "Stall Owner",
    role: "owner",
    email: "stall-owner@example.com",
    preference: { emailEnabled: true, requestStalled: true },
  });
  const requester = await createUser({
    displayName: "Waiting Member",
    role: "member",
    email: "waiting-member@example.com",
    preference: { emailEnabled: true, requestStalled: true },
  });
  const optedOut = await createUser({
    displayName: "Quiet Member",
    role: "member",
    email: "quiet-member@example.com",
    preference: { emailEnabled: true, requestStalled: false },
  });
  const movie = await db.mediaItem.create({
    data: {
      kind: "movie",
      title: "Anora",
      availability: "downloading",
      intents: { create: { generation: 1, automationEpoch: 0 } },
      requests: {
        create: [{ userId: requester.id }, { userId: optedOut.id }],
      },
    },
  });
  const attemptId = crypto.randomUUID();
  for (let repeat = 0; repeat < 2; repeat++) {
    await db.$transaction((tx) =>
      emitRequestStalledNotification(tx, {
        mediaId: movie.id,
        reason: "stalled",
        attemptId,
        epoch: 0,
      }),
    );
  }
  expect(
    await db.notificationDelivery.count({
      where: { userId: optedOut.id, event: { kind: "request_stalled" } },
    }),
  ).toBe(0);
  for (const recipient of [owner, requester]) {
    const rows = await db.notificationDelivery.findMany({
      where: { userId: recipient.id, event: { kind: "request_stalled" } },
    });
    expect(rows.map((r) => r.channel).sort()).toEqual(["email", "in_app"]);
    expect(rows.find((r) => r.channel === "in_app")).toMatchObject({
      title: "Anora download is stalled",
      href: `/media/${movie.id}`,
    });
  }
});
