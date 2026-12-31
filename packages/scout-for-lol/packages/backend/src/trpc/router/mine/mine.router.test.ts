import { afterAll, beforeEach, describe, expect, test } from "vitest";
import {
  CompetitionIdSchema,
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  ReportIdSchema,
  type CompetitionVisibility,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import { createOfflineTrpcHarness } from "#src/testing/test-trpc-caller.ts";

const trpc = await createOfflineTrpcHarness("trpc-mine-test");
const { prisma: testPrisma } = trpc;

const here = DiscordGuildIdSchema.parse("100000000000000031");
const there = DiscordGuildIdSchema.parse("100000000000000032");
const elsewhere = DiscordGuildIdSchema.parse("100000000000000033");
const channelId = DiscordChannelIdSchema.parse("200000000000000031");
const viewer = DiscordAccountIdSchema.parse("300000000000000031");
const someoneElse = DiscordAccountIdSchema.parse("300000000000000032");

const DAY = 86_400_000;

async function seedCompetition(
  serverId: DiscordGuildId,
  title: string,
  options: {
    visibility?: CompetitionVisibility;
    startsIn?: number;
    endsIn?: number;
    isCancelled?: boolean;
  } = {},
) {
  const now = Date.now();
  return testPrisma.competition.create({
    data: {
      serverId,
      ownerId: someoneElse,
      title,
      description: title,
      channelId,
      isCancelled: options.isCancelled ?? false,
      visibility: options.visibility ?? "OPEN",
      criteriaType: "MOST_GAMES_PLAYED",
      criteriaConfig: JSON.stringify({ queues: ["solo"] }),
      startDate: new Date(now + (options.startsIn ?? -1) * DAY),
      endDate: new Date(now + (options.endsIn ?? 7) * DAY),
      creatorDiscordId: someoneElse,
      createdTime: new Date(),
      updatedTime: new Date(),
    },
  });
}

async function seedReport(
  serverId: DiscordGuildId,
  title: string,
  isEnabled = true,
) {
  return testPrisma.report.create({
    data: {
      serverId,
      ownerId: someoneElse,
      channelId,
      title,
      queryText:
        "SELECT player, COUNT(*) AS games FROM match_participants GROUP BY player RENDER table",
      cronExpression: "0 0 * * 1",
      isEnabled,
      nextScheduledRunAt: isEnabled ? new Date(Date.now() + DAY) : null,
      createdTime: new Date(),
      updatedTime: new Date(),
    },
  });
}

/** A plain member of each listed server: no admin bit, no grants. */
function memberOf(...guildIds: DiscordGuildId[]) {
  trpc.setMembership(guildIds.map((guildId) => ({ guildId, asAdmin: false })));
}

const caller = () => trpc.authedCaller(viewer);

beforeEach(async () => {
  trpc.setUnreachableGuilds([]);
  await testPrisma.competitionParticipant.deleteMany();
  await testPrisma.competition.deleteMany({
    where: { serverId: { in: [here, there, elsewhere] } },
  });
  await testPrisma.report.deleteMany({
    where: { serverId: { in: [here, there, elsewhere] } },
  });
  await testPrisma.player.deleteMany({
    where: { serverId: { in: [here, there, elsewhere] } },
  });
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

describe("competition.mine", () => {
  test("lists across the caller's servers, naming each, with their own entry", async () => {
    memberOf(here, there);
    const climb = await seedCompetition(here, "Climb");
    await seedCompetition(there, "Marathon");
    const player = await testPrisma.player.create({
      data: {
        alias: "Northstar",
        serverId: here,
        discordId: viewer,
        creatorDiscordId: viewer,
        createdTime: new Date(),
        updatedTime: new Date(),
      },
    });
    await testPrisma.competitionParticipant.create({
      data: { competitionId: climb.id, playerId: player.id, status: "JOINED" },
    });

    const result = await caller().competition.mine({ state: "active" });

    expect(result.partial).toBe(false);
    expect(result.total).toBe(2);
    expect(result.items.map((item) => item.title).toSorted()).toEqual([
      "Climb",
      "Marathon",
    ]);
    expect(result.items.find((item) => item.title === "Climb")).toMatchObject({
      serverId: here,
      serverName: "test-guild",
      participantCount: 1,
      me: { playerId: player.id, invited: false },
    });
    expect(
      result.items.find((item) => item.title === "Marathon")?.me,
    ).toBeNull();
  });

  test("an invite-only competition is listed exactly where it can be opened", async () => {
    memberOf(here);
    const inside = await seedCompetition(here, "Members only", {
      visibility: "INVITE_ONLY",
    });
    const outside = await seedCompetition(elsewhere, "Not yours", {
      visibility: "INVITE_ONLY",
    });

    const result = await caller().competition.mine({ state: "active" });

    expect(result.items.map((item) => item.id)).toEqual([
      CompetitionIdSchema.parse(inside.id),
    ]);
    await expect(
      caller().competition.get({
        guildId: here,
        competitionId: CompetitionIdSchema.parse(inside.id),
      }),
    ).resolves.toMatchObject({ title: "Members only" });
    await expect(
      caller().competition.get({
        guildId: elsewhere,
        competitionId: CompetitionIdSchema.parse(outside.id),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  test("a server that no longer uses Scout is left out, not partial", async () => {
    // Membership without an install: the harness reports only listed guilds.
    trpc.setMembership([{ guildId: here, asAdmin: false }]);
    await seedCompetition(here, "Kept");
    await seedCompetition(there, "Gone");

    const result = await caller().competition.mine({ state: "active" });

    expect(result.items.map((item) => item.title)).toEqual(["Kept"]);
    expect(result.partial).toBe(false);
  });

  test("a server that cannot be checked is left out and marks the list partial", async () => {
    memberOf(here, there);
    await seedCompetition(here, "Checked");
    await seedCompetition(there, "Unchecked");
    trpc.setUnreachableGuilds([there]);

    const result = await caller().competition.mine({ state: "active" });

    expect(result.items.map((item) => item.title)).toEqual(["Checked"]);
    expect(result.total).toBe(1);
    expect(result.partial).toBe(true);
  });

  test("someone in no server sees nothing", async () => {
    memberOf();
    await seedCompetition(here, "Climb");

    await expect(
      caller().competition.mine({ state: "active" }),
    ).resolves.toEqual({
      items: [],
      nextCursor: null,
      total: 0,
      partial: false,
    });
  });

  test("splits by state, skips cancelled ones and pages without gaps", async () => {
    memberOf(here);
    await seedCompetition(here, "Running");
    await seedCompetition(here, "Soon", { startsIn: 2 });
    await seedCompetition(here, "Cancelled", { isCancelled: true });
    for (const title of ["Old one", "Old two", "Old three"]) {
      await seedCompetition(here, title, { startsIn: -9, endsIn: -2 });
    }

    const active = await caller().competition.mine({ state: "active" });
    const upcoming = await caller().competition.mine({ state: "upcoming" });
    const first = await caller().competition.mine({
      state: "finished",
      limit: 2,
    });
    expect(first.nextCursor).not.toBeNull();
    const second = await caller().competition.mine({
      state: "finished",
      limit: 2,
      cursor: first.nextCursor ?? undefined,
    });

    expect(active.items.map((item) => item.title)).toEqual(["Running"]);
    expect(upcoming.items.map((item) => item.title)).toEqual(["Soon"]);
    expect(first.total).toBe(3);
    expect([...first.items, ...second.items].map((item) => item.title)).toEqual(
      ["Old three", "Old two", "Old one"],
    );
    expect(second.nextCursor).toBeNull();
  });
});

describe("report.mine", () => {
  test("lists across servers, switched-on first, with the next run", async () => {
    memberOf(here, there);
    await seedReport(here, "Off", false);
    await seedReport(there, "Weekly");

    const result = await caller().report.mine({});

    expect(result.items.map((item) => item.title)).toEqual(["Weekly", "Off"]);
    expect(result.total).toBe(2);
    expect(result.partial).toBe(false);
    expect(result.nextRunAt).not.toBeNull();
    // A plain member may not list channels, so none is named.
    expect(result.items[0]?.channelName).toBeNull();
  });

  test("another server's report is neither listed nor openable", async () => {
    memberOf(here);
    await seedReport(here, "Mine");
    const hidden = await seedReport(elsewhere, "Not mine");

    const result = await caller().report.mine({});

    expect(result.items.map((item) => item.title)).toEqual(["Mine"]);
    await expect(
      caller().report.get({
        guildId: elsewhere,
        reportId: ReportIdSchema.parse(hidden.id),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  test("a server that no longer uses Scout is left out", async () => {
    trpc.setMembership([{ guildId: here, asAdmin: false }]);
    await seedReport(there, "Gone");

    const result = await caller().report.mine({});

    expect(result.items).toEqual([]);
    expect(result.partial).toBe(false);
  });

  test("a server that cannot be checked marks the list partial", async () => {
    memberOf(here, there);
    await seedReport(here, "Checked");
    await seedReport(there, "Unchecked");
    trpc.setUnreachableGuilds([there]);

    const result = await caller().report.mine({});

    expect(result.items.map((item) => item.title)).toEqual(["Checked"]);
    expect(result.partial).toBe(true);
  });

  test("someone in no server sees nothing", async () => {
    memberOf();
    await seedReport(here, "Weekly");

    await expect(caller().report.mine({})).resolves.toEqual({
      items: [],
      nextCursor: null,
      total: 0,
      nextRunAt: null,
      partial: false,
    });
  });

  test("signed out is refused", async () => {
    await expect(trpc.anonCaller().report.mine({})).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      trpc.anonCaller().competition.mine({ state: "active" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

const person = () => trpc.authedCaller(viewer, { discordId: null });

describe("someone with no Discord", () => {
  test("sees two empty lists, and Discord is never asked", async () => {
    // Membership is by person, so an accidental lookup would find both.
    memberOf(here, there);
    const climb = await seedCompetition(here, "Climb");
    await seedReport(there, "Weekly");
    const unclaimed = await testPrisma.player.create({
      data: {
        alias: "Northstar",
        serverId: here,
        creatorDiscordId: someoneElse,
        createdTime: new Date(),
        updatedTime: new Date(),
      },
    });
    await testPrisma.competitionParticipant.create({
      data: {
        competitionId: climb.id,
        playerId: unclaimed.id,
        status: "JOINED",
      },
    });
    const lookedUp = trpc.discordLookups.length;

    await expect(
      person().competition.mine({ state: "active" }),
    ).resolves.toEqual({
      items: [],
      nextCursor: null,
      total: 0,
      partial: false,
    });
    await expect(person().report.mine({})).resolves.toEqual({
      items: [],
      nextCursor: null,
      total: 0,
      nextRunAt: null,
      partial: false,
    });
    expect(trpc.discordLookups).toHaveLength(lookedUp);
  });
});
