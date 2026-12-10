import { describe, expect } from "vitest";
import type { Bot } from "mineflayer";
import { test } from "#e2e/fixtures.ts";
import {
  connectBot,
  disconnectBot,
  waitForMessage,
  waitUntil,
} from "#e2e/harness/bot.ts";

/** Mineflayer window slots: 9-35 are the main inventory, 36-44 the hotbar. */
const HOTBAR_START = 36;
const HOTBAR_END = 44;

function slotsOf(bot: Bot, name: string): number[] {
  return bot.inventory
    .items()
    .filter((item) => item.name === name)
    .map((item) => item.slot);
}

/** The first hotbar slot holding {@code name}, or undefined when none does. */
function hotbarSlotOf(bot: Bot, name: string): number | undefined {
  return slotsOf(bot, name).find(
    (slot) => slot >= HOTBAR_START && slot <= HOTBAR_END,
  );
}

/** Drops the Travel Compass and waits for the server to confirm it was put away. */
async function putCompassAway(bot: Bot): Promise<void> {
  const compass = bot.inventory.items().find((item) => item.name === "compass");
  if (compass === undefined) throw new Error("Travel Compass missing");
  const putAway = waitForMessage(bot, /Travel Compass put away/u);
  await bot.tossStack(compass);
  await putAway;
}

/** A lava column at x=3000 beside a one-block stone ledge, in a force-loaded chunk. */
async function buildUnsafeColumn(
  run: (command: string) => Promise<string>,
): Promise<void> {
  await run("execute in minecraft:frontier run forceload add 3000 0");
  await run(
    "execute in minecraft:frontier run fill 3000 -64 0 3000 90 0 minecraft:lava",
  );
  await run(
    "execute in minecraft:frontier run fill 3001 60 0 3001 63 0 minecraft:stone",
  );
  await run(
    "execute in minecraft:frontier run fill 3001 64 0 3001 90 0 minecraft:air",
  );
  expect(
    await run(
      "execute in minecraft:frontier if block 3000 -61 0 minecraft:lava",
    ),
  ).toContain("Test passed");
  expect(
    await run(
      "execute in minecraft:frontier if block 3001 63 0 minecraft:stone",
    ),
  ).toContain("Test passed");
}

describe("newcomer compass on native Paper", () => {
  test("the Travel Compass opens the picker, moves freely, and survives reconnect and death", async ({
    bot,
    server,
    rcon,
  }) => {
    await waitUntil(
      "Travel Compass in the hotbar",
      () => hotbarSlotOf(bot, "compass") !== undefined,
    );
    const hotbarSlot = hotbarSlotOf(bot, "compass");
    if (hotbarSlot === undefined) throw new Error("Travel Compass missing");
    let opened = false;
    bot._client.once("show_dialog", () => {
      opened = true;
    });
    bot.setQuickBarSlot(hotbarSlot - HOTBAR_START);
    bot.activateItem();
    await waitUntil("compass reopens the biome picker", () => opened);
    bot.deactivateItem();
    const stored = bot.inventory.firstEmptyInventorySlot(false);
    if (stored === null || stored >= HOTBAR_START)
      throw new Error("no empty main inventory slot");
    await bot.moveSlotItem(hotbarSlot, stored);
    await bot.waitForTicks(10);
    expect(slotsOf(bot, "compass")).toEqual([stored]);
    expect(bot.inventory.slots[hotbarSlot]).toBeNull();
    await disconnectBot(bot);
    const returning = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: bot.username,
    });
    try {
      await waitUntil(
        "moved compass stays where it was put after reconnect",
        () => returning.inventory.slots[stored]?.name === "compass",
      );
      await returning.waitForTicks(10);
      expect(slotsOf(returning, "compass")).toEqual([stored]);
      await rcon.command(`minecraft:tp ${returning.username} 4000.5 65 0.5`);
      let died = false;
      returning.once("death", () => {
        died = true;
      });
      await rcon.command(`kill ${returning.username}`);
      await waitUntil("player death observed", () => died);
      await waitUntil(
        "player respawns with compass",
        () => returning.health > 0 && slotsOf(returning, "compass").length > 0,
      );
      await returning.waitForTicks(10);
      expect(slotsOf(returning, "compass")).toHaveLength(1);
    } finally {
      await disconnectBot(returning);
    }
  });

  test("dropping puts the compass away until /travelcompass, and Return recovers beside an unsafe column", async ({
    bot,
    rcon,
  }) => {
    await waitUntil(
      "Travel Compass arrives",
      () => hotbarSlotOf(bot, "compass") !== undefined,
    );
    await putCompassAway(bot);
    await bot.waitForTicks(10);
    expect(slotsOf(bot, "compass")).toEqual([]);
    expect(
      Object.values(bot.entities).filter(
        (entity) =>
          entity.name === "item" &&
          entity.position.distanceTo(bot.entity.position) < 8,
      ),
    ).toHaveLength(0);

    const restored = waitForMessage(
      bot,
      /Travel Compass is in your inventory/u,
    );
    bot.chat("/travelcompass");
    await restored;
    await waitUntil(
      "/travelcompass gives the compass back",
      () => hotbarSlotOf(bot, "compass") !== undefined,
    );
    await putCompassAway(bot);

    await buildUnsafeColumn(async (command) => rcon.command(command));
    let firstDeath = false;
    bot.once("death", () => {
      firstDeath = true;
    });
    await rcon.command(
      `execute in minecraft:frontier run minecraft:tp ${bot.username} 3000.5 64 0.5`,
    );
    await rcon.command(`kill ${bot.username}`);
    await waitUntil(
      "Return to Death Point arrives in the hotbar after unsafe death",
      () =>
        firstDeath &&
        bot.health > 0 &&
        hotbarSlotOf(bot, "recovery_compass") !== undefined,
    );
    // A put-away compass is not handed back by death or respawn.
    expect(slotsOf(bot, "compass")).toEqual([]);
    await rcon.command(
      "execute in minecraft:frontier run fill 3001 64 0 3001 90 0 minecraft:air",
    );
    const returnSlot = hotbarSlotOf(bot, "recovery_compass");
    if (returnSlot === undefined) throw new Error("Return missing");
    bot.setQuickBarSlot(returnSlot - HOTBAR_START);
    bot.activateItem();
    await bot.waitForTicks(40);
    expect(Math.abs(bot.entity.position.x - 3000.5)).toBeLessThanOrEqual(8);
    expect(Math.abs(bot.entity.position.z - 0.5)).toBeLessThanOrEqual(8);
    expect(bot.health).toBeGreaterThan(0);
    expect(slotsOf(bot, "recovery_compass")).toEqual([]);

    let secondDeath = false;
    bot.once("death", () => {
      secondDeath = true;
    });
    await rcon.command(`kill ${bot.username}`);
    await waitUntil(
      "second Return arrives",
      () =>
        secondDeath &&
        bot.health > 0 &&
        slotsOf(bot, "recovery_compass").length === 1,
    );
    const token = bot.inventory
      .items()
      .find((item) => item.name === "recovery_compass");
    if (token === undefined) throw new Error("Return missing");
    await bot.tossStack(token);
    await waitUntil(
      "Return can be thrown away",
      () => slotsOf(bot, "recovery_compass").length === 0,
    );
    await rcon.command(
      "execute in minecraft:frontier run forceload remove 3000 0",
    );
  }, 60_000);

  test("only the first human into an empty server gets a clear morning", async ({
    server,
    rcon,
  }) => {
    // Vanilla rain fades in and out over ticks, so poll the server's view.
    const overworldWeather = (raining: boolean) =>
      waitUntil(`overworld raining=${String(raining)}`, async () =>
        /Test passed/u.test(
          await rcon.command(
            `execute in minecraft:overworld if predicate {type:"minecraft:weather_check",raining:${String(raining)}}`,
          ),
        ),
      );
    await rcon.command("execute in minecraft:overworld run time set 18000");
    await rcon.command("execute in minecraft:overworld run weather rain");
    const first = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: "clear_first",
    });
    try {
      await waitUntil(
        "first join clears morning",
        () => first.time.timeOfDay < 2000 && !first.isRaining,
      );
      await overworldWeather(false);
      const guide = waitForMessage(first, /The Storm Command Guide/u);
      first.chat("/help");
      await guide;
      await rcon.command("execute in minecraft:overworld run time set 18000");
      await rcon.command("execute in minecraft:overworld run weather rain");
      const second = await connectBot({
        host: server.host,
        port: server.gamePort,
        username: "clear_second",
      });
      try {
        await second.waitForTicks(20);
        expect(second.time.timeOfDay).toBeGreaterThan(12_000);
        await overworldWeather(true);
      } finally {
        await disconnectBot(second);
      }
    } finally {
      await disconnectBot(first);
    }
  });
});
