import { DiscordAccountIdSchema } from "@scout-for-lol/data";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { resetConfigurationForTests } from "#src/configuration.ts";
import {
  addFlagOverride,
  resetFlagOverrides,
} from "#src/configuration/flags.ts";
import {
  scoutSupportHistoryMode,
  scoutSupportIntakeMode,
  submitScoutSupportMessage,
} from "#src/support/intake.ts";
import {
  createTestDatabase,
  dropTestDatabase,
} from "#src/testing/test-database.ts";

const intakeFlag = "scout_support_central_intake_enabled";
const { prisma: db, dbPath } = createTestDatabase("central-support-intake");
const discordId = DiscordAccountIdSchema.parse("100000000000000023");
const retryId = "f86c4dbd-9744-4d95-a39a-ce3a5215e5d5";
const baseMessage = { discordId, body: "Synthetic Scout feedback" };
const requestBatch = z.object({ "0": z.record(z.string(), z.unknown()) });

afterEach(() => {
  resetFlagOverrides(intakeFlag);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetConfigurationForTests();
});

afterAll(async () => {
  await dropTestDatabase(db, dbPath);
});

test("refuses requester history when the legacy write fence is missing", async () => {
  addFlagOverride(intakeFlag, false, {});
  await expect(
    db.$transaction(async (tx) => {
      await tx.$executeRaw`DELETE FROM "ScoutLegacySupportWriteGate" WHERE "id" = 1`;
      await scoutSupportHistoryMode(tx);
    }),
  ).rejects.toThrow("Scout legacy Support fence is missing");
});

test("central intake waits for Support readiness and the legacy writer fence", async () => {
  vi.stubEnv("ENVIRONMENT", "beta");
  vi.stubEnv("TEMPORAL_NAMESPACE", "beta");
  vi.stubEnv("SCOUT_RUNTIME_ROLE", "application");
  resetConfigurationForTests();
  addFlagOverride(intakeFlag, true, {});
  vi.stubEnv("SCOUT_SUPPORT_INTAKE_TOKEN", "fixture-intake-token".repeat(3));
  const statuses: unknown[] = [];
  const events: unknown[] = [];
  let ready = false;
  let rateLimited = false;
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const { pathname } = url;
      if (pathname.endsWith("/adapters.scoutIntakeStatus")) {
        const query = JSON.parse(url.searchParams.get("input") ?? "{}");
        statuses.push(requestBatch.parse(query)["0"]);
        return Response.json([{ result: { data: { ready } } }]);
      }
      expect(pathname).toBe("/trpc/adapters.scoutIngest");
      const request =
        input instanceof Request
          ? new Request(input, init)
          : new Request(url.href, init);
      events.push(requestBatch.parse(await request.json())["0"]);
      if (rateLimited) {
        return Response.json(
          [
            {
              error: {
                code: -32_029,
                message: "Support rate limit reached",
                data: { code: "TOO_MANY_REQUESTS", httpStatus: 429 },
              },
            },
          ],
          { status: 429 },
        );
      }
      return Response.json([
        { result: { data: { id: "SUP-6", revision: 1 } } },
      ]);
    },
  );
  const web = { ...baseMessage, source: "WEB" as const, submissionId: retryId };

  await expect(submitScoutSupportMessage(web, { db })).rejects.toThrow(
    "changing inboxes",
  );
  ready = true;
  await expect(submitScoutSupportMessage(web, { db })).rejects.toThrow(
    "changing inboxes",
  );
  await expect(scoutSupportIntakeMode()).resolves.toBe("central");
  expect(events).toEqual([]);
  expect(await db.feedback.count()).toBe(0);

  await db.$queryRaw`SELECT scout_set_legacy_support_write_freeze(TRUE)`;
  try {
    const expectedReceipt = {
      mode: "central",
      id: "SUP-6",
      conversationId: `discord:${discordId}`,
    };
    await expect(submitScoutSupportMessage(web, { db })).resolves.toEqual(
      expectedReceipt,
    );
    await expect(
      submitScoutSupportMessage(
        {
          ...baseMessage,
          source: "DISCORD_MODAL",
          discordMessageId: "100000000000000021",
        },
        { db },
      ),
    ).resolves.toEqual(expectedReceipt);
    await expect(
      submitScoutSupportMessage(
        {
          ...baseMessage,
          source: "DISCORD_DM",
          discordMessageId: "100000000000000022",
          discordAttachments: [
            {
              id: "100000000000000024",
              url: "https://cdn.discordapp.com/attachments/100000000000000021/100000000000000024/screenshot.png",
              name: "screenshot.png",
              size: 12,
              contentType: "image/png",
            },
          ],
        },
        { db },
      ),
    ).resolves.toEqual(expectedReceipt);
    expect(statuses.slice(-3)).toEqual([
      { environment: "beta", channel: "scout-web" },
      { environment: "beta", channel: "scout-discord" },
      { environment: "beta", channel: "scout-discord" },
    ]);
    expect(events).toEqual([
      expect.objectContaining({
        requesterId: expectedReceipt.conversationId,
        source: "WEB",
        sourceId: retryId,
      }),
      expect.objectContaining({
        requesterId: expectedReceipt.conversationId,
        source: "DISCORD_MODAL",
        sourceId: "100000000000000021",
      }),
      expect.objectContaining({
        requesterId: expectedReceipt.conversationId,
        source: "DISCORD_DM",
        sourceId: "100000000000000022",
        discordAttachments: [
          expect.objectContaining({ id: "100000000000000024" }),
        ],
      }),
    ]);
    rateLimited = true;
    await expect(submitScoutSupportMessage(web, { db })).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message: "Please wait a minute before sending more messages.",
    });
    expect(await db.feedback.count()).toBe(0);
    expect(await db.supportJob.count()).toBe(0);
    expect(await db.supportSenderThrottle.count()).toBe(0);
    await expect(
      db.feedbackPromptState.findUnique({ where: { discordId } }),
    ).resolves.toMatchObject({ submitted: true });
  } finally {
    await db.$queryRaw`SELECT scout_set_legacy_support_write_freeze(FALSE)`;
  }
});

test.each(["beta", "prod"] as const)(
  "disabled hosted intake pauses new submissions on %s and keeps frozen history central",
  async (stage) => {
    vi.stubEnv("ENVIRONMENT", stage);
    addFlagOverride(intakeFlag, false, {});
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    const input = {
      ...baseMessage,
      source: "WEB" as const,
      submissionId: retryId,
    };
    await expect(scoutSupportIntakeMode()).resolves.toBe("paused");
    await expect(scoutSupportHistoryMode(db)).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    await db.$queryRaw`SELECT scout_set_legacy_support_write_freeze(TRUE)`;
    try {
      await expect(scoutSupportHistoryMode(db)).resolves.toBe("central");
      await expect(
        submitScoutSupportMessage(input, { db }),
      ).rejects.toMatchObject({
        code: "SERVICE_UNAVAILABLE",
        message: "Scout Support intake is paused. Please try again later.",
      });
      await expect(
        submitScoutSupportMessage(input, { db, mode: "legacy" }),
      ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
      expect(upstream).not.toHaveBeenCalled();
      expect(await db.feedback.count()).toBe(0);
      expect(await db.supportJob.count()).toBe(0);
    } finally {
      await db.$queryRaw`SELECT scout_set_legacy_support_write_freeze(FALSE)`;
    }
  },
);

test("standalone development still records feedback through the local inbox", async () => {
  const result = await submitScoutSupportMessage(
    {
      ...baseMessage,
      source: "WEB",
      submissionId: retryId,
    },
    { db },
  );
  expect(result).toMatchObject({ mode: "legacy", inserted: true });
  expect(await db.feedback.count()).toBe(1);
  await expect(scoutSupportIntakeMode()).resolves.toBe("legacy");
});
