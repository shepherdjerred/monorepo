import { fileURLToPath } from "node:url";
import { envWithPostgresBin } from "@shepherdjerred/test-postgres";
import { afterAll, expect, test } from "vitest";
import { z } from "zod";
import {
  createTestDatabase,
  dropTestDatabase,
} from "#src/testing/test-database.ts";

const BACKEND_ROOT = fileURLToPath(new URL("../..", import.meta.url));

const database = createTestDatabase("support-migration");
afterAll(async () => {
  await dropTestDatabase(database.prisma, database.dbPath);
});

test("historical feedback and failed replies survive without notification jobs", async () => {
  const inbox = await Bun.file(
    new URL(
      "../../prisma/migrations/20261003000000_support_inbox/migration.sql",
      import.meta.url,
    ),
  ).text();
  const conversations = await Bun.file(
    new URL(
      "../../prisma/migrations/20261003010000_support_conversations/migration.sql",
      import.meta.url,
    ),
  ).text();
  const senderThrottle = await Bun.file(
    new URL(
      "../../prisma/migrations/20261004000000_support_sender_throttle/migration.sql",
      import.meta.url,
    ),
  ).text();
  const simplify = await Bun.file(
    new URL(
      "../../prisma/migrations/20261206000000_simplify_support_and_guild_install_schema/migration.sql",
      import.meta.url,
    ),
  ).text();
  // psql executes the exact multi-statement migration, in an isolated schema
  // of the isolated test DB, not a hand-translated set of Prisma statements.
  const script = `CREATE SCHEMA support_migration_fixture;
    SET search_path TO support_migration_fixture;
    CREATE TABLE "Feedback" (id SERIAL PRIMARY KEY, "discordId" TEXT NOT NULL, body TEXT NOT NULL, rating INTEGER, "serverId" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE "GuildInstall" (id SERIAL PRIMARY KEY, "serverId" TEXT NOT NULL, "outreach3dSentAt" TIMESTAMP(3), "outreach14dSentAt" TIMESTAMP(3), "outreach30dSentAt" TIMESTAMP(3), "emailNudgeSentAt" TIMESTAMP(3));
    INSERT INTO "Feedback" ("discordId", body, "createdAt") VALUES ('100000000000000001', 'Old web feedback', '2026-09-01');
    ${inbox}
    INSERT INTO "Feedback" ("discordId", body, source, "readAt", "createdAt", "discordUsername") VALUES ('100000000000000001', 'Old bot DM', 'DISCORD_DM', '2026-09-03', '2026-09-02', 'fixture');
    INSERT INTO "FeedbackReply" (id, "feedbackId", "operatorDiscordId", body, status, "createdAt", "completedAt") VALUES ('old-reply', 2, '160509172704739328', 'Old human answer', 'DM_DISABLED', '2026-09-04', '2026-09-04T00:01:00');
    ${conversations}
    ${senderThrottle}
    INSERT INTO "SupportJob" (id, kind, status, "conversationId", "replyId")
    SELECT 'reply:old-reply', 'REPLY', 'BLOCKED', "conversationId", 'old-reply'
    FROM "Feedback" WHERE body = 'Old human answer';
    ${simplify}
    ${simplify}
    INSERT INTO "Feedback" ("discordId", body, source, "createdAt", "discordUsername") VALUES ('100000000000000001', 'Late old-pod DM', 'DISCORD_DM', '2026-09-05', 'fixture');
    SELECT json_build_object(
      'messages', (SELECT json_agg(t) FROM (SELECT id, body, direction, "readAt", "conversationId", "submissionId", "deliveryStatus", "deliveryCompletedAt" FROM "Feedback" ORDER BY "createdAt", id) t),
      'replyJobFeedbackId', (SELECT "feedbackId" FROM "SupportJob" WHERE id = 'reply:old-reply'),
      'feedbackReplyTableExists', (SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'support_migration_fixture' AND table_name = 'FeedbackReply')),
      'droppedColumnsRemaining', (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'support_migration_fixture' AND ((table_name = 'Feedback' AND column_name = 'attachments') OR (table_name = 'SupportConversation' AND column_name IN ('lastAlertAt', 'lastReceiptAt', 'operatorReadAt')) OR (table_name = 'SupportJob' AND column_name = 'replyId') OR (table_name = 'GuildInstall' AND column_name IN ('outreach3dSentAt', 'outreach14dSentAt', 'outreach30dSentAt', 'emailNudgeSentAt')))),
      'conversation', (SELECT row_to_json(t) FROM (SELECT "lastMessageAt" FROM "SupportConversation") t));`;
  const process = Bun.spawn(
    ["psql", database.dbUrl, "-X", "-qAt", "-v", "ON_ERROR_STOP=1"],
    { stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  await process.stdin.write(script);
  await process.stdin.end();
  const [output, errors, status] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ]);
  expect(status, errors).toBe(0);
  const result = z
    .object({
      messages: z.array(
        z.object({
          id: z.number(),
          body: z.string(),
          direction: z.string(),
          readAt: z.string().nullable(),
          conversationId: z.string(),
          submissionId: z.string().nullable(),
          deliveryStatus: z.string().nullable(),
          deliveryCompletedAt: z.string().nullable(),
        }),
      ),
      replyJobFeedbackId: z.number().nullable(),
      feedbackReplyTableExists: z.boolean(),
      droppedColumnsRemaining: z.number(),
      conversation: z.object({
        lastMessageAt: z.string(),
      }),
    })
    .parse(JSON.parse(output));
  expect(result.messages.map((row) => row.body)).toEqual([
    "Old web feedback",
    "Old bot DM",
    "Old human answer",
    "Late old-pod DM",
  ]);
  expect(result.messages.map((row) => row.direction)).toEqual([
    "INBOUND",
    "INBOUND",
    "OUTBOUND",
    "INBOUND",
  ]);
  expect(new Set(result.messages.map((row) => row.conversationId)).size).toBe(
    1,
  );
  expect(result.messages[1]?.readAt).not.toBeNull();
  const outbound = result.messages[2];
  expect(outbound?.submissionId).toBe("old-reply");
  expect(outbound?.deliveryStatus).toBe("DM_DISABLED");
  expect(outbound?.deliveryCompletedAt).toBe("2026-09-04T00:01:00");
  expect(result.replyJobFeedbackId).toBe(outbound?.id);
  expect(result.feedbackReplyTableExists).toBe(false);
  expect(result.droppedColumnsRemaining).toBe(0);
  expect(result.conversation.lastMessageAt).toBe("2026-09-05T00:00:00");
});

test("migrated database has zero drift against schema.prisma", async () => {
  const fresh = createTestDatabase("prisma-schema-drift");
  try {
    // Strip the test-template harness bookkeeping table so diff inspects only migrated schema objects.
    await fresh.prisma.$executeRawUnsafe(
      'DROP TABLE IF EXISTS "_template_meta"',
    );
    const diff = Bun.spawn(
      [
        "bun",
        "x",
        "--no-install",
        "prisma",
        "migrate",
        "diff",
        "--from-config-datasource",
        "--to-schema",
        "prisma/schema.prisma",
        "--exit-code",
      ],
      {
        cwd: BACKEND_ROOT,
        env: envWithPostgresBin({ DATABASE_URL: fresh.dbUrl }),
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(diff.stdout).text(),
      new Response(diff.stderr).text(),
      diff.exited,
    ]);
    expect(exitCode, `${stdout}\n${stderr}`).toBe(0);
  } finally {
    await dropTestDatabase(fresh.prisma, fresh.dbPath);
  }
}, 60_000);
