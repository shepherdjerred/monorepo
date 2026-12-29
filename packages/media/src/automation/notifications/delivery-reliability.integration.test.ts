import { afterAll, expect, test } from "vitest";
import { rm } from "node:fs/promises";
import type { Prisma } from "#generated/prisma/client.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { verifiedPublicationFixture } from "#automation/publication-proof/verified.test-fixture.ts";
import { createNotificationActivities } from "#automation/notifications.ts";
import { IntegrationError } from "#integrations/http.ts";
import { queueLifecycleNotifications } from "./events.ts";
import { queueIntervention } from "./interventions.ts";
import { INTERVENTION_BATCH_WINDOW_MS } from "./intervention-policy.ts";
import { INTERVENTION_COOLDOWN_MS } from "./dispatch/in-app.ts";
import { composeMessage, deliveryInclude } from "./message.ts";
import { legacyRecoveryEpoch } from "#shared/legacy-markers.ts";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import guides from "#domain/quality-guide/guide-fixture.json";
import { managedRequestPlayback } from "#infrastructure/quality-guide/request-playback.ts";

const { database, context, fixture } = automationTestHarness();
const directories: string[] = [];

afterAll(async () => {
  for (const directory of directories) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function createOwner(options?: {
  email?: string | null;
  verified?: boolean;
  discordId?: string | null;
  discordEnabled?: boolean;
  restricted?: boolean;
}) {
  const db = database();
  return db.mediaUser.create({
    data: {
      plexAccountId: crypto.randomUUID(),
      displayName: "Storm Owner",
      role: "owner",
      restricted: options?.restricted ?? false,
      email:
        options?.email === undefined
          ? `owner-${crypto.randomUUID()}@example.test`
          : options.email,
      emailVerifiedAt: options?.verified === false ? null : new Date(),
      discordId: options?.discordId ?? null,
      notificationPreference: {
        create: {
          emailEnabled: true,
          discordEnabled: options?.discordEnabled ?? false,
        },
      },
    },
  });
}

test("non-acquisition automatic operations are gated on needsOwnerReview and coalesce bursts with 6h cooldown", async () => {
  const db = database();
  await db.mediaUser.updateMany({
    where: { role: "owner" },
    data: { role: "member" },
  });
  const owner = await createOwner({
    discordId: "9".repeat(18),
    discordEnabled: true,
  });
  const movies = await Promise.all(
    Array.from({ length: 5 }, (_, index) =>
      db.mediaItem.create({
        data: {
          kind: "movie",
          title: `Storm Film ${String(index)}`,
          intents: { create: { generation: 1 } },
        },
      }),
    ),
  );
  const start = new Date("2026-12-22T10:00:00.000Z");

  const runOp = async (input: {
    kind: string;
    mediaId: string;
    status: "failed" | "reconciling";
    reason: string | null;
    at: Date;
  }) => {
    const op = await db.operation.create({
      data: {
        kind: input.kind,
        targetId: input.mediaId,
        status: input.status,
        result: { reason: input.reason },
        payload: { mediaId: input.mediaId, generation: 1 },
      },
    });
    await db.$transaction((tx) => queueIntervention(tx, op.id, input.at));
    return op;
  };

  // Non-acquisition automatic operations with non-review reasons never page the owner.
  for (const kind of ["retain_media", "cleanup_upgrade", "acquire_subtitles"]) {
    await runOp({
      kind,
      mediaId: movies[0]?.id ?? "",
      status: "reconciling",
      reason: "plex_unavailable",
      at: start,
    });
  }
  expect(
    await db.notificationDelivery.count({ where: { userId: owner.id } }),
  ).toBe(0);

  // Three distinct movies hitting (retain_media, storage_requires_review) within 5 minutes
  // coalesce into ONE ApplicationEvent, ONE in_app row, ONE email, and ONE discord delivery.
  for (let index = 0; index < 3; index++) {
    await runOp({
      kind: "retain_media",
      mediaId: movies[index]?.id ?? "",
      status: "reconciling",
      reason: "storage_requires_review",
      at: new Date(start.getTime() + index * 30_000),
    });
  }
  const firstBatchEmails = await db.notificationDelivery.findMany({
    where: { userId: owner.id, channel: "email" },
    include: { event: true },
  });
  expect(firstBatchEmails).toHaveLength(1);
  expect(
    await db.notificationDelivery.count({
      where: { userId: owner.id, channel: "discord" },
    }),
  ).toBe(1);
  expect(
    await db.notificationDelivery.count({
      where: { userId: owner.id, channel: "in_app" },
    }),
  ).toBe(1);
  expect(firstBatchEmails[0]?.event.payload).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({ mediaId: movies[0]?.id }),
      expect.objectContaining({ mediaId: movies[1]?.id }),
      expect.objectContaining({ mediaId: movies[2]?.id }),
    ]),
  });
  const outbox = await db.outboxCommand.findFirstOrThrow({
    where: {
      kind: "deliver_notification",
      operation: { targetId: firstBatchEmails[0]?.id ?? "" },
    },
  });
  expect(outbox.availableAt.getTime()).toBe(
    start.getTime() + INTERVENTION_BATCH_WINDOW_MS,
  );

  // A 4th movie failing with the same reason after the 5-min window (but within 6h cooldown)
  // records in_app in Media without enqueueing another email or Discord message.
  await runOp({
    kind: "retain_media",
    mediaId: movies[3]?.id ?? "",
    status: "reconciling",
    reason: "storage_requires_review",
    at: new Date(start.getTime() + 10 * 60_000),
  });
  expect(
    await db.notificationDelivery.count({
      where: { userId: owner.id, channel: "in_app" },
    }),
  ).toBe(2);
  expect(
    await db.notificationDelivery.count({
      where: { userId: owner.id, channel: "email" },
    }),
  ).toBe(1);
  expect(
    await db.notificationDelivery.count({
      where: { userId: owner.id, channel: "discord" },
    }),
  ).toBe(1);

  // After the 6-hour cooldown expires, a new failure with the same reason emails again.
  await runOp({
    kind: "retain_media",
    mediaId: movies[4]?.id ?? "",
    status: "reconciling",
    reason: "storage_requires_review",
    at: new Date(start.getTime() + INTERVENTION_COOLDOWN_MS + 60_000),
  });
  expect(
    await db.notificationDelivery.count({
      where: { userId: owner.id, channel: "email" },
    }),
  ).toBe(2);
});

test("queueLifecycleNotifications gates external channels on !restricted, verified email, and linked Discord", async () => {
  const db = database();
  const movie = await db.mediaItem.create({
    data: {
      kind: "movie",
      title: "Gated Film",
      availability: "available",
      intents: { create: { generation: 1 } },
    },
  });
  const [unverified, unlinked, restricted, ready] = await Promise.all([
    db.mediaUser.create({
      data: {
        plexAccountId: crypto.randomUUID(),
        displayName: "Unverified Email",
        email: "unverified@example.test",
        emailVerifiedAt: null,
        notificationPreference: { create: { emailEnabled: true } },
        requests: { create: { mediaId: movie.id } },
      },
    }),
    db.mediaUser.create({
      data: {
        plexAccountId: crypto.randomUUID(),
        displayName: "Unlinked Discord",
        discordId: null,
        notificationPreference: { create: { discordEnabled: true } },
        requests: { create: { mediaId: movie.id } },
      },
    }),
    db.mediaUser.create({
      data: {
        plexAccountId: crypto.randomUUID(),
        displayName: "Restricted User",
        restricted: true,
        email: "restricted@example.test",
        emailVerifiedAt: new Date(),
        discordId: "8".repeat(18),
        notificationPreference: {
          create: { emailEnabled: true, discordEnabled: true },
        },
        requests: { create: { mediaId: movie.id } },
      },
    }),
    db.mediaUser.create({
      data: {
        plexAccountId: crypto.randomUUID(),
        displayName: "Ready User",
        email: "ready@example.test",
        emailVerifiedAt: new Date(),
        discordId: "7".repeat(18),
        notificationPreference: {
          create: { emailEnabled: true, discordEnabled: true },
        },
        requests: { create: { mediaId: movie.id } },
      },
    }),
  ]);

  await db.$transaction((tx) =>
    queueLifecycleNotifications(tx, {
      key: `gating:${movie.id}`,
      kind: "media_available",
      items: [{ mediaId: movie.id, generation: 1 }],
    }),
  );

  const channelsFor = async (userId: string) => {
    const rows = await db.notificationDelivery.findMany({
      where: { userId },
      select: { channel: true },
    });
    return rows.map((row) => row.channel).sort();
  };

  expect(await channelsFor(unverified.id)).toEqual(["in_app"]);
  expect(await channelsFor(unlinked.id)).toEqual(["in_app"]);
  expect(await channelsFor(restricted.id)).toEqual(["in_app"]);
  expect(await channelsFor(ready.id)).toEqual(["discord", "email", "in_app"]);
});

test("composeMessage reports a concrete onUnavailable reason for every null branch", async () => {
  const db = database();
  const data = await fixture();
  const member = await db.mediaUser.update({
    where: { id: data.user.id },
    data: {
      role: "member",
      email: "member@example.test",
      emailVerifiedAt: new Date(),
      notificationPreference: { create: { emailEnabled: true } },
    },
  });

  const checkUnavailable = async (input: {
    channel: string;
    kind: string;
    payload: Prisma.InputJsonObject;
  }) => {
    const event = await db.applicationEvent.create({
      data: {
        mediaId: data.media.id,
        kind: input.kind,
        payload: input.payload,
      },
    });
    const delivery = await db.notificationDelivery.create({
      data: {
        eventId: event.id,
        userId: member.id,
        channel: input.channel,
        state: "pending",
      },
      include: deliveryInclude,
    });
    const reasons: string[] = [];
    const message = await db.$transaction((tx) =>
      composeMessage(
        tx,
        {
          cipher: context().cipher,
          publicOrigin: context().publicOrigin,
          onUnavailable: (reason) => {
            reasons.push(reason);
          },
        },
        delivery,
      ),
    );
    expect(message).toBeNull();
    expect(reasons).toHaveLength(1);
    return reasons[0];
  };

  expect(
    await checkUnavailable({
      channel: "discord_shared",
      kind: "interest_check",
      payload: {},
    }),
  ).toBe("shared_channel_unsupported");

  expect(
    await checkUnavailable({
      channel: "email",
      kind: "system_intervention",
      payload: {
        items: [],
        ownerOnly: true,
        ...legacyRecoveryEpoch,
        operationId: data.input.operationId,
      },
    }),
  ).toBe("recipient_not_owner");

  expect(
    await checkUnavailable({
      channel: "email",
      kind: "issue_reported",
      payload: { issueId: "missing", category: "playback" },
    }),
  ).toBe("event_no_longer_eligible");

  expect(
    await checkUnavailable({
      channel: "email",
      kind: "email_verification",
      payload: { verificationId: "missing-verification" },
    }),
  ).toBe("email_verification_expired");

  await db.mediaUser.update({
    where: { id: member.id },
    data: { role: "owner" },
  });
  await db.operation.update({
    where: { id: data.input.operationId },
    data: { status: "reconciling", result: { reason: "provider_deferred" } },
  });
  expect(
    await checkUnavailable({
      channel: "email",
      kind: "system_intervention",
      payload: {
        items: [],
        ownerOnly: true,
        ...legacyRecoveryEpoch,
        operationId: data.input.operationId,
      },
    }),
  ).toBe("intervention_no_longer_current");
});

test("media_available delivers for proven Plex publication even when probe metadata is unverified", async () => {
  const db = database();
  const produced = await verifiedPublicationFixture(db, context());
  directories.push(produced.files.directory);
  await db.mediaUser.update({
    where: { id: produced.files.user.id },
    data: {
      email: "unverified-probe@example.test",
      emailVerifiedAt: new Date(),
      notificationPreference: { create: { emailEnabled: true } },
    },
  });
  // Progressive profile whose asset lacks videoCompatibility / audioLanguages probe metadata.
  const intent = await db.mediaIntent.findUniqueOrThrow({
    where: {
      mediaId_edition: { mediaId: produced.files.media.id, edition: "default" },
    },
  });
  if (intent.profileId === null) throw new Error("Expected profileId");
  const profile = await db.qualityProfile.update({
    where: { id: intent.profileId },
    data: {
      rules: compileQualityGuide("movie", {
        revision: guides.revision,
        committedAt: guides.committedAt,
        ...guides.sources.movie,
      }).rules,
    },
  });
  const unverifiedAsset = await db.libraryAsset.update({
    where: { id: produced.asset.id },
    data: { properties: {} },
    include: { subtitles: true },
  });
  expect(
    await managedRequestPlayback(db, profile, {
      originalLanguage: "en",
      asset: unverifiedAsset,
      subtitleLanguages: [],
    }),
  ).toEqual({ status: "unverified", ready: false });

  await db.$transaction((tx) =>
    queueLifecycleNotifications(tx, {
      key: `unverified-probe:${produced.files.media.id}`,
      kind: "media_available",
      items: [
        {
          mediaId: produced.files.media.id,
          generation: intent.generation,
          assetId: produced.asset.id,
          assetVersion: produced.asset.version,
          assetChecksum: produced.asset.checksum ?? "",
        },
      ],
    }),
  );
  const delivery = await db.notificationDelivery.findFirstOrThrow({
    where: { userId: produced.files.user.id, channel: "email" },
  });
  const sent: string[] = [];
  const activities = createNotificationActivities({
    ...context(),
    notify: async (message) => {
      sent.push(message.subject);
      return { receipt: "mail:unverified-probe" };
    },
  });
  expect(
    await activities.deliverMediaNotification({
      operationId: crypto.randomUUID(),
      notificationId: delivery.id,
    }),
  ).toEqual({ status: "accepted", reason: null });
  expect(sent).toHaveLength(1);
});

test("mail HTTP 429 rate-limited returns retryable delivery_rate_limited, keeps delivery pending, and settles failed after max attempts", async () => {
  const db = database();
  const produced = await verifiedPublicationFixture(db, context());
  directories.push(produced.files.directory);
  await db.mediaUser.update({
    where: { id: produced.files.user.id },
    data: {
      email: "ratelimit@example.test",
      emailVerifiedAt: new Date(),
      notificationPreference: { create: { emailEnabled: true } },
    },
  });
  const intent = await db.mediaIntent.findUniqueOrThrow({
    where: {
      mediaId_edition: { mediaId: produced.files.media.id, edition: "default" },
    },
  });
  const item = {
    mediaId: produced.files.media.id,
    generation: intent.generation,
    assetId: produced.asset.id,
    assetVersion: produced.asset.version,
    assetChecksum: produced.asset.checksum ?? "",
  };

  // Case 1: 429 on first attempt, accepted on retry.
  await db.$transaction((tx) =>
    queueLifecycleNotifications(tx, {
      key: `rate-limit-recover:${produced.files.media.id}`,
      kind: "media_available",
      items: [item],
    }),
  );
  const recovering = await db.notificationDelivery.findFirstOrThrow({
    where: {
      userId: produced.files.user.id,
      channel: "email",
      event: { dedupeKey: { startsWith: "rate-limit-recover:" } },
    },
  });
  let calls = 0;
  const recoveringActivities = createNotificationActivities({
    ...context(),
    notify: async () => {
      calls++;
      if (calls === 1) throw new IntegrationError("mail", "rate-limited", 429);
      return { receipt: "mail:recovered" };
    },
  });
  expect(
    await recoveringActivities.deliverMediaNotification({
      operationId: crypto.randomUUID(),
      notificationId: recovering.id,
    }),
  ).toEqual({ status: "failed", reason: "delivery_rate_limited" });
  expect(
    await db.notificationDelivery.findUniqueOrThrow({
      where: { id: recovering.id },
    }),
  ).toMatchObject({
    state: "pending",
    failureReason: "provider_rate_limited",
    attempts: 1,
  });
  expect(
    await recoveringActivities.deliverMediaNotification({
      operationId: crypto.randomUUID(),
      notificationId: recovering.id,
    }),
  ).toEqual({ status: "accepted", reason: null });
  expect(calls).toBe(2);

  // Case 2: persistent 429 exhausts at 5 attempts and settles to failed/provider_rate_limited.
  await db.$transaction((tx) =>
    queueLifecycleNotifications(tx, {
      key: `rate-limit-exhaust:${produced.files.media.id}`,
      kind: "media_available",
      items: [item],
    }),
  );
  const exhausting = await db.notificationDelivery.findFirstOrThrow({
    where: {
      userId: produced.files.user.id,
      channel: "email",
      event: { dedupeKey: { startsWith: "rate-limit-exhaust:" } },
    },
  });
  const exhaustingActivities = createNotificationActivities({
    ...context(),
    notify: async () => {
      throw new IntegrationError("mail", "rate-limited", 429);
    },
  });
  for (let attempt = 1; attempt <= 4; attempt++) {
    expect(
      await exhaustingActivities.deliverMediaNotification({
        operationId: crypto.randomUUID(),
        notificationId: exhausting.id,
      }),
    ).toEqual({ status: "failed", reason: "delivery_rate_limited" });
  }
  expect(
    await exhaustingActivities.deliverMediaNotification({
      operationId: crypto.randomUUID(),
      notificationId: exhausting.id,
    }),
  ).toEqual({ status: "failed", reason: "provider_rate_limited" });
  expect(
    await db.notificationDelivery.findUniqueOrThrow({
      where: { id: exhausting.id },
    }),
  ).toMatchObject({
    state: "failed",
    failureReason: "provider_rate_limited",
    attempts: 5,
  });
});
