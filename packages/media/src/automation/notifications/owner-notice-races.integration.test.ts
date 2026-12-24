import { expect, test } from "vitest";
import { ownerNoticeHarness } from "./owner-notice-fixture.ts";
import { createNotificationActivities } from "#automation/notifications.ts";

const notices = ownerNoticeHarness();

test.each(["recipient", "preference"] as const)(
  "committed %s change between claim and final send prevents transport",
  async (change) => {
    const f = await notices.setup();
    const { delivery } = f;
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const work = createNotificationActivities({
      ...f.ctx,
      checkpoint: async () => {
        entered.resolve(undefined);
        await release.promise;
      },
    }).deliverMediaNotification({
      notificationId: delivery.id,
      operationId: crypto.randomUUID(),
    });
    await entered.promise;
    try {
      if (change === "recipient")
        await f.db.mediaUser.update({
          where: { id: f.user.id },
          data: { email: "changed@example.test" },
        });
      if (change === "preference")
        await f.db.notificationPreference.update({
          where: { userId: f.user.id },
          data: { emailEnabled: false },
        });
    } finally {
      release.resolve(undefined);
    }
    expect(await work).toMatchObject({
      status: "failed",
      reason: "authority_changed_before_send",
    });
    expect(f.notify).not.toHaveBeenCalled();
    expect(
      await f.db.notificationDeliveryAttempt.findFirstOrThrow({
        where: { deliveryId: delivery.id },
      }),
    ).toMatchObject({ state: "rejected" });
  },
);

test("recipient SHARE locks serialize restriction and preference changes through transport acceptance", async () => {
  const f = await notices.setup();
  const { delivery } = f;
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const work = createNotificationActivities({
    ...f.ctx,
    notify: async () => {
      entered.resolve(undefined);
      await release.promise;
      return { receipt: "locked-receipt" };
    },
  }).deliverMediaNotification({
    notificationId: delivery.id,
    operationId: crypto.randomUUID(),
  });
  await entered.promise;
  try {
    for (const target of ["user", "preference"] as const)
      await expect(
        f.db.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout = '100ms'`;
          if (target === "user")
            await tx.mediaUser.update({
              where: { id: f.user.id },
              data: { restricted: true },
            });
          if (target === "preference")
            await tx.notificationPreference.update({
              where: { userId: f.user.id },
              data: { emailEnabled: false },
            });
        }),
      ).rejects.toThrow(/lock timeout/u);
  } finally {
    release.resolve(undefined);
  }
  expect(await work).toEqual({ status: "accepted", reason: null });
});
