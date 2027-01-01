import path from "node:path";
import type { Bot } from "mineflayer";
import { describe, expect } from "vitest";
import { Vec3 } from "vec3";
import { z } from "zod";
import { test } from "#e2e/fixtures.ts";
import { waitForMessage, waitUntil } from "#e2e/harness/bot.ts";
import type { ServerInfo } from "#e2e/harness/paper/server-info.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";
import { copyStormDatabase, querySqlite } from "#e2e/harness/storm-data.ts";

/** What finished arena runs tell storm-stats, read from the plugin's own queue. */
const Run = z.object({
  runId: z.guid(),
  arenaId: z.string(),
  wavesCleared: z.number(),
  survival: z
    .object({ ending: z.string(), districtsOpened: z.array(z.string()) })
    .optional(),
  players: z.array(
    z.object({
      name: z.string(),
      kills: z.number(),
      deaths: z.number(),
      emeraldsEarned: z.number().optional(),
      survival: z
        .object({
          roundReached: z.number(),
          emeraldsSpent: z.record(z.string(), z.number()),
          districtsOpened: z.number(),
          boxPulls: z.number(),
          upgrades: z.record(z.string(), z.number()),
          deathCauses: z.record(z.string(), z.number()),
        })
        .optional(),
    }),
  ),
});
type Run = z.infer<typeof Run>;

/** The one finished run `player` was in. Bot names are new for every test. */
async function finishedRun(
  server: ServerInfo,
  player: string,
  after?: string,
): Promise<Run> {
  const directory = path.resolve(".cache", "e2e", "arena-runs");
  let found: Run | undefined;
  await waitUntil(
    "the finished run is queued",
    async () => {
      const database = await copyStormDatabase(server, directory);
      const rows = z
        .array(z.object({ event_json: z.string() }))
        .parse(
          await querySqlite(
            database,
            "SELECT event_json FROM stats_outbox WHERE json_extract(event_json, '$.type') = 'arena_run_completed' ORDER BY seq",
          ),
        );
      found = rows
        .map((row) => Run.parse(JSON.parse(row.event_json)))
        .findLast(
          (run) =>
            run.runId !== after && run.players.some((p) => p.name === player),
        );
      return found !== undefined;
    },
    20_000,
  );
  if (found === undefined) throw new Error("The finished run disappeared");
  return found;
}

function member(run: Run, bot: Bot) {
  const player = run.players.find((p) => p.name === bot.username);
  if (player === undefined)
    throw new Error(`${bot.username} is not in the run`);
  return player;
}

async function protect(bot: Bot, rcon: RconClient) {
  await rcon.command(
    `effect give ${bot.username} minecraft:resistance infinite 255 true`,
  );
}

async function enterSurvival(map: string, bots: Bot[], rcon: RconClient) {
  for (const bot of bots) {
    const joined = waitForMessage(bot, /Survival: Fighter/u, 20_000);
    bot.chat(`/arena join ${map}`);
    await joined;
  }
  await rcon.command(`execute in ${map} run difficulty normal`);
  const [first] = bots;
  if (first === undefined) throw new Error("A run needs a fighter");
  const round = waitForMessage(first, /Round 1:/u, 30_000);
  await rcon.command(`arena start ${map}`);
  await round;
  for (const bot of bots) await protect(bot, rcon);
}

/** Puts this run's own supplies in the pack, as if they had been gathered. */
async function supply(
  bot: Bot,
  rcon: RconClient,
  items: Record<string, number>,
) {
  const sword = await rcon.command(
    `data get entity ${bot.username} Inventory[{Slot:0b}].components."minecraft:custom_data".PublicBukkitValues."thestorm:survival_run"`,
  );
  const run = z.guid().parse(/[a-f0-9-]{36}/u.exec(sword)?.[0]);
  for (const [item, count] of Object.entries(items)) {
    await rcon.command(
      `give ${bot.username} minecraft:${item}[minecraft:custom_data={PublicBukkitValues:{"thestorm:arena_item":1b,"thestorm:survival_run":"${run}"}}] ${count.toString()}`,
    );
  }
}

type Fixture = { at: Vec3; from: Vec3 };

async function click(
  bot: Bot,
  rcon: RconClient,
  map: string,
  { at, from }: Fixture,
) {
  await rcon.command(
    `execute in ${map} run minecraft:tp ${bot.username} ${from.x.toString()} ${from.y.toString()} ${from.z.toString()}`,
  );
  await waitUntil(
    `reach ${at.toString()}`,
    () =>
      bot.entity.position.distanceTo(from) < 0.7 &&
      bot.blockAt(at) !== null &&
      bot.blockAt(at)?.name !== "air",
  );
  await bot.waitForTicks(5);
  const block = bot.blockAt(at);
  if (block === null) throw new Error("Fixture missing");
  await bot.activateBlock(block);
}

async function openDistrict(
  bot: Bot,
  rcon: RconClient,
  map: string,
  sign: Fixture,
) {
  const quote = waitForMessage(bot, /Click this sign again/u);
  await click(bot, rcon, map, sign);
  await quote;
  const opened = waitForMessage(bot, /opened /u);
  await bot.waitForTicks(8);
  const block = bot.blockAt(sign.at);
  if (block === null) throw new Error("Sign missing");
  await bot.activateBlock(block);
  await opened;
}

const at = (...spot: [number, number, number]) => new Vec3(...spot);

const maps = [
  {
    map: "settlement",
    // From the start: the wharf sign and the bread stall.
    signs: [{ at: at(21, 73, 64), from: at(20.5, 73, 64.5) }],
    districts: { ids: ["wharf"], emeralds: 8 },
    food: { at: at(-4, 73, 52), from: at(-3.5, 73, 53.5) },
  },
  {
    map: "rustworks",
    signs: [{ at: at(8, 75, -65), from: at(8.5, 75, -63.5) }],
    districts: { ids: ["freight"], emeralds: 6 },
    food: { at: at(9, 75, -60), from: at(9.5, 75, -58.5) },
  },
];

describe("finished survival runs on real Paper", () => {
  test.for(maps)(
    "$map reports a run where everyone falls and one where everyone leaves",
    { timeout: 240_000 },
    async (
      { map, signs, districts, food },
      { bot, secondBot, rcon, server },
    ) => {
      const enemies = `@e[type=#minecraft:undead,nbt={BukkitValues:{"thestorm:arena_entity":"${map}"}},limit=1,sort=random]`;
      const inMap = async (command: string) =>
        rcon.command(`execute in ${map} run ${command}`);
      try {
        await enterSurvival(map, [bot, secondBot], rcon);
        await supply(bot, rcon, { emerald: 40 });
        for (const sign of signs) await openDistrict(bot, rcon, map, sign);
        const bread = waitForMessage(bot, /[Bb]read/u);
        await click(bot, rcon, map, food);
        await bread;

        await waitUntil(
          "an enemy arrives",
          async () => {
            const reply = await inMap(
              `execute if entity ${enemies.replace(",limit=1", "")}`,
            );
            return reply.includes("Test passed");
          },
          30_000,
        );
        await inMap(
          `damage ${enemies} 1000 minecraft:player_attack by ${secondBot.username}`,
        );

        for (const player of [bot, secondBot])
          await rcon.command(
            `effect clear ${player.username} minecraft:resistance`,
          );
        const down = waitForMessage(bot, /Downed!/u);
        // The arena turns a killing blow into a down, so the reply says nothing useful.
        await inMap(
          `damage ${bot.username} 1000 minecraft:mob_attack by ${enemies}`,
        );
        await down;
        await rcon.command(`damage ${secondBot.username} 1000 minecraft:fall`);

        const fell = await finishedRun(server, bot.username);
        expect(fell.arenaId).toBe(map);
        expect(fell.wavesCleared).toBe(1);
        expect(fell.survival).toEqual({
          ending: "fallen",
          districtsOpened: districts.ids,
        });
        const buyer = member(fell, bot);
        expect(buyer.survival?.emeraldsSpent).toEqual({
          districts: districts.emeralds,
          food: 2,
        });
        expect(buyer.survival?.districtsOpened).toBe(1);
        expect(buyer.deaths).toBe(1);
        expect(Object.keys(buyer.survival?.deathCauses ?? {})[0]).toMatch(
          /^(?:zombie|husk)$/u,
        );
        const other = member(fell, secondBot);
        expect(other.kills).toBeGreaterThanOrEqual(1);
        expect(other.survival?.emeraldsSpent).toEqual({});
        expect(other.survival?.deathCauses).toEqual({ fall: 1 });

        await waitUntil("the arena is open again", async () =>
          /: open/u.test(await rcon.command("arena list")),
        );
        await enterSurvival(map, [bot, secondBot], rcon);
        bot.chat("/arena leave");
        await bot.waitForTicks(20);
        secondBot.chat("/arena leave");
        const left = await finishedRun(server, bot.username, fell.runId);
        expect(left.survival).toEqual({ ending: "left", districtsOpened: [] });
        for (const player of [bot, secondBot]) {
          expect(member(left, player).deaths).toBe(0);
          expect(member(left, player).survival?.emeraldsSpent).toEqual({});
        }
      } finally {
        await rcon.command(`arena stop ${map}`);
        await inMap("difficulty peaceful");
      }
    },
  );
});

const colosseum = '@e[nbt={BukkitValues:{"thestorm:arena_entity":"colosseum"}}';

/** The nearest wave mob the client can see within `reach` blocks. */
function nearest(bot: Bot, reach: number) {
  return bot.nearestEntity(
    (entity) =>
      entity.type !== "player" &&
      ["zombie", "husk", "skeleton", "spider"].includes(entity.name ?? "") &&
      entity.position.distanceTo(bot.entity.position) < reach,
  );
}

async function held(bot: Bot, name: string) {
  const item = bot.inventory.items().find((stack) => stack.name === name);
  if (item === undefined) throw new Error(`No ${name}`);
  await bot.equip(item, "hand");
}

/** One attack of each kind that is not the player's own hand. */
const attacks: Record<string, (bot: Bot, rcon: RconClient) => Promise<void>> = {
  // The wolves go for whatever hurt their owner; the player never fights.
  wolfmaster: async (bot) => bot.waitForTicks(30),
  archer: async (bot) => {
    const target = nearest(bot, 16);
    if (target === null) return bot.waitForTicks(10);
    await held(bot, "bow");
    await bot.lookAt(target.position.offset(0, target.height * 0.7, 0), true);
    bot.activateItem();
    await bot.waitForTicks(22);
    await bot.lookAt(target.position.offset(0, target.height * 0.7, 0), true);
    bot.deactivateItem();
    await bot.waitForTicks(6);
  },
  // The player's TNT, already lit: towns protection stops a fighter from placing
  // it in the Colosseum, and who gets the kill is what this test is about.
  oddjob: async (bot, rcon) => {
    const hex = bot.player.uuid.replaceAll("-", "");
    // Minecraft writes a UUID as four signed 32-bit numbers.
    const owner = Int32Array.from([0, 8, 16, 24], (from) =>
      Number.parseInt(hex.slice(from, from + 8), 16),
    );
    await rcon.command(
      `execute at ${bot.username} run summon minecraft:tnt ~1 ~ ~ {fuse:10,owner:[I;${owner.join(",")}]}`,
    );
    await bot.waitForTicks(30);
  },
};

describe("Colosseum kill credit on real Paper", () => {
  test.for(Object.entries(attacks))(
    "%s kills count for the player behind them",
    { timeout: 180_000 },
    async ([kit, attack], { bot, rcon, server }) => {
      const joined = waitForMessage(bot, /entered The Colosseum/u, 20_000);
      bot.chat("/arena join colosseum");
      await joined;
      bot.chat(`/arena class ${kit}`);
      await rcon.command("difficulty normal");
      try {
        const wave = waitForMessage(bot, /Wave 1!/u, 30_000);
        await waitUntil(
          "the Colosseum starts",
          async () => {
            const reply = await rcon.command("arena start colosseum");
            return reply.includes("Started");
          },
          20_000,
        );
        await wave;
        await protect(bot, rcon);
        const next = waitForMessage(bot, /Wave 2!/u, 120_000);
        const strike = async () => {
          await rcon.command(
            `execute as ${colosseum}] unless data entity @s Owner run data modify entity @s Health set value 1f`,
          );
          // Weak enemies next to the player: only who gets the kill is under test.
          await rcon.command(
            `execute as ${colosseum}] unless data entity @s Owner at ${bot.username} run minecraft:tp @s ~1 ~ ~`,
          );
          if (kit === "wolfmaster")
            await rcon.command(
              `execute as ${colosseum},limit=1] unless data entity @s Owner run damage ${bot.username} 1 minecraft:mob_attack by @s`,
            );
          await attack(bot, rcon);
          return null;
        };
        while ((await Promise.race([strike(), next])) === null);
        bot.chat("/arena leave");
        const run = await finishedRun(server, bot.username);
        expect(run.survival).toBeUndefined();
        expect(member(run, bot).survival).toBeUndefined();
        expect(member(run, bot).kills).toBeGreaterThanOrEqual(1);
      } finally {
        await rcon.command("arena stop colosseum");
        await rcon.command("difficulty peaceful");
      }
    },
  );
});
