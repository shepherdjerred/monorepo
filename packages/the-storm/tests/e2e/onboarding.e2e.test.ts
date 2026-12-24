import { randomBytes } from "node:crypto";
import type { Bot } from "mineflayer";
import { describe, expect } from "vitest";
import { z } from "zod";
import { test } from "./fixtures.ts";
import { offlineUuid, resetOwner } from "./gameplay-fixtures.ts";
import { serverLogs } from "#e2e/harness/external/files.ts";
import type { ServerInfo } from "#e2e/harness/paper/server-info.ts";
import {
  collectMessages,
  connectBot,
  disconnectBot,
  waitForMessage,
  waitUntil,
} from "./harness/bot.ts";

function username(prefix: string): string {
  return `${prefix}_${randomBytes(4).toString("hex")}`;
}

const WelcomeDialogPacketSchema = z.object({
  dialog: z.object({
    data: z.object({
      value: z.object({
        actions: z.object({
          value: z.object({
            value: z.tuple([z.unknown(), z.unknown()]),
          }),
        }),
      }),
    }),
  }),
});

/** Joins once the reset login gate reopens; it refuses the account until cleanup finishes. */
async function rejoin(connect: () => Promise<Bot>): Promise<Bot> {
  let joined: Bot | undefined;
  await waitUntil(
    "reset login gate reopened",
    async () => {
      try {
        joined = await connect();
        return true;
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.includes("Your player reset is still finishing")
        ) {
          return false;
        }
        throw error;
      }
    },
    30_000,
  );
  if (joined === undefined) throw new Error("Expected a rejoined player");
  return joined;
}

/** Confirms `/reset <own name>` and waits for the whole reset to finish. */
async function resetSelf(server: ServerInfo, bot: Bot): Promise<void> {
  const name = bot.username;
  const done = `Permissions reset complete for ${offlineUuid(name)}`;
  const count = async () => {
    const logs = await serverLogs(server);
    return logs.split(done).length;
  };
  const before = await count();
  const confirmation = waitForMessage(bot, /Repeat \/reset/u);
  bot.chat(`/reset ${name}`);
  await confirmation;
  const kicked = new Promise<void>((resolve) =>
    bot.once("end", () => {
      resolve();
    }),
  );
  bot.chat(`/reset ${name}`);
  await kicked;
  await waitUntil(
    "self-reset completed",
    async () => (await count()) > before,
    30_000,
  );
}

/** Whether the server lets the bot run `/reset`; Brigadier answers an unknown command otherwise. */
async function offersReset(bot: Bot): Promise<boolean> {
  const collecting = collectMessages(bot, 1000);
  bot.chat("/reset");
  const messages = await collecting;
  return messages.some((line) => line.includes("Usage: /reset"));
}

describe("onboarding", () => {
  test("new players receive iron tools and sixteen cooked porkchops", async ({
    bot,
  }) => {
    await waitUntil("starter inventory delivered", () =>
      bot.inventory.items().some((item) => item.name === "cooked_porkchop"),
    );
    for (const name of [
      "iron_sword",
      "iron_pickaxe",
      "iron_axe",
      "iron_shovel",
      "iron_hoe",
      "white_bed",
      "written_book",
    ]) {
      expect(
        bot.inventory.items().some((item) => item.name === name),
        name,
      ).toBe(true);
    }
    expect(
      bot.inventory.items().find((item) => item.name === "cooked_porkchop")
        ?.count,
    ).toBe(16);
    expect(bot.inventory.items().some((item) => item.name === "bread")).toBe(
      false,
    );
  });

  test("a non-operator can reopen the guide without receiving another kit", async ({
    bot,
  }) => {
    await waitUntil("starter book delivered", () =>
      bot.inventory.items().some((item) => item.name === "written_book"),
    );
    const before = bot.inventory.items().map((item) => [item.name, item.count]);
    let opened = false;
    bot._client.once("open_book", () => {
      opened = true;
    });
    bot.chat("/guide");
    await waitUntil("guide book opened", () => opened);
    expect(
      bot.inventory.items().map((item) => [item.name, item.count]),
    ).toEqual(before);
  });

  test("maintenance defers for humans, blocks empty-server admission and reopens for its owner", async ({
    server,
    rcon,
  }) => {
    const owner = "onboarding-check";
    const player = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: username("m"),
    });
    try {
      expect(
        JSON.parse(await rcon.command(`storm-maintenance begin ${owner}`)),
      ).toMatchObject({ state: "occupied", players: 1 });
    } finally {
      await disconnectBot(player);
    }
    try {
      // Client socket closure precedes Paper's removal on its next tick.
      await waitUntil("server observed the departure", async () => {
        const online = await rcon.command("list");
        return online.includes("There are 0 of");
      });
      expect(
        JSON.parse(await rcon.command(`storm-maintenance begin ${owner}`)),
      ).toMatchObject({ state: "ready", players: 0 });
      expect(
        JSON.parse(await rcon.command("storm-maintenance end wrong-owner")),
      ).toMatchObject({ state: "conflict" });
      await expect(
        connectBot({
          host: server.host,
          port: server.gamePort,
          username: username("g"),
        }),
      ).rejects.toThrow(/undergoing maintenance/);
    } finally {
      expect(
        JSON.parse(await rcon.command(`storm-maintenance end ${owner}`)),
      ).toMatchObject({ state: "open" });
    }
    const admitted = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: username("o"),
    });
    await disconnectBot(admitted);
  });
});

describe("arrival welcome", () => {
  test("first-joiners see two choices before opening the biome picker", async ({
    server,
  }) => {
    const arrival: string[] = [];
    const dialogs: unknown[] = [];
    const newcomer = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: username("n"),
      onMessage: (line) => {
        arrival.push(line);
      },
      prepare: (bot) => {
        bot._client.on("packet", (data: unknown, meta: { name: string }) => {
          if (meta.name === "show_dialog") dialogs.push(data);
        });
      },
    });
    try {
      await waitUntil("welcome dialog", () => dialogs.length > 0);
      const welcome = JSON.stringify(dialogs[0]);
      expect(welcome).toContain("Welcome to The Storm");
      expect(welcome).toContain("Explore Spawn");
      expect(welcome).toContain("Pick a Biome");
      expect(welcome).not.toContain("Find a safe spot in");

      expect(WelcomeDialogPacketSchema.safeParse(dialogs[0]).success).toBe(
        true,
      );

      await waitUntil("Travel Compass delivered", () =>
        newcomer.inventory.slots
          .slice(36, 45)
          .some((item) => item?.name === "compass"),
      );
      const slot = newcomer.inventory.slots
        .slice(36, 45)
        .findIndex((item) => item?.name === "compass");
      newcomer.setQuickBarSlot(slot);
      newcomer.activateItem();
      await waitUntil("compass opens biome picker", () => dialogs.length > 1);
      newcomer.deactivateItem();
      expect(JSON.stringify(dialogs[1])).toContain("Pick a Biome");
      expect(JSON.stringify(dialogs[1])).toContain("Find a safe spot in");
      const seen = [...arrival, ...(await collectMessages(newcomer, 2000))];
      const shown = (pattern: RegExp) =>
        seen.some((line) => pattern.test(line));
      expect(shown(/Welcome to The Storm/)).toBe(false);
      expect(shown(/Use your compass to choose a biome/)).toBe(false);
      expect(shown(/You start with/)).toBe(false);
      expect(shown(/\/guide/)).toBe(false);
      expect(shown(/\/kit\b|You received the .* kit/)).toBe(false);
    } finally {
      await disconnectBot(newcomer);
    }
  });

  test("returning players are not greeted again", async ({ server }) => {
    const name = username("r");
    const firstArrival: string[] = [];
    const dialogs: unknown[] = [];
    const first = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: name,
      onMessage: (line) => {
        firstArrival.push(line);
      },
      prepare: (bot) => {
        bot._client.on("packet", (_data: unknown, meta: { name: string }) => {
          if (meta.name === "show_dialog") dialogs.push(meta.name);
        });
      },
    });
    await waitUntil("welcome dialog", () => dialogs.length > 0);
    expect(
      firstArrival.some((line) => line.includes("Welcome to The Storm")),
    ).toBe(false);
    await disconnectBot(first);

    const returningArrival: string[] = [];
    const again = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: name,
      onMessage: (line) => {
        returningArrival.push(line);
      },
      prepare: (bot) => {
        bot._client.on("packet", (_data: unknown, meta: { name: string }) => {
          if (meta.name === "show_dialog") dialogs.push(meta.name);
        });
      },
    });
    try {
      // Past the greeting delay: silence proves the server remembered.
      const seen = [
        ...returningArrival,
        ...(await collectMessages(again, 6000)),
      ];
      expect(seen.some((line) => line.includes("Welcome to The Storm"))).toBe(
        false,
      );
      expect(
        seen.some((line) =>
          line.includes("Use your compass to choose a biome"),
        ),
      ).toBe(false);
      expect(dialogs).toHaveLength(1);
    } finally {
      await disconnectBot(again);
    }
  });
});

describe("onboarding rtp", () => {
  test("newcomer at welcome plaza can /rtp without warmup and logs structured completion", async ({
    server,
  }) => {
    const messages: string[] = [];
    const newcomer = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: username("rtp"),
      onMessage: (line) => {
        messages.push(line);
      },
    });
    try {
      await waitUntil("starter inventory delivered", () =>
        newcomer.inventory
          .items()
          .some((item) => item.name === "cooked_porkchop"),
      );
      newcomer.chat("/rtp");
      await waitUntil(
        "rtp completed from welcome plaza",
        () =>
          messages.some(
            (line) =>
              line.includes("Teleported to wilderness in frontier") ||
              line.includes("LiveMap"),
          ),
        30_000,
      );
      expect(messages.some((line) => line.includes("Don't move"))).toBe(false);
      const logs = await serverLogs(server);
      expect(logs).toContain("[TheStorm] rtp-completed");
      expect(logs).not.toContain("[TheStorm] [TheStorm]");
    } finally {
      await disconnectBot(newcomer);
    }
  });
});

describe("player reset", () => {
  test("reset kicks a player and replays the complete first-join experience", async ({
    server,
    secondBot,
    rcon,
  }) => {
    const name = username("reset");
    let dialogs = 0;
    const prepare = (bot: Bot) => {
      bot._client.on("packet", (_data: unknown, meta: { name: string }) => {
        if (meta.name === "show_dialog") dialogs += 1;
      });
    };
    const connect = () =>
      connectBot({
        host: server.host,
        port: server.gamePort,
        username: name,
        prepare,
      });

    const first = await connect();
    await waitUntil("first starter kit", () =>
      first.inventory.items().some((item) => item.name === "cooked_porkchop"),
    );
    await waitUntil("first-join welcome dialog", () => dialogs === 1);
    expect(dialogs).toBe(1);
    await rcon.command(
      `item replace entity ${name} hotbar.0 with minecraft:diamond 3`,
    );
    await waitUntil("old inventory delivered", () =>
      first.inventory.items().some((item) => item.name === "diamond"),
    );
    first.chat("/sethome old");
    await Bun.sleep(500);
    await disconnectBot(first);

    const returning = await connect();
    expect(dialogs).toBe(1);
    expect(
      returning.inventory.items().some((item) => item.name === "diamond"),
    ).toBe(true);

    secondBot.chat(`/reset ${name}`);
    const deniedMessages = await collectMessages(secondBot, 500);
    expect(deniedMessages.some((line) => line.includes("Repeat /reset"))).toBe(
      false,
    );
    expect(
      returning.inventory.items().some((item) => item.name === "diamond"),
    ).toBe(true);
    await rcon.command(
      `lp user ${secondBot.username} permission set thestorm.reset true`,
    );
    await rcon.command(`reset ${name}`);
    const kicked = new Promise<void>((resolve) =>
      returning.once("end", (_reason) => resolve()),
    );
    await rcon.command(`reset ${name}`);
    await kicked;
    const fresh = await rejoin(connect);
    await waitUntil("replacement starter kit", () =>
      fresh.inventory.items().some((item) => item.name === "cooked_porkchop"),
    );
    // The kit and the welcome dialog arrive independently after the join; wait
    // for the dialog rather than assuming it precedes the kit.
    await waitUntil("replayed welcome dialog", () => dialogs >= 2);
    expect(dialogs).toBe(2);
    expect(
      fresh.inventory.items().some((item) => item.name === "diamond"),
    ).toBe(false);
    await disconnectBot(fresh);
  });

  test("an always-allowed player keeps /reset across repeated self-resets", async ({
    server,
  }) => {
    const connect = () =>
      connectBot({
        host: server.host,
        port: server.gamePort,
        username: resetOwner,
      });
    const first = await connect();
    expect(await offersReset(first)).toBe(true);
    await resetSelf(server, first);

    const second = await rejoin(connect);
    expect(await offersReset(second)).toBe(true);
    await resetSelf(server, second);

    const third = await rejoin(connect);
    expect(await offersReset(third)).toBe(true);
    await disconnectBot(third);
  });

  test("a permission grant alone is erased by a self-reset", async ({
    server,
    rcon,
  }) => {
    const name = username("grant");
    const connect = () =>
      connectBot({
        host: server.host,
        port: server.gamePort,
        username: name,
      });
    const first = await connect();
    await rcon.command(`lp user ${name} permission set thestorm.reset true`);
    await waitUntil("granted /reset", async () => offersReset(first));
    await resetSelf(server, first);

    const returning = await rejoin(connect);
    expect(await offersReset(returning)).toBe(false);
    await disconnectBot(returning);
  });
});
