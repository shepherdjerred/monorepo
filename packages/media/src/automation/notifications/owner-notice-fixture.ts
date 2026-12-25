import { vi } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { PrismaNotificationApplication } from "#infrastructure/notification-service.ts";
import { queueLifecycleNotifications } from "./events.ts";

/** One pending email that tells the owner a storage operation needs attention. */
export function ownerNoticeHarness() {
  const harness = automationTestHarness();
  async function setup() {
    const db = harness.database();
    await db.mediaUser.updateMany({
      where: { role: "owner" },
      data: { role: "member" },
    });
    const fixture = await harness.fixture();
    const user = await db.mediaUser.update({
      where: { id: fixture.user.id },
      data: {
        role: "owner",
        email: "owner@example.test",
        emailVerifiedAt: new Date(),
        notificationPreference: { create: { emailEnabled: true } },
      },
    });
    const operation = await db.operation.create({
      data: { kind: "retain_media", payload: {}, status: "failed" },
    });
    await db.$transaction((tx) =>
      queueLifecycleNotifications(tx, {
        key: `owner-intervention:${operation.id}`,
        kind: "system_intervention",
        items: [],
        ownerOnly: true,
        operationId: operation.id,
      }),
    );
    const delivery = await db.notificationDelivery.findFirstOrThrow({
      where: {
        userId: user.id,
        channel: "email",
        event: { kind: "system_intervention" },
      },
      include: { event: true },
    });
    const ctx = harness.context();
    const notify = vi.fn(() => Promise.resolve({ receipt: "fixture-receipt" }));
    ctx.notify = notify;
    const service = new PrismaNotificationApplication(
      db,
      harness.cipher,
      null,
      { publicOrigin: ctx.publicOrigin },
    );
    return { ...fixture, user, db, ctx, notify, service, delivery };
  }
  return { ...harness, setup };
}

/** A stored alert from when Media could pause itself. */
export const storedOwnerHealth = {
  kind: "owner_health",
  payload: {
    schemaVersion: 1,
    reason: "legacy_writer_authority_revoked",
    recoveryEpoch: 0,
    runtimeVersion: 3,
    evidenceDigest: "a".repeat(64),
    sourceEventId: "00000000-0000-4000-8000-000000000009",
  },
};
