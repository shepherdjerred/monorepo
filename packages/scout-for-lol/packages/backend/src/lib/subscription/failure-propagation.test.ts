import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { Prisma } from "#generated/prisma/client/index.js";
import type { Db } from "#src/database/index.ts";
import { addSubscription } from "#src/lib/subscription/add.ts";
import { addSubscriptionChannel } from "#src/lib/subscription/add-channel.ts";
import {
  excludeQueuesFromChannel,
  setChannelFilters,
  setSubscriptionFilters,
} from "#src/lib/subscription/filters.ts";
import { moveSubscription } from "#src/lib/subscription/move.ts";
import { setSubscriptionMuted } from "#src/lib/subscription/mute.ts";
import { removeSubscription } from "#src/lib/subscription/remove.ts";
import {
  createPlayerAdminFixtures,
  createTestDatabase,
  deleteIfExists,
} from "#src/testing/test-database.ts";
import {
  testAccountId,
  testChannelId,
  testGuildId,
  testPuuid,
} from "#src/testing/test-ids.ts";

const { prisma } = createTestDatabase("subscription-failure-propagation");
const guildId = testGuildId("9401");
const actorDiscordId = testAccountId("9402");
const channelA = testChannelId("9411");
const channelB = testChannelId("9412");
const { createPlayer, createSubscription } = createPlayerAdminFixtures(
  prisma,
  guildId,
  actorDiscordId,
);

function makePrismaError(code: string, message: string): Error {
  return new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: "7.10.1",
  });
}

function wrapModelMethod<TModel extends "subscription" | "account">(
  db: Db,
  modelName: TModel,
  methodName: keyof Db[TModel],
  intercept: (...args: unknown[]) => unknown,
): Db {
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop !== modelName) {
        return Reflect.get(target, prop, receiver);
      }
      const model = target[modelName];
      return new Proxy(model, {
        get(modelTarget, modelProp, modelReceiver) {
          if (modelProp !== methodName) {
            return Reflect.get(modelTarget, modelProp, modelReceiver);
          }
          return intercept;
        },
      });
    },
  });
}

async function clearGuildTables(): Promise<void> {
  await Promise.all([
    deleteIfExists(() => prisma.initialMatchHistoryImport.deleteMany()),
    deleteIfExists(() => prisma.subscription.deleteMany()),
  ]);
  await deleteIfExists(() => prisma.account.deleteMany());
  await deleteIfExists(() => prisma.player.deleteMany());
}

beforeEach(clearGuildTables);
afterAll(() => prisma.$disconnect());

describe("addSubscription failure propagation and rollback", () => {
  test("addSubscription rethrows DB errors and rolls back earlier writes in the transaction", async () => {
    const thrown = makePrismaError(
      "P2034",
      "Transaction failed due to a write conflict or a deadlock.",
    );
    const puuid = testPuuid("failure-prop-add");

    await expect(
      prisma.$transaction(async (tx) => {
        const failingTx = wrapModelMethod(tx, "subscription", "create", () => {
          throw thrown;
        });
        return addSubscription(
          {
            guildId,
            channelId: channelA,
            region: "AMERICA_NORTH",
            riotId: { game_name: "RollbackTest", tag_line: "NA1" },
            alias: "RollbackPlayer",
            creatorDiscordId: actorDiscordId,
            filters: null,
          },
          puuid,
          failingTx,
          false,
        );
      }),
    ).rejects.toBe(thrown);

    // Account + Player were inserted before subscription.create threw; the
    // transaction must have rolled them back rather than committing partials.
    expect(await prisma.player.count({ where: { serverId: guildId } })).toBe(0);
    expect(await prisma.account.count({ where: { serverId: guildId } })).toBe(
      0,
    );
    expect(
      await prisma.subscription.count({ where: { serverId: guildId } }),
    ).toBe(0);
  });

  test("addSubscription throws on missing newly-created account invariant and rolls back", async () => {
    const puuid = testPuuid("failure-prop-invariant");

    await expect(
      prisma.$transaction(async (tx) => {
        let findUniqueCalls = 0;
        const brokenTx = wrapModelMethod(tx, "account", "findUnique", () => {
          findUniqueCalls += 1;
          // 1st call: existing-account collision check (null = not taken).
          // 2nd call: post-create lookup (returning null simulates broken invariant).
          return Promise.resolve(null);
        });
        const result = await addSubscription(
          {
            guildId,
            channelId: channelA,
            region: "AMERICA_NORTH",
            riotId: { game_name: "InvariantTest", tag_line: "NA1" },
            alias: "InvariantPlayer",
            creatorDiscordId: actorDiscordId,
            filters: null,
          },
          puuid,
          brokenTx,
          false,
        );
        expect(findUniqueCalls).toBe(2);
        return result;
      }),
    ).rejects.toThrow("vanished inside its creating transaction");

    expect(await prisma.player.count({ where: { serverId: guildId } })).toBe(0);
    expect(await prisma.account.count({ where: { serverId: guildId } })).toBe(
      0,
    );
  });
});

describe("subscription mutation failure propagation", () => {
  test("removeSubscription propagates exact DB error instead of returning internal-error", async () => {
    const player = await createPlayer("RemoveFail");
    await createSubscription(player.id, channelA);
    const thrown = makePrismaError("P2034", "Write conflict on delete");
    const failingDb = wrapModelMethod(prisma, "subscription", "delete", () => {
      throw thrown;
    });

    await expect(
      removeSubscription(
        {
          guildId,
          channelId: channelA,
          alias: player.alias,
          actorDiscordId,
        },
        failingDb,
      ),
    ).rejects.toBe(thrown);
  });

  test("moveSubscription propagates non-P2002 errors and preserves P2002 domain result", async () => {
    const player = await createPlayer("MoveFail");
    await createSubscription(player.id, channelA);

    const thrown = makePrismaError("P2034", "Write conflict on move");
    const failingDb = wrapModelMethod(prisma, "subscription", "update", () => {
      throw thrown;
    });
    await expect(
      moveSubscription(
        {
          guildId,
          alias: player.alias,
          fromChannelId: channelA,
          toChannelId: channelB,
          actorDiscordId,
        },
        failingDb,
      ),
    ).rejects.toBe(thrown);

    const raceDb = wrapModelMethod(prisma, "subscription", "update", () => {
      throw makePrismaError("P2002", "Unique constraint failed");
    });
    await expect(
      moveSubscription(
        {
          guildId,
          alias: player.alias,
          fromChannelId: channelA,
          toChannelId: channelB,
          actorDiscordId,
        },
        raceDb,
      ),
    ).resolves.toEqual({ kind: "already-subscribed-in-to-channel" });
  });

  test("addSubscriptionChannel propagates non-P2002 errors and preserves P2002 domain result", async () => {
    const player = await createPlayer("AddChannelFail");
    await createSubscription(player.id, channelA);

    const thrown = makePrismaError("P2034", "Write conflict on create");
    const failingDb = wrapModelMethod(prisma, "subscription", "create", () => {
      throw thrown;
    });
    await expect(
      addSubscriptionChannel(
        {
          guildId,
          alias: player.alias,
          channelId: channelB,
          actorDiscordId,
        },
        failingDb,
      ),
    ).rejects.toBe(thrown);

    const raceDb = wrapModelMethod(prisma, "subscription", "create", () => {
      throw makePrismaError("P2002", "Unique constraint failed");
    });
    await expect(
      addSubscriptionChannel(
        {
          guildId,
          alias: player.alias,
          channelId: channelB,
          actorDiscordId,
        },
        raceDb,
      ),
    ).resolves.toEqual({ kind: "already-subscribed", channelId: channelB });
  });

  test("setSubscriptionFilters propagates exact DB error", async () => {
    const player = await createPlayer("FilterFail");
    await createSubscription(player.id, channelA);
    const thrown = makePrismaError("P2034", "Write conflict on filter update");
    const failingDb = wrapModelMethod(prisma, "subscription", "update", () => {
      throw thrown;
    });

    await expect(
      setSubscriptionFilters(
        {
          guildId,
          channelId: channelA,
          alias: player.alias,
          filters: {
            version: 1,
            filters: [{ type: "queue", queues: ["solo"] }],
          },
          actorDiscordId,
        },
        failingDb,
      ),
    ).rejects.toBe(thrown);
  });

  test("setChannelFilters propagates exact DB error", async () => {
    const thrown = makePrismaError("P2034", "Write conflict on updateMany");
    const failingDb = wrapModelMethod(
      prisma,
      "subscription",
      "updateMany",
      () => {
        throw thrown;
      },
    );

    await expect(
      setChannelFilters(
        {
          guildId,
          channelId: channelA,
          filters: null,
          actorDiscordId,
        },
        failingDb,
      ),
    ).rejects.toBe(thrown);
  });

  test("excludeQueuesFromChannel propagates DB error and rolls back partial updates", async () => {
    const first = await createPlayer("ExcludeFirst");
    const second = await createPlayer("ExcludeSecond");
    await createSubscription(first.id, channelA);
    await createSubscription(second.id, channelA);

    const thrown = makePrismaError("P2034", "Write conflict on 2nd row");
    await expect(
      prisma.$transaction(async (tx) => {
        let updates = 0;
        const originalUpdate = tx.subscription.update.bind(tx.subscription);
        const failingTx = wrapModelMethod(
          tx,
          "subscription",
          "update",
          (...args: unknown[]) => {
            updates += 1;
            if (updates === 2) {
              throw thrown;
            }
            return Reflect.apply(originalUpdate, tx.subscription, args);
          },
        );
        return excludeQueuesFromChannel(
          {
            guildId,
            channelId: channelA,
            excludedQueues: ["aram"],
            actorDiscordId,
          },
          failingTx,
        );
      }),
    ).rejects.toBe(thrown);

    // First subscription's update must have been rolled back when the second failed.
    const rows = await prisma.subscription.findMany({
      where: { serverId: guildId },
      select: { filters: true },
    });
    expect(rows).toEqual([{ filters: null }, { filters: null }]);
  });

  test("setSubscriptionMuted propagates exact DB error", async () => {
    const player = await createPlayer("MuteFail");
    await createSubscription(player.id, channelA);
    const thrown = makePrismaError("P2034", "Write conflict on mute update");
    const failingDb = wrapModelMethod(prisma, "subscription", "update", () => {
      throw thrown;
    });

    await expect(
      setSubscriptionMuted(
        {
          guildId,
          channelId: channelA,
          alias: player.alias,
          isMuted: true,
          actorDiscordId,
        },
        failingDb,
      ),
    ).rejects.toBe(thrown);
  });
});
