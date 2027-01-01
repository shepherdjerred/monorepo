import { describe, expect } from "vitest";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { test } from "#e2e/fixtures.ts";
import { waitForMessage, waitUntil } from "#e2e/harness/bot.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";
import { ClearCountOutputSchema } from "#e2e/harness/rcon-output.ts";

const enemies = '@e[nbt={BukkitValues:{"thestorm:arena_entity":"colosseum"}}]';
const chests = ["179 48 2", "227 48 -46", "275 48 2"] as const;

async function itemCount(rcon: RconClient, player: string, item: string) {
  const response = await rcon.command(`clear ${player} minecraft:${item} 0`);
  return response === `No items were found on player ${player}`
    ? 0
    : ClearCountOutputSchema.parse(response).count;
}

async function start(rcon: RconClient) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await rcon.command("arena start colosseum");
    if (response.includes("Started colosseum")) return;
    if (!/prepar|load/iu.test(response)) throw new Error(response);
    await Bun.sleep(500);
  }
  throw new Error("Colosseum chunks never became ready");
}

async function withKnightWave(
  bot: Bot,
  rcon: RconClient,
  run: () => Promise<void>,
) {
  const joined = waitForMessage(bot, /entered The Colosseum/u);
  bot.chat("/arena join colosseum");
  await joined;
  const selected = waitForMessage(bot, /You are a Knight/u);
  bot.chat("/arena class knight");
  await selected;
  await rcon.command("difficulty normal");
  try {
    const started = waitForMessage(bot, /Wave 1!/u);
    await start(rcon);
    await started;
    await rcon.command(
      `effect give ${bot.username} minecraft:resistance infinite 255 true`,
    );
    await run();
  } finally {
    await rcon.command("arena stop colosseum");
    await rcon.command("difficulty peaceful");
  }
}

function diamonds(bot: Bot): number {
  return bot.inventory
    .items()
    .filter((stack) => stack.name === "diamond")
    .reduce((total, stack) => total + stack.count, 0);
}

describe("Colosseum belongings on real Paper", () => {
  test("an Oddjob can prime their Arena TNT by placing it", async ({
    bot,
    rcon,
  }) => {
    const joined = waitForMessage(bot, /entered The Colosseum/u);
    bot.chat("/arena join colosseum");
    await joined;
    const selected = waitForMessage(bot, /You are an? Oddjob/u);
    bot.chat("/arena class oddjob");
    await selected;
    await rcon.command("difficulty normal");
    try {
      const started = waitForMessage(bot, /Wave 1!/u);
      await start(rcon);
      await started;
      await waitUntil("Oddjob TNT", () =>
        bot.inventory.items().some((item) => item.name === "tnt"),
      );
      const tnt = bot.inventory.items().find((item) => item.name === "tnt");
      if (tnt === undefined) throw new Error("Missing Oddjob TNT");
      await bot.equip(tnt, "hand");
      const feet = bot.entity.position.floored();
      const support = [
        new Vec3(1, -1, 0),
        new Vec3(-1, -1, 0),
        new Vec3(0, -1, 1),
      ]
        .map((offset) => bot.blockAt(feet.plus(offset)))
        .find(
          (block) =>
            block?.boundingBox === "block" &&
            bot.blockAt(block.position.offset(0, 1, 0))?.name === "air",
        );
      if (support == null)
        throw new Error("Missing arena floor beside fighter");
      // The place event rolls the block back, so use the item without awaiting a block update.
      await bot.activateBlock(support, new Vec3(0, 1, 0));
      await waitUntil("lit Arena TNT", async () => {
        const response = await rcon.command(
          `execute if entity ${enemies.replace("@e[", "@e[type=minecraft:tnt,")}`,
        );
        return response.includes("Test passed");
      });
      expect(await itemCount(rcon, bot.username, "tnt")).toBe(15);
    } finally {
      await rcon.command("arena stop colosseum");
      await rcon.command("difficulty peaceful");
    }
  });

  test("a player who leaves joins again at once, without reconnecting", async ({
    bot,
    rcon,
  }) => {
    await rcon.command(`clear ${bot.username} minecraft:diamond`);
    await rcon.command(`give ${bot.username} minecraft:diamond 3`);
    await waitUntil("diamonds", () => diamonds(bot) === 3);
    const reconnects: string[] = [];
    bot.on("messagestr", (message: string) => {
      if (message.includes("Reconnect to finish recovery"))
        reconnects.push(message);
    });
    for (const round of [1, 2]) {
      const entered = waitForMessage(bot, /entered The Colosseum/u, 20_000);
      bot.chat("/arena join colosseum");
      await entered;
      const left = waitForMessage(bot, /left the arena/u);
      bot.chat("/arena leave");
      await left;
      await waitUntil(
        `belongings back after round ${round.toString()}`,
        () => diamonds(bot) === 3,
      );
    }
    expect(reconnects).toEqual([]);
    expect(await itemCount(rcon, bot.username, "diamond")).toBe(3);
  });
});

describe("Colosseum chest access on real Paper", () => {
  test("fighters can open and withdraw from every authored arena chest", async ({
    bot,
    rcon,
  }) => {
    const positions = [
      [179, 48, 2],
      [185, 48, 2],
      [212, 42, 2],
      [227, 48, -40],
      [227, 48, -46],
      [227, 42, -13],
      [225, 42, 2],
      [227, 42, 0],
      [229, 42, 2],
      [227, 42, 4],
      [227, 42, 17],
      [227, 48, 44],
      [227, 48, 50],
      [242, 42, 2],
      [269, 48, 2],
      [275, 48, 2],
    ];
    await withKnightWave(bot, rcon, async () => {
      for (const coordinates of positions) {
        const [x, y, z] = coordinates;
        if (x === undefined || y === undefined || z === undefined)
          throw new Error("Invalid chest fixture");
        await rcon.command(
          `minecraft:tp ${bot.username} ${(x + 0.5).toString()} ${(y + 1).toString()} ${(z + 1.5).toString()}`,
        );
        const position = new Vec3(x, y, z);
        await waitUntil(
          "chest is in reach",
          () =>
            bot.entity.position.distanceTo(position) < 4 &&
            Math.abs(bot.entity.position.x - x - 0.5) < 0.2 &&
            Math.abs(bot.entity.position.z - z - 1.5) < 0.2 &&
            bot.blockAt(position)?.name === "chest",
        );
        const block = bot.blockAt(position);
        if (block === null) throw new Error("Authored chest missing");
        await bot.waitForTicks(5);
        const chest = await bot.openContainer(block);
        try {
          const loot = chest.containerItems()[0];
          if (loot === undefined) throw new Error("Chest was not stocked");
          const { name, type, metadata, count } = loot;
          const before = await itemCount(rcon, bot.username, name);
          await chest.withdraw(type, metadata, count);
          await chest.close();
          await bot.waitForTicks(5);
          const after = await itemCount(rcon, bot.username, name);
          expect(after, `Chest ${coordinates.join(",")} delivers ${name}`).toBe(
            before + count,
          );
        } finally {
          if (bot.currentWindow !== null) await chest.close();
        }
        await bot.waitForTicks(5);
      }
    });
  }, 120_000);
});

async function verifyWaveSix(bot: Bot, rcon: RconClient) {
  await waitUntil("iron class weapon", () =>
    bot.inventory.items().some((i) => i.name === "iron_sword"),
  );
  await waitUntil(
    "wave 5 care package crate delivered",
    () => bot.inventory.items().some((i) => i.name === "chest"),
    10_000,
  );
  expect(
    await rcon.command(`data get entity ${bot.username} equipment.chest.id`),
  ).toContain("minecraft:iron_chestplate");
  for (const chest of chests)
    expect(await rcon.command(`data get block ${chest} Items`)).toContain(
      "minecraft:",
    );
  expect(
    await rcon.command(`data get block ${chests[0]} Items[{Slot:26b}].id`),
  ).toContain("minecraft:copper_ingot");
  // Simulate damaged cache armor using the same Paper arena-item tag.
  await rcon.command(
    `item replace entity ${bot.username} armor.chest with minecraft:diamond_chestplate[minecraft:custom_data={PublicBukkitValues:{"thestorm:arena_item":1b}},minecraft:damage=150]`,
  );
  expect(
    await rcon.command(
      `data get entity ${bot.username} equipment.chest.components."minecraft:damage"`,
    ),
  ).toContain("150");
}

async function verifyWaveTenBoss(bot: Bot, rcon: RconClient) {
  const health = await rcon.command(
    "attribute @e[type=minecraft:parched,x=164,y=30,z=-60,dx=126,dy=70,dz=124,limit=1] minecraft:max_health get",
  );
  expect(health).toContain("234");
  const warning = waitForMessage(
    bot,
    /The Parched King: Solar Obelisks raised/u,
    20_000,
  );
  await warning;
  const phase = waitForMessage(bot, /The Parched King is enraged/u);
  await rcon.command(
    "damage @e[type=minecraft:parched,x=164,y=30,z=-60,dx=126,dy=70,dz=124,limit=1] 185 minecraft:generic",
  );
  await phase;
  // Its summon spell is telegraphed too, before scaled reinforcements arrive.
  const adds = waitForMessage(bot, /Reinforcements incoming/u, 30_000);
  await adds;
  await waitUntil(
    "telegraphed boss reinforcements arrive",
    () =>
      Object.values(bot.entities).filter((e) => e.name === "bogged").length >=
      3,
    10_000,
  );
  expect(
    Object.values(bot.entities).filter((e) => e.name === "bogged").length,
  ).toBeGreaterThanOrEqual(3);
}

async function verifyWaveEleven(bot: Bot, rcon: RconClient) {
  expect(
    await rcon.command(`attribute ${bot.username} minecraft:max_health get`),
  ).toContain("22");
  expect(
    await rcon.command(`data get entity ${bot.username} equipment.chest.id`),
  ).toContain("minecraft:diamond_chestplate");
  expect(
    await rcon.command(
      `execute if items entity ${bot.username} armor.chest minecraft:diamond_chestplate[minecraft:damage=0] run data get entity ${bot.username} equipment.chest.id`,
    ),
  ).toContain("minecraft:diamond_chestplate");
}

describe("Colosseum on real Paper", () => {
  test("distant zombies pursue a fighter across the arena floor", async ({
    bot,
    rcon,
  }) => {
    await withKnightWave(bot, rcon, async () => {
      await rcon.command(`minecraft:tp ${bot.username} 200.5 42 2.5`);
      await rcon.command(
        "minecraft:tp @e[type=minecraft:zombie,x=164,y=30,z=-60,dx=126,dy=70,dz=124] 250.5 42 2.5",
      );
      await waitUntil(
        "three distant zombies",
        () =>
          Object.values(bot.entities).filter(
            (e) =>
              e.name === "zombie" &&
              e.position.distanceTo(bot.entity.position) > 35,
          ).length >= 3,
      );
      await waitUntil(
        "zombies walk toward the fighter before stuck recovery",
        () =>
          Object.values(bot.entities).some(
            (e) =>
              e.name === "zombie" &&
              e.position.distanceTo(bot.entity.position) < 40,
          ),
        15_000,
      );
      await waitUntil(
        "a zombie reaches melee range",
        () =>
          Object.values(bot.entities).some(
            (e) =>
              e.name === "zombie" &&
              e.position.distanceTo(bot.entity.position) < 3,
          ),
        40_000,
      );
    });
  }, 90_000);

  test("caches replenish, class gear grows and party bosses warn before casting", async ({
    bot,
    secondBot,
    rcon,
  }) => {
    for (const player of [bot, secondBot]) {
      const joined = waitForMessage(player, /entered The Colosseum/u);
      player.chat("/arena join colosseum");
      await joined;
      const selected = waitForMessage(player, /You are a Knight/u);
      player.chat("/arena class knight");
      await selected;
    }
    let wave = 0;
    const onMessage = (message: string) => {
      const matched = /Wave (\d+)(?:!|:)/u.exec(message);
      if (matched?.[1] !== undefined) wave = Number(matched[1]);
    };
    bot.on("messagestr", onMessage);
    await rcon.command("difficulty normal");
    try {
      const started = waitForMessage(bot, /Wave 1!/u);
      await start(rcon);
      await started;
      for (const player of [bot, secondBot]) {
        await rcon.command(
          `effect give ${player.username} minecraft:resistance infinite 255 true`,
        );
      }
      expect(bot.inventory.items().some((i) => i.name === "stone_sword")).toBe(
        true,
      );
      expect(
        await rcon.command(
          `data get entity ${bot.username} equipment.chest.id`,
        ),
      ).toContain("minecraft:leather_chestplate");
      for (const chest of chests) {
        expect(await rcon.command(`data get block ${chest} Items`)).toContain(
          "minecraft:",
        );
        await rcon.command(`data modify block ${chest} Items set value []`);
      }
      // An unclaimed stack survives the top-up rather than being erased by a refill.
      await rcon.command(
        `data modify block ${chests[0]} Items set value [{Slot:26b,id:"minecraft:copper_ingot",count:1}]`,
      );
      for (;;) {
        const current = wave;
        if (current >= 16) break;
        if (current === 6) await verifyWaveSix(bot, rcon);
        if (current === 10) await verifyWaveTenBoss(bot, rcon);
        if (current === 11) await verifyWaveEleven(bot, rcon);
        await rcon.command(`kill ${enemies}`);
        await waitUntil("next wave", () => wave > current, 15_000).catch(
          async (error: unknown) => {
            const status = await rcon.command("arena list");
            const health = await rcon.command(
              `execute as ${enemies} run data get entity @s Health`,
            );
            throw new Error(
              `Wave ${current.toString()} stalled: ${status}; ${health}`,
              { cause: error },
            );
          },
        );
      }
      await waitUntil("diamond class weapon", () =>
        bot.inventory.items().some((i) => i.name === "diamond_sword"),
      );
      expect(
        await rcon.command(
          `data get entity ${bot.username} equipment.chest.id`,
        ),
      ).toContain("minecraft:diamond_chestplate");
      expect(
        await rcon.command(
          `data get entity ${secondBot.username} equipment.chest.id`,
        ),
      ).toContain("minecraft:iron_chestplate");
    } finally {
      bot.off("messagestr", onMessage);
      await rcon.command("arena stop colosseum");
      expect(
        await rcon.command(
          `attribute ${bot.username} minecraft:max_health get`,
        ),
      ).toContain("20");
      await rcon.command("difficulty peaceful");
    }
  }, 240_000);
});
