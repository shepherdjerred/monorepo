import {
  afterAll,
  beforeEach,
  describe,
  expect,
  test,
  afterEach,
} from "vitest";
import {
  addFlagOverride,
  resetFlagOverrides,
} from "#src/configuration/flags.ts";
import { CLASSIC_UNSCORABLE_MESSAGE } from "#src/lib/competitions/scorable.ts";
import {
  ConfirmationIntentPayloadSchema,
  rootPermissions,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import type { CreationAccess } from "#src/explore/creation/capability.ts";
import { CREATION_INTENT_TTL_MS } from "#src/explore/creation/context.ts";
import { createCreationToolExecutors } from "#src/explore/creation/tools.ts";
import { DiscordUpstreamError } from "#src/lib/discord-rest.ts";
import type { PostableChannel } from "#src/lib/discord/postable-channels.ts";
import type { ToolTracker } from "#src/reports/ai/scoutql-tools.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import {
  testAccountId,
  testChannelId,
  testGuildId,
  testPuuid,
} from "#src/testing/test-ids.ts";

/**
 * The prepare side of Explore-driven creation. Every executor here may only
 * mint a proposal, so what these tests pin is that a valid request produces an
 * intent row a human still has to confirm, and that every refusal is a domain
 * result rather than a claim that something was created.
 */
const { prisma } = createTestDatabase("explore-creation-tools-test");

const GUILD = testGuildId("520001");
const OTHER_GUILD = testGuildId("520002");
const CHANNEL = testChannelId("520003");
const FOREIGN_CHANNEL = testChannelId("520004");
const REQUESTER = testAccountId("910000201");

const QUERY_TEXT =
  "SELECT player, COUNT(*) AS games FROM match_participants GROUP BY player RENDER table";

const CHANNELS: PostableChannel[] = [
  { id: CHANNEL, name: "scout-reports", parentId: null },
];

const passthroughTracker: ToolTracker = async (_toolName, work) => await work();

const resolvedAccess: CreationAccess = {
  kind: "resolved",
  guilds: [
    { guildId: GUILD, name: "Test Server", permissions: rootPermissions() },
  ],
};

const MEMBERS = [
  {
    id: "300000000000000001",
    username: "emberfox42",
    displayName: "EmberFox",
    avatar: "",
  },
  {
    id: "300000000000000002",
    username: "emberfrost",
    displayName: "Frost",
    avatar: "",
  },
];

/** A prefix search over {@link MEMBERS}, like Discord's member search. */
function searchMembers(_guildId: DiscordGuildId, query: string) {
  return Promise.resolve(
    MEMBERS.filter(
      (member) =>
        member.username.startsWith(query) ||
        member.displayName.toLowerCase().startsWith(query),
    ),
  );
}

function executors(overrides?: {
  access?: CreationAccess;
  listChannels?: (guildId: DiscordGuildId) => Promise<PostableChannel[]>;
  findMembers?: typeof searchMembers;
  isMember?: (guildId: DiscordGuildId, userId: string) => Promise<boolean>;
}) {
  return createCreationToolExecutors({
    capability: { guildIds: [GUILD], surface: "web" },
    requesterId: REQUESTER,
    track: passthroughTracker,
    dependencies: {
      db: prisma,
      resolveAccess: () => Promise.resolve(overrides?.access ?? resolvedAccess),
      listChannels:
        overrides?.listChannels ??
        ((guildId: DiscordGuildId) =>
          Promise.resolve(guildId === GUILD ? CHANNELS : [])),
      findMembers: overrides?.findMembers ?? searchMembers,
      isMember:
        overrides?.isMember ??
        ((_guildId, userId) =>
          Promise.resolve(MEMBERS.some((member) => member.id === userId))),
      resolvePuuid: () =>
        Promise.resolve({
          kind: "ok",
          puuid: testPuuid("prepared"),
          // Riot's canonical casing differs from what the model typed.
          gameName: "Prepared",
          tagLine: "NA1",
        }),
      now: () => new Date("2026-09-05T00:00:00.000Z"),
    },
  });
}

function reportInput(overrides?: Record<string, unknown>) {
  return {
    guildId: GUILD,
    channelId: CHANNEL,
    title: "Weekly games",
    queryText: QUERY_TEXT,
    ...overrides,
  };
}

function subscriptionInput(overrides?: Record<string, unknown>) {
  return {
    guildId: GUILD,
    channelId: CHANNEL,
    region: "AMERICA_NORTH",
    // Deliberately mis-cased: the payload must carry Riot's answer, not this.
    riotId: { game_name: "prepared", tag_line: "na1" },
    alias: "Prepared",
    ...overrides,
  };
}

function competitionInput(overrides?: Record<string, unknown>) {
  return {
    guildId: GUILD,
    channelId: CHANNEL,
    title: "September ladder",
    description: "Most games played this month.",
    visibility: "INVITE_ONLY",
    dates: {
      type: "FIXED_DATES",
      startDate: "2026-09-01T00:00:00.000Z",
      endDate: "2026-09-30T00:00:00.000Z",
    },
    criteria: { type: "MOST_GAMES_PLAYED", queues: ["flex"] },
    ...overrides,
  };
}

async function seedEnabledReport(title: string): Promise<void> {
  const now = new Date();
  await prisma.report.create({
    data: {
      serverId: GUILD,
      ownerId: REQUESTER,
      channelId: CHANNEL,
      title,
      queryText: QUERY_TEXT,
      isEnabled: true,
      isSystemManaged: false,
      cronExpression: "0 12 * * 1",
      scheduleTimezone: "UTC",
      createdTime: now,
      updatedTime: now,
    },
  });
}

beforeEach(async () => {
  await prisma.confirmationIntent.deleteMany();
  await prisma.reportScheduleOutbox.deleteMany();
  await prisma.report.deleteMany();
  await prisma.competitionParticipant.deleteMany();
  await prisma.competition.deleteMany();
  await prisma.subscription.deleteMany();
  await prisma.account.deleteMany();
  await prisma.player.deleteMany();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("prepare_report_creation", () => {
  test("a valid request mints an intent and creates nothing", async () => {
    const result = await executors().prepareReport(reportInput());

    expect(result.kind).toBe("creation_confirmation_required");
    expect(result.intent?.kind).toBe("report");
    expect(result.intent?.guildId).toBe(GUILD);
    expect(result.intent?.summary).toContain("scout-reports");
    expect(result.message).toContain("Nothing has been created yet");

    const rows = await prisma.confirmationIntent.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe("report");
    expect(rows[0]?.serverId).toBe(GUILD);
    expect(rows[0]?.actorDiscordId).toBe(REQUESTER);
    expect(rows[0]?.expiresAt.toISOString()).toBe(
      new Date(
        new Date("2026-09-05T00:00:00.000Z").getTime() + CREATION_INTENT_TTL_MS,
      ).toISOString(),
    );
    // The proposal is a proposal: no report exists yet.
    await expect(prisma.report.count()).resolves.toBe(0);
  });

  test("two identical requests mint two intents", async () => {
    // The key is a fresh UUID per call, not a hash of the payload: asking for a
    // second identical report is a legitimate request.
    const tools = executors();
    const first = await tools.prepareReport(reportInput());
    const second = await tools.prepareReport(reportInput());

    expect(first.intent?.intentId).not.toBe(second.intent?.intentId);
    await expect(prisma.confirmationIntent.count()).resolves.toBe(2);
  });

  test("uncompilable ScoutQL is refused before anything is minted", async () => {
    const result = await executors().prepareReport(
      reportInput({ queryText: "SELECT nonsense FROM nowhere" }),
    );

    expect(result.kind).toBe("invalid");
    expect(result.intent).toBeNull();
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });

  test("a channel Scout cannot post in is refused", async () => {
    const result = await executors().prepareReport(
      reportInput({ channelId: FOREIGN_CHANNEL }),
    );

    expect(result.kind).toBe("invalid");
    expect(result.message).toContain("list_guild_channels");
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });

  test("the per-owner report limit is previewed rather than minted into", async () => {
    // reports_per_owner_per_server defaults to 2.
    await seedEnabledReport("First");
    await seedEnabledReport("Second");

    const result = await executors().prepareReport(reportInput());

    expect(result.kind).toBe("limit_reached");
    expect(result.message).toContain("2/2");
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });

  test("a guild outside the resolved access is a forbidden target", async () => {
    const result = await executors().prepareReport(
      reportInput({ guildId: OTHER_GUILD }),
    );

    expect(result.kind).toBe("forbidden_target");
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });

  test("an unverifiable turn says so instead of denying", async () => {
    const result = await executors({
      access: {
        kind: "verification_unavailable",
        message: "Scout could not reach Discord to verify …",
      },
    }).prepareReport(reportInput());

    expect(result.kind).toBe("verification_unavailable");
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });
});

async function seedReportForUpdateTest(
  overrides?: Partial<{ isSystemManaged: boolean; title: string }>,
): Promise<number> {
  const now = new Date();
  const report = await prisma.report.create({
    data: {
      serverId: GUILD,
      ownerId: REQUESTER,
      channelId: CHANNEL,
      title: overrides?.title ?? "Weekly games",
      queryText: QUERY_TEXT,
      isEnabled: true,
      isSystemManaged: overrides?.isSystemManaged ?? false,
      cronExpression: "0 12 * * 1",
      scheduleTimezone: "UTC",
      createdTime: now,
      updatedTime: now,
    },
  });
  return report.id;
}

describe("prepare_report_update", () => {
  const seedReport = seedReportForUpdateTest;

  test("a queryText rewrite mints a report_update intent and changes nothing", async () => {
    const reportId = await seedReport();
    const newQuery =
      "SELECT player, COUNT(*) AS wins FROM match_participants GROUP BY player RENDER table";
    const result = await executors().prepareReportUpdate({
      guildId: GUILD,
      reportId,
      queryText: newQuery,
    });

    expect(result.kind).toBe("creation_confirmation_required");
    expect(result.intent?.kind).toBe("report_update");
    expect(result.message).toContain("Nothing has been changed yet");

    const rows = await prisma.confirmationIntent.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe("report_update");
    const payload = ConfirmationIntentPayloadSchema.parse(
      JSON.parse(rows[0]?.payload ?? "{}"),
    );
    expect(payload.kind).toBe("report_update");
    if (payload.kind !== "report_update") return;
    expect(payload.reportId).toBe(reportId);
    expect(payload.queryText).toBe(newQuery);
    // The proposal is a proposal: the report itself is untouched.
    const report = await prisma.report.findUniqueOrThrow({
      where: { id: reportId },
    });
    expect(report.queryText).toBe(QUERY_TEXT);
  });

  test("an unknown report id is refused before anything is minted", async () => {
    const result = await executors().prepareReportUpdate({
      guildId: GUILD,
      reportId: 999_999,
      title: "Renamed",
    });
    expect(result.kind).toBe("invalid");
    expect(result.message).toContain("not found");
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });

  test("a system-managed report is refused", async () => {
    const reportId = await seedReport({ isSystemManaged: true });
    const result = await executors().prepareReportUpdate({
      guildId: GUILD,
      reportId,
      title: "Renamed",
    });
    expect(result.kind).toBe("invalid");
    expect(result.message).toContain("system-managed");
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });

  test("uncompilable ScoutQL is refused", async () => {
    const reportId = await seedReport();
    const result = await executors().prepareReportUpdate({
      guildId: GUILD,
      reportId,
      queryText: "SELECT nonsense FROM nowhere",
    });
    expect(result.kind).toBe("invalid");
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });

  test("an edit that changes nothing is refused", async () => {
    const reportId = await seedReport();
    const result = await executors().prepareReportUpdate({
      guildId: GUILD,
      reportId,
    });
    expect(result.kind).toBe("invalid");
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });

  test("a report in another guild is not found here", async () => {
    const reportId = await seedReport();
    const result = await executors().prepareReportUpdate({
      guildId: GUILD,
      reportId: reportId + 1000,
      title: "Renamed",
    });
    expect(result.kind).toBe("invalid");
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });
});

async function preparedDiscordUserId(): Promise<string | undefined> {
  const row = await prisma.confirmationIntent.findFirstOrThrow();
  const payload = ConfirmationIntentPayloadSchema.parse(
    JSON.parse(row.payload),
  );
  if (payload.kind !== "subscription") throw new Error("Not a subscription.");
  return payload.discordUserId;
}

describe("prepare_subscription_creation Discord links", () => {
  test("links a member by the username the user typed, with no id asked for", async () => {
    const result = await executors().prepareSubscription(
      subscriptionInput({ discordMember: { username: "@emberfox42" } }),
    );
    expect(result.kind).toBe("creation_confirmation_required");
    expect(result.intent?.summary).toContain("linked to @emberfox42");
    await expect(preparedDiscordUserId()).resolves.toBe("300000000000000001");
  });

  test("an exact nickname beats a longer prefix match", async () => {
    const result = await executors().prepareSubscription(
      subscriptionInput({ discordMember: { username: "Frost" } }),
    );
    expect(result.kind).toBe("creation_confirmation_required");
    await expect(preparedDiscordUserId()).resolves.toBe("300000000000000002");
  });

  test("an ambiguous name names the candidates instead of guessing", async () => {
    const result = await executors().prepareSubscription(
      subscriptionInput({ discordMember: { username: "ember" } }),
    );
    expect(result.kind).toBe("invalid");
    expect(result.message).toContain("@emberfox42");
    expect(result.message).toContain("@emberfrost");
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });

  test("tracking yourself links the asker", async () => {
    const result = await executors().prepareSubscription(
      subscriptionInput({ discordMember: { asker: true } }),
    );
    expect(result.kind).toBe("creation_confirmation_required");
    await expect(preparedDiscordUserId()).resolves.toBe(REQUESTER);
  });

  test("a Discord outage is not 'no such member'", async () => {
    const result = await executors({
      findMembers: () =>
        Promise.reject(new DiscordUpstreamError("http_error", "down", 503)),
    }).prepareSubscription(
      subscriptionInput({ discordMember: { username: "emberfox" } }),
    );
    expect(result.kind).toBe("verification_unavailable");
  });

  test("a Discord outage during an id check is not 'not a member'", async () => {
    const result = await executors({
      isMember: () =>
        Promise.reject(new DiscordUpstreamError("http_error", "down", 503)),
    }).prepareSubscription(
      subscriptionInput({ discordMember: { id: "300000000000000001" } }),
    );
    expect(result.kind).toBe("verification_unavailable");
  });

  test("a full page of nickname matches asks for the exact username", async () => {
    const crowd = Array.from({ length: 10 }, (_, index) => ({
      id: `30000000000000010${index.toString()}`,
      username: `ember${index.toString()}`,
      displayName: "Ember",
      avatar: "",
    }));
    const result = await executors({
      findMembers: () => Promise.resolve(crowd),
    }).prepareSubscription(
      subscriptionInput({ discordMember: { username: "Ember" } }),
    );
    expect(result.kind).toBe("invalid");
    expect(result.message).toContain("exact Discord username");
  });

  test("a taken alias is refused unless the account joins that player", async () => {
    await prisma.player.create({
      data: {
        alias: "Prepared",
        serverId: GUILD,
        creatorDiscordId: REQUESTER,
        createdTime: new Date(),
        updatedTime: new Date(),
      },
    });
    const refused = await executors().prepareSubscription(subscriptionInput());
    expect(refused.kind).toBe("invalid");
    expect(refused.message).toContain("already a tracked player");

    const joined = await executors().prepareSubscription(
      subscriptionInput({ joinExistingPlayer: true }),
    );
    expect(joined.kind).toBe("creation_confirmation_required");
    expect(joined.intent?.summary).toContain(
      'to the tracked player "Prepared"',
    );

    const relinked = await executors().prepareSubscription(
      subscriptionInput({
        joinExistingPlayer: true,
        discordMember: { asker: true },
      }),
    );
    expect(relinked.kind).toBe("invalid");
    expect(relinked.message).toContain("different Discord member");
  });

  test("a bare @ names nobody", async () => {
    const result = await executors().prepareSubscription(
      subscriptionInput({ discordMember: { username: "@" } }),
    );
    expect(result.kind).toBe("invalid");
    expect(result.message).toContain("No Discord username was given");
  });

  test("a member already tracked as another player is not linked twice", async () => {
    await prisma.player.create({
      data: {
        alias: "Someone Else",
        discordId: REQUESTER,
        serverId: GUILD,
        creatorDiscordId: REQUESTER,
        createdTime: new Date(),
        updatedTime: new Date(),
      },
    });
    const result = await executors().prepareSubscription(
      subscriptionInput({ discordMember: { asker: true } }),
    );
    expect(result.kind).toBe("invalid");
    expect(result.message).toContain('already tracked as "Someone Else"');
  });

  test("null means no Discord link", async () => {
    const result = await executors().prepareSubscription(
      subscriptionInput({ discordMember: null }),
    );
    expect(result.kind).toBe("creation_confirmation_required");
    expect(result.intent?.summary).not.toContain("linked to");
    await expect(preparedDiscordUserId()).resolves.toBeUndefined();
  });

  test("an id that is not a member of the server is refused", async () => {
    const result = await executors().prepareSubscription(
      subscriptionInput({ discordMember: { id: "300000000000000009" } }),
    );
    expect(result.kind).toBe("invalid");
    expect(result.message).toContain("not a member of this server");
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });

  test("the tool input refuses a bare discordUserId field", async () => {
    await expect(
      executors().prepareSubscription(
        subscriptionInput({ discordUserId: "300000000000000001" }),
      ),
    ).rejects.toThrow();
  });
});

describe("prepare_subscription_creation", () => {
  test("Riot's canonical Riot ID and PUUID are frozen into the payload", async () => {
    const result = await executors().prepareSubscription(subscriptionInput());

    expect(result.kind).toBe("creation_confirmation_required");
    const row = await prisma.confirmationIntent.findFirstOrThrow();
    const payload = ConfirmationIntentPayloadSchema.parse(
      JSON.parse(row.payload),
    );
    expect(payload.kind).toBe("subscription");
    if (payload.kind !== "subscription") return;
    // Not the "prepared"/"na1" the caller typed.
    expect(payload.riotId).toEqual({ game_name: "Prepared", tag_line: "NA1" });
    expect(payload.puuid).toBe(testPuuid("prepared"));
  });

  test("an unknown Riot ID is refused with Riot's own reason", async () => {
    const tools = createCreationToolExecutors({
      capability: { guildIds: [GUILD], surface: "web" },
      requesterId: REQUESTER,
      track: passthroughTracker,
      dependencies: {
        db: prisma,
        resolveAccess: () => Promise.resolve(resolvedAccess),
        listChannels: () => Promise.resolve(CHANNELS),
        resolvePuuid: () =>
          Promise.resolve({
            kind: "riot-id-not-found",
            message: "No Riot account named prepared#na1 in AMERICA_NORTH.",
          }),
      },
    });

    const result = await tools.prepareSubscription(subscriptionInput());

    expect(result.kind).toBe("invalid");
    expect(result.message).toContain("No Riot account named");
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });

  test("an already-tracked account is refused rather than prepared", async () => {
    const now = new Date();
    await prisma.account.create({
      data: {
        alias: "Existing",
        puuid: testPuuid("prepared"),
        region: "AMERICA_NORTH",
        riotGameName: "Prepared",
        riotTagLine: "NA1",
        serverId: GUILD,
        creatorDiscordId: REQUESTER,
        createdTime: now,
        updatedTime: now,
        player: {
          create: {
            alias: "Existing",
            serverId: GUILD,
            creatorDiscordId: REQUESTER,
            createdTime: now,
            updatedTime: now,
          },
        },
      },
    });

    const result = await executors().prepareSubscription(subscriptionInput());

    expect(result.kind).toBe("invalid");
    expect(result.message).toContain("already tracked");
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });
});

describe("prepare_subscription_update", () => {
  const SECOND_CHANNEL = testChannelId("520005");
  const TWO_CHANNELS: PostableChannel[] = [
    { id: CHANNEL, name: "scout-reports", parentId: null },
    { id: SECOND_CHANNEL, name: "league-feed", parentId: null },
  ];

  async function seedTrackedFeed(alias: string, channelId = CHANNEL) {
    const now = new Date();
    const player = await prisma.player.create({
      data: {
        alias,
        serverId: GUILD,
        creatorDiscordId: REQUESTER,
        createdTime: now,
        updatedTime: now,
      },
    });
    await prisma.subscription.create({
      data: {
        playerId: player.id,
        channelId,
        serverId: GUILD,
        creatorDiscordId: REQUESTER,
        createdTime: now,
        updatedTime: now,
      },
    });
    return player;
  }

  test("mints a subscription_update intent to move feeds and exclude ARAM without mutating state", async () => {
    await seedTrackedFeed("Alpha");
    await seedTrackedFeed("Bravo");
    const tools = executors({
      listChannels: () => Promise.resolve(TWO_CHANNELS),
    });

    const result = await tools.prepareSubscriptionUpdate({
      guildId: GUILD,
      fromChannelId: CHANNEL,
      toChannelId: SECOND_CHANNEL,
      excludeAram: true,
    });

    expect(result.kind).toBe("creation_confirmation_required");
    expect(result.intent?.kind).toBe("subscription_update");
    expect(result.intent?.summary).toContain("#league-feed");
    expect(result.intent?.summary).toContain("exclude ARAM");
    expect(result.message).toContain("Nothing has been changed yet");

    const row = await prisma.confirmationIntent.findFirstOrThrow();
    const payload = ConfirmationIntentPayloadSchema.parse(
      JSON.parse(row.payload),
    );
    expect(payload.kind).toBe("subscription_update");
    if (payload.kind !== "subscription_update") return;
    expect(payload.aliases).toBe("all");
    expect(payload.fromChannelId).toBe(CHANNEL);
    expect(payload.toChannelId).toBe(SECOND_CHANNEL);
    expect(payload.filters?.filters[0]?.queues).not.toContain("aram");
    expect(payload.filters?.filters[0]?.queues).toContain("solo");

    // Proposal only — feeds remain untouched.
    const subs = await prisma.subscription.findMany({
      where: { serverId: GUILD },
    });
    expect(subs.every((sub) => sub.channelId === CHANNEL)).toBe(true);
    expect(subs.every((sub) => sub.filters === null)).toBe(true);
  });

  test("refuses conflicting excludeAram + queues, missing aliases, and unpostable channels", async () => {
    await seedTrackedFeed("Alpha");
    const tools = executors({
      listChannels: () => Promise.resolve(TWO_CHANNELS),
    });

    const conflict = await tools.prepareSubscriptionUpdate({
      guildId: GUILD,
      aliases: ["Alpha"],
      excludeAram: true,
      queues: ["solo"],
    });
    expect(conflict.kind).toBe("invalid");

    const missing = await tools.prepareSubscriptionUpdate({
      guildId: GUILD,
      aliases: ["NonExistent"],
      excludeAram: true,
    });
    expect(missing.kind).toBe("invalid");
    expect(missing.message).toContain("NonExistent");

    const badChannel = await tools.prepareSubscriptionUpdate({
      guildId: GUILD,
      aliases: ["Alpha"],
      toChannelId: FOREIGN_CHANNEL,
    });
    expect(badChannel.kind).toBe("invalid");
    expect(await prisma.confirmationIntent.count()).toBe(0);
  });
});

describe("prepare_competition_creation", () => {
  test("a valid request mints a competition intent with includeAllTrackedPlayers defaulting to true", async () => {
    const result = await executors().prepareCompetition(competitionInput());

    expect(result.kind).toBe("creation_confirmation_required");
    expect(result.intent?.kind).toBe("competition");
    expect(result.intent?.summary).toContain("enrolling all tracked players");
    const row = await prisma.confirmationIntent.findFirstOrThrow();
    expect(row.kind).toBe("competition");
    const payload = ConfirmationIntentPayloadSchema.parse(
      JSON.parse(row.payload),
    );
    expect(payload.kind).toBe("competition");
    if (payload.kind !== "competition") return;
    expect(payload.includeAllTrackedPlayers).toBe(true);
    await expect(prisma.competition.count()).resolves.toBe(0);
  });

  test.each([
    ["MOST_RANK_CLIMB", "Ranks reset around January 6. This climb ends then."],
    [
      "HIGHEST_RANK",
      "Riot resets ranks on January 6. Ranks from before then still count.",
    ],
  ] as const)("says what a rank reset means for %s", async (type, notice) => {
    const input = competitionInput({
      criteria: { type, queues: ["solo"], aggregation: "MAX" },
      dates: {
        type: "FIXED_DATES",
        startDate: "2026-12-20T00:00:00.000Z",
        endDate: "2027-01-31T00:00:00.000Z",
      },
    });
    const result = await executors().prepareCompetition(input);
    expect(result.intent?.summary.endsWith(`. ${notice}`)).toBe(true);
  });

  test("allows explicit includeAllTrackedPlayers: false for an empty roster", async () => {
    const result = await executors().prepareCompetition(
      competitionInput({ includeAllTrackedPlayers: false }),
    );
    expect(result.kind).toBe("creation_confirmation_required");
    expect(result.intent?.summary).toContain("empty roster");
  });

  test("a window longer than the 90-day cap is refused here, not at confirm", async () => {
    const result = await executors().prepareCompetition(
      competitionInput({
        dates: {
          type: "FIXED_DATES",
          startDate: "2026-01-01T00:00:00.000Z",
          endDate: "2026-12-01T00:00:00.000Z",
        },
      }),
    );

    expect(result.kind).toBe("invalid");
    expect(result.message).toContain("90 days");
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });
});

describe("prepare_competition_creation for League Classic", () => {
  afterEach(() => {
    resetFlagOverrides("scout_client_ingestion");
  });

  test("is refused before anything is minted", async () => {
    addFlagOverride("scout_client_ingestion", false, { server: GUILD });
    const result = await executors().prepareCompetition(
      competitionInput({
        gameVariant: "CLASSIC",
        criteria: { type: "MOST_GAMES_PLAYED", queues: ["classic"] },
      }),
    );

    expect(result.kind).toBe("invalid");
    expect(result.intent).toBeNull();
    expect(result.message).toBe(CLASSIC_UNSCORABLE_MESSAGE);
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });
});

describe("list_creation_targets", () => {
  test("inlines the channels of the single eligible server", async () => {
    const result = await executors().listTargets();

    expect(result.kind).toBe("targets");
    expect(result.targets).toHaveLength(1);
    expect(result.targets[0]?.name).toBe("Test Server");
    expect(result.targets[0]?.report.permitted).toBe(true);
    expect(result.targets[0]?.report.atLimit).toBe(false);
    expect(result.targets[0]?.channels).toEqual([
      { id: CHANNEL, name: "scout-reports" },
    ]);
  });

  test("reports a reached limit alongside the permission", async () => {
    await seedEnabledReport("First");
    await seedEnabledReport("Second");

    const result = await executors().listTargets();

    expect(result.targets[0]?.report).toMatchObject({
      permitted: true,
      atLimit: true,
    });
  });

  test("an unverifiable turn returns no targets and says why", async () => {
    const result = await executors({
      access: {
        kind: "verification_unavailable",
        message: "Scout could not reach Discord to verify …",
      },
    }).listTargets();

    expect(result.kind).toBe("verification_unavailable");
    expect(result.targets).toEqual([]);
  });
});

describe("list_guild_channels", () => {
  test("returns the postable channels of an eligible server", async () => {
    const result = await executors().listChannels({ guildId: GUILD });

    expect(result.kind).toBe("channels");
    expect(result.channels).toEqual([{ id: CHANNEL, name: "scout-reports" }]);
  });

  test("refuses a server outside the resolved access", async () => {
    const result = await executors().listChannels({ guildId: OTHER_GUILD });

    expect(result.kind).toBe("forbidden_target");
    expect(result.channels).toEqual([]);
  });
});

/**
 * Executors whose channel read cannot reach Discord.
 *
 * `listPostableChannels` raises DiscordUpstreamError for tRPC's benefit. If it
 * escapes into a tool the model sees a generic tool failure with no refusal to
 * relay, and is liable to invent a reason — "Scout cannot post there", "you lack
 * permission" — which is the one thing the creation protocol forbids.
 */
function unavailable() {
  return executors({
    listChannels: () =>
      Promise.reject(new DiscordUpstreamError("http_error", "down", 503)),
  });
}

describe("an unreachable Discord is a typed refusal, never a tool crash", () => {
  test("list_guild_channels reports it as verification_unavailable", async () => {
    const result = await unavailable().listChannels({ guildId: GUILD });

    expect(result.kind).toBe("verification_unavailable");
    expect(result.channels).toEqual([]);
    // Emphatically NOT the empty-channels copy, which tells the user to go
    // grant Scout permissions it may already have.
    expect(result.message).not.toContain("View Channel");
  });

  test("prepare_report refuses without claiming the channel is invalid", async () => {
    const result = await unavailable().prepareReport(reportInput());

    expect(result.kind).toBe("verification_unavailable");
    expect(result.intent).toBeNull();
    expect(result.message).not.toContain("cannot post");
  });

  test("prepare_subscription refuses the same way", async () => {
    const result = await unavailable().prepareSubscription(subscriptionInput());

    expect(result.kind).toBe("verification_unavailable");
    expect(result.intent).toBeNull();
  });

  test("list_creation_targets still answers, with channels omitted", async () => {
    // The targets resolved; only the channel *inlining* failed. Refusing the
    // whole tool would turn a question Scout can answer into an outage.
    const result = await unavailable().listTargets();

    expect(result.kind).toBe("targets");
    expect(result.targets).toHaveLength(1);
    expect(result.message).toContain("could not reach Discord");
    expect(result.message).not.toContain("channels included");
  });

  test("no intent row is minted by any of them", async () => {
    expect(await prisma.confirmationIntent.count()).toBe(0);
  });
});
