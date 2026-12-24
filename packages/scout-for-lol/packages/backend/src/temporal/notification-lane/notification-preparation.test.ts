import { beforeEach, describe, expect, test, vi } from "vitest";
import { DiscordGuildIdSchema, type DiscordGuildId } from "@scout-for-lol/data";
import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";

/**
 * Reading a stored notification preparation. One server's preparation must
 * never answer for another's, and evidence that contradicts its contract must
 * park the notification instead of being retried forever.
 */

const mocks = vi.hoisted(() => ({ listReceipts: vi.fn() }));

vi.mock("#src/database/index.ts", () => ({ prisma: {} }));
vi.mock("#src/database/durable/receipt-repository.ts", () => ({
  listReceipts: mocks.listReceipts,
}));

const {
  notificationPreparationKind,
  notificationPreparationScope,
  readLegacyGlobalPostmatchPreparation,
  readLegacyGlobalPrematchPreparation,
  readPostmatchPreparation,
  readPrematchPreparation,
  serializeNotificationPreparation,
} = await import("#src/temporal/notification-lane/notification-preparation.ts");
const { UndeliverableContentError } =
  await import("#src/temporal/notification/undeliverable-content.ts");

const GUILD = DiscordGuildIdSchema.parse("100000000000000001");
const OTHER_GUILD = DiscordGuildIdSchema.parse("100000000000000002");
const MATCH = RiotMatchIdSchema.parse("NA1_1000000001");
const OTHER_MATCH = RiotMatchIdSchema.parse("NA1_1000000002");

const postmatch = {
  artifact: "unsupported-queue" as const,
  riotMatchId: MATCH,
  queueId: 9999,
  gameMode: "NEWMODE",
  gameType: null,
  players: ["tracked"],
};
const prematch = {
  artifact: "prematch" as const,
  riotMatchId: MATCH,
  message: {
    kind: "text" as const,
    embed: {
      title: "In game",
      description: "",
      color: 0,
      timestamp: "2026-12-24T00:00:00.000Z",
      fields: [],
    },
  },
};
const ordinary = { guildId: GUILD, clashEnabled: false };
const clash = { guildId: GUILD, clashEnabled: true };
const globalScope = { kind: "global" as const };

function receipt(
  kind: string,
  scope: { kind: "global" } | { kind: "guild"; guildId: DiscordGuildId },
  evidence: string | null,
) {
  return { receipt: { kind, scope }, evidence };
}

/** The receipt column holds the versioned envelope as JSON text. */
function evidenceOf(
  preparation: Parameters<typeof serializeNotificationPreparation>[0],
) {
  return JSON.stringify(serializeNotificationPreparation(preparation));
}

function stored(...receipts: ReturnType<typeof receipt>[]) {
  mocks.listReceipts.mockResolvedValue(receipts);
}

beforeEach(() => {
  stored();
});

describe("a postmatch preparation", () => {
  const kind = notificationPreparationKind("postmatch");
  const evidence = evidenceOf(postmatch);

  test("is read back for the server it was prepared for, and no other", async () => {
    stored(receipt(kind, notificationPreparationScope(GUILD), evidence));
    expect(await readPostmatchPreparation(MATCH, GUILD)).toEqual(postmatch);
    expect(await readPostmatchPreparation(MATCH, OTHER_GUILD)).toBeNull();
    expect(await readLegacyGlobalPostmatchPreparation(MATCH)).toBeNull();
  });

  test("prepared globally answers only the legacy read", async () => {
    stored(receipt(kind, globalScope, evidence));
    expect(await readLegacyGlobalPostmatchPreparation(MATCH)).toEqual(
      postmatch,
    );
    expect(await readPostmatchPreparation(MATCH, GUILD)).toBeNull();
  });

  test.each([
    ["is missing", null],
    ["is not JSON", "{"],
    ["breaks its schema", JSON.stringify({ artifact: "postmatch" })],
    [
      "names another match",
      evidenceOf({
        ...postmatch,
        riotMatchId: OTHER_MATCH,
      }),
    ],
  ])("is undeliverable when its evidence %s", async (_case, broken) => {
    stored(receipt(kind, notificationPreparationScope(GUILD), broken));
    await expect(readPostmatchPreparation(MATCH, GUILD)).rejects.toBeInstanceOf(
      UndeliverableContentError,
    );
  });
});

describe("a prematch preparation", () => {
  const evidence = evidenceOf(prematch);

  test("keeps Clash and ordinary presentations apart", async () => {
    stored(
      receipt(
        notificationPreparationKind("prematch", clash),
        notificationPreparationScope(GUILD),
        evidence,
      ),
    );
    expect(await readPrematchPreparation(MATCH, clash)).toEqual(prematch);
    expect(await readPrematchPreparation(MATCH, ordinary)).toBeNull();
  });

  test("prepared globally answers only the legacy read", async () => {
    stored(
      receipt(notificationPreparationKind("prematch"), globalScope, evidence),
    );
    expect(await readLegacyGlobalPrematchPreparation(MATCH)).toEqual(prematch);
    expect(await readPrematchPreparation(MATCH, ordinary)).toBeNull();
  });
});
