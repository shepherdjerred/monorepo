import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { expect } from "vitest";
import { test } from "#e2e/fixtures.ts";
import { waitForMessage, waitUntil } from "#e2e/harness/bot.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";

const bakery = new Vec3(-79.5, 69, 15.5);
const bread = `@e[type=item,nbt={Item:{id:"minecraft:bread"}},x=${bakery.x.toString()},y=${bakery.y.toString()},z=${bakery.z.toString()},distance=..7,sort=nearest,limit=1]`;

function itemCount(bot: Bot, name: string): number {
  return bot.inventory
    .items()
    .filter((item) => item.name === name)
    .reduce((total, item) => total + item.count, 0);
}

async function teleport(
  rcon: RconClient,
  bot: Bot,
  point: Vec3,
): Promise<void> {
  await rcon.command(
    `minecraft:tp ${bot.username} ${point.x.toString()} ${point.y.toString()} ${point.z.toString()}`,
  );
  await waitUntil(
    `${bot.username} arrives at ${point.toString()}`,
    () => bot.entity.position.distanceTo(point) < 0.75,
  );
}

async function approachGift(rcon: RconClient, bot: Bot): Promise<void> {
  await waitUntil("the tossed loaf lands", async () => {
    const result = await rcon.command(`data get entity ${bread} OnGround`);
    return result.trim().endsWith(": 1b");
  });
  const reply = await rcon.command(
    `execute at ${bread} run minecraft:tp ${bot.username} ~ ~ ~`,
  );
  expect(reply).toContain("Teleported");
}

async function testPassed(rcon: RconClient, command: string): Promise<boolean> {
  const result = await rcon.command(command);
  return result.includes("Test passed");
}

async function waitForWelcome(bot: Bot): Promise<void> {
  const plaza = new Vec3(6.5, 73, 118.5);
  await waitUntil(
    `${bot.username} arrives at the welcome plaza`,
    () => bot.entity.position.distanceTo(plaza) < 2,
  );
}

test("the intended player collects the baker's daily gift inside protected Spawn", async ({
  bot,
  secondBot,
  rcon,
}) => {
  const offeredBread = /take a warm loaf on the house/u;
  const waitAt = bakery.offset(-3, 3, 0);
  const away = bakery.offset(-6, 0, 0);
  const shelf = "-83 71 15";
  const unownedItem =
    "@e[type=item,tag=storm_immersion_protected_drop,limit=1]";

  await Promise.all([waitForWelcome(bot), waitForWelcome(secondBot)]);
  await rcon.command("gamerule minecraft:advance_time false");
  await rcon.command("time set 1000");
  await rcon.command(`setblock ${shelf} minecraft:stone`);
  try {
    await waitUntil("the baker is home", () =>
      testPassed(
        rcon,
        "execute positioned -79.5 69 15.5 if entity @e[tag=thestorm_npc_malachi,distance=..0.8]",
      ),
    );
    const bystanderBefore = itemCount(secondBot, "bread");
    const bystanderOffer = waitForMessage(secondBot, offeredBread);
    await teleport(rcon, secondBot, waitAt);
    await bystanderOffer;
    await approachGift(rcon, secondBot);
    await waitUntil(
      "the bystander receives their own daily loaf",
      () => itemCount(secondBot, "bread") === bystanderBefore + 1,
    );
    await teleport(rcon, secondBot, away);

    const recipientBefore = itemCount(bot, "bread");
    const recipientOffer = waitForMessage(bot, offeredBread);
    await teleport(rcon, bot, waitAt);
    await recipientOffer;
    await approachGift(rcon, secondBot);
    await secondBot.waitForTicks(22);
    expect(itemCount(secondBot, "bread")).toBe(bystanderBefore + 1);
    await approachGift(rcon, bot);
    await waitUntil(
      "the gift reaches the intended player's inventory",
      () => itemCount(bot, "bread") === recipientBefore + 1,
    );
    await bot.waitForTicks(25);
    expect(itemCount(bot, "bread")).toBe(recipientBefore + 1);
    expect(await rcon.command(`execute if entity ${bread}`)).not.toContain(
      "Test passed",
    );

    const cobblestoneBefore = itemCount(bot, "cobblestone");
    await rcon.command(
      `execute at ${bot.username} run summon minecraft:item ~ ~ ~ {Tags:["storm_immersion_protected_drop"],Item:{id:"minecraft:cobblestone",count:1}}`,
    );
    await bot.waitForTicks(15);
    expect(itemCount(bot, "cobblestone")).toBe(cobblestoneBefore);
    expect(await rcon.command(`execute if entity ${unownedItem}`)).toContain(
      "Test passed",
    );
  } finally {
    await rcon.command(`kill ${unownedItem}`);
    await rcon.command(`kill ${bread}`);
    await rcon.command(`setblock ${shelf} minecraft:air`);
    await rcon.command("gamerule minecraft:advance_time true");
  }
});

test("a blocked scheduled walk waits and resumes with the same visible NPC", async ({
  bot,
  rcon,
}) => {
  const stanley = "@e[tag=thestorm_npc_stanley,limit=1]";
  const home = new Vec3(-4.5, 67, 65.5);
  const tavern = new Vec3(-10.5, 67, 68.5);
  const yard = "-13 66 63 0 71 71";
  const backup = "-13 40 63 0 45 71";
  const cage = "-6 66 64 -4 71 66";
  const observer = home.offset(3, 0, 0);

  await waitForWelcome(bot);
  expect(await rcon.command(`clone ${yard} -13 40 63`)).toContain(
    "Successfully cloned",
  );
  await rcon.command("gamerule minecraft:advance_time false");
  await rcon.command("time set 1000");
  try {
    await rcon.command("fill -13 66 63 0 66 71 minecraft:stone");
    await rcon.command(`fill ${cage} minecraft:glass hollow`);
    await teleport(rcon, bot, observer);
    await waitUntil("Stanley becomes visible at his daytime station", () =>
      Object.values(bot.entities).some(
        (entity) =>
          entity.type === "player" && entity.position.distanceTo(home) < 0.75,
      ),
    );
    const entity = Object.values(bot.entities).find(
      (candidate) =>
        candidate.type === "player" &&
        candidate.position.distanceTo(home) < 0.75,
    );
    if (entity === undefined) throw new Error("Stanley left his station");
    const identity = await rcon.command(`data get entity ${stanley} UUID`);
    expect(identity).toContain("[I;");

    await rcon.command("time set 13000");
    // Cross the old stuck timeout (60 ticks) and an entire schedule-think interval.
    await bot.waitForTicks(85);
    expect(bot.entity.position.distanceTo(observer)).toBeLessThan(1);
    expect(bot.entities[entity.id]?.position.distanceTo(home)).toBeLessThan(1);
    expect(await rcon.command(`data get entity ${stanley} UUID`)).toBe(
      identity,
    );

    let sawIntermediate = false;
    await rcon.command(
      "fill -6 67 64 -4 71 66 minecraft:air replace minecraft:glass",
    );
    await waitUntil(
      "Stanley walks to the tavern after the obstruction clears",
      () => {
        const current = bot.entities[entity.id];
        if (current === undefined)
          throw new Error("Stanley disappeared during his walk");
        if (
          current.position.distanceTo(home) > 2 &&
          current.position.distanceTo(tavern) > 2
        ) {
          sawIntermediate = true;
        }
        return current.position.distanceTo(tavern) < 0.3;
      },
    );
    expect(sawIntermediate).toBe(true);
    expect(await rcon.command(`data get entity ${stanley} UUID`)).toBe(
      identity,
    );
  } finally {
    await rcon.command(`clone ${backup} -13 66 63`);
    await rcon.command(`fill ${backup} minecraft:air`);
    await rcon.command("gamerule minecraft:advance_time true");
  }
});

test("an NPC stays present when the last observer leaves its chunk", async ({
  bot,
  rcon,
}) => {
  const stan = "@e[tag=thestorm_npc_stan,limit=1]";
  const remote = "1024 64 0";
  const neighbor = "1072 64 0";
  const atRemote = `execute positioned ${remote} if entity @e[tag=thestorm_npc_stan,distance=..2]`;
  const identity = await rcon.command(`data get entity ${stan} UUID`);
  expect(identity).toContain("[I;");

  await waitForWelcome(bot);
  await rcon.command(`gamemode spectator ${bot.username}`);
  try {
    await rcon.command("forceload add 1024 0");
    await waitUntil("the remote chunk loads", () =>
      testPassed(rcon, `execute if loaded ${remote}`),
    );
    await rcon.command("setblock 1024 63 0 minecraft:stone");
    await teleport(rcon, bot, new Vec3(1024.5, 66, 0.5));
    await rcon.command(`minecraft:tp ${stan} 1024.5 64 0.5`);
    expect(await rcon.command(atRemote)).toContain("Test passed");
    await waitUntil("the observer loads a neighboring chunk", () =>
      testPassed(rcon, `execute if loaded ${neighbor}`),
    );
    expect(await rcon.command("forceload remove 1024 0")).toContain(
      "Unmarked chunk",
    );
    await bot.waitForTicks(2);
    await teleport(rcon, bot, new Vec3(6.5, 73, 118.5));
    await waitUntil(
      "the unoccupied neighboring chunk unloads",
      () => testPassed(rcon, `execute unless loaded ${neighbor}`),
      30_000,
    );
    expect(await rcon.command(atRemote)).toContain("Test passed");
    expect(await rcon.command("stormnpc list")).toMatch(/\bstan:.*\bhere\b/u);
    expect(await rcon.command(`data get entity ${stan} UUID`)).toBe(identity);
    await rcon.command(`minecraft:tp ${stan} -12.5 63 -3.5`);
    await waitUntil(
      "the NPC releases the remote chunk after moving home",
      () => testPassed(rcon, `execute unless loaded ${remote}`),
      30_000,
    );
  } finally {
    await rcon.command("forceload add 1024 0");
    await waitUntil("the remote cleanup chunk loads", () =>
      testPassed(rcon, `execute if loaded ${remote}`),
    );
    await rcon.command(`minecraft:tp ${stan} -12.5 63 -3.5`);
    await rcon.command("setblock 1024 63 0 minecraft:air");
    await rcon.command("forceload remove 1024 0");
    await rcon.command(`gamemode survival ${bot.username}`);
  }
});

test("the West Outrider walks its first patrol leg while mounted", async ({
  bot,
  rcon,
}) => {
  const rider = "@e[tag=thestorm_npc_west-outrider,limit=1]";
  const horse = `execute as ${rider} on vehicle`;
  const corridor = "-63 68 -4 -57 74 31";
  const backup = "-63 40 -4 -57 46 31";

  await waitForWelcome(bot);
  await rcon.command(`gamemode spectator ${bot.username}`);
  await teleport(rcon, bot, new Vec3(-61.5, 71, 12.5));
  await waitUntil("the patrol corridor is loaded", async () => {
    const north = await testPassed(rcon, "execute if loaded -63 68 -4");
    const south = await testPassed(rcon, "execute if loaded -57 68 31");
    return north && south;
  });
  expect(await rcon.command(`clone ${corridor} -63 40 -4`)).toContain(
    "Successfully cloned",
  );
  try {
    await rcon.command("fill -63 68 -4 -57 68 31 minecraft:stone");
    await rcon.command("fill -63 69 -4 -57 74 31 minecraft:air");
    await rcon.command("time set 1000");
    // Earlier players can advance the patrol. Begin with the scheduled dawn return at home.
    expect(
      await rcon.command(`damage ${rider} 100 minecraft:generic`),
    ).toContain("Applied");
    await waitUntil("the outrider is awaiting dawn", async () => {
      const npcs = await rcon.command("stormnpc list");
      return /west-outrider:.*dead; returns at dawn/u.test(npcs);
    });
    await rcon.command("time add 24000");
    await waitUntil("the outrider returns home on horseback", () =>
      testPassed(
        rcon,
        `${horse} positioned -60.5 69 25.5 if entity @s[type=horse,distance=..1]`,
      ),
    );
    const identity = await rcon.command(`data get entity ${rider} UUID`);
    expect(identity).toContain("[I;");
    let sawHorseAlongRoute = false;
    await waitUntil(
      "the outrider reaches the northern checkpoint on horseback",
      async () => {
        sawHorseAlongRoute ||= await testPassed(
          rcon,
          `${horse} positioned -60.5 69 12.5 if entity @s[type=horse,distance=..3]`,
        );
        return testPassed(
          rcon,
          `${horse} positioned -60.5 69 0.5 if entity @s[type=horse,distance=..1]`,
        );
      },
      35_000,
    );
    expect(sawHorseAlongRoute).toBe(true);
    expect(await rcon.command(`data get entity ${rider} UUID`)).toBe(identity);
  } finally {
    await rcon.command(`clone ${backup} -63 68 -4`);
    await rcon.command(`fill ${backup} minecraft:air`);
    await rcon.command(`gamemode survival ${bot.username}`);
  }
});
