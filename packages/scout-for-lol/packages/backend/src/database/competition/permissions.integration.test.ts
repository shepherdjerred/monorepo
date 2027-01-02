import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { PermissionsBitField, PermissionFlagsBits } from "discord.js";
import { canListSubscriptions } from "#src/database/competition/permissions.ts";
import { testGuildId, testAccountId } from "#src/testing/test-ids.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";

const { prisma } = createTestDatabase("permissions-test");

beforeEach(async () => {
  await prisma.serverPermission.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("canListSubscriptions", () => {
  const serverId = testGuildId("123456789012345678");
  const userId = testAccountId("987654321098765432");
  const member = new PermissionsBitField(PermissionFlagsBits.SendMessages);

  test("an ordinary member without a grant cannot read tracked players", async () => {
    const result = await canListSubscriptions(prisma, serverId, userId, member);

    expect(result.allowed).toBe(false);
    expect(result.reason).toContain("permission");
  });

  test("a Discord administrator is allowed", async () => {
    const result = await canListSubscriptions(
      prisma,
      serverId,
      userId,
      new PermissionsBitField(PermissionFlagsBits.Administrator),
    );

    expect(result.allowed).toBe(true);
  });

  test("a subscriptions:read grant is allowed", async () => {
    await prisma.serverPermission.create({
      data: {
        serverId,
        discordUserId: userId,
        permission: "subscriptions:read",
        grantedBy: testAccountId("12300000000"),
        grantedAt: new Date(),
      },
    });

    const result = await canListSubscriptions(prisma, serverId, userId, member);

    expect(result.allowed).toBe(true);
  });

  test("a grant in another server does not apply", async () => {
    await prisma.serverPermission.create({
      data: {
        serverId: testGuildId("111111111111111111"),
        discordUserId: userId,
        permission: "subscriptions:read",
        grantedBy: testAccountId("12300000000"),
        grantedAt: new Date(),
      },
    });

    const result = await canListSubscriptions(prisma, serverId, userId, member);

    expect(result.allowed).toBe(false);
  });
});
