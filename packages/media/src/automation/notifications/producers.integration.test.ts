import { expect, test } from "vitest";
import { grantTestRequesterAccess } from "#testing/authority.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { queueLifecycleNotifications } from "./events.ts";
import { createNotificationActivities } from "#automation/notifications.ts";
import { createOutboxActivities, queueOperation } from "#automation/store.ts";
import { mappedPublicationFixture } from "#automation/publication-proof/test-fixture.ts";
import { retentionPlexContext } from "#automation/retention/fixtures/plex.ts";
import { createMediaFileActivities } from "#automation/files/activities.ts";
import { createAcquisitionActivities } from "#automation/acquisition.ts";
import { createPublicationActivities } from "#automation/publication.ts";
import { PrismaMediaApplication } from "#infrastructure/media-service.ts";
import { rm } from "node:fs/promises";
import { FilePlanSchema } from "#automation/files/types.ts";
import { QualityRulesSchema } from "#shared/api.ts";
import { defaultScope } from "#shared/editions/scope.ts";

const { database, fixture, context } = automationTestHarness();

test("actual committed import Retry publishes once using adopted authority without rewriting file evidence", async () => {
  const db = database();
  const f = await mappedPublicationFixture(db);
  try {
    await db.qualityProfileVersion.create({
      data: {
        profileId: f.profile.id,
        version: f.profile.version,
        rules: QualityRulesSchema.parse(f.profile.rules),
      },
    });
    await db.mediaUser.update({
      where: { id: f.user.id },
      data: {
        email: "retry-import@producer.fixture",
        emailVerifiedAt: new Date(),
        notificationPreference: { create: { emailEnabled: true } },
      },
    });
    const acquired = await f.acquisition();
    await db.operation.update({
      where: { id: acquired.input.operationId },
      data: { status: "reconciling" },
    });
    const files = createMediaFileActivities(f.context);
    expect(await files.inspectAndStageMedia(acquired.input)).toEqual({
      status: "staged",
    });
    expect(await files.promoteMediaFiles(acquired.input)).toEqual({
      status: "published",
    });
    const imported = await db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: acquired.attempt.id },
    });
    const entry = FilePlanSchema.parse(imported.filePlan)[0];
    if (entry === undefined) throw new Error("Fixture import missing");
    const asset = await db.libraryAsset.findUniqueOrThrow({
      where: { id: entry.assetId },
    });
    const current = await db.mediaItem.findUniqueOrThrow({
      where: { id: f.media.id },
    });
    await grantTestRequesterAccess(db, f.user.id, "fixture-server");
    const retry = await new PrismaMediaApplication(db, {
      keepDays: 30,
      serverMachineId: "fixture-server",
    }).act({ ...f.user, role: "member" }, crypto.randomUUID(), f.media.id, {
      action: "retry",
      expectedVersion: current.version,
    });
    if (retry.operationId === undefined)
      throw new Error("Retry operation missing");
    const retryTarget = await db.mediaIntent.findUniqueOrThrow({
      where: { mediaId_edition: defaultScope(f.media.id) },
    });
    const { context: ctx } = await retentionPlexContext(db, context(), [
      f.media.id,
    ]);
    expect(
      await createAcquisitionActivities(ctx).reconcileMediaIntent({
        operationId: retry.operationId,
        mediaId: f.media.id,
        generation: retryTarget.generation,
      }),
    ).toMatchObject({ status: "acquire", attemptId: acquired.attempt.id });
    const input = { ...acquired.input, operationId: retry.operationId };
    expect(await files.inspectAndStageMedia(input)).toEqual({
      status: "staged",
    });
    expect(await files.promoteMediaFiles(input)).toEqual({
      status: "published",
    });
    const publication = createPublicationActivities(ctx);
    expect(await publication.publishMediaToPlex(input)).toMatchObject({
      status: "available",
    });
    expect(await publication.publishMediaToPlex(input)).toMatchObject({
      status: "available",
    });
    const attempt = await db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: acquired.attempt.id },
    });
    expect(attempt.filePlan).toEqual(imported.filePlan);
    expect(attempt.generations).toEqual({
      [f.media.id]: retryTarget.generation,
    });
    const deliveries = await db.notificationDelivery.findMany({
      where: { userId: f.user.id, channel: "email" },
      include: { event: true },
    });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.event.payload).toMatchObject({
      items: [
        {
          mediaId: f.media.id,
          generation: retryTarget.generation,
          assetId: asset.id,
        },
      ],
    });
    expect(
      await db.notificationDelivery.count({
        where: { userId: f.user.id, channel: "in_app", state: "accepted" },
      }),
    ).toBe(1);
  } finally {
    await rm(f.directory, { recursive: true, force: true });
  }
});

test("completed removal delivery is opt-in while per-item history remains idempotent", async () => {
  const data = await fixture();
  await database().mediaUser.update({
    where: { id: data.user.id },
    data: {
      email: "removal@producer.fixture",
      emailVerifiedAt: new Date(),
      notificationPreference: { create: { emailEnabled: true } },
    },
  });
  const input = {
    key: `quarantine:${data.media.id}`,
    kind: "files_quarantined" as const,
    items: [
      { mediaId: data.media.id, generation: 1, decisionId: "fixture-decision" },
    ],
  };
  await database().$transaction((tx) => queueLifecycleNotifications(tx, input));
  expect(
    await database().notificationDelivery.count({
      where: { userId: data.user.id },
    }),
  ).toBe(0);
  await database().notificationPreference.update({
    where: { userId: data.user.id },
    data: { removalCompleted: true },
  });
  for (let repeat = 0; repeat < 2; repeat++)
    await database().$transaction((tx) =>
      queueLifecycleNotifications(tx, input),
    );
  expect(
    await database().applicationEvent.count({
      where: { dedupeKey: `${input.key}:item:${data.media.id}` },
    }),
  ).toBe(1);
  expect(
    await database().notificationDelivery.count({
      where: { userId: data.user.id, channel: "email" },
    }),
  ).toBe(1);
  expect(
    await database().notificationDelivery.count({
      where: { userId: data.user.id, channel: "in_app", state: "accepted" },
    }),
  ).toBe(1);
});

test("ordinary automatic retries retain progress but only page owners for distinct actionable failures", async () => {
  const db = database();
  const data = await fixture("123", { kind: "episode" });
  await db.notificationPreference.create({
    data: { userId: data.user.id, emailEnabled: true },
  });
  const owner = await db.mediaUser.create({
    data: {
      plexAccountId: crypto.randomUUID(),
      displayName: "Owner",
      role: "owner",
      email: "owner@intervention.fixture",
      emailVerifiedAt: new Date(),
      notificationPreference: { create: { emailEnabled: true } },
    },
  });
  const outbox = createOutboxActivities(db, async () => {
    throw new Error("No dispatch in producer test");
  });
  const finish = async (reason: string, userId?: string) => {
    const operationId = await db.$transaction((tx) =>
      queueOperation(tx, {
        key: crypto.randomUUID(),
        kind: "reconcile_media",
        targetId: data.media.id,
        ...(userId === undefined ? {} : { userId }),
        payload: { mediaId: data.media.id, generation: data.input.generation },
      }),
    );
    await outbox.finishMediaOperation({
      operationId,
      status: "reconciling",
      reason,
    });
    return operationId;
  };
  const notices = () =>
    db.notificationDelivery.findMany({
      where: {
        channel: "email",
        event: { mediaId: data.media.id },
        userId: { in: [data.user.id, owner.id] },
      },
      include: { event: true },
    });
  await finish("provider_deferred");
  await finish("publication_authority_expired", data.user.id);
  expect(await notices()).toHaveLength(0);
  const operationId = await finish("torrent_ownership_conflict");
  const first = await notices();
  expect(first).toHaveLength(1);
  expect(first[0]).toMatchObject({
    userId: owner.id,
    event: { kind: "system_intervention", payload: { operationId } },
  });
  await finish("torrent_ownership_conflict");
  expect(await notices()).toEqual(first);
  await finish("subtitle_path_requires_owner_review");
  expect(await notices()).toHaveLength(2);

  // A delivery queued by an older worker still references a per-operation event.
  const legacyKey = `owner-intervention:${operationId}`;
  await db.$transaction((tx) =>
    queueLifecycleNotifications(tx, {
      key: legacyKey,
      operationId,
      kind: "system_intervention",
      items: [{ mediaId: data.media.id, generation: data.input.generation }],
      ownerOnly: true,
    }),
  );
  const pending = await db.notificationDelivery.findFirstOrThrow({
    where: {
      userId: owner.id,
      channel: "email",
      event: { dedupeKey: { startsWith: legacyKey } },
    },
  });
  const command = await db.operation.findFirstOrThrow({
    where: { kind: "deliver_notification", targetId: pending.id },
  });
  expect(
    await createNotificationActivities(context()).deliverMediaNotification({
      operationId: command.id,
      notificationId: pending.id,
    }),
  ).toMatchObject({ status: "failed" });
  expect(
    await db.notificationDeliveryAttempt.count({
      where: { deliveryId: pending.id },
    }),
  ).toBe(0);
});

/** A check whether a title can be removed, and the owner who gets told. */
async function retentionCheck() {
  const data = await fixture();
  const owner = await database().mediaUser.create({
    data: {
      plexAccountId: crypto.randomUUID(),
      displayName: "Owner",
      role: "owner",
      email: "retention-owner@producer.fixture",
      emailVerifiedAt: new Date(),
      notificationPreference: { create: { emailEnabled: true } },
    },
  });
  await database().operation.update({
    where: { id: data.input.operationId },
    data: {
      kind: "retain_media",
      payload: { mediaId: data.media.id },
    },
  });
  return { data, owner };
}

test("provider/storage interventions notify the owner once", async () => {
  const { data, owner } = await retentionCheck();
  const outbox = createOutboxActivities(database(), async () => {
    throw new Error("No dispatch in producer test");
  });
  for (let repeat = 0; repeat < 2; repeat++)
    await outbox.finishMediaOperation({
      operationId: data.input.operationId,
      status: "failed",
      reason: "storage_requires_review",
    });
  const deliveries = await database().notificationDelivery.findMany({
    where: { userId: owner.id, channel: "email" },
    include: { event: true },
  });
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0]).toMatchObject({
    event: { kind: "system_intervention" },
  });
  expect(
    await database().notificationDelivery.count({
      where: { userId: owner.id, channel: "in_app", state: "accepted" },
    }),
  ).toBe(1);
  expect(
    await database().applicationEvent.count({
      where: { mediaId: data.media.id, kind: "acquisition_failed" },
    }),
  ).toBe(0);
});

test.each(["retention_disabled", "purge_disabled"])(
  "removal the owner switched off is no news to them: %s",
  async (reason) => {
    const { data, owner } = await retentionCheck();
    await createOutboxActivities(database(), async () => {
      throw new Error("No dispatch in producer test");
    }).finishMediaOperation({
      operationId: data.input.operationId,
      status: "reconciling",
      reason,
    });
    expect(
      await database().notificationDelivery.count({
        where: { userId: owner.id },
      }),
    ).toBe(0);
  },
);
