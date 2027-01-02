import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { expect } from "vitest";
import { test } from "#e2e/fixtures.ts";
import { waitForMessage, waitUntil } from "#e2e/harness/bot.ts";
import {
  arm,
  click,
  fight,
  goTo,
  hollow,
  inside,
  leave,
  protect,
  spire,
  takePrize,
  watch,
} from "#e2e/harness/skylands/landmarks.ts";

function breezes(bot: Bot): number {
  return Object.values(bot.entities).filter((e) => e.name === "breeze").length;
}

test("the Storm Spire can be climbed, won and looted", async ({
  rcon,
  bot,
}) => {
  const seen = watch(bot);
  await rcon.command(`${inside} run difficulty normal`);
  await rcon.command(`gamemode survival ${bot.username}`);
  await goTo(rcon, bot, spire.start);
  await waitUntil(
    "the climb begins",
    () => seen.titles.some((title) => title.includes("Climb the Spire")),
    20_000,
  );

  // Away from a rod the lightning hurts; under it nothing happens.
  await goTo(rcon, bot, spire.open);
  const before = bot.health;
  await waitUntil("lightning strikes", () => bot.health < before, 20_000);
  await rcon.command(
    `effect give ${bot.username} minecraft:instant_health 1 9`,
  );
  await goTo(rcon, bot, spire.rod);
  await waitUntil("the bot is well again", () => bot.health >= 19, 20_000);
  await waitUntil(
    "the rod takes a strike",
    () => seen.bar.some((text) => text.includes("Sheltered")),
    30_000,
  );
  expect(bot.health).toBeGreaterThanOrEqual(19);

  // The vault is shut while the boss is there.
  await arm(rcon, bot);
  await protect(rcon, bot);
  await goTo(rcon, bot, spire.rest);
  await waitUntil(
    "the climb is done",
    () => seen.titles.some((title) => title.includes("storm has drawn back")),
    20_000,
  );
  await goTo(rcon, bot, spire.summit);
  await waitUntil("the Tempest appears", () => breezes(bot) === 1, 30_000);
  await goTo(rcon, bot, spire.vaultFront);
  const shut = waitForMessage(bot, /sealed until its guardian/u, 10_000);
  await click(bot, spire.vault);
  await shut;

  // Everybody leaves in the middle of the fight, so it starts over from the first step.
  const over = waitForMessage(bot, /The challenge starts over/u, 90_000);
  await leave(rcon, bot, new Vec3(1680, 290, 1692));
  await over;
  const climbs = seen.titles.filter((t) =>
    t.includes("Climb the Spire"),
  ).length;
  await goTo(rcon, bot, spire.vaultFront);
  // Long enough for a Tempest that stayed behind to be seen.
  await bot.waitForTicks(40);
  expect(breezes(bot)).toBe(0);
  const unpaid = waitForMessage(bot, /sealed until its guardian/u, 10_000);
  await click(bot, spire.vault);
  await unpaid;
  await goTo(rcon, bot, spire.start);
  await waitUntil(
    "the climb begins again",
    () =>
      seen.titles.filter((t) => t.includes("Climb the Spire")).length > climbs,
    20_000,
  );
  await goTo(rcon, bot, spire.rest);
  await waitUntil(
    "the second climb is done",
    () =>
      seen.titles.filter((t) => t.includes("storm has drawn back")).length > 1,
    20_000,
  );
  await goTo(rcon, bot, spire.summit);
  await waitUntil("one Tempest appears", () => breezes(bot) === 1, 30_000);

  await fight(
    rcon,
    bot,
    () => seen.chat.some((text) => text.includes("The vault is open")),
    { centre: spire.summit, radius: 20, limitMs: 120_000 },
  );
  const prize = await takePrize(rcon, bot, spire.vaultFront, spire.vault);
  process.stdout.write(`${prize}\n`);
}, 480_000);

test("a chest gives every player their own find, once", async ({
  rcon,
  bot,
  secondBot,
}) => {
  for (const player of [bot, secondBot]) {
    await rcon.command(`gamemode survival ${player.username}`);
    await protect(rcon, player);
    await goTo(rcon, player, new Vec3(1593, 221, 1701));
    const block = player.blockAt(spire.chest);
    if (block === null) throw new Error("the chest is not seen");
    const first = await player.openContainer(block);
    const found = first.containerItems();
    expect(found.length).toBeGreaterThan(0);
    await player.closeWindow(first);
    await waitUntil(
      "what was left in the chest is theirs",
      () => player.inventory.items().length > 0,
    );
    const second = await player.openContainer(block);
    expect(second.containerItems()).toHaveLength(0);
    await player.closeWindow(second);
  }
}, 180_000);

test("the Root Hollow sends five waves and pays", async ({ rcon, bot }) => {
  const seen = watch(bot);
  await rcon.command(`${inside} run difficulty normal`);
  await rcon.command(`gamemode survival ${bot.username}`);
  await arm(rcon, bot);
  await protect(rcon, bot);
  await goTo(rcon, bot, hollow.floor);
  try {
    await fight(
      rcon,
      bot,
      () => seen.chat.some((text) => text.includes("The vault is open")),
      { centre: hollow.floor, radius: 24, limitMs: 240_000 },
    );
  } catch (error) {
    throw new Error(JSON.stringify(seen), { cause: error });
  }
  for (const wave of [
    "Rootlings",
    "Snarers",
    "Bark Guards",
    "Sap Tenders",
    "The Brood Mother",
  ])
    expect(seen.titles.some((title) => title.includes(wave))).toBe(true);
  const prize = await takePrize(rcon, bot, hollow.vaultFront, hollow.vault);
  process.stdout.write(`${prize}\n`);
}, 360_000);
