/** Plays the landmark events of Skylands with bots. */
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { expect } from "vitest";
import { waitForMessage, waitUntil } from "#e2e/harness/bot.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";

export const inside = "execute in minecraft:skylands";
/** Cells of the first Storm Spire and the first Root Hollow of the stored plan. */
export const spire = {
  start: new Vec3(1599, 149, 1692),
  /** A room where everybody can be hit, a rod in it, and a cell away from the rod. */
  rod: new Vec3(1594, 189, 1701),
  open: new Vec3(1599, 189, 1704),
  rest: new Vec3(1599, 221, 1695),
  summit: new Vec3(1599, 227, 1698),
  vault: new Vec3(1599, 229, 1688),
  vaultFront: new Vec3(1599, 227, 1691),
  chest: new Vec3(1592, 221, 1701),
};
export const hollow = {
  floor: new Vec3(-2735, 110, 316),
  vault: new Vec3(-2735, 101, 323),
  vaultFront: new Vec3(-2735, 100, 325),
};

/** The first Sunken Library: a room with notes over a room with a riddle. */
export const library = {
  start: new Vec3(2107, 153, 1),
  door: new Vec3(2098, 153, 1),
  echo: new Vec3(2119, 135, 14),
  notes: [
    new Vec3(2119, 135, 7),
    new Vec3(2124, 135, 14),
    new Vec3(2115, 135, 21),
    new Vec3(2109, 135, 14),
  ],
  riddle: new Vec3(2105, 127, -12),
  answers: [
    new Vec3(2111, 127, -15),
    new Vec3(2105, 127, -15),
    new Vec3(2099, 127, -15),
    new Vec3(2111, 127, -9),
  ],
  hall: new Vec3(2116, 119, 14),
  vault: new Vec3(2128, 121, 14),
  vaultFront: new Vec3(2125, 120, 14),
};

/** Strong enough to end a fight soon; how hard the fights are is for people to judge. */
const SWORD =
  'minecraft:netherite_sword[minecraft:attribute_modifiers=[{type:"minecraft:attack_damage",id:"e2e:hit",amount:60,operation:"add_value",slot:"mainhand"},{type:"minecraft:attack_speed",id:"e2e:fast",amount:20,operation:"add_value",slot:"mainhand"}]]';

export type Seen = { chat: string[]; titles: string[]; bar: string[] };

export function watch(bot: Bot): Seen {
  const seen: Seen = { chat: [], titles: [], bar: [] };
  bot.on("messagestr", (text: string) => {
    seen.chat.push(text);
  });
  bot._client.on("action_bar", (packet: unknown) => {
    seen.bar.push(JSON.stringify(packet));
  });
  bot.on("title", (text: unknown) => {
    seen.titles.push(JSON.stringify(text));
  });
  return seen;
}

export async function goTo(
  rcon: RconClient,
  bot: Bot,
  at: Vec3,
): Promise<void> {
  await rcon.command(
    `${inside} run minecraft:tp ${bot.username} ${at.x.toString()}.5 ${at.y.toString()} ${at.z.toString()}.5`,
  );
  await waitUntil(
    `the bot is at ${at.toString()} and sees it`,
    () =>
      bot.entity.position.distanceTo(at.offset(0.5, 0, 0.5)) < 3 &&
      bot.blockAt(at.offset(0, -1, 0)) !== null,
    60_000,
  );
  await waitUntil("the bot has landed", () => bot.entity.onGround);
}

const FOES = new Set([
  "breeze",
  "zombie",
  "bogged",
  "witch",
  "spider",
  "creeper",
  "stray",
  "wither_skeleton",
]);

/**
 * Goes to the nearest monster of the arena and hits it, again and again, until `over`. Ordinary
 * monsters outside are left alone: following one can lead off the island.
 */
export async function fight(
  rcon: RconClient,
  bot: Bot,
  over: () => boolean,
  arena: { centre: Vec3; radius: number; limitMs: number },
): Promise<void> {
  const end = Date.now() + arena.limitMs;
  while (!over()) {
    const here = bot.entity.position;
    if (Date.now() > end)
      throw new Error(
        `The fight did not end in time. ${JSON.stringify({
          health: bot.health,
          here,
          near: Object.values(bot.entities)
            .filter((e) => e.position.distanceTo(here) < 50)
            .map((e) => `${e.name ?? "?"} ${e.position.toString()}`),
        })}`,
      );
    const foe = Object.values(bot.entities)
      .filter(
        (e) =>
          FOES.has(e.name ?? "") &&
          e.position.distanceTo(arena.centre) < arena.radius,
      )
      .toSorted(
        (a, b) => a.position.distanceTo(here) - b.position.distanceTo(here),
      )[0];
    if (foe === undefined) {
      await bot.waitForTicks(5);
      continue;
    }
    if (foe.position.distanceTo(here) > 2.5) {
      const { x, y, z } = foe.position;
      await rcon.command(
        `${inside} run minecraft:tp ${bot.username} ${x.toFixed(2)} ${y.toFixed(2)} ${z.toFixed(2)}`,
      );
      await bot.waitForTicks(3);
    }
    bot.attack(foe);
    await bot.waitForTicks(5);
  }
}

export async function arm(rcon: RconClient, bot: Bot): Promise<void> {
  await rcon.command(`give ${bot.username} ${SWORD}`);
  await waitUntil("the bot has its sword", () =>
    bot.inventory.items().some((item) => item.name === "netherite_sword"),
  );
  const sword = bot.inventory
    .items()
    .find((item) => item.name === "netherite_sword");
  if (sword === undefined) throw new Error("no sword");
  await bot.equip(sword, "hand");
}

/** How many things a player carries, whatever they are. */
export function carries(bot: Bot): number {
  return bot.inventory.items().reduce((sum, item) => sum + item.count, 0);
}

/** Opens a vault that owes this player something, then finds that it pays nobody twice. */
export async function takePrize(
  rcon: RconClient,
  bot: Bot,
  stand: Vec3,
  vault: Vec3,
): Promise<string> {
  await goTo(rcon, bot, stand);
  const before = carries(bot);
  const paid = waitForMessage(bot, /From the vault/u, 15_000);
  await click(bot, vault);
  const prize = await paid;
  await waitUntil("the prize is carried", () => carries(bot) > before);
  await refusesMore(bot, vault);
  return prize.input;
}

/** The vault of an event that was won a moment ago has nothing for this player. */
export async function refusesMore(bot: Bot, vault: Vec3): Promise<void> {
  const before = carries(bot);
  const resting = waitForMessage(bot, /returns in \d+ min/u, 15_000);
  await click(bot, vault);
  await resting;
  await bot.waitForTicks(20);
  expect(carries(bot)).toBe(before);
}

/** No damage reaches the bot: only how the event runs is tested. */
export async function protect(rcon: RconClient, bot: Bot): Promise<void> {
  await rcon.command(
    `effect give ${bot.username} minecraft:resistance infinite 4 true`,
  );
}

/** Puts the bot on a slab of barriers in the air, away from every building. */
export async function leave(
  rcon: RconClient,
  bot: Bot,
  at: Vec3,
): Promise<void> {
  const { x, y, z } = at;
  // The chunk has to be there before a block can be put into it.
  await rcon.command(
    `${inside} run forceload add ${x.toString()} ${z.toString()}`,
  );
  await waitUntil("the slab is there", async () => {
    await rcon.command(
      `${inside} run setblock ${x.toString()} ${(y - 1).toString()} ${z.toString()} minecraft:barrier`,
    );
    const reply = await rcon.command(
      `${inside} if block ${x.toString()} ${(y - 1).toString()} ${z.toString()} minecraft:barrier`,
    );
    return reply.includes("Test passed");
  });
  await rcon.command(
    `${inside} run minecraft:tp ${bot.username} ${x.toString()}.5 ${y.toString()} ${z.toString()}.5`,
  );
}

export async function click(bot: Bot, at: Vec3): Promise<void> {
  const block = bot.blockAt(at);
  if (block === null) throw new Error(`nothing seen at ${at.toString()}`);
  await bot.activateBlock(block);
}
