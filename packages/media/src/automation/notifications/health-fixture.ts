import { vi } from "vitest";
import type { Database } from "#infrastructure/database.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { PrismaNotificationApplication } from "#infrastructure/notification-service.ts";
import { queueOwnerHealth } from "#infrastructure/notifications/owner-health.ts";

export async function pauseAndQueueOwnerHealth(
  db: Database,
  reason:
    | "legacy_writer_authority_revoked"
    | "media_storage_authority_revoked" = "legacy_writer_authority_revoked",
) {
  await db.$transaction(async (tx) => {
    const runtime = await tx.mediaRuntimeState.update({
      where: { id: "singleton" },
      data: {
        mode: "paused",
        reason,
        version: { increment: 1 },
      },
    });
    await queueOwnerHealth(tx, {
      schemaVersion: 1,
      reason,
      recoveryEpoch: runtime.recoveryEpoch,
      runtimeVersion: runtime.version,
      evidenceDigest: "a".repeat(64),
    });
  });
}

export function healthHarness() {
  const harness = automationTestHarness();
  async function setup(revoke = true) {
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
    await db.mediaRuntimeState.update({
      where: { id: "singleton" },
      data: { version: { increment: 1 } },
    });
    if (revoke) await pauseAndQueueOwnerHealth(db);
    const ctx = harness.context();
    const notify = vi.fn(() =>
      Promise.resolve({ receipt: "fixture-health-receipt" }),
    );
    ctx.notify = notify;
    const service = new PrismaNotificationApplication(
      db,
      harness.cipher,
      null,
      { publicOrigin: ctx.publicOrigin },
    );
    return { ...fixture, user, db, ctx, notify, service };
  }
  async function delivery(userId: string) {
    return harness.database().notificationDelivery.findFirstOrThrow({
      where: { userId, event: { kind: "owner_health" } },
      orderBy: { createdAt: "desc" },
      include: { event: true },
    });
  }
  return { ...harness, setup, delivery };
}
