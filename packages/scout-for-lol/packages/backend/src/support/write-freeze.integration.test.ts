import { DiscordAccountIdSchema } from "@scout-for-lol/data";
import { afterAll, expect, test } from "vitest";
import {
  createTestDatabase,
  dropTestDatabase,
} from "#src/testing/test-database.ts";

const { prisma: db, dbPath } = createTestDatabase("support-write-freeze");
const discordId = DiscordAccountIdSchema.parse("100000000000000001");

afterAll(async () => {
  await dropTestDatabase(db, dbPath);
});

async function setFrozen(value: boolean) {
  return await db.$queryRaw`SELECT scout_set_legacy_support_write_freeze(${value}) AS frozen`;
}

test("freeze waits for existing writers and checks their committed queue", async () => {
  const pendingJob = { id: "legacy-freeze-race", kind: "ALERT" } as const;
  await db.$transaction(async (writer) => {
    await writer.supportJob.create({ data: pendingJob });
    await expect(
      db.$transaction(async (freezer) => {
        await freezer.$executeRaw`SET LOCAL lock_timeout = '100ms'`;
        await freezer.$queryRaw`SELECT scout_set_legacy_support_write_freeze(TRUE)`;
      }),
    ).rejects.toThrow("lock timeout");
  });
  await expect(setFrozen(true)).rejects.toThrow("work has not drained");
  await db.supportJob.update({
    where: { id: pendingJob.id },
    data: { kind: "DELETE_OBJECT", status: "FAILED" },
  });
  await expect(setFrozen(true)).rejects.toThrow("work has not drained");
  await db.supportJob.delete({ where: { id: pendingJob.id } });
});

test("freeze protects legacy writes, while reads and Explore cleanup continue", async () => {
  // An old client can omit the conversation ID. The adoption trigger runs
  // normally until the operator freezes the database.
  await db.$executeRaw`INSERT INTO "Feedback" ("discordId", "body") VALUES (${discordId}, 'Fixture report')`;
  const conversation = await db.supportConversation.findUniqueOrThrow({
    where: { discordId },
  });
  const message = await db.feedback.findFirstOrThrow({ where: { discordId } });
  await db.supportAttachment.create({
    data: {
      conversationId: conversation.id,
      feedbackId: message.id,
      contentType: "image/png",
      objectKey: "fixture/screenshot",
      name: "fixture.png",
      size: 12,
    },
  });
  await expect(setFrozen(true)).rejects.toThrow("work has not drained");
  await db.supportAttachment.update({
    where: { objectKey: "fixture/screenshot" },
    data: { status: "STORED" },
  });

  const exploreDelete = {
    id: "delete:explore:fixture",
    objectKey: `explore/${discordId}/fixture`,
    kind: "DELETE_OBJECT",
  } as const;
  await db.supportJob.create({ data: exploreDelete });
  await expect(setFrozen(true)).resolves.toEqual([{ frozen: true }]);

  try {
    const frozen = "Legacy Scout support writes are frozen";
    await expect(
      db.$executeRaw`INSERT INTO "Feedback" ("discordId", "body") VALUES (${discordId}, 'Late old-client message')`,
    ).rejects.toThrow(frozen);
    await expect(
      db.supportConversation.delete({ where: { id: conversation.id } }),
    ).rejects.toThrow(frozen);
    await expect(
      db.supportSenderThrottle.create({ data: { discordId } }),
    ).rejects.toThrow(frozen);
    await expect(
      db.supportJob.update({
        where: { id: exploreDelete.id },
        data: { objectKey: "fixture/withdrawn-screenshot" },
      }),
    ).rejects.toThrow(frozen);
    await expect(db.$executeRaw`TRUNCATE "SupportJob"`).rejects.toThrow(frozen);
    await expect(
      db.feedback.findUnique({ where: { id: message.id } }),
    ).resolves.toMatchObject({ body: "Fixture report" });
    await expect(
      db.supportJob.update({
        where: { id: exploreDelete.id },
        data: { status: "SENT" },
      }),
    ).resolves.toMatchObject({ status: "SENT" });
  } finally {
    await expect(setFrozen(false)).resolves.toEqual([{ frozen: false }]);
  }

  await db.supportConversation.delete({ where: { id: conversation.id } });
  expect(await db.feedback.count({ where: { discordId } })).toBe(0);
  expect(
    await db.supportAttachment.count({ where: { feedbackId: message.id } }),
  ).toBe(0);
});
