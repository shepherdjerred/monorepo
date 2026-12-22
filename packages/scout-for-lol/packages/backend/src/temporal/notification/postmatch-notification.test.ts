import { AttachmentBuilder, EmbedBuilder } from "discord.js";
import { ApplicationFailure } from "@temporalio/common";
import { beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  DiscordGuildIdSchema,
  PlayerConfigEntrySchema,
} from "@scout-for-lol/data";
import {
  RiotMatchIdSchema,
  S3ObjectKeySchema,
  Sha256DigestSchema,
} from "@scout-for-lol/domain/identity/brands.ts";

const stubs = vi.hoisted(() => ({
  resolveGuildObservedMatchContext: vi.fn(),
  prepareMatchReport: vi.fn(),
  attachPreparedMatchReport: vi.fn(),
}));

vi.mock("#src/evidence/report-scoreboard.ts", () => ({
  readReportScoreboard: async () => null,
}));
vi.mock("#src/temporal/match/match-context.ts", () => ({
  resolveGuildObservedMatchContext: stubs.resolveGuildObservedMatchContext,
}));
vi.mock("#src/league/tasks/postmatch/match-report-generator.ts", () => ({
  prepareMatchReport: stubs.prepareMatchReport,
  attachPreparedMatchReport: stubs.attachPreparedMatchReport,
}));

const {
  buildPostmatchNotificationMessage,
  buildPreparedPostmatchNotificationMessage,
  buildUnsupportedQueueNotificationMessage,
  preparePostmatchNotification,
} = await import("#src/temporal/notification/postmatch-notification.ts");
const { inlineMatchLink, matchLinkComponents } =
  await import("#src/league/tasks/postmatch/match-report-components.ts");
const { createGuildTrackedRoster } =
  await import("#src/database/tenancy/scope.ts");

const MATCH = RiotMatchIdSchema.parse("NA1_9301");
const GUILD = DiscordGuildIdSchema.parse("300000000000000009");
const IMAGE = new Uint8Array([137, 80, 78, 71, 1]);

beforeEach(() => {
  vi.clearAllMocks();
  stubs.resolveGuildObservedMatchContext.mockImplementation(
    async (
      _matchId: unknown,
      guildId: ReturnType<typeof DiscordGuildIdSchema.parse>,
    ) => ({
      matchId: MATCH,
      riotMatchId: MATCH,
      matchData: {
        info: { queueId: 420, gameMode: "CLASSIC", gameType: "MATCHED_GAME" },
      },
      roster: createGuildTrackedRoster(guildId, [
        PlayerConfigEntrySchema.parse({
          alias: "jerred",
          league: {
            leagueAccount: { puuid: "p".repeat(78), region: "AMERICA_NORTH" },
          },
        }),
      ]),
    }),
  );
  stubs.prepareMatchReport.mockResolvedValue({
    model: { queueType: "solo" },
    content: `jerred finished a solo game\n\n${inlineMatchLink(MATCH)}`,
    components: "inline-match-link",
  });
});

test("prepares the report's JSON before creating the Discord attachment", async () => {
  const prepared = await preparePostmatchNotification(MATCH, GUILD);
  expect(prepared).toEqual({
    model: { queueType: "solo" },
    content: `jerred finished a solo game\n\n${inlineMatchLink(MATCH)}`,
    components: "inline-match-link",
  });
  expect(stubs.attachPreparedMatchReport).not.toHaveBeenCalled();

  const message = {
    content: prepared.content,
    files: [new AttachmentBuilder(Buffer.from(IMAGE)).setName(`${MATCH}.png`)],
    embeds: [new EmbedBuilder({ image: { url: `attachment://${MATCH}.png` } })],
  };
  stubs.attachPreparedMatchReport.mockResolvedValue(message);
  const { signal } = new AbortController();
  await expect(
    buildPreparedPostmatchNotificationMessage(MATCH, prepared, signal),
  ).resolves.toEqual(message);
  expect(stubs.attachPreparedMatchReport).toHaveBeenCalledWith(
    prepared,
    MATCH,
    undefined,
    signal,
  );
});

test("scopes the observed roster to the target guild", async () => {
  const guildId = DiscordGuildIdSchema.parse("300000000000000009");
  await preparePostmatchNotification(MATCH, guildId);
  expect(stubs.resolveGuildObservedMatchContext).toHaveBeenCalledWith(
    MATCH,
    guildId,
  );
  const rawRoster: unknown = stubs.prepareMatchReport.mock.calls[0]?.[1];
  expect(rawRoster).toMatchObject({ guildId });
  expect(stubs.prepareMatchReport.mock.calls[0]).toHaveLength(2);
});

test("an intent with no report model fails non-retryably", async () => {
  stubs.prepareMatchReport.mockResolvedValue(undefined);
  await expect(preparePostmatchNotification(MATCH, GUILD)).rejects.toSatisfy(
    (error: unknown) =>
      error instanceof ApplicationFailure && error.nonRetryable === true,
  );
});

test("rebuilds a legacy link-button message from its attested attachment", () => {
  const message = buildPostmatchNotificationMessage(MATCH, {
    image: IMAGE,
    evidence: {
      artifact: "report",
      riotMatchId: MATCH,
      image: {
        objectKey: S3ObjectKeySchema.parse(
          "games/2026/09/16/NA1_9301/report.png",
        ),
        digest: Sha256DigestSchema.parse("f".repeat(64)),
        bytes: IMAGE.byteLength,
        contentType: "image/png",
      },
      content: "jerred finished a solo game",
      components: "match-link",
    },
  });
  expect(message).toEqual({
    content: "jerred finished a solo game",
    files: [new AttachmentBuilder(Buffer.from(IMAGE)).setName(`${MATCH}.png`)],
    embeds: [new EmbedBuilder({ image: { url: `attachment://${MATCH}.png` } })],
    components: matchLinkComponents(MATCH),
  });
});

test("an unsupported-queue notice says that the game was recorded", () => {
  const message = buildUnsupportedQueueNotificationMessage({
    evidence: {
      artifact: "unsupported-queue",
      riotMatchId: MATCH,
      queueId: 9999,
      gameMode: "NEWMODE",
      gameType: "MATCHED_GAME",
      players: ["jerred", "alice"],
    },
  });

  expect(message.files).toBeUndefined();
  expect(message.embeds).toHaveLength(1);
  const embed = z
    .object({ title: z.string(), description: z.string() })
    .parse(
      (message.embeds ?? []).map((e) => ("toJSON" in e ? e.toJSON() : e))[0],
    );
  expect(embed.title).toBe("Game type not supported yet");
  expect(embed.description).toBe(
    "jerred, alice finished a game in queue 9999 (NEWMODE). Scout does not support reports for this mode yet, but the game was recorded.",
  );
});
