import { AccountIdSchema, LeaguePuuidSchema } from "@scout-for-lol/data";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createAuthorizedGuildScope } from "#src/database/tenancy/scope.ts";
import {
  resolveNonOwnerAccountDisplayNames,
  type SelectedRunAccount,
} from "#src/progression/challenges/run-display.ts";
import {
  createPlayerAdminFixtures,
  createTestDatabase,
} from "#src/testing/test-database.ts";
import {
  testAccountId,
  testGuildId,
  testPuuid,
  testScoutUserId,
} from "#src/testing/test-ids.ts";

const { prisma } = createTestDatabase("run-display");
const SHARED = testGuildId("540001");
const PRIVATE = testGuildId("540002");
const VIEWER = testAccountId("540003");

const puuid = (name: string) => LeaguePuuidSchema.parse(testPuuid(name));

/** Track one account under a guild-local alias, as a run would select it. */
async function track(
  guildId: typeof SHARED,
  alias: string,
): Promise<SelectedRunAccount> {
  const fixtures = createPlayerAdminFixtures(prisma, guildId, VIEWER);
  const player = await fixtures.createPlayer(alias);
  const account = await fixtures.createAccount(player.id, puuid(alias));
  await prisma.account.update({
    where: { id: account.id },
    data: { alias },
  });
  return {
    accountId: AccountIdSchema.parse(account.id),
    puuid: puuid(alias),
    alias,
  };
}

let shared: SelectedRunAccount;
let indexed: SelectedRunAccount;
let preferred: SelectedRunAccount;
let unknown: SelectedRunAccount;

beforeAll(async () => {
  shared = await track(SHARED, "friend-nickname");
  indexed = await track(PRIVATE, "secret-indexed");
  preferred = await track(PRIVATE, "secret-preferred");
  unknown = await track(PRIVATE, "secret-unknown");
  const now = new Date();
  await prisma.summonerIndex.create({
    data: {
      puuid: indexed.puuid,
      gameName: "Indexed",
      tagLine: "NA1",
      region: "AMERICA_NORTH",
      lastVerifiedAt: now,
      createdTime: now,
      updatedTime: now,
    },
  });
  await prisma.riotAccountPreference.create({
    data: {
      puuid: preferred.puuid,
      gameName: "Preferred",
      tagLine: "EUW",
      verifiedAt: now,
    },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("resolveNonOwnerAccountDisplayNames", () => {
  test("never shows an alias from a server the viewer is not in", async () => {
    const labels = await resolveNonOwnerAccountDisplayNames(
      prisma,
      createAuthorizedGuildScope(
        { id: testScoutUserId(VIEWER), discordId: VIEWER },
        [SHARED],
      ),
      [shared, indexed, preferred, unknown],
    );

    expect([...labels.values()]).toEqual([
      "friend-nickname",
      "Indexed#NA1",
      "Preferred#EUW",
      "Linked Riot account",
    ]);
  });

  test("returns no labels for a run with no accounts", async () => {
    const labels = await resolveNonOwnerAccountDisplayNames(
      prisma,
      createAuthorizedGuildScope(
        { id: testScoutUserId(VIEWER), discordId: VIEWER },
        [SHARED],
      ),
      [],
    );
    expect(labels.size).toBe(0);
  });
});
