import { describe, expect } from "vitest";
import { test } from "./fixtures.ts";
import { serverLogs } from "#e2e/harness/external/files.ts";
import { waitForMessage, waitUntil } from "./harness/bot.ts";

describe("The Storm plugin", () => {
  test("enables on Paper 26.3 after LuckPerms with E2E modules on", async ({
    server,
  }) => {
    const logs = await serverLogs(server);
    const luckPerms = logs.indexOf("[LuckPerms] Enabling LuckPerms");
    const storm = logs.indexOf("[TheStorm] Enabling TheStorm");
    expect(luckPerms).toBeGreaterThanOrEqual(0);
    // paper-plugin.yml requires LuckPerms to load first.
    expect(storm).toBeGreaterThan(luckPerms);
    // These modules power the mechanics, AI staff and Search and Destroy suites.
    const enabled = /\[TheStorm\] Enabled modules: \[(.*?)\]/u.exec(logs);
    expect(enabled?.[1]?.split(", ").toSorted()).toEqual([
      "agent",
      "chat",
      "economy",
      "essentials",
      "mail",
      "messages",
      "mobs",
      "qol",
      "reset",
      "rwf",
      "safety",
      "settings",
      "tickets",
      "towns",
      "tracks",
      "world",
    ]);
    expect(logs).toContain(
      "Prepared synthetic fixtures for Storm modules [world, towns, essentials, rwf]",
    );
    expect(logs).toContain(
      "[TheStormMechanicsE2E] Enabled real-Paper mechanics E2E harness",
    );
    expect(logs).not.toContain("Error occurred while enabling TheStorm");
    // Every registered root needs a commands/<module>.yml catalog entry.
    expect(logs).not.toContain("Command catalog: ");
  });

  test("a player can browse documentation and collect a travel field guide", async ({
    bot,
    rcon,
  }) => {
    await waitUntil("starter book delivered", () =>
      bot.inventory.items().some((item) => item.name === "written_book"),
    );
    const bookCount = () =>
      bot.inventory.items().filter((item) => item.name === "written_book")
        .length;
    const before = bookCount();
    let opened = false;
    bot._client.once("open_book", () => {
      opened = true;
    });
    bot.chat("/docs");
    await waitUntil("documentation book opened", () => opened);
    expect(bookCount()).toBe(before);

    const list = waitForMessage(bot, /\/docs travel\b/u);
    bot.chat("/docs list");
    await list;

    const url = "https://docs.ts-mc.net/survival/travel/";
    const packets: unknown[] = [];
    const onChat = (packet: unknown) => {
      packets.push(packet);
    };
    bot._client.on("system_chat", onChat);
    try {
      bot.chat("/docs travel");
      await waitUntil("travel URL with open and copy actions", () =>
        packets.some((packet) => {
          const wire = JSON.stringify(packet);
          return (
            wire.includes(url) &&
            wire.includes("open_url") &&
            wire.includes("copy_to_clipboard")
          );
        }),
      );
    } finally {
      bot._client.off("system_chat", onChat);
    }

    bot.chat("/docs travel book");
    await waitUntil("travel guide delivered", () => bookCount() === before + 1);
    const title = await rcon.command(
      `data get entity ${bot.username} Inventory[{id:"minecraft:written_book",components:{"minecraft:written_book_content":{generation:3}}}].components."minecraft:written_book_content".title.raw`,
    );
    expect(title).toContain("Travel and Worlds");
  });
});
