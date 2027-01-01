import { resetConfigurationForTests } from "#src/configuration.ts";
import {
  addFlagOverride,
  resetFlagOverrides,
} from "#src/configuration/flags.ts";
import { clearAllRateLimits } from "#src/database/competition/rate-limit.ts";
import { addSubscription } from "#src/lib/subscription/add.ts";
import {
  testAccountId,
  testChannelId,
  testGuildId,
  testPuuid,
  testScoutUserId,
} from "#src/testing/test-ids.ts";
import { createOfflineTrpcHarness } from "#src/testing/test-trpc-caller.ts";
import {
  CompetitionIdSchema,
  ConfirmationIntentPayloadSchema,
  permissionKey,
  type ConfirmationIntentPayload,
  type DiscordAccountId,
  type DiscordChannelId,
  type DiscordGuildId,
  type Permission,
} from "@scout-for-lol/data";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";

/**
 * The confirm path is the security surface of Explore-driven creation: an AI
 * agent prepares the intent, so every check that decides whether the write is
 * allowed has to happen here, at confirm time, against live state.
 *
 * The harness installs module mocks, so it must run before anything imports the
 * router (see its docblock).
 */
const GUILD = testGuildId("410001");
const OTHER_GUILD = testGuildId("410002");
const CHANNEL = testChannelId("410003");
const ACTOR = testAccountId("910000001");
const STRANGER = testAccountId("910000002");

const trpc = await createOfflineTrpcHarness("explore-creation-test");
const { formatExploreDiscordSummary, installExploreDiscordPoster } =
  await import("#src/trpc/router/explore/explore-creation-procedures.ts");
const db = trpc.prisma;

const QUERY_TEXT =
  "SELECT player, COUNT(*) AS games FROM match_participants GROUP BY player RENDER table";

function setAllowlist(value: string | undefined): void {
  if (value === undefined) {
    delete Bun.env["EXPLORE_GUILD_ALLOWLIST"];
  } else {
    Bun.env["EXPLORE_GUILD_ALLOWLIST"] = value;
  }
  resetConfigurationForTests();
}

function reportPayload(
  guildId: DiscordGuildId = GUILD,
): ConfirmationIntentPayload {
  return ConfirmationIntentPayloadSchema.parse({
    kind: "report",
    guildId,
    channelId: CHANNEL,
    title: "Weekly games",
    description: null,
    queryText: QUERY_TEXT,
  });
}

function subscriptionPayload(
  account = "explore-creation",
): ConfirmationIntentPayload {
  return ConfirmationIntentPayloadSchema.parse({
    kind: "subscription",
    guildId: GUILD,
    channelId: CHANNEL,
    region: "AMERICA_NORTH",
    alias: "Prepared",
    puuid: testPuuid(account),
    riotId: { game_name: "Prepared", tag_line: "NA1" },
  });
}

function competitionPayload(): ConfirmationIntentPayload {
  return ConfirmationIntentPayloadSchema.parse({
    kind: "competition",
    guildId: GUILD,
    channelId: CHANNEL,
    title: "Prepared competition",
    description: "Prepared from Explore",
    visibility: "INVITE_ONLY",
    dates: {
      type: "FIXED_DATES",
      startDate: new Date(Date.now() - 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
    },
    criteria: { type: "MOST_GAMES_PLAYED", queues: ["flex"] },
  });
}

let intentCounter = 0;
async function mintIntent(
  payload: ConfirmationIntentPayload,
  overrides?: {
    serverId?: DiscordGuildId;
    actorDiscordId?: DiscordAccountId;
    expiresAt?: Date;
  },
): Promise<string> {
  intentCounter += 1;
  const intent = await db.confirmationIntent.create({
    data: {
      kind: payload.kind,
      serverId: overrides?.serverId ?? GUILD,
      actorDiscordId: overrides?.actorDiscordId ?? ACTOR,
      payload: JSON.stringify(payload),
      idempotencyKey: `explore-creation-${intentCounter.toString()}`,
      expiresAt: overrides?.expiresAt ?? new Date(Date.now() + 60_000),
    },
  });
  return intent.id;
}

async function grant(...permissions: Permission[]): Promise<void> {
  await db.serverPermission.createMany({
    data: permissions.map((permission) => ({
      serverId: GUILD,
      discordUserId: ACTOR,
      permission: permissionKey(permission),
      grantedBy: ACTOR,
      grantedAt: new Date(),
    })),
  });
}

async function seedEnabledReport(title: string): Promise<void> {
  const now = new Date();
  await db.report.create({
    data: {
      serverId: GUILD,
      ownerId: ACTOR,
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

function caller(discordId: DiscordAccountId = ACTOR) {
  return trpc.authedCaller(discordId);
}

beforeAll(async () => {
  await initFeatureFlags({
    environment: { FEATURE_FLAGS_MODE: "disabled" },
  });
});

beforeEach(async () => {
  const testGuilds = { serverId: { in: [GUILD, OTHER_GUILD] } };
  await db.confirmationIntent.deleteMany({ where: testGuilds });
  await db.auditLog.deleteMany();
  await db.reportScheduleOutbox.deleteMany();
  await db.report.deleteMany({ where: testGuilds });
  await db.competitionParticipant.deleteMany();
  await db.competition.deleteMany({ where: testGuilds });
  await db.subscription.deleteMany({ where: testGuilds });
  await db.account.deleteMany({ where: testGuilds });
  await db.player.deleteMany({ where: testGuilds });
  await db.serverPermission.deleteMany();
  clearAllRateLimits();

  resetFlagOverrides("explore_creation_enabled");
  resetFlagOverrides("initial_match_history_import_enabled");
  addFlagOverride("explore_creation_enabled", true, { server: GUILD });
  trpc.setMembership([
    { guildId: GUILD, asAdmin: false },
    { guildId: OTHER_GUILD, asAdmin: false },
  ]);
  setAllowlist(`${GUILD},${OTHER_GUILD}`);
});

afterAll(async () => {
  resetFlagOverrides("explore_creation_enabled");
  resetFlagOverrides("initial_match_history_import_enabled");
  setAllowlist(undefined);
  await shutdownFeatureFlags();
  await db.$disconnect();
});

describe("explore.confirmCreationIntent — reports", () => {
  test("creates the same rows the web form creates, plus the audit row", async () => {
    await grant({ resource: "reports", action: "create" });
    const intentId = await mintIntent(reportPayload());

    const result = await caller().explore.confirmCreationIntent({ intentId });

    expect(result).toMatchObject({
      kind: "created",
      entity: "report",
      guildId: GUILD,
    });
    const reports = await db.report.findMany({ where: { serverId: GUILD } });
    expect(reports).toHaveLength(1);
    const [report] = reports;
    expect(report).toBeDefined();
    if (report === undefined) return;
    expect(report.ownerId).toBe(ACTOR);
    expect(report.queryText).toBe(QUERY_TEXT);
    expect(report.channelId).toBe(CHANNEL);

    const audits = await db.auditLog.findMany({ where: { serverId: GUILD } });
    expect(audits).toHaveLength(1);
    const [audit] = audits;
    expect(audit).toBeDefined();
    if (audit === undefined) return;
    expect(audit.action).toBe("REPORT_CREATE");
    expect(audit.actorDiscordId).toBe(ACTOR);
    expect(audit.targetChannelId).toBe(CHANNEL);
    expect(JSON.parse(audit.payload)).toMatchObject({
      reportId: report.id,
      via: "explore",
    });
  });

  test("enqueues the schedule-outbox row so the reconciler picks it up", async () => {
    await grant({ resource: "reports", action: "create" });
    const intentId = await mintIntent(reportPayload());

    await caller().explore.confirmCreationIntent({ intentId });

    const outbox = await db.reportScheduleOutbox.findMany();
    expect(outbox).toHaveLength(1);
  });

  test("re-checks the report limit inside the transaction", async () => {
    await grant({ resource: "reports", action: "create" });
    // reports_per_owner_per_server defaults to 2.
    await seedEnabledReport("Existing one");
    await seedEnabledReport("Existing two");
    const intentId = await mintIntent(reportPayload());

    const result = await caller().explore.confirmCreationIntent({ intentId });

    expect(result).toMatchObject({ kind: "limit_reached" });
    expect(await db.report.count({ where: { serverId: GUILD } })).toBe(2);
    expect(await db.auditLog.count({ where: { serverId: GUILD } })).toBe(0);
  });
});

async function seedReportForUpdate(
  overrides?: Partial<{ isSystemManaged: boolean }>,
): Promise<number> {
  const now = new Date();
  const report = await db.report.create({
    data: {
      serverId: GUILD,
      ownerId: ACTOR,
      channelId: CHANNEL,
      title: "Weekly games",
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

function updatePayload(reportId: number): ConfirmationIntentPayload {
  return ConfirmationIntentPayloadSchema.parse({
    kind: "report_update",
    guildId: GUILD,
    reportId,
    title: "Weekly wins",
    queryText:
      "SELECT player, COUNT(*) AS wins FROM match_participants GROUP BY player RENDER table",
  });
}

describe("explore.confirmCreationIntent — report updates", () => {
  test("applies the edit, writes a REPORT_UPDATE audit row and enqueues the schedule", async () => {
    await grant({ resource: "reports", action: "update" });
    const reportId = await seedReportForUpdate();
    const before = await db.report.findUniqueOrThrow({
      where: { id: reportId, serverId: GUILD },
    });
    const intentId = await mintIntent(updatePayload(reportId));

    const result = await caller().explore.confirmCreationIntent({ intentId });

    expect(result).toMatchObject({
      kind: "updated",
      entity: "report",
      entityId: reportId,
      guildId: GUILD,
    });
    const report = await db.report.findUniqueOrThrow({
      where: { id: reportId, serverId: GUILD },
    });
    expect(report.title).toBe("Weekly wins");
    expect(report.queryText).toContain("wins");
    expect(report.revision).toBe(before.revision + 1);

    const audits = await db.auditLog.findMany({ where: { serverId: GUILD } });
    expect(audits).toHaveLength(1);
    expect(audits[0]?.action).toBe("REPORT_UPDATE");
    expect(JSON.parse(audits[0]?.payload ?? "{}")).toMatchObject({
      reportId,
      via: "explore",
    });
    expect(await db.reportScheduleOutbox.count()).toBe(1);
  });

  test("reports:create alone does not authorize an update", async () => {
    await grant({ resource: "reports", action: "create" });
    const reportId = await seedReportForUpdate();
    const intentId = await mintIntent(updatePayload(reportId));

    await expect(
      caller().explore.confirmCreationIntent({ intentId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const report = await db.report.findUniqueOrThrow({
      where: { id: reportId, serverId: GUILD },
    });
    expect(report.title).toBe("Weekly games");
  });

  test("a report deleted after preparing is a refusal, not an error", async () => {
    await grant({ resource: "reports", action: "update" });
    const reportId = await seedReportForUpdate();
    const intentId = await mintIntent(updatePayload(reportId));
    await db.report.delete({ where: { id: reportId } });

    const result = await caller().explore.confirmCreationIntent({ intentId });

    expect(result).toMatchObject({ kind: "report_not_found" });
    expect(await db.auditLog.count()).toBe(0);
  });

  test("a report made system-managed after preparing is refused", async () => {
    await grant({ resource: "reports", action: "update" });
    const reportId = await seedReportForUpdate();
    const intentId = await mintIntent(updatePayload(reportId));
    await db.report.update({
      where: { id: reportId },
      data: { isSystemManaged: true },
    });

    const result = await caller().explore.confirmCreationIntent({ intentId });

    expect(result).toMatchObject({ kind: "report_system_managed" });
    const report = await db.report.findUniqueOrThrow({
      where: { id: reportId, serverId: GUILD },
    });
    expect(report.title).toBe("Weekly games");
  });

  test("disabling via isEnabled clears the next scheduled run", async () => {
    await grant({ resource: "reports", action: "update" });
    const reportId = await seedReportForUpdate();
    const intentId = await mintIntent(
      ConfirmationIntentPayloadSchema.parse({
        kind: "report_update",
        guildId: GUILD,
        reportId,
        isEnabled: false,
      }),
    );

    const result = await caller().explore.confirmCreationIntent({ intentId });

    expect(result).toMatchObject({ kind: "updated" });
    const report = await db.report.findUniqueOrThrow({
      where: { id: reportId, serverId: GUILD },
    });
    expect(report.isEnabled).toBe(false);
    expect(report.nextScheduledRunAt).toBeNull();
  });
});

describe("explore.confirmCreationIntent — subscriptions", () => {
  test("creates the player, account and subscription with an audit row", async () => {
    await grant({ resource: "subscriptions", action: "create" });
    const intentId = await mintIntent(subscriptionPayload());

    const result = await caller().explore.confirmCreationIntent({ intentId });

    expect(result).toMatchObject({
      kind: "created",
      entity: "subscription",
      guildId: GUILD,
    });
    expect(await db.player.count({ where: { serverId: GUILD } })).toBe(1);
    expect(await db.subscription.count({ where: { serverId: GUILD } })).toBe(1);

    const account = await db.account.findFirst({ where: { serverId: GUILD } });
    expect(account).not.toBeNull();
    // The stored Riot ID comes from the frozen Riot-canonical value, not from
    // whatever the agent typed.
    expect(account?.riotGameName).toBe("Prepared");
    expect(account?.riotTagLine).toBe("NA1");
    expect(account?.puuid).toBe(testPuuid("explore-creation"));

    const audit = await db.auditLog.findFirst({
      where: { serverId: GUILD, action: "SUBSCRIPTION_ADD" },
    });
    expect(audit).not.toBeNull();
    expect(JSON.parse(audit?.payload ?? "{}")).toMatchObject({
      via: "explore",
    });
  });

  test("refuses when the alias was claimed after the card was prepared", async () => {
    await grant({ resource: "subscriptions", action: "create" });
    const intentId = await mintIntent(
      ConfirmationIntentPayloadSchema.parse({
        ...subscriptionPayload(),
        joinExistingPlayer: false,
      }),
    );
    await db.player.create({
      data: {
        alias: "Prepared",
        serverId: GUILD,
        creatorDiscordId: ACTOR,
        createdTime: new Date(),
        updatedTime: new Date(),
      },
    });

    const result = await caller().explore.confirmCreationIntent({ intentId });

    expect(result).toMatchObject({ kind: "invalid_configuration" });
    expect(await db.account.count({ where: { serverId: GUILD } })).toBe(0);
  });

  test("two cards naming one member for different aliases create one player", async () => {
    await grant({ resource: "subscriptions", action: "create" });
    const first = await mintIntent(
      ConfirmationIntentPayloadSchema.parse({
        ...subscriptionPayload("member-first"),
        alias: "First",
        discordUserId: ACTOR,
      }),
    );
    const second = await mintIntent(
      ConfirmationIntentPayloadSchema.parse({
        ...subscriptionPayload("member-second"),
        alias: "Second",
        discordUserId: ACTOR,
      }),
    );

    const results = await Promise.all([
      caller().explore.confirmCreationIntent({ intentId: first }),
      caller().explore.confirmCreationIntent({ intentId: second }),
    ]);

    expect(results.map((result) => result.kind).toSorted()).toEqual([
      "created",
      "invalid_configuration",
    ]);
    expect(
      await db.player.count({ where: { serverId: GUILD, discordId: ACTOR } }),
    ).toBe(1);
  });

  test("a dashboard add racing a confirmation never merges into its player", async () => {
    await grant({ resource: "subscriptions", action: "create" });
    const intentId = await mintIntent(
      ConfirmationIntentPayloadSchema.parse({
        ...subscriptionPayload("race-confirm"),
        alias: "Fresh",
        joinExistingPlayer: false,
      }),
    );

    const [confirmed] = await Promise.all([
      caller().explore.confirmCreationIntent({ intentId }),
      db.$transaction(
        async (tx) =>
          await addSubscription(
            {
              guildId: GUILD,
              channelId: CHANNEL,
              region: "AMERICA_NORTH",
              riotId: { game_name: "Dashboard", tag_line: "NA1" },
              alias: "Fresh",
              creatorDiscordId: STRANGER,
              filters: null,
            },
            testPuuid("race-dashboard"),
            tx,
            true,
          ),
      ),
    ]);

    // Either the confirmation made the player, or it saw the dashboard's
    // and refused; never "created" onto someone else's player.
    const player = await db.player.findUniqueOrThrow({
      where: { serverId_alias: { serverId: GUILD, alias: "Fresh" } },
    });
    expect(confirmed.kind === "created" ? player.creatorDiscordId : ACTOR).toBe(
      ACTOR,
    );
  });

  test("refuses a join when the player's Discord link changed", async () => {
    await grant({ resource: "subscriptions", action: "create" });
    await db.player.create({
      data: {
        alias: "Prepared",
        discordId: ACTOR,
        serverId: GUILD,
        creatorDiscordId: ACTOR,
        createdTime: new Date(),
        updatedTime: new Date(),
      },
    });
    const intentId = await mintIntent(
      ConfirmationIntentPayloadSchema.parse({
        ...subscriptionPayload(),
        joinExistingPlayer: true,
        discordUserId: ACTOR,
      }),
    );
    await db.player.updateMany({
      where: { serverId: GUILD, alias: "Prepared" },
      data: { discordId: null },
    });

    const result = await caller().explore.confirmCreationIntent({ intentId });

    expect(result).toMatchObject({ kind: "invalid_configuration" });
    expect(await db.account.count({ where: { serverId: GUILD } })).toBe(0);
  });

  test("reports an already-tracked account instead of creating a duplicate", async () => {
    await grant({ resource: "subscriptions", action: "create" });
    const first = await mintIntent(subscriptionPayload());
    await caller().explore.confirmCreationIntent({ intentId: first });
    const second = await mintIntent(subscriptionPayload());

    const result = await caller().explore.confirmCreationIntent({
      intentId: second,
    });

    expect(result).toMatchObject({ kind: "account_already_subscribed" });
    expect(await db.account.count({ where: { serverId: GUILD } })).toBe(1);
  });

  test("a second account on an already-subscribed player audits ACCOUNT_ADD, as the web form does", async () => {
    await grant({ resource: "subscriptions", action: "create" });
    const first = await mintIntent(subscriptionPayload());
    await caller().explore.confirmCreationIntent({ intentId: first });
    const smurf = await mintIntent(subscriptionPayload("explore-smurf"));

    const result = await caller().explore.confirmCreationIntent({
      intentId: smurf,
    });

    expect(result).toMatchObject({ kind: "subscription_already_exists" });
    // The account row still commits, so it still has to be audited.
    expect(await db.account.count({ where: { serverId: GUILD } })).toBe(2);
    expect(await db.subscription.count({ where: { serverId: GUILD } })).toBe(1);
    const audit = await db.auditLog.findFirst({
      where: { serverId: GUILD, action: "ACCOUNT_ADD" },
    });
    expect(audit).not.toBeNull();
    expect(JSON.parse(audit?.payload ?? "{}")).toMatchObject({
      via: "explore",
    });
  });
});

describe("explore.confirmCreationIntent — competitions", () => {
  test("an entrant that no longer exists is a refusal, not a server error", async () => {
    // The payload's entrant ids were written by the model when the intent was
    // prepared, so a player deleted since then is expected input at this
    // boundary rather than a broken caller. createCompetitionForActor lets the
    // enrollment throw so the half-built competition rolls back; that must
    // surface as an actionable refusal instead of an internal error the person
    // would hit again on every retry.
    await grant({ resource: "competitions", action: "create" });
    await grant({ resource: "competitions", action: "invite" });
    const payload = ConfirmationIntentPayloadSchema.parse({
      ...competitionPayload(),
      initialPlayerIds: [987_654_321],
    });
    const intentId = await mintIntent(payload);

    await expect(
      caller().explore.confirmCreationIntent({ intentId }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(await db.competition.count({ where: { serverId: GUILD } })).toBe(0);
  });

  test("creates the competition with a COMPETITION_CREATE audit row", async () => {
    await grant({ resource: "competitions", action: "create" });
    const intentId = await mintIntent(competitionPayload());

    const result = await caller().explore.confirmCreationIntent({ intentId });

    expect(result).toMatchObject({
      kind: "created",
      entity: "competition",
      guildId: GUILD,
    });
    expect(await db.competition.count({ where: { serverId: GUILD } })).toBe(1);
    const audit = await db.auditLog.findFirst({
      where: { serverId: GUILD, action: "COMPETITION_CREATE" },
    });
    expect(audit).not.toBeNull();
    expect(JSON.parse(audit?.payload ?? "{}")).toMatchObject({
      via: "explore",
    });
  });
});

describe("explore.confirmCreationIntent — authorization", () => {
  test("a permission revoked between minting and confirming is FORBIDDEN", async () => {
    // No grant seeded: the intent was minted while the actor could create, and
    // the grant has since been withdrawn.
    const intentId = await mintIntent(reportPayload());

    await expect(
      caller().explore.confirmCreationIntent({ intentId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await db.report.count({ where: { serverId: GUILD } })).toBe(0);
    expect(
      await db.confirmationIntent.count({
        where: { serverId: GUILD, consumedAt: null },
      }),
    ).toBe(1);
  });

  test("the wrong permission does not authorize another kind", async () => {
    await grant({ resource: "reports", action: "create" });
    const intentId = await mintIntent(competitionPayload());

    await expect(
      caller().explore.confirmCreationIntent({ intentId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await db.competition.count({ where: { serverId: GUILD } })).toBe(0);
  });

  test("an intent in another guild is NOT_FOUND, not FORBIDDEN", async () => {
    await grant({ resource: "reports", action: "create" });
    // The caller belongs to OTHER_GUILD too, so this is specifically about the
    // intent's guild, not about membership.
    const intentId = await mintIntent(reportPayload(OTHER_GUILD), {
      serverId: OTHER_GUILD,
    });
    trpc.setMembership([{ guildId: GUILD, asAdmin: false }]);

    await expect(
      caller().explore.confirmCreationIntent({ intentId }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("another person's intent is NOT_FOUND, not FORBIDDEN", async () => {
    await grant({ resource: "reports", action: "create" });
    const intentId = await mintIntent(reportPayload(), {
      actorDiscordId: STRANGER,
    });

    await expect(
      caller().explore.confirmCreationIntent({ intentId }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await db.report.count({ where: { serverId: GUILD } })).toBe(0);
  });

  test("a dare intent cannot be confirmed through the creation procedure", async () => {
    await grant({ resource: "reports", action: "create" });
    const dare = await db.dare.create({
      data: {
        serverId: GUILD,
        channelId: CHANNEL,
        challengerDiscordId: ACTOR,
      },
    });
    const intent = await db.confirmationIntent.create({
      data: {
        kind: "dare_publish",
        serverId: GUILD,
        dareId: dare.id,
        expectedRevision: 1,
        actorDiscordId: ACTOR,
        payload: JSON.stringify({ kind: "dare_publish" }),
        idempotencyKey: "explore-creation-dare",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    await expect(
      caller().explore.confirmCreationIntent({ intentId: intent.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const stored = await db.confirmationIntent.findUniqueOrThrow({
      where: { id: intent.id, serverId: GUILD },
    });
    expect(stored.consumedAt).toBeNull();
    await db.dare.deleteMany({ where: { serverId: GUILD } });
  });

  test("revoking the feature flag blocks an already-pending intent", async () => {
    await grant({ resource: "reports", action: "create" });
    const intentId = await mintIntent(reportPayload());
    resetFlagOverrides("explore_creation_enabled");
    addFlagOverride("explore_creation_enabled", false, { server: GUILD });

    await expect(
      caller().explore.confirmCreationIntent({ intentId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await db.report.count({ where: { serverId: GUILD } })).toBe(0);
  });

  test("an unauthenticated caller is rejected", async () => {
    const intentId = await mintIntent(reportPayload());

    await expect(
      trpc.anonCaller().explore.confirmCreationIntent({ intentId }),
    ).rejects.toThrow();
  });
});

describe("explore.confirmCreationIntent — single use", () => {
  test("an expired intent creates nothing", async () => {
    await grant({ resource: "reports", action: "create" });
    const intentId = await mintIntent(reportPayload(), {
      expiresAt: new Date(Date.now() - 1000),
    });

    const result = await caller().explore.confirmCreationIntent({ intentId });

    expect(result).toEqual({ kind: "intent_expired" });
    expect(await db.report.count({ where: { serverId: GUILD } })).toBe(0);
  });

  test("a second confirmation replays the outcome and creates nothing", async () => {
    await grant({ resource: "reports", action: "create" });
    const intentId = await mintIntent(reportPayload());

    const first = await caller().explore.confirmCreationIntent({ intentId });
    const second = await caller().explore.confirmCreationIntent({ intentId });

    expect(first).toMatchObject({ kind: "created" });
    expect(second).toMatchObject({ kind: "already_consumed" });
    expect(await db.report.count({ where: { serverId: GUILD } })).toBe(1);
    expect(await db.auditLog.count({ where: { serverId: GUILD } })).toBe(1);
  });

  test("two concurrent confirmations create exactly one entity", async () => {
    await grant({ resource: "reports", action: "create" });
    const intentId = await mintIntent(reportPayload());

    const results = await Promise.all([
      caller().explore.confirmCreationIntent({ intentId }),
      caller().explore.confirmCreationIntent({ intentId }),
    ]);

    expect(results.filter((r) => r.kind === "created")).toHaveLength(1);
    expect(await db.report.count({ where: { serverId: GUILD } })).toBe(1);
    expect(await db.auditLog.count({ where: { serverId: GUILD } })).toBe(1);
  });
});

async function statusOf(payload: ConfirmationIntentPayload) {
  return await caller().explore.creationIntentStatus({
    intentId: await mintIntent(payload),
  });
}

describe("explore.creationIntentStatus", () => {
  test("reports pending, then consumed with the stored outcome", async () => {
    await grant({ resource: "reports", action: "create" });
    const intentId = await mintIntent(reportPayload());

    const pending = await caller().explore.creationIntentStatus({ intentId });
    expect(pending).toMatchObject({
      state: "pending",
      kind: "report",
      guildId: GUILD,
      result: null,
    });

    await caller().explore.confirmCreationIntent({ intentId });
    const consumed = await caller().explore.creationIntentStatus({ intentId });
    expect(consumed.state).toBe("consumed");
    expect(consumed.result).toMatchObject({ kind: "created" });
  });

  test("hides another person's intent", async () => {
    const intentId = await mintIntent(reportPayload(), {
      actorDiscordId: STRANGER,
    });

    await expect(
      caller().explore.creationIntentStatus({ intentId }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("is blocked when the feature flag is off", async () => {
    const intentId = await mintIntent(reportPayload());
    resetFlagOverrides("explore_creation_enabled");
    addFlagOverride("explore_creation_enabled", false, { server: GUILD });

    await expect(
      caller().explore.creationIntentStatus({ intentId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  test("still reports a consumed card after the flag is switched off", async () => {
    await grant({ resource: "reports", action: "create" });
    const intentId = await mintIntent(reportPayload());
    await caller().explore.confirmCreationIntent({ intentId });
    resetFlagOverrides("explore_creation_enabled");
    addFlagOverride("explore_creation_enabled", false, { server: GUILD });

    const status = await caller().explore.creationIntentStatus({ intentId });
    expect(status.state).toBe("consumed");
    expect(status.result).toMatchObject({ kind: "created" });
  });

  test("exposes editable fields for pending report and competition cards", async () => {
    const reportIntent = await mintIntent(reportPayload());
    const reportStatus = await caller().explore.creationIntentStatus({
      intentId: reportIntent,
    });
    expect(reportStatus.editable).toMatchObject({
      title: "Weekly games",
      channelId: CHANNEL,
    });

    const compIntent = await mintIntent(
      ConfirmationIntentPayloadSchema.parse({
        ...competitionPayload(),
        includeAllTrackedPlayers: true,
      }),
    );
    const compStatus = await caller().explore.creationIntentStatus({
      intentId: compIntent,
    });
    expect(compStatus.editable).toMatchObject({
      title: "Prepared competition",
      channelId: CHANNEL,
      includeAllTrackedPlayers: true,
    });
  });

  test("describes each prepared creation, without internal identifiers", async () => {
    const competition = await statusOf(competitionPayload());
    expect(competition.facts).toMatchObject({
      kind: "competition",
      criteria: { type: "MOST_GAMES_PLAYED", queues: ["flex"] },
      visibility: "INVITE_ONLY",
      players: { names: [], missing: 0 },
      standings: null,
    });

    const subscription = await statusOf(subscriptionPayload("facts"));
    expect(subscription.facts).toEqual({
      kind: "subscription",
      alias: "Prepared",
      riotId: "Prepared#NA1",
      region: "AMERICA_NORTH",
      joinsExistingPlayer: null,
      queues: [],
    });
    expect(JSON.stringify(subscription)).not.toContain(testPuuid("facts"));

    const report = await statusOf(reportPayload());
    expect(report.facts).toMatchObject({ kind: "report", isEnabled: true });
    expect(JSON.stringify(report)).not.toContain(QUERY_TEXT);
  });

  test("names who would be in it, and never a player of another server", async () => {
    const now = new Date();
    const track = async (alias: string, serverId: DiscordGuildId) =>
      await db.player.create({
        data: {
          alias,
          serverId,
          creatorDiscordId: ACTOR,
          createdTime: now,
          updatedTime: now,
        },
      });
    const first = await track("RiverQuartz", GUILD);
    const second = await track("TidalWren", GUILD);
    const elsewhere = await track("Elsewhere", OTHER_GUILD);
    const deleted = await track("Oakheart", GUILD);
    await db.player.delete({ where: { id: deleted.id } });

    const status = await statusOf(
      ConfirmationIntentPayloadSchema.parse({
        ...competitionPayload(),
        initialPlayerIds: [second.id, first.id, elsewhere.id, deleted.id],
      }),
    );

    // Stored order. The other server's player reads as the deleted one does.
    expect(status.facts).toMatchObject({
      players: { names: ["TidalWren", "RiverQuartz"], missing: 2 },
    });
    expect(JSON.stringify(status)).not.toContain("Elsewhere");
    expect(JSON.stringify(status)).not.toContain("initialPlayerIds");
  });

  test("tells nobody else what was prepared, in the server or out of it", async () => {
    const intentId = await mintIntent(competitionPayload());
    await expect(
      caller(STRANGER).explore.creationIntentStatus({ intentId }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // The owner loses sight of it too once they leave the server.
    trpc.setMembership([{ guildId: OTHER_GUILD, asAdmin: false }]);
    await expect(
      caller().explore.creationIntentStatus({ intentId }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("explore.confirmCreationIntent — editable overrides", () => {
  test("merges valid title, schedule, and timezone overrides on report creation", async () => {
    await grant({ resource: "reports", action: "create" });
    const intentId = await mintIntent(reportPayload());

    const result = await caller().explore.confirmCreationIntent({
      intentId,
      overrides: {
        title: "Edited Monday Recap",
        cronExpression: "0 9 * * 1",
        scheduleTimezone: "America/Los_Angeles",
      },
    });

    expect(result).toMatchObject({ kind: "created", entity: "report" });
    const report = await db.report.findFirstOrThrow({
      where: { serverId: GUILD },
    });
    expect(report.title).toBe("Edited Monday Recap");
    expect(report.cronExpression).toBe("0 9 * * 1");
    expect(report.scheduleTimezone).toBe("America/Los_Angeles");
  });

  test("rejects unsupported override keys before claiming the intent", async () => {
    await grant({ resource: "reports", action: "create" });
    const intentId = await mintIntent(reportPayload());

    await expect(
      caller().explore.confirmCreationIntent({
        intentId,
        overrides: { includeAllTrackedPlayers: true },
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(await db.report.count({ where: { serverId: GUILD } })).toBe(0);
    expect(
      await db.confirmationIntent.count({
        where: { serverId: GUILD, consumedAt: null },
      }),
    ).toBe(1);
  });
});

describe("explore.confirmCreationIntent — competition includeAllTrackedPlayers", () => {
  test("enrolls all currently tracked players up to maxParticipants inside the transaction", async () => {
    await grant(
      { resource: "competitions", action: "create" },
      { resource: "competitions", action: "invite" },
    );
    const now = new Date();
    await db.player.createMany({
      data: [
        {
          alias: "Alpha",
          serverId: GUILD,
          creatorDiscordId: ACTOR,
          createdTime: now,
          updatedTime: now,
        },
        {
          alias: "Bravo",
          serverId: GUILD,
          creatorDiscordId: ACTOR,
          createdTime: now,
          updatedTime: now,
        },
        {
          alias: "Charlie",
          serverId: GUILD,
          creatorDiscordId: ACTOR,
          createdTime: now,
          updatedTime: now,
        },
      ],
    });
    const intentId = await mintIntent(
      ConfirmationIntentPayloadSchema.parse({
        ...competitionPayload(),
        maxParticipants: 2,
        includeAllTrackedPlayers: true,
      }),
    );

    const result = await caller().explore.confirmCreationIntent({ intentId });
    expect(result).toMatchObject({ kind: "created", entity: "competition" });
    if (result.kind !== "created") return;

    const participants = await db.competitionParticipant.findMany({
      where: {
        competitionId: CompetitionIdSchema.parse(result.entityId),
        status: "JOINED",
      },
    });
    expect(participants).toHaveLength(2);
  });

  test("card override toggling includeAllTrackedPlayers: true requires competitions:invite", async () => {
    await grant({ resource: "competitions", action: "create" });
    const intentId = await mintIntent(
      ConfirmationIntentPayloadSchema.parse({
        ...competitionPayload(),
        includeAllTrackedPlayers: false,
      }),
    );

    const result = await caller().explore.confirmCreationIntent({
      intentId,
      overrides: { includeAllTrackedPlayers: true },
    });
    expect(result).toMatchObject({ kind: "missing_permission" });
    expect(await db.competition.count({ where: { serverId: GUILD } })).toBe(0);
  });
});

async function seedFeedForUpdate(alias: string) {
  const now = new Date();
  const player = await db.player.create({
    data: {
      alias,
      serverId: GUILD,
      creatorDiscordId: ACTOR,
      createdTime: now,
      updatedTime: now,
    },
  });
  return await db.subscription.create({
    data: {
      playerId: player.id,
      channelId: CHANNEL,
      serverId: GUILD,
      creatorDiscordId: ACTOR,
      createdTime: now,
      updatedTime: now,
    },
  });
}

describe("explore.confirmCreationIntent — subscription_update", () => {
  const TARGET_CHANNEL = testChannelId("410099");

  test("moves feeds and sets queue filters with subscriptions:update permission", async () => {
    await grant({ resource: "subscriptions", action: "update" });
    await seedFeedForUpdate("Alpha");
    await seedFeedForUpdate("Bravo");
    const intentId = await mintIntent(
      ConfirmationIntentPayloadSchema.parse({
        kind: "subscription_update",
        guildId: GUILD,
        aliases: "all",
        fromChannelId: CHANNEL,
        toChannelId: TARGET_CHANNEL,
        filters: {
          version: 1,
          filters: [{ type: "queue", queues: ["solo", "flex"] }],
        },
      }),
    );

    const result = await caller().explore.confirmCreationIntent({ intentId });

    expect(result).toMatchObject({
      kind: "updated",
      entity: "subscription",
      guildId: GUILD,
    });
    const subs = await db.subscription.findMany({
      where: { serverId: GUILD },
    });
    expect(subs).toHaveLength(2);
    expect(subs.every((sub) => sub.channelId === TARGET_CHANNEL)).toBe(true);
    expect(subs.every((sub) => sub.filters?.includes('"solo"') === true)).toBe(
      true,
    );
    const audit = await db.auditLog.findFirst({
      where: { serverId: GUILD, action: "SUBSCRIPTION_MOVE" },
    });
    expect(audit).not.toBeNull();
  });

  test("subscriptions:create alone cannot confirm a subscription_update", async () => {
    await grant({ resource: "subscriptions", action: "create" });
    await seedFeedForUpdate("Alpha");
    const intentId = await mintIntent(
      ConfirmationIntentPayloadSchema.parse({
        kind: "subscription_update",
        guildId: GUILD,
        aliases: ["Alpha"],
        toChannelId: TARGET_CHANNEL,
      }),
    );

    await expect(
      caller().explore.confirmCreationIntent({ intentId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

async function seedConversationAndAnswer(ownerId: DiscordAccountId = ACTOR) {
  const now = new Date();
  await db.user.upsert({
    where: { id: testScoutUserId(ownerId) },
    create: {
      id: testScoutUserId(ownerId),
      discordIdentity: { create: { discordUserId: ownerId } },
      discordUsername: `user-${ownerId}`,
      analyticsUserId: `analytics-${ownerId}`,
      createdAt: now,
      updatedAt: now,
    },
    update: {},
  });
  const conversation = await db.exploreConversation.create({
    data: {
      userId: testScoutUserId(ownerId),
      title: "Solo Queue Recap",
      origin: "web",
      createdAt: now,
      updatedAt: now,
    },
  });
  const message = await db.exploreMessage.create({
    data: {
      conversationId: conversation.id,
      role: "assistant",
      content:
        "Best pick was [Ahri](scout://champion/Ahri) with [Luden's Companion](scout://item/6655) at 64% win rate.",
      createdAt: now,
    },
  });
  return { conversationId: conversation.id, messageId: message.id };
}

describe("explore.postMessageToDiscord", () => {
  test("posts a clean truncated summary when authorized", async () => {
    await grant({ resource: "reports", action: "run" });
    const { conversationId, messageId } = await seedConversationAndAnswer();
    const posted: { channelId: DiscordChannelId; content: string }[] = [];
    const restore = installExploreDiscordPoster((channelId, content) => {
      posted.push({ channelId, content });
      return Promise.resolve();
    });
    try {
      const result = await caller().explore.postMessageToDiscord({
        guildId: GUILD,
        channelId: CHANNEL,
        conversationId,
        messageId,
      });
      expect(result).toEqual({ ok: true, guildId: GUILD, channelId: CHANNEL });
      expect(posted).toHaveLength(1);
      expect(posted[0]?.channelId).toBe(CHANNEL);
      expect(posted[0]?.content).toContain("**Solo Queue Recap**");
      expect(posted[0]?.content).toContain("Ahri");
      expect(posted[0]?.content).toContain("Luden's Companion");
      expect(posted[0]?.content).not.toContain("scout://");
    } finally {
      restore();
    }
  });

  test("rejects callers without permission, non-members, and other users' messages", async () => {
    const { conversationId, messageId } = await seedConversationAndAnswer();

    // Missing permission in GUILD
    await expect(
      caller().explore.postMessageToDiscord({
        guildId: GUILD,
        channelId: CHANNEL,
        conversationId,
        messageId,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Other user's conversation is NOT_FOUND
    await grant({ resource: "reports", action: "run" });
    const foreign = await seedConversationAndAnswer(STRANGER);
    await expect(
      caller().explore.postMessageToDiscord({
        guildId: GUILD,
        channelId: CHANNEL,
        conversationId: foreign.conversationId,
        messageId: foreign.messageId,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("formatExploreDiscordSummary truncates safely under Discord's 2000-char limit", () => {
    const summary = formatExploreDiscordSummary("Long", "a".repeat(3000));
    expect(summary.length).toBeLessThanOrEqual(1950);
    expect(summary.endsWith("…")).toBe(true);
  });
});
