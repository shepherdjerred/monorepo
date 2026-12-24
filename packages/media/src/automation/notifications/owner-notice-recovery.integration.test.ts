import { expect, test, vi } from "vitest";
import { ownerNoticeHarness } from "./owner-notice-fixture.ts";
import { createNotificationActivities } from "#automation/notifications.ts";
import { IntegrationError } from "#integrations/http.ts";

const notices = ownerNoticeHarness();

test("accepted receipt survives a failed PG commit and is reconciled without resending", async () => {
  const f = await notices.setup();
  const { delivery } = f;
  await f.db.$executeRawUnsafe(
    `CREATE FUNCTION fixture_fail_acceptance() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture commit failure'; END $$`,
  );
  await f.db.$executeRawUnsafe(
    `CREATE TRIGGER fixture_fail_acceptance BEFORE UPDATE ON "NotificationDelivery" FOR EACH ROW WHEN (NEW.state = 'accepted') EXECUTE FUNCTION fixture_fail_acceptance()`,
  );
  const input = {
    notificationId: delivery.id,
    operationId: crypto.randomUUID(),
  };
  try {
    expect(
      await createNotificationActivities(f.ctx).deliverMediaNotification(input),
    ).toMatchObject({ status: "unknown" });
  } finally {
    await f.db.$executeRawUnsafe(
      `DROP TRIGGER fixture_fail_acceptance ON "NotificationDelivery"`,
    );
    await f.db.$executeRawUnsafe(`DROP FUNCTION fixture_fail_acceptance()`);
  }
  const attempt = await f.db.notificationDeliveryAttempt.findFirstOrThrow({
    where: { deliveryId: delivery.id },
  });
  expect(attempt).toMatchObject({
    state: "unknown",
    providerReceipt: "fixture-receipt",
  });
  f.ctx.reconcileNotification = async () => ({
    status: "delivered",
    recipient: f.user.email,
  });
  expect(
    await createNotificationActivities(f.ctx).deliverMediaNotification(input),
  ).toEqual({ status: "accepted", reason: null });
  expect(f.notify).toHaveBeenCalledOnce();
});

test("unknown outcomes never resend and known rejection requires an explicit current-authority retry", async () => {
  const f = await notices.setup();
  const { delivery } = f;
  let sends = 0;
  f.ctx.notify = async () => {
    sends++;
    throw new IntegrationError("mail", "authentication");
  };
  const activity = createNotificationActivities(f.ctx);
  const input = {
    notificationId: delivery.id,
    operationId: crypto.randomUUID(),
  };
  expect(await activity.deliverMediaNotification(input)).toMatchObject({
    status: "failed",
  });
  expect(await activity.deliverMediaNotification(input)).toMatchObject({
    status: "failed",
  });
  const rejected = await f.db.notificationDelivery.findUniqueOrThrow({
    where: { id: delivery.id },
  });
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
  try {
    await f.service.retryDelivery(
      f.user,
      crypto.randomUUID(),
      delivery.id,
      rejected.version,
    );
  } finally {
    clock.mockRestore();
  }
  f.ctx.notify = async () => {
    sends++;
    throw new IntegrationError("mail", "outcome-unknown");
  };
  expect(await activity.deliverMediaNotification(input)).toMatchObject({
    status: "unknown",
  });
  expect(await activity.deliverMediaNotification(input)).toMatchObject({
    status: "unknown",
  });
  expect(sends).toBe(2);
  const unknown = await f.db.notificationDelivery.findUniqueOrThrow({
    where: { id: delivery.id },
  });
  await expect(
    f.service.retryDelivery(
      f.user,
      crypto.randomUUID(),
      delivery.id,
      unknown.version,
    ),
  ).rejects.toMatchObject({ code: "delivery_conflict" });
});
