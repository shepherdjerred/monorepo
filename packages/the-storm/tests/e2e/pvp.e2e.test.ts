import type { Bot } from "mineflayer";
import { expect } from "vitest";
import { test } from "./fixtures.ts";
import { waitForMessage, waitUntil } from "./harness/bot.ts";
import { health, inView } from "./harness/rwf-humans.ts";

async function optIn(player: Bot) {
  const confirmation = waitForMessage(player, /Your PvP is on\./u);
  player.chat("/pvp on");
  await confirmation;
}

function attack(attacker: Bot, victim: Bot) {
  const entity = inView(attacker, victim);
  if (entity === undefined) throw new Error("The opponent left view");
  attacker.attack(entity);
}

test("survival melee requires both players to opt in", async ({
  bot,
  secondBot,
  rcon,
}) => {
  const staging = "execute in minecraft:frontier positioned 620 200 630";
  await rcon.command(`${staging} run minecraft:forceload add ~ ~ ~6 ~`);
  try {
    await waitUntil("Frontier sparring area loaded", async () => {
      const result = await rcon.command(`${staging} if loaded ~6 ~ ~`);
      return result.includes("Test passed");
    });
    await rcon.command(
      `${staging} run minecraft:fill ~ ~-1 ~-1 ~6 ~-1 ~1 stone`,
    );
    await rcon.command(`${staging} run minecraft:fill ~ ~ ~-1 ~6 ~2 ~1 air`);
  } finally {
    await rcon.command(`${staging} run minecraft:forceload remove ~ ~ ~6 ~`);
  }
  for (const [player, x] of [
    [bot, 622.5],
    [secondBot, 624.5],
  ] as const) {
    await waitUntil(
      "initial chunk",
      () => player.blockAt(player.entity.position) !== null,
    );
    await rcon.command(`minecraft:gamemode survival ${player.username}`);
    await rcon.command(
      `execute in minecraft:frontier run minecraft:tp ${player.username} ${x.toString()} 200 630.5`,
    );
    await waitUntil(
      "wilderness arrival",
      () =>
        Math.abs(player.entity.position.x - x) < 0.1 &&
        Math.abs(player.entity.position.y - 200) < 0.1,
    );
  }
  await waitUntil(
    "both players in view",
    () =>
      inView(bot, secondBot) !== undefined &&
      inView(secondBot, bot) !== undefined,
  );
  const startingHealth = await health(rcon, secondBot);
  const targetOff = waitForMessage(
    bot,
    /This player has PvP off\. Ask them to use \/pvp on/u,
  );
  attack(bot, secondBot);
  await targetOff;
  expect(await health(rcon, secondBot)).toBe(startingHealth);

  await optIn(bot);
  const ownHealth = await health(rcon, bot);
  const attackerOff = waitForMessage(
    secondBot,
    /Your PvP is off\. Turn it on with \/pvp on/u,
  );
  attack(secondBot, bot);
  await attackerOff;
  expect(await health(rcon, bot)).toBe(ownHealth);

  await optIn(secondBot);
  await waitUntil(
    "a mutually opted-in hit lands after the join protection expires",
    async () => {
      attack(bot, secondBot);
      await bot.waitForTicks(10);
      return (await health(rcon, secondBot)) < startingHealth;
    },
  );
});
