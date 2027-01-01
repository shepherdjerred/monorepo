import type { Bot } from "mineflayer";
import { expect } from "vitest";
import { test } from "#e2e/fixtures.ts";
import {
  connectBot,
  disconnectBot,
  waitForMessage,
  waitUntil,
} from "#e2e/harness/bot.ts";
import { brainControlUrl } from "#e2e/harness/fake-brain.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";
import type { SkylandsAccess } from "#e2e/harness/brain/skylands-access.ts";

const closed = /Skylands is being rebuilt/u;
// Open sky, clear of the protected arrival area.
const inside = "execute in minecraft:skylands";
/** The list is read, and players are sent out, every ten seconds. */
const refresh = 30_000;

async function setAccess(
  port: number,
  access: SkylandsAccess | null,
): Promise<void> {
  const response = await fetch(
    brainControlUrl(port, "/v1/__control/skylands"),
    {
      method: "POST",
      body: JSON.stringify({ access }),
    },
  );
  expect(response.ok).toBe(true);
}

function admit(port: number, ...bots: Bot[]): Promise<void> {
  return setAccess(port, {
    open: false,
    players: bots.map((bot) => bot.username),
  });
}

async function inSkylands(rcon: RconClient, name: string): Promise<boolean> {
  const reply = await rcon.command(`data get entity ${name} Dimension`);
  return reply.includes("minecraft:skylands");
}

/** An operator teleport, which asks no travel feature first. */
function send(rcon: RconClient, name: string): Promise<string> {
  return rcon.command(`${inside} run minecraft:tp ${name} 1000.5 251 1000.5`);
}

async function arrives(rcon: RconClient, name: string): Promise<void> {
  await waitUntil(
    `${name} is let into Skylands`,
    async () => {
      if (await inSkylands(rcon, name)) return true;
      await send(rcon, name);
      return false;
    },
    refresh,
  );
}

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
      const saved = waitForMessage(player, /Home sky/u, refresh);
      player.chat("/sethome sky");
      await saved;
    }
    await rcon.command(`${inside} run spawnpoint ${outsider} 1000 251 1000`);

    // Taken off the list while inside.
    const sentOut = waitForMessage(secondBot, closed, refresh);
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
      refresh,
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
