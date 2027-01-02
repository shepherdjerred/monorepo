import path from "node:path";
import { describe, expect } from "vitest";
import { z } from "zod";
import { Vec3 } from "vec3";
import { test } from "#e2e/fixtures.ts";
import { serverLogs } from "#e2e/harness/external/files.ts";
import { waitForMessage, waitUntil } from "#e2e/harness/bot.ts";

/** The modules the shipped config enables: all 37 it registers. */
const modules = [
  "advancements",
  "agent",
  "arena",
  "chat",
  "creative",
  "discord",
  "economy",
  "essentials",
  "friends",
  "mechanics",
  "stargates",
  "messages",
  "landmarks",
  "mail",
  "mobs",
  "npcs",
  "qol",
  "quests",
  "reset",
  "returning",
  "rwf",
  "sndbots",
  "safety",
  "seasonal",
  "settings",
  "shards",
  "shops",
  "skills",
  "skylands",
  "skytravel",
  "skygear",
  "spells",
  "stats",
  "tickets",
  "titles",
  "towns",
  "tracks",
  "world",
].toSorted();

const registeredModules = 37;

const OwnedConfigSchema = z
  .object({ modules: z.record(z.string(), z.boolean()) })
  .strict();

const ownedConfig = path.join(
  import.meta.dir,
  "../../server/owned/plugins/TheStorm/config.yml",
);

/** Where Essentials sends a first-time player, shortly after joining. */
const welcomePlaza = new Vec3(6.5, 73, 118.5);

/** Vesper's stall in the Central Plaza market. */
const vesperStall = new Vec3(6.5, 63, -18.5);

function atVesper(entity: { type: string; position: Vec3 }): boolean {
  return (
    entity.type === "player" && entity.position.distanceTo(vesperStall) < 1
  );
}

describe("all modules together", () => {
  test("boots all 37 shipped modules with the shipped content", async ({
    server,
    rcon,
  }) => {
    // The shipped config is the contract: every registered module listed and
    // switched on, so Search and Destroy and its bots run beside everything
    // else.
    const owned = OwnedConfigSchema.parse(
      Bun.YAML.parse(await Bun.file(ownedConfig).text()),
    );
    expect(Object.keys(owned.modules)).toHaveLength(registeredModules);
    expect(
      Object.entries(owned.modules)
        .filter(([, on]) => on)
        .map(([module]) => module)
        .toSorted(),
    ).toEqual(modules);
    const logs = await serverLogs(server);
    const enabled = /\[TheStorm\] Enabled modules: \[(.*?)\]/u.exec(logs);
    expect(enabled?.[1]?.split(", ").toSorted()).toEqual(modules);
    expect(logs).toContain(
      "Prepared synthetic fixtures for Storm modules [world, towns, essentials, npcs, arena, shards, seasonal, snd, creative]",
    );
    expect(logs).not.toContain("The Storm failed to enable");
    // Skylands creates its generated world itself, before world and qol enable.
    expect(logs).toMatch(
      /\[TheStorm\] skylands module loaded skylands \(seed 1731, /u,
    );
    expect(logs).not.toContain("Could not validate shard altars");
    expect(logs).not.toContain("Could not prepare arenas");
    const roster = await rcon.command("stormnpc list");
    expect(roster).toContain("59 NPCs");
    expect(roster).not.toMatch(/missing|unloaded/u);
    // world's 7000-radius disc sits inside a native square of twice that.
    expect(await rcon.command("worldborder get")).toContain("14000");
    expect(
      await rcon.command("execute in minecraft:the_nether run worldborder get"),
    ).toContain("10000");
    expect(
      await rcon.command("execute in minecraft:the_end run worldborder get"),
    ).toContain("3500");
    // This suite exercises module wiring with a deliberately malformed token;
    // external Discord login remains a separate production acceptance check.
    expect(logs).toContain("Discord login failed; the bridge is offline");
  });

  test("new progression, skills and spawn work together", async ({ bot }) => {
    const balance = waitForMessage(bot, /100.*crystals/iu);
    bot.chat("/balance");
    await balance;
    const skills = waitForMessage(bot, /Power level: 0/u);
    bot.chat("/skills");
    await skills;
    bot.chat("/spawn");
    await waitUntil(
      "windmill spawn",
      () =>
        Math.abs(bot.entity.position.x - 68.5) < 1 &&
        Math.abs(bot.entity.position.z - 66.5) < 1,
    );
    expect(bot.entity.position.y).toBeCloseTo(69, 0);
    const guide = waitForMessage(bot, /The Storm Command Guide/u);
    bot.chat("/help");
    await guide;
  });

  test("protected spawn keeps builds intact and quest givers remain interactive", async ({
    bot,
    rcon,
  }) => {
    await waitUntil(
      "first-join teleport to the welcome plaza",
      () => bot.entity.position.distanceTo(welcomePlaza) < 2,
    );
    await rcon.command("setblock 57 65 66 minecraft:stone");
    await rcon.command(`minecraft:tp ${bot.username} 57.5 66 66.5`);
    await waitUntil(
      "farm arrival",
      () => bot.entity.position.distanceTo(new Vec3(57.5, 66, 66.5)) < 0.5,
    );
    // Martha tends the wheat rows within five blocks of her station by day.
    const marthaHome = new Vec3(57.5, 66, 64.5);
    const marthaAt = async () => {
      const pos = /\[([-\d.]+)d, ([-\d.]+)d, ([-\d.]+)d\]/u.exec(
        await rcon.command(
          "data get entity @e[tag=thestorm_npc_martha,limit=1] Pos",
        ),
      );
      if (pos === null) throw new Error("Martha is not loaded");
      return new Vec3(Number(pos[1]), Number(pos[2]), Number(pos[3]));
    };
    const marthaNow = await marthaAt();
    expect(marthaNow.distanceTo(marthaHome)).toBeLessThanOrEqual(6);
    const marthaBody = async () => {
      const at = await marthaAt();
      return Object.values(bot.entities).find(
        (entity) =>
          entity !== bot.entity &&
          entity.type === "player" &&
          entity.position.distanceTo(at) < 1,
      );
    };
    await waitUntil(
      "Martha player body",
      async () => (await marthaBody()) !== undefined,
    );
    const martha = await marthaBody();
    if (martha === undefined)
      throw new Error("Martha disappeared before interaction");
    expect(
      await rcon.command(
        "data get entity @e[tag=thestorm_npc_martha,limit=1] CustomName",
      ),
    ).toContain('"Martha"');
    // The windmill guard walks its surface beat between y=65 and y=69, never underground.
    const guardY = Number(
      /\[[-\d.]+d, ([-\d.]+)d,/u.exec(
        await rcon.command(
          "data get entity @e[tag=thestorm_npc_windmill-guard,limit=1] Pos",
        ),
      )?.[1],
    );
    expect(guardY).toBeGreaterThanOrEqual(64.5);
    expect(guardY).toBeLessThanOrEqual(69.5);
    const hologramBillboards = await rcon.command(
      "execute as @e[type=minecraft:text_display,tag=CITIZENS_NPC] run data get entity @s billboard",
    );
    expect(hologramBillboards).toContain('"center"');
    expect(hologramBillboards).not.toContain('"fixed"');
    const dialogs: unknown[] = [];
    bot._client.on("packet", (data: unknown, meta: { name: string }) => {
      if (meta.name === "show_dialog") dialogs.push(data);
    });
    await bot.activateEntityAt(martha, martha.position.offset(0, 1, 0));
    await bot.activateEntity(martha);
    await waitUntil("Martha dialogue", () =>
      dialogs.some((dialog) => JSON.stringify(dialog).includes("Martha")),
    );
    bot.chat("/quests");
    await waitUntil("quest journal", () =>
      dialogs.some((dialog) =>
        JSON.stringify(dialog).includes("Quest Journal"),
      ),
    );

    const protectedBlock = new Vec3(58, 66, 66);
    await rcon.command("setblock 58 66 66 minecraft:dirt");
    await waitUntil(
      "protected dirt arrives",
      () => bot.blockAt(protectedBlock)?.name === "dirt",
    );
    const block = bot.blockAt(protectedBlock);
    if (block === null) throw new Error("protected block is not loaded");
    const refused = waitForMessage(
      bot,
      /Spawn is protected|not allowed|cannot|can't/iu,
    );
    await bot.dig(block, true);
    await refused;
    expect(
      await rcon.command("execute if block 58 66 66 minecraft:dirt"),
    ).toContain("Test passed");
    await rcon.command("setblock 58 66 66 minecraft:air");
  });

  test("arena restores belongings when a player leaves", async ({
    bot,
    rcon,
  }) => {
    await rcon.command(`give ${bot.username} diamond 3`);
    await waitUntil("original diamonds arrive", () =>
      bot.inventory
        .items()
        .some((item) => item.name === "diamond" && item.count === 3),
    );
    const joined = waitForMessage(bot, /entered The Colosseum/u);
    bot.chat("/arena join colosseum");
    await joined;
    await waitUntil(
      "arena lobby",
      () => Math.abs(bot.entity.position.x - 224.5) < 1,
    );
    const left = waitForMessage(bot, /left the arena/u);
    bot.chat("/arena leave");
    await left;
    await waitUntil("restored diamonds", () =>
      bot.inventory
        .items()
        .some((item) => item.name === "diamond" && item.count === 3),
    );
  });
});

describe("living Spawn Town", () => {
  test("Spawn Town riders, boatmen and stall merchants come alive", async ({
    bot,
    rcon,
  }) => {
    await waitUntil(
      "first-join teleport to the welcome plaza",
      () => bot.entity.position.distanceTo(welcomePlaza) < 2,
    );
    const rides = async (npc: string, vehicle: string) => {
      const result = await rcon.command(
        `execute as @e[tag=thestorm_npc_${npc},limit=1] on vehicle if entity @s[type=minecraft:${vehicle}]`,
      );
      return result.includes("Test passed");
    };
    for (const rider of ["shop-outrider", "west-outrider", "east-outrider"]) {
      await waitUntil(`${rider} mounted`, () => rides(rider, "horse"));
    }
    await waitUntil("finn afloat", () => rides("finn", "oak_boat"));
    await waitUntil("nora afloat", () => rides("nora", "spruce_boat"));

    // Guard horses take combat damage, and a fallen horse drops nothing.
    const rider = "@e[tag=thestorm_npc_east-outrider,limit=1]";
    const health = async () =>
      Number(
        /([\d.]+)f/u.exec(
          await rcon.command(
            `execute as ${rider} on vehicle run data get entity @s Health`,
          ),
        )?.[1],
      );
    const before = await health();
    await rcon.command(
      `execute as ${rider} on vehicle run damage @s 2 minecraft:generic`,
    );
    await waitUntil(
      "horse takes damage",
      async () => (await health()) < before,
    );
    const gameTime = async () => {
      const response = await rcon.command("time query gametime");
      const ticks = /(\d+) tick/u.exec(response)?.[1];
      if (ticks === undefined) throw new Error(`No game time: ${response}`);
      return Number(ticks);
    };
    await rcon.command(`ride ${rider} dismount`);
    const dismountedAt = await gameTime();
    await waitUntil(
      "mount watch had time to run",
      async () => (await gameTime()) - dismountedAt >= 25,
    );
    expect(await rides("east-outrider", "horse")).toBe(false);
    await rcon.command("time add 24000");
    await waitUntil("rider remounts at dawn", () =>
      rides("east-outrider", "horse"),
    );

    await rcon.command(
      `execute as ${rider} on vehicle run damage @s 200 minecraft:generic`,
    );
    await waitUntil(
      "horse fell",
      async () => !(await rides("east-outrider", "horse")),
    );
    expect(
      await rcon.command(
        `execute at ${rider} unless entity @e[type=minecraft:item,distance=..8]`,
      ),
    ).toContain("Test passed");

    // The new curiosities stall greets players with its shop button.
    await rcon.command("setblock 8 62 -19 minecraft:stone");
    await rcon.command(`minecraft:tp ${bot.username} 8.5 63 -18.5`);
    await waitUntil(
      "stall arrival",
      () => bot.entity.position.distanceTo(new Vec3(8.5, 63, -18.5)) < 0.5,
    );
    await waitUntil("Vesper player body", () =>
      Object.values(bot.entities).some((entity) => atVesper(entity)),
    );
    const vesper = Object.values(bot.entities).find((entity) =>
      atVesper(entity),
    );
    if (vesper === undefined) throw new Error("Vesper disappeared");
    const dialogs: string[] = [];
    bot._client.on("packet", (data: unknown, meta: { name: string }) => {
      if (meta.name === "show_dialog") dialogs.push(JSON.stringify(data));
    });
    await bot.activateEntity(vesper);
    await waitUntil("Vesper dialogue", () =>
      dialogs.some((dialog) => dialog.includes("Browse Storm Curiosities")),
    );
    // The staff command opens the two new catalogs without their shopkeepers.
    await rcon.command(`op ${bot.username}`);
    try {
      for (const catalog of ["storm-curiosities", "travellers-outfitter"]) {
        const shown = dialogs.length;
        bot.chat(`/shop ${catalog}`);
        await waitUntil(`${catalog} catalog`, () => dialogs.length > shown);
      }
    } finally {
      await rcon.command(`deop ${bot.username}`);
    }
  });
});
