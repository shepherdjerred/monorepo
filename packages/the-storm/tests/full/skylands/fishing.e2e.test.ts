import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { expect } from "vitest";
import { test } from "#e2e/fixtures.ts";
import { faceSeen, waitUntil } from "#e2e/harness/bot.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";

const inside = "execute in minecraft:skylands";
/** On the east edge of a platform, with open void beyond it. */
const edge = new Vec3(1004.5, 251, 1000.5);
/** What holds a hanging hook up; elsewhere in Skylands such displays are decoration. */
const float =
  "@e[type=minecraft:item_display,x=1004,y=245,z=1000,distance=..32]";

async function passes(rcon: RconClient, condition: string): Promise<boolean> {
  const reply = await rcon.command(`${inside} ${condition}`);
  return reply.includes("Test passed");
}

/** Stands the player at the edge of nothing. */
async function standAtTheEdge(rcon: RconClient, bot: Bot): Promise<void> {
  await rcon.command(`${inside} run forceload add 992 992 1023 1008`);
  await waitUntil(
    "the edge is loaded",
    async () => passes(rcon, "if loaded 1020 250 1000"),
    60_000,
  );
  await rcon.command(
    `${inside} run fill 997 250 997 1004 250 1003 minecraft:stone`,
  );
  // As far as a cast flies.
  for (const columns of [
    "1006 -64 996 1014 249 1004",
    "1015 -64 996 1023 249 1004",
  ]) {
    expect(
      await rcon.command(`${inside} run fill ${columns} minecraft:air`),
    ).toMatch(/filled|No blocks/u);
  }
  await rcon.command(
    `${inside} run minecraft:tp ${bot.username} ${String(edge.x)} ${String(edge.y)} ${String(edge.z)}`,
  );
  await waitUntil(
    "the player stands at the edge",
    () => bot.entity.position.distanceTo(edge) < 0.5 && bot.entity.onGround,
    30_000,
  );
}

test("the void gives a catch to whoever reels in on the bite, and nothing before it", async ({
  bot,
  rcon,
  onTestFinished,
}) => {
  const player = bot.username;
  const bars: string[] = [];
  // Mineflayer does not announce this packet itself.
  const hear = (packet: unknown) => {
    bars.push(JSON.stringify(packet));
  };
  bot._client.on("action_bar", hear);
  onTestFinished(() => {
    bot._client.off("action_bar", hear);
  });
  const told = (what: RegExp) => bars.some((bar) => what.test(bar));
  const rod = () => bot.inventory.items().find((i) => i.name === "fishing_rod");
  const catches = () =>
    bot.inventory
      .items()
      .filter((item) => item.name !== "fishing_rod")
      .reduce((total, item) => total + item.count, 0);
  const cast = async () => {
    bars.length = 0;
    bot.activateItem();
    await waitUntil("the line hangs", () => told(/hangs in the void/u), 10_000);
  };

  await rcon.command(`minecraft:gamemode survival ${player}`);
  await standAtTheEdge(rcon, bot);
  await rcon.command(`minecraft:clear ${player}`);
  await rcon.command(
    `minecraft:give ${player} minecraft:fishing_rod[minecraft:enchantments={lure:3}]`,
  );
  await waitUntil("the player has a rod", () => rod() !== undefined);
  const held = rod();
  if (held === undefined) throw new Error("The rod is missing");
  await bot.equip(held, "hand");
  // East and a little down.
  await faceSeen(rcon, bot, -Math.PI / 2, -0.2);

  // The hook stays where it stopped instead of falling out of the world.
  await cast();
  const hookAt = async () =>
    rcon.command(
      "data get entity @e[type=minecraft:fishing_bobber,limit=1] Pos",
    );
  const before = await hookAt();
  await bot.waitForTicks(20);
  expect(await hookAt()).toBe(before);
  expect(await passes(rcon, `if entity ${float}`)).toBe(true);

  // Reeling in before anything pulls brings up nothing and costs the rod nothing.
  bot.activateItem();
  await waitUntil(
    "the float is gone",
    async () => !(await passes(rcon, `if entity ${float}`)),
  );
  expect(catches()).toBe(0);

  for (const round of [1, 2, 3]) {
    const had = catches();
    await cast();
    await waitUntil("something pulls", () => told(/Something pulls/u), 15_000);
    bot.activateItem();
    await waitUntil("the catch arrives", () => catches() > had);
    expect(told(/Caught \d/u)).toBe(true);
    const worn = await rcon.command(
      `data get entity ${player} SelectedItem.components."minecraft:damage"`,
    );
    expect(worn.trim()).toMatch(new RegExp(`${String(round)}$`, "u"));
    expect(await passes(rcon, `if entity ${float}`)).toBe(false);
  }

  // Putting the rod away takes the line in.
  await cast();
  await bot.unequip("hand");
  await waitUntil(
    "the float is gone",
    async () => !(await passes(rcon, `if entity ${float}`)),
  );
}, 180_000);
