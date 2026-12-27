import { expect, test } from "vitest";
import {
  ownerNoticeHarness,
  storedOwnerHealth,
} from "./owner-notice-fixture.ts";
import { createNotificationActivities } from "#automation/notifications.ts";

const notices = ownerNoticeHarness();
test.each([
  "stored_owner_health",
  "member",
  "disabled",
  "unverified",
  "discord_unavailable",
] as const)("%s cannot send an owner notice", async (mode) => {
  const f = await notices.setup();
  const d = f.delivery;
  if (mode === "stored_owner_health")
    await f.db.applicationEvent.update({
      where: { id: d.eventId },
      data: storedOwnerHealth,
    });
  if (mode === "member")
    await f.db.mediaUser.update({
      where: { id: f.user.id },
      data: { role: "member" },
    });
  if (mode === "disabled")
    await f.db.notificationPreference.update({
      where: { userId: f.user.id },
      data: { emailEnabled: false },
    });
  if (mode === "unverified")
    await f.db.mediaUser.update({
      where: { id: f.user.id },
      data: { emailVerifiedAt: null },
    });
  if (mode === "discord_unavailable") {
    await f.db.notificationDelivery.update({
      where: { id: d.id },
      data: { channel: "discord" },
    });
    await f.db.mediaUser.update({
      where: { id: f.user.id },
      data: { discordId: "1".repeat(18) },
    });
    await f.db.notificationPreference.update({
      where: { userId: f.user.id },
      data: { discordEnabled: true },
    });
  }
  expect(
    await createNotificationActivities(f.ctx).deliverMediaNotification({
      notificationId: d.id,
      operationId: crypto.randomUUID(),
    }),
  ).toMatchObject({ status: "failed" });
  expect(f.notify).not.toHaveBeenCalled();
});
