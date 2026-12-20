import { AttachmentBuilder, EmbedBuilder } from "discord.js";
import { ApplicationFailure } from "@temporalio/common";
import { beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  RiotMatchIdSchema,
  S3ObjectKeySchema,
  Sha256DigestSchema,
} from "@scout-for-lol/domain/identity/brands.ts";

const stubs = vi.hoisted(() => ({
  resolveScoutObservedMatchContext: vi.fn(),
  resolvePostmatchDeliveryChannels: vi.fn(),
  prepareMatchReport: vi.fn(),
  attachPreparedMatchReport: vi.fn(),
}));

vi.mock("#src/evidence/report-scoreboard.ts", () => ({
  readReportScoreboard: async () => null,
}));
vi.mock("#src/temporal/match/match-context.ts", () => ({
  resolveScoutObservedMatchContext: stubs.resolveScoutObservedMatchContext,
}));
vi.mock("#src/league/tasks/notification-filters.ts", () => ({
  resolvePostmatchDeliveryChannels: stubs.resolvePostmatchDeliveryChannels,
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

const MATCH = RiotMatchIdSchema.parse("NA1_9301");
const IMAGE = new Uint8Array([137, 80, 78, 71, 1]);
const GuildIdsSchema = z.object({ targetGuildIds: z.array(z.string()) });

beforeEach(() => {
  vi.clearAllMocks();
  stubs.resolveScoutObservedMatchContext.mockResolvedValue({
    matchId: MATCH,
    riotMatchId: MATCH,
    matchData: {
      info: { queueId: 420, gameMode: "CLASSIC", gameType: "MATCHED_GAME" },
    },
    trackedPlayers: [
      { alias: "jerred", league: { leagueAccount: { puuid: "p".repeat(78) } } },
    ],
  });
  stubs.resolvePostmatchDeliveryChannels.mockResolvedValue({
    subscribed: [],
    deliverable: [],
    guildIds: ["300000000000000003", "300000000000000004"],
  });
  stubs.prepareMatchReport.mockResolvedValue({
    model: { queueType: "solo" },
    content: `jerred finished a solo game\n\n${inlineMatchLink(MATCH)}`,
    components: "inline-match-link",
  });
});

test("prepares the report's JSON before creating the Discord attachment", async () => {
  const prepared = await preparePostmatchNotification(MATCH);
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

test("prepares the live model for every guild receiving the report", async () => {
  await preparePostmatchNotification(MATCH);
  expect(stubs.resolvePostmatchDeliveryChannels).toHaveBeenCalledWith({
    puuids: ["p".repeat(78)],
    queueType: "solo",
  });
  const rawOptions: unknown = stubs.prepareMatchReport.mock.calls[0]?.[2];
  expect(GuildIdsSchema.parse(rawOptions).targetGuildIds).toEqual([
    "300000000000000003",
    "300000000000000004",
  ]);
  expect(rawOptions).not.toHaveProperty("prefetchedRankChanges");
});

test("an intent with no report model fails non-retryably", async () => {
  stubs.prepareMatchReport.mockResolvedValue(undefined);
  await expect(preparePostmatchNotification(MATCH)).rejects.toSatisfy(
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
