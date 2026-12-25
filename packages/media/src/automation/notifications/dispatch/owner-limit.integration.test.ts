import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { queueLifecycleNotifications } from "#automation/notifications/events.ts";
import { OWNER_PROBLEMS_PER_HOUR } from "./in-app.ts";
import { emitRequestStalledNotification } from "./stalled.ts";

const { database } = automationTestHarness();

async function ownerWithEmail() {
  return database().mediaUser.create({
    data: {
      plexAccountId: crypto.randomUUID(),
      displayName: "Flooded Owner",
      role: "owner",
      email: "owner@example.com",
      emailVerifiedAt: new Date(),
      notificationPreference: { create: { emailEnabled: true } },
    },
  });
}
async function titles(count: number) {
  return Promise.all(
    Array.from({ length: count }, (_, index) =>
      database().mediaItem.create({
        data: { kind: "movie", title: `Film ${String(index)}` },
      }),
    ),
  );
}
async function report(mediaId: string, now: Date) {
  await database().$transaction((tx) =>
    queueLifecycleNotifications(tx, {
      key: `owner-intervention:${crypto.randomUUID()}`,
      kind: "system_intervention",
      epoch: 0,
      items: [{ mediaId, generation: 1 }],
      ownerOnly: true,
      now,
    }),
  );
}
async function sent(userId: string, channel: string) {
  return database().notificationDelivery.count({ where: { userId, channel } });
}

test("one cause across many titles sends a few emails and lists every title in Media", async () => {
  const owner = await ownerWithEmail();
  const films = await titles(20);
  for (const film of films) await report(film.id, new Date());
  expect(await sent(owner.id, "email")).toBe(OWNER_PROBLEMS_PER_HOUR);
  expect(await sent(owner.id, "in_app")).toBe(20);
  // A stalled request is a problem too, and shares the same limit.
  await database().$transaction((tx) =>
    emitRequestStalledNotification(tx, {
      mediaId: films[0]?.id ?? "",
      reason: "stalled",
      epoch: 0,
    }),
  );
  expect(await sent(owner.id, "email")).toBe(OWNER_PROBLEMS_PER_HOUR);
});

test("emails resume an hour later", async () => {
  const owner = await ownerWithEmail();
  const [film] = await titles(1);
  if (film === undefined) throw new Error("Missing film");
  const now = new Date();
  for (let index = 0; index < 8; index++) await report(film.id, now);
  await report(film.id, new Date(now.getTime() + 61 * 60_000));
  expect(await sent(owner.id, "email")).toBe(OWNER_PROBLEMS_PER_HOUR + 1);
});

test("good news is never held back by problems", async () => {
  const owner = await ownerWithEmail();
  const films = await titles(8);
  for (const film of films) await report(film.id, new Date());
  const [film] = films;
  if (film === undefined) throw new Error("Missing film");
  await database().$transaction((tx) =>
    queueLifecycleNotifications(tx, {
      key: `ready:${crypto.randomUUID()}`,
      kind: "media_available",
      epoch: 0,
      items: [{ mediaId: film.id, generation: 1 }],
      ownerOnly: true,
    }),
  );
  expect(await sent(owner.id, "email")).toBe(OWNER_PROBLEMS_PER_HOUR + 1);
});
