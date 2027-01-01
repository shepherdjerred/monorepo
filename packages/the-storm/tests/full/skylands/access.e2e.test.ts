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
  return rcon.command(`${inside} run minecraft:tp ${name} 8.5 251 8.5`);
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
  await rcon.command(`${inside} run forceload add 8 8`);
  await waitUntil("the Skylands platform is loaded", async () => {
    const reply = await rcon.command(`${inside} if loaded 8 250 8`);
    return reply.includes("Test passed");
  });
  await rcon.command(`${inside} run fill 0 250 0 15 250 15 minecraft:stone`);
  await rcon.command(`${inside} run fill 0 251 0 15 255 15 minecraft:air`);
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
      const saved = waitForMessage(player, /Home sky/u);
      player.chat("/sethome sky");
      await saved;
    }
    await rcon.command(`${inside} run spawnpoint ${outsider} 8 251 8`);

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
    const respawned = new Promise<void>((resolve) => {
      secondBot.once("respawn", () => {
        resolve();
      });
    });
    await rcon.command(`kill ${outsider}`);
    await respawned;
    await waitUntil("the outsider is alive again", () => secondBot.health > 0);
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
    await rcon.command(`${inside} run forceload remove 8 8`);
    if (returning !== undefined) await disconnectBot(returning);
  }
}, 240_000);
