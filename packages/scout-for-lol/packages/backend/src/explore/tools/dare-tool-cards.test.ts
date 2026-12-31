import { lake } from "#src/dares/dare-lake.test-fixtures.ts";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { DiscordAccountId } from "@scout-for-lol/data";
import {
  DareActionSchema,
  DareCardResultSchema,
  type DareAction,
} from "@scout-for-lol/data/model/dares/dare-tool-card.ts";
import type { DareDependencies } from "#src/dares/dare-common.ts";
import { ONE_WIN_SQL } from "#src/dares/dare-integration.test-fixtures.ts";
import { consumeDareConfirmationIntent } from "#src/dares/lifecycle/dare-intent-consume.ts";
import { createDareToolExecutors } from "#src/explore/tools/dare-tools.ts";
import { passthroughTracker } from "#src/testing/explore-tool-runner.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import {
  testAccountId,
  testChannelId,
  testGuildId,
  testPuuid,
} from "#src/testing/test-ids.ts";

/**
 * The real Dare tools, read back through the schema the web app draws its
 * cards from. A tool that stops sending what a card needs, or a new action the
 * card has no words for, fails here rather than losing the card in silence.
 */
const { prisma } = createTestDatabase("explore-dare-cards");
const dependencies: DareDependencies = {
  prismaClient: prisma,
  isPolicyEnabled: (name) => Promise.resolve(name === "dares_enabled"),
};

const SERVER = testGuildId("931");
const CHALLENGER = testAccountId("932");
const TARGET = testAccountId("933");

const DEFINITION = {
  originalText: "I dare RiverQuartz to win a game",
  displayTitle: "RiverQuartz wins one",
  statusPhrases: {},
  targetKeys: ["T1"],
  queryText: ONE_WIN_SQL,
  plainLanguage: "RiverQuartz wins at least one eligible game.",
  deadlineSpec: { kind: "relative", days: 7 },
};

function tools(requesterId: DiscordAccountId) {
  return createDareToolExecutors({
    capability: { serverId: SERVER },
    requesterId,
    conversationId: "00000000-0000-4000-8000-000000000931",
    originChannelId: testChannelId("934"),
    track: passthroughTracker,
    dependencies,
  });
}

/** The card a tool result becomes, or a failure naming what is wrong with it. */
async function draftCard(output: Promise<unknown>) {
  const card = DareCardResultSchema.parse(await output);
  if (card.kind === "confirmation_required")
    throw new Error("Expected a draft, got a confirmation.");
  return card;
}

async function prepare(
  action: DareAction,
  requesterId: DiscordAccountId,
  dare: { dareId: number; revision: number },
) {
  const card = DareCardResultSchema.parse(
    await tools(requesterId).prepareAction({
      dareId: dare.dareId,
      expectedRevision: dare.revision,
      payload: { kind: `dare_${action}` },
    }),
  );
  if (card.kind !== "confirmation_required")
    throw new Error("Expected a confirmation, got a draft.");
  return card.data;
}

beforeAll(async () => {
  lake.achieved = false;
  await prisma.player.create({
    data: {
      alias: "RiverQuartz",
      discordId: TARGET,
      serverId: SERVER,
      creatorDiscordId: CHALLENGER,
      createdTime: new Date("2026-01-01T00:00:00.000Z"),
      updatedTime: new Date("2026-01-01T00:00:00.000Z"),
      accounts: {
        create: {
          alias: "RiverQuartz",
          puuid: testPuuid("dare-card-target"),
          region: "AMERICA_NORTH",
          serverId: SERVER,
          creatorDiscordId: CHALLENGER,
          createdTime: new Date("2026-01-01T00:00:00.000Z"),
          updatedTime: new Date("2026-01-01T00:00:00.000Z"),
        },
      },
    },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

test("every Dare the tools can draft, revise or prepare makes a card", async () => {
  const created = await draftCard(tools(CHALLENGER).create(DEFINITION));
  expect(created.kind).toBe("created");
  expect(created.data.targetAliases).toEqual(["RiverQuartz"]);

  const revised = await draftCard(
    tools(CHALLENGER).revise({
      ...DEFINITION,
      dareId: created.data.dareId,
      expectedRevision: created.data.revision,
    }),
  );
  expect(revised.kind).toBe("revised");
  expect(revised.data.revision).toBe(2);
  expect(revised.data.targetAliases).toEqual(["RiverQuartz"]);

  const publish = await prepare("publish", CHALLENGER, revised.data);
  expect(publish.plainLanguage).toBe(DEFINITION.plainLanguage);
  const published = await consumeDareConfirmationIntent(
    {
      intentId: publish.intentId,
      serverId: SERVER,
      actorDiscordId: CHALLENGER,
    },
    dependencies,
  );
  expect(published.kind).toBe("published");

  const answers = await Promise.all([
    prepare("accept", TARGET, revised.data),
    prepare("decline", TARGET, revised.data),
    prepare("cancel", CHALLENGER, revised.data),
  ]);
  const cards = [publish, ...answers];
  for (const card of cards) {
    expect(card.targetAliases).toEqual(["RiverQuartz"]);
  }
  const prepared = cards.map((card) => card.action);
  expect(prepared.toSorted()).toEqual(DareActionSchema.options.toSorted());
});
