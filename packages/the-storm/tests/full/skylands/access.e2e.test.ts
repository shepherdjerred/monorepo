import type { Bot } from "mineflayer";
import { expect } from "vitest";
import { test } from "#e2e/fixtures.ts";
import {
  connectBot,
  disconnectBot,
  waitForMessage,
  waitUntil,
} from "#e2e/harness/bot.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";
import {
  accessRefresh,
  admit,
  arrives,
  inSkylands,
  send,
  setAccess,
} from "#e2e/harness/skylands/entry.ts";

const closed = /Skylands is being rebuilt/u;
// Open sky, clear of the protected arrival area.
const inside = "execute in minecraft:skylands";

async function refused(bot: Bot, command: () => unknown): Promise<void> {
  const told = waitForMessage(bot, closed, 20_000);
  await command();
  await told;
}

async function buildPlatform(rcon: RconClient): Promise<void> {
  await rcon.command(`${inside} run forceload add 1000 1000`);
  await waitUntil("the Skylands platform is loaded", async () => {
    const reply = await rcon.command(`${inside} if loaded 1000 250 1000`);
    return reply.includes("Test passed");
  });
  await rcon.command(
    `${inside} run fill 993 250 993 1007 250 1007 minecraft:stone`,
  );
  await rcon.command(
    `${inside} run fill 993 251 993 1007 255 1007 minecraft:air`,
  );
}

test("only listed players get into Skylands, by any route, and losing access moves them out", async ({
  server,
  brain,
  rcon,
  bot,
  secondBot,
}) => {
  const listed = bot.username;
  const outsider = secondBot.username;
  let returning: Bot | undefined;
  try {
    await buildPlatform(rcon);
    await admit(brain.port, bot, secondBot);
    await arrives(rcon, listed);
    await arrives(rcon, outsider);
    for (const player of [bot, secondBot]) {
      const saved = waitForMessage(player, /Home sky/u, accessRefresh);
      player.chat("/sethome sky");
      await saved;
    }
    await rcon.command(`${inside} run spawnpoint ${outsider} 1000 251 1000`);

    // Taken off the list while inside.
    const sentOut = waitForMessage(secondBot, closed, accessRefresh);
    await admit(brain.port, bot);
    await sentOut;
    await waitUntil(
      "the outsider is moved out",
      async () => !(await inSkylands(rcon, outsider)),
    );
    expect(await inSkylands(rcon, listed)).toBe(true);

    await refused(secondBot, () => {
      secondBot.chat("/home sky");
    });
    await refused(secondBot, () => send(rcon, outsider));
    await refused(secondBot, () =>
      rcon.command(`minecraft:tp ${outsider} ${listed}`),
    );
    expect(await inSkylands(rcon, outsider)).toBe(false);

    // A respawn point inside is not a way back in.
    // Nobody can die in Spawn's safe zone.
    await rcon.command(
      `execute in minecraft:frontier run minecraft:tp ${outsider} 800.5 -60 800.5`,
    );
    let died = false;
    secondBot.once("death", () => {
      died = true;
    });
    await waitUntil(
      "the outsider can die and come back",
      async () => {
        if (died) return secondBot.health > 0;
        await rcon.command(`minecraft:kill ${outsider}`);
        await secondBot.waitForTicks(20);
        return false;
      },
      accessRefresh,
    );
    expect(await inSkylands(rcon, outsider)).toBe(false);

    // The listed player comes and goes freely.
    await rcon.command(
      `execute in minecraft:overworld run minecraft:tp ${listed} 0.5 120 0.5`,
    );
    expect(await inSkylands(rcon, listed)).toBe(false);
    await send(rcon, listed);
    await waitUntil("the listed player is back", () =>
      inSkylands(rcon, listed),
    );

    // While Flags is down the last list stays in force, both ways.
    await setAccess(brain.port, null);
    await bot.waitForTicks(260);
    expect(await inSkylands(rcon, listed)).toBe(true);
    await refused(secondBot, () => send(rcon, outsider));

    // Logged out inside, then taken off the list.
    await admit(brain.port, bot, secondBot);
    await arrives(rcon, outsider);
    await disconnectBot(secondBot);
    await admit(brain.port, bot);
    await bot.waitForTicks(260);
    returning = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: outsider,
    });
    expect(await inSkylands(rcon, outsider)).toBe(false);
  } finally {
    await setAccess(brain.port, { open: true, players: [] });
    await rcon.command(`${inside} run forceload remove 1000 1000`);
    if (returning !== undefined) await disconnectBot(returning);
  }
}, 240_000);

/** Puts a boss that does nothing beside the player; the first blow is `helper`'s, the last `killer`'s. */
async function defeat(
  rcon: RconClient,
  boss: "wither" | "ender_dragon",
  [helper, killer]: readonly [string, string],
): Promise<void> {
  const tag = `entry_${boss}`;
  const target = `@e[type=minecraft:${boss},tag=${tag},limit=1]`;
  await rcon.command(
    `execute at ${killer} run minecraft:summon minecraft:${boss} ~ ~20 ~ {NoAI:1b,Silent:1b,Tags:["${tag}"]}`,
  );
  for (const [player, amount] of [
    [helper, 5],
    [killer, 10_000],
  ] as const) {
    await rcon.command(
      `minecraft:damage ${target} ${amount.toString()} minecraft:player_attack by ${player}`,
    );
    // A creature just hit takes nothing more for half a second.
    await waitUntil("the boss can be hit again", async () => {
      const reply = await rcon.command(`data get entity ${target} HurtTime`);
      return !/data: [1-9]/u.test(reply);
    });
  }
  await rcon.command(`minecraft:kill @e[type=minecraft:${boss},tag=${tag}]`);
}

test("once open, Skylands takes both bosses, and helping with a fight is enough", async ({
  brain,
  rcon,
  bot,
  secondBot,
}) => {
  const helper = bot.username;
  const killer = secondBot.username;
  const both = /first help defeat the Wither and the Ender Dragon/u;
  const dragon = /first help defeat the Ender Dragon\./u;
  try {
    await buildPlatform(rcon);
    // A tester who is inside when Skylands opens has to earn it like everybody else.
    await admit(brain.port, bot);
    await arrives(rcon, helper);
    const sentOut = waitForMessage(bot, both, accessRefresh);
    await setAccess(brain.port, { open: true, players: [helper] });
    await sentOut;
    await waitUntil(
      "the tester is moved out",
      async () => !(await inSkylands(rcon, helper)),
    );

    await rcon.command(
      `execute in minecraft:frontier run minecraft:tp ${helper} 800.5 -60 800.5`,
    );
    await rcon.command(`minecraft:tp ${killer} ${helper}`);
    await defeat(rcon, "wither", [helper, killer]);
    for (const player of [bot, secondBot]) {
      const told = waitForMessage(player, dragon, 20_000);
      await send(rcon, player.username);
      await told;
      expect(await inSkylands(rcon, player.username)).toBe(false);
    }

    await defeat(rcon, "ender_dragon", [helper, killer]);
    await arrives(rcon, helper);
    await arrives(rcon, killer);
  } finally {
    await setAccess(brain.port, { open: true, players: [] });
    await rcon.command(`${inside} run forceload remove 1000 1000`);
  }
}, 240_000);
