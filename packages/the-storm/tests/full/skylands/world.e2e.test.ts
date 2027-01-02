import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { expect } from "vitest";
import { test } from "#e2e/fixtures.ts";
import { waitForMessage, waitUntil } from "#e2e/harness/bot.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";
import { admit, arrives } from "#e2e/harness/skylands/entry.ts";

const inside = "execute in minecraft:skylands";
/** Where the isles-v1 world puts arriving players: on the edge of Windrest Skyport. */
const arrival = new Vec3(14, 143, 90);
/** Beside Thunderhead Spire, within the blocks protected around it. */
const spire = new Vec3(1576, 161, 1695);
/** Open sky, far from every place. */
const wild = new Vec3(1000, 250, 1000);

/** Coordinates as a command takes them. */
function xyz(at: Vec3): string {
  return [at.x, at.y, at.z].map(String).join(" ");
}

async function blockIs(
  rcon: RconClient,
  at: Vec3,
  block: string,
): Promise<boolean> {
  const reply = await rcon.command(
    `${inside} if block ${xyz(at)} minecraft:${block}`,
  );
  return reply.includes("Test passed");
}

async function load(rcon: RconClient, at: Vec3): Promise<void> {
  await rcon.command(
    `${inside} run forceload add ${at.x.toString()} ${at.z.toString()}`,
  );
  await waitUntil(
    `the chunk at ${at.toString()} is loaded`,
    async () => {
      const reply = await rcon.command(`${inside} if loaded ${xyz(at)}`);
      return reply.includes("Test passed");
    },
    60_000,
  );
}

async function goTo(rcon: RconClient, bot: Bot, at: Vec3): Promise<void> {
  await rcon.command(
    `${inside} run minecraft:tp ${bot.username} ${xyz(at.offset(0.5, 0, 0.5))}`,
  );
  await waitUntil(
    "the bot is there and sees the ground",
    () =>
      bot.entity.position.distanceTo(at) < 3 &&
      bot.blockAt(at.offset(0, -1, 0)) !== null,
    30_000,
  );
  // A player still falling digs five times slower.
  await bot.waitForTicks(40);
}

async function buildPlatform(rcon: RconClient, at: Vec3): Promise<void> {
  await rcon.command(
    `${inside} run fill ${xyz(at.offset(-2, -1, -2))} ${xyz(at.offset(2, -1, 2))} minecraft:dirt`,
  );
}

async function cannotDig(
  rcon: RconClient,
  bot: Bot,
  at: Vec3,
  refusal: RegExp,
): Promise<void> {
  const block = ground(bot, at);
  const [told] = await Promise.all([
    waitForMessage(bot, refusal, 20_000),
    bot.dig(block, true),
  ]);
  expect(told[0]).toMatch(refusal);
  expect(await blockIs(rcon, block.position, block.name)).toBe(true);
}

function ground(bot: Bot, at: Vec3) {
  const block = bot.blockAt(at.offset(0, -1, 0));
  if (block === null) throw new Error(`no ground seen at ${at.toString()}`);
  return block;
}

test("Skylands names its places and protects them, and leaves the wilds alone", async ({
  brain,
  rcon,
  bot,
}) => {
  const titles: string[] = [];
  bot.on("title", (text: unknown) => {
    titles.push(JSON.stringify(text));
  });
  try {
    await rcon.command(`give ${bot.username} minecraft:netherite_pickaxe`);
    await load(rcon, arrival);
    await load(rcon, wild);
    await buildPlatform(rcon, wild);
    await admit(brain.port, bot);
    await arrives(rcon, bot.username);
    await goTo(rcon, bot, arrival);
    await waitUntil(
      "the skyport is named",
      () => titles.some((title) => title.includes("Windrest Skyport")),
      20_000,
    );

    const pickaxe = bot.inventory
      .items()
      .find((item) => item.name === "netherite_pickaxe");
    if (pickaxe === undefined) throw new Error("the bot has no pickaxe");
    await bot.equip(pickaxe, "hand");
    await cannotDig(rcon, bot, arrival, /arrival is protected; you can't/u);

    await load(rcon, spire);
    await buildPlatform(rcon, spire);
    await goTo(rcon, bot, spire);
    await waitUntil("the spire is named", () =>
      titles.some((title) => title.includes("Thunderhead Spire")),
    );
    await cannotDig(
      rcon,
      bot,
      spire,
      /Thunderhead Spire is protected; you can't/u,
    );

    await goTo(rcon, bot, wild);
    await bot.dig(ground(bot, wild), true);
    await waitUntil("the wild block is gone", () =>
      blockIs(rcon, wild.offset(0, -1, 0), "air"),
    );
  } finally {
    await rcon.command(`${inside} run forceload remove all`);
  }
}, 180_000);
