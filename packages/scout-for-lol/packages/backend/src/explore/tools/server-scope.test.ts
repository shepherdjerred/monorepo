import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import type { DiscordGuildId } from "@scout-for-lol/data";
import { GLOBAL_SCOPE, guildScope } from "#src/reports/duckdb/scope.ts";
import {
  ListServersDataSchema,
  createListMyServersTool,
  queryServersSchema,
  resolveTurnScope,
} from "#src/explore/tools/server-scope.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import {
  testAccountId,
  testGuildId,
  testPuuid,
} from "#src/testing/test-ids.ts";
import {
  passthroughTracker as track,
  runExploreTool as run,
} from "#src/testing/explore-tool-runner.ts";

const { prisma } = createTestDatabase("explore-server-scope");
afterAll(async () => {
  await prisma.$disconnect();
});

const ALPHA = testGuildId("811");
const BETA = testGuildId("812");
const OUTSIDE = testGuildId("819");

function askerIn(guildIds: DiscordGuildId[]) {
  return { guildIds, pool: "server" as const, ownAccounts: [] };
}

describe("resolveTurnScope", () => {
  test("no servers is a global query, names resolving across the turn", () => {
    expect(resolveTurnScope(null, askerIn([ALPHA, BETA]))).toEqual({
      ok: true,
      scope: GLOBAL_SCOPE,
      guildIds: [ALPHA, BETA],
      population: "all",
    });
  });

  test("one server is that server's own scope", () => {
    expect(resolveTurnScope([ALPHA], askerIn([ALPHA, BETA]))).toEqual({
      ok: true,
      scope: guildScope(ALPHA),
      guildIds: [ALPHA],
      population: "tracked",
    });
  });

  test("all is every server in the turn, merged", () => {
    const turn = resolveTurnScope("all_my_servers", askerIn([ALPHA, BETA]));
    expect(turn).toEqual({
      ok: true,
      scope: { kind: "servers", serverIds: [ALPHA, BETA] },
      guildIds: [ALPHA, BETA],
      population: "tracked",
    });
  });

  test("a server the user is not in is refused, not queried", () => {
    const turn = resolveTurnScope([ALPHA, OUTSIDE], askerIn([ALPHA, BETA]));
    expect(turn.ok).toBe(false);
    if (turn.ok) throw new Error("expected a refusal");
    // Refusals reach shared traces, so they never name a server.
    expect(turn.message).not.toContain(OUTSIDE);
    expect(turn.message).toContain("list_my_servers");
  });

  test("all with no servers in the turn is refused", () => {
    expect(resolveTurnScope("all_my_servers", askerIn([])).ok).toBe(false);
  });
});

describe("the scope of someone who shares no server", () => {
  const own = {
    puuid: testPuuid("solo-asker"),
    gameName: "Solo",
    tagLine: "NA1",
  };
  const solo = { guildIds: [], pool: "solo" as const, ownAccounts: [own] };

  test("their own games are their linked accounts, never the crawl", () => {
    expect(resolveTurnScope("my_accounts", solo)).toEqual({
      ok: true,
      scope: {
        kind: "accounts",
        accounts: [{ puuid: own.puuid, riotId: "Solo#NA1", person: 0 }],
      },
      guildIds: [],
      population: "tracked",
    });
  });

  test("a server they name is refused before and at the query", () => {
    const schema = queryServersSchema("solo");
    expect(schema.safeParse([ALPHA]).success).toBe(false);
    expect(schema.safeParse("all_my_servers").success).toBe(false);
    expect(resolveTurnScope([ALPHA], solo).ok).toBe(false);
    expect(resolveTurnScope("all_my_servers", solo).ok).toBe(false);
  });

  test("their choice does not exist for someone who shares a server", () => {
    expect(queryServersSchema("server").safeParse("my_accounts").success).toBe(
      false,
    );
    expect(
      resolveTurnScope("my_accounts", {
        guildIds: [ALPHA],
        pool: "server",
        ownAccounts: [own],
      }).ok,
    ).toBe(false);
  });

  test("with nothing linked there is no 'my games' to read", () => {
    expect(
      resolveTurnScope("my_accounts", { ...solo, ownAccounts: [] }).ok,
    ).toBe(false);
  });
});

describe("list_my_servers", () => {
  // Fifty servers: a user in many must never have them put in the prompt,
  // and the list must never reach outside the turn.
  const turn = Array.from({ length: 50 }, (_, index) =>
    testGuildId(`83${index.toString().padStart(2, "0")}`),
  );

  beforeEach(async () => {
    await prisma.guildInstall.deleteMany();
    await prisma.guildInstall.createMany({
      data: [...turn, OUTSIDE].map((serverId, index) => ({
        serverId,
        serverName:
          serverId === OUTSIDE
            ? "Rift Rivals"
            : index === 7
              ? "Rift Walkers"
              : `Server ${index.toString().padStart(2, "0")}`,
        ownerDiscordId: testAccountId("8001"),
        addedByDiscordId: testAccountId("8001"),
        memberCount: 10,
        installedAt: new Date(Date.UTC(2026, 0, 1)),
      })),
    });
  });

  async function list(input: { search?: string; limit?: number }) {
    const result = await run(
      createListMyServersTool({ db: prisma, guildIds: turn, track }).execute,
      input,
    );
    return ListServersDataSchema.parse(result.data);
  }

  test("searches by name within the turn only", async () => {
    const result = await list({ search: "rift" });
    expect(result.servers).toEqual([
      { serverId: turn[7], name: "Rift Walkers" },
    ]);
    expect(result.total).toBe(1);
  });

  test("pages a long list and reports the total", async () => {
    const result = await list({ limit: 5 });
    expect(result.servers).toHaveLength(5);
    expect(result.total).toBe(50);
    expect(
      z
        .array(z.string())
        .parse(result.servers.map((server) => server.serverId))
        .every((serverId) => turn.includes(serverId)),
    ).toBe(true);
  });
});
