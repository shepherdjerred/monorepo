import { Vec3 } from "vec3";
import { expect } from "vitest";
import { test } from "#e2e/fixtures.ts";
import {
  disconnectBot,
  faceSeen,
  waitForMessage,
  waitUntil,
} from "#e2e/harness/bot.ts";
import {
  buyHook,
  carried,
  farEdge,
  feelVelocity,
  fund,
  gap,
  health,
  hold,
  inOverworld,
  inSkylands,
  nearBank,
  openTrades,
  overhead,
  passes,
  restart,
  setSkylandsAccess,
  setSkylandsAside,
  skyglassAt,
  spanned,
  stand,
  standInSkylands,
  useAt,
  y,
} from "./support.ts";
import { press, watchDialogs } from "./dialog.ts";

test("natural glass gives Skyglass, and glass a player placed does not", async ({
  bot,
  rcon,
}) => {
  const player = bot.username;
  await rcon.command(`minecraft:gamemode survival ${player}`);
  await standInSkylands(rcon, bot);
  await rcon.command(`minecraft:clear ${player}`);
  await rcon.command(
    `minecraft:give ${player} minecraft:light_blue_stained_glass 1`,
  );
  await rcon.command(`minecraft:give ${player} minecraft:iron_pickaxe`);
  await waitUntil("the player has glass and a pickaxe", () =>
    ["light_blue_stained_glass", "iron_pickaxe"].every((name) =>
      bot.inventory.items().some((item) => item.name === name),
    ),
  );
  const inHand = async (name: string) => {
    const item = bot.inventory.items().find((stack) => stack.name === name);
    if (item === undefined) throw new Error(`${name} is missing`);
    await bot.equip(item, "hand");
  };
  const mine = (at: string) =>
    rcon.command(`storm-fixture-quest-mine ${player} ${at}`);

  // The player puts glass down and takes it up again: nothing.
  const floor = bot.blockAt(new Vec3(1002, 250, 1002));
  if (floor === null) throw new Error("The Skylands bank is missing");
  await inHand("light_blue_stained_glass");
  await bot.placeBlock(floor, new Vec3(0, 1, 0));
  const placed = "1002 251 1002";
  expect(
    await passes(
      rcon,
      `in minecraft:skylands if block ${placed} minecraft:light_blue_stained_glass`,
    ),
  ).toBe(true);
  await inHand("iron_pickaxe");
  expect(await mine(placed)).toContain("Quest fixture block mined.");
  expect(await skyglassAt(rcon, placed)).toBe(0);

  // A vein the generator made, in the island of Thunderhead Spire. Those below the Spire itself
  // are protected, so mining them is refused.
  const found = await rcon.command(
    "storm-fixture-skygear find skylands light_blue_stained_glass 103 105 3",
  );
  const veins = [...found.matchAll(/(-?\d+),(-?\d+),(-?\d+)/gu)].map(
    ([, x, height, z]) => [x, height, z].join(" "),
  );
  expect(veins.length).toBeGreaterThan(0);
  let drops = 0;
  for (const vein of veins) {
    const [x, , z] = vein.split(" ");
    await inSkylands(rcon, `forceload add ${String(x)} ${String(z)}`);
    const reply = await mine(vein);
    if (!reply.includes("Quest fixture block mined.")) continue;
    await waitUntil("the vein drops Skyglass", async () => {
      drops = await skyglassAt(rcon, vein);
      return drops > 0;
    });
    break;
  }
  expect(drops).toBeGreaterThanOrEqual(1);
  expect(drops).toBeLessThanOrEqual(3);
}, 180_000);

const WORN = /(?<worn>\d+)$/u;

test("Skylands shortens rockets, rests them for five seconds and wears elytra faster", async ({
  bot,
  rcon,
}) => {
  const player = bot.username;
  await rcon.command(`minecraft:gamemode survival ${player}`);
  await standInSkylands(rcon, bot);
  const rockets = () =>
    bot.inventory
      .items()
      .filter((item) => item.name === "firework_rocket")
      .reduce((total, item) => total + item.count, 0);
  /** Takes the player up and lets them glide; the server ends a glide on the ground. */
  const glide = async () => {
    await inSkylands(rcon, `minecraft:tp ${player} 1000.5 300 1000.5`);
    await waitUntil("the player glides", async () => {
      await rcon.command(`storm-fixture-skygear glide ${player}`);
      return passes(
        rcon,
        `if entity @a[name=${player},nbt={FallFlying:1b,OnGround:0b}]`,
      );
    });
  };
  const keepGliding = async () => {
    const { x, y: height, z } = bot.entity.position;
    if (height < 280 || Math.hypot(x - 1000, z - 1000) > 60) await glide();
  };
  const wear = async () => {
    const reply = await rcon.command(
      `data get entity ${player} equipment.chest.components."minecraft:damage"`,
    );
    return Number(WORN.exec(reply.trim())?.groups?.["worn"] ?? 0);
  };
  const putOn = async (elytra: string) => {
    await rcon.command(
      `item replace entity ${player} armor.chest with ${elytra}`,
    );
    await glide();
    return Date.now();
  };

  // Vanilla takes one point a second, and Skylands eight. Unbreaking is rolled before that.
  const began = await putOn("minecraft:elytra");
  let plain = 0;
  await waitUntil(
    "plain elytra wear out a little",
    async () => {
      await keepGliding();
      plain = await wear();
      return plain >= 40;
    },
    30_000,
  );
  const took = Date.now() - began;
  expect(plain % 8).toBe(0);
  // Five rolls of eight points: vanilla makes one roll a second.
  expect(took).toBeLessThan(15_000);
  const again = await putOn(
    "minecraft:elytra[minecraft:enchantments={unbreaking:255}]",
  );
  await waitUntil(
    "strong elytra glide for as long",
    async () => {
      await keepGliding();
      return Date.now() - again >= took;
    },
    30_000,
  );
  expect(await wear()).toBeLessThanOrEqual(8);

  // A rocket of flight three burns 40 to 51 ticks; a quarter of that is 10 to 13.
  await rcon.command(`minecraft:clear ${player}`);
  await rcon.command(
    `item replace entity ${player} armor.chest with minecraft:elytra`,
  );
  await rcon.command(
    `minecraft:give ${player} minecraft:firework_rocket[minecraft:fireworks={flight_duration:3}] 8`,
  );
  await waitUntil("the player has rockets", () => rockets() === 8);
  const stack = bot.inventory
    .items()
    .find((item) => item.name === "firework_rocket");
  if (stack === undefined) throw new Error("The rockets are missing");
  await bot.equip(stack, "hand");
  await glide();
  bot.activateItem();
  const used = Date.now();
  // The server handles the click a tick or so later, so the rocket may not be there yet.
  let lasts = "";
  await waitUntil("the rocket burns", async () => {
    lasts = await rcon.command(
      "data get entity @e[type=minecraft:firework_rocket,limit=1] LifeTime",
    );
    return /\d$/u.test(lasts.trim());
  });
  const burn = Number(/(?<ticks>\d+)$/u.exec(lasts.trim())?.groups?.["ticks"]);
  expect(burn).toBeGreaterThanOrEqual(10);
  expect(burn).toBeLessThanOrEqual(13);
  await waitUntil("the first rocket is used up", () => rockets() === 7);

  // Until five seconds have passed, a second one is refused and kept.
  let next = used;
  await waitUntil(
    "a second rocket fires",
    async () => {
      await keepGliding();
      bot.activateItem();
      next = Date.now();
      return rockets() < 7;
    },
    12_000,
  );
  expect(rockets()).toBe(6);
  expect(next - used).toBeGreaterThan(4500);
  expect(next - used).toBeLessThan(8000);
}, 180_000);

test("the Skywright at the World Gate trades once the player may enter Skylands", async ({
  bot,
  rcon,
  brain,
  onTestFinished,
}) => {
  const player = bot.username;
  const body = "@e[tag=thestorm_npc_skywright,limit=1]";
  await rcon.command(`minecraft:gamemode survival ${player}`);
  onTestFinished(() => setSkylandsAccess(brain.port, true));
  // Skylands has not opened, and the player is not on the list: they are sent out of it.
  await standInSkylands(rcon, bot);
  await setSkylandsAccess(brain.port, false);
  await waitUntil(
    "the player is sent out of Skylands",
    () => inOverworld(rcon, player),
    30_000,
  );
  await fund(rcon, player);
  const atGate = `minecraft:tp ${player} 29.5 72 117.5`;
  await rcon.command(atGate);
  const home = new Vec3(31.5, 72, 117.5);
  const skywright = () =>
    Object.values(bot.entities).find(
      (entity) =>
        entity !== bot.entity &&
        entity.type === "player" &&
        entity.position.distanceTo(home) < 1,
    );
  await waitUntil(
    "the Skywright stands at the World Gate",
    () => skywright() !== undefined,
    30_000,
  );
  expect(await rcon.command(`data get entity ${body} CustomName`)).toContain(
    '"Skywright"',
  );
  const entity = skywright();
  if (entity === undefined) throw new Error("The Skywright went away");

  // A click opens the talk. Before Skylands opens, its first button only gets an answer.
  const shown = watchDialogs(bot);
  await bot.activateEntity(entity);
  const told = waitForMessage(bot, /My workshop opens when Skylands does/u);
  await press(bot, shown, "Show me your trades");
  await told;
  expect(bot.currentWindow).toBeNull();
  expect(await carried(rcon, player, "wind_charm")).toBe(0);

  // Once Skylands is open, the same button opens the trades.
  await setSkylandsAccess(brain.port, true);
  await waitUntil(
    "Skylands lets the player in",
    async () => {
      await inSkylands(rcon, `minecraft:tp ${player} 1000.5 251 1000.5`);
      return !(await inOverworld(rcon, player));
    },
    30_000,
  );
  await rcon.command(atGate);
  await waitUntil(
    "the Skywright is in sight again",
    () => skywright() !== undefined,
    30_000,
  );
  shown.current = [];
  const again = skywright();
  if (again === undefined) throw new Error("The Skywright went away");
  await bot.activateEntity(again);
  const opened = new Promise((resolve) => {
    bot.once("windowOpen", resolve);
  });
  await press(bot, shown, "Show me your trades");
  await opened;
  await buyHook(rcon, bot);
  for (const paid of ["iron_ingot", "string"]) {
    expect(
      await rcon.command(`minecraft:clear ${player} minecraft:${paid} 0`),
    ).toBe(`No items were found on player ${player}`);
  }
}, 120_000);

// Last, because a restart moves the server to other ports.
test("Skylands items: trade, hook, charm, and bridges across a restart", async ({
  bot,
  rcon,
  server,
  onTestFinished,
}) => {
  const player = bot.username;
  feelVelocity(bot);
  await rcon.command("forceload add 896 896 924 904");
  await rcon.command(`fill 898 ${String(y)} 897 904 ${String(y)} 903 stone`);
  await rcon.command(`fill 917 ${String(y)} 897 923 ${String(y)} 903 stone`);
  await rcon.command(
    `setblock ${String(overhead.x)} ${String(overhead.y)} ${String(overhead.z)} stone`,
  );
  await rcon.command(`minecraft:gamemode survival ${player}`);
  await stand(rcon, bot, nearBank);

  // The Skywright gives one charm, once, and takes exact goods for a hook.
  await fund(rcon, player);
  await openTrades(rcon, bot);
  await buyHook(rcon, bot);
  // There is nothing left to pay a second one with.
  await bot.clickWindow(12, 0, 0);
  // Opening the trades again waits for that click, and gives no second charm.
  await openTrades(rcon, bot);
  expect(await carried(rcon, player, "grappling_hook_1")).toBe(1);
  expect(await carried(rcon, player, "wind_charm")).toBe(1);
  if (bot.currentWindow !== null) await bot.closeWindow(bot.currentWindow);

  // The hook pulls across the gap, and a long fall after a pull does no harm.
  await hold(rcon, bot, "grappling_hook_1");
  await useAt(rcon, bot, farEdge.offset(0.02, 0.5, 0.5));
  await waitUntil(
    "the hook pulls the player across the gap",
    () => bot.entity.position.x > 916.5 && bot.entity.onGround,
  );
  await stand(rcon, bot, nearBank.offset(-2, 0, 0));
  await useAt(rcon, bot, overhead.offset(0.5, 0, 0.5));
  await expect
    .poll(
      () => {
        // The hook refuses until its eight seconds have passed.
        if (bot.entity.onGround) bot.activateItem();
        return bot.entity.position.y;
      },
      { timeout: 15_000, interval: 250 },
    )
    .toBeGreaterThan(y + 9);
  bot.setControlState("sneak", true);
  await waitUntil(
    "the player lands",
    () => bot.entity.onGround && bot.entity.position.y < y + 2,
  );
  bot.setControlState("sneak", false);
  expect(await health(rcon, player)).toContain("20.0f");

  // The charm brings the player back out of the void and is spent.
  await hold(rcon, bot, "wind_charm");
  await stand(rcon, bot, nearBank);
  await faceSeen(rcon, bot, Math.PI / 2, 0);
  bot.setControlState("forward", true);
  await waitUntil(
    "the player walks away from the edge",
    () => bot.entity.position.x < nearBank.x - 1.5,
  );
  bot.setControlState("forward", false);
  await rcon.command(`minecraft:tp ${player} 904.5 -140 900.5`);
  await waitUntil(
    "the charm brings the player back",
    () => bot.entity.position.y > y && bot.entity.position.y < y + 5,
  );
  await expect.poll(() => carried(rcon, player, "spent_wind_charm")).toBe(1);
  expect(await carried(rcon, player, "wind_charm")).toBe(0);

  // The bridge costs its item, can be walked, and is still there after a restart.
  await hold(rcon, bot, "rope_bridge_short");
  await stand(rcon, bot, nearBank);
  await useAt(rcon, bot, farEdge.offset(0.02, 0.9, 0.5));
  await expect.poll(() => spanned(rcon), { timeout: 10_000 }).toBe(gap.length);
  expect(await carried(rcon, player, "rope_bridge_short")).toBe(0);
  await bot.lookAt(farEdge.offset(3.5, 2.6, 0.5), true);
  bot.setControlState("forward", true);
  await waitUntil(
    "the player walks across",
    () => bot.entity.position.x > 918,
    15_000,
  );
  bot.setControlState("forward", false);
  expect(bot.entity.position.y).toBeGreaterThan(y);

  // A second bridge, in a Skylands that will be replaced while the server is down.
  await standInSkylands(rcon, bot);
  await hold(rcon, bot, "rope_bridge_medium");
  await stand(rcon, bot, new Vec3(1004.5, 251, 1000.5), "minecraft:skylands");
  await useAt(rcon, bot, new Vec3(1017.02, 250.9, 1000.5));
  const lost = "in minecraft:skylands if block 1010 250 1000";
  await waitUntil("the Skylands bridge stands", () =>
    passes(rcon, `${lost} minecraft:spruce_slab`),
  );
  expect(await carried(rcon, player, "rope_bridge_medium")).toBe(0);
  await stand(rcon, bot, nearBank.offset(-2, 0, 0));

  const again = await restart(server, rcon, player, setSkylandsAside);
  onTestFinished(() => {
    again.rcon.close();
  });
  onTestFinished(() => disconnectBot(again.bot));
  expect(await spanned(again.rcon)).toBe(gap.length);

  // The new Skylands has no bridge, and its owner has the item back, once.
  await expect
    .poll(() => carried(again.rcon, player, "rope_bridge_medium"), {
      timeout: 20_000,
    })
    .toBe(1);
  await inSkylands(again.rcon, "forceload add 1010 1000");
  await waitUntil(
    "the new Skylands is loaded",
    () => passes(again.rcon, "in minecraft:skylands if loaded 1010 250 1000"),
    30_000,
  );
  expect(await passes(again.rcon, `${lost} minecraft:air`)).toBe(true);

  // Blasts and pistons leave it alone.
  await again.rcon.command(
    `summon minecraft:tnt 910.5 ${String(y + 1)} 900.5 {fuse:1}`,
  );
  await again.rcon.command(
    `setblock 911 ${String(y - 1)} 900 minecraft:piston[facing=up]`,
  );
  await again.rcon.command(
    `setblock 911 ${String(y - 2)} 900 minecraft:redstone_block`,
  );
  await waitUntil("the blast is over", async () => {
    const left = await passes(again.rcon, "if entity @e[type=minecraft:tnt]");
    return !left;
  });
  expect(await spanned(again.rcon)).toBe(gap.length);

  // Breaking one part rolls all of it up and returns the one item.
  await stand(again.rcon, again.bot, nearBank.offset(-1, 0, 0));
  const slab = [y - 1, y, y + 1]
    .map((height) => again.bot.blockAt(new Vec3(905, height, 900)))
    .find((block) => block?.name === "spruce_slab");
  if (slab === null || slab === undefined)
    throw new Error("The bridge's first slab is missing");
  await again.bot.dig(slab);
  await expect.poll(() => spanned(again.rcon)).toBe(0);
  await expect
    .poll(() => carried(again.rcon, player, "rope_bridge_short"))
    .toBe(1);
  expect(await carried(again.rcon, player, "rope_bridge_medium")).toBe(1);
  expect(
    await passes(
      again.rcon,
      `positioned 911 ${String(y)} 900 if entity @e[type=minecraft:item,distance=..20]`,
    ),
  ).toBe(false);
}, 420_000);
