import {
  docker,
  serverLogs,
} from "@shepherdjerred/mc-harness/providers/docker/docker-cli.ts";
import { publishedPort } from "@shepherdjerred/mc-harness/providers/docker/paper-container.ts";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { expect } from "vitest";
import { z } from "zod";
import { test } from "#e2e/fixtures.ts";
import {
  connectBot,
  disconnectBot,
  faceSeen,
  waitUntil,
} from "#e2e/harness/bot.ts";
import { RconClient } from "#e2e/harness/rcon.ts";
import { ClearCountOutputSchema } from "#e2e/harness/rcon-output.ts";
import type { ServerInfo } from "#e2e/harness/paper/server-info.ts";

// Two stone banks with a gap of twelve blocks over empty air.
const y = 100;
const nearBank = new Vec3(904.5, y + 1, 900.5);
const farEdge = new Vec3(917, y, 900);
const gap = Array.from({ length: 12 }, (_, step) => 905 + step);
/** A block high above the near bank, for a pull that ends in a long fall. */
const overhead = new Vec3(902, y + 15, 900);

/** How many of a Skylands item `player` carries, by the item's own data. */
async function carried(
  rcon: RconClient,
  player: string,
  item: string,
): Promise<number> {
  const reply = await rcon.command(
    `minecraft:clear ${player} *[minecraft:custom_data~{PublicBukkitValues:{"thestorm:skygear":"${item}"}}] 0`,
  );
  return reply === `No items were found on player ${player}`
    ? 0
    : ClearCountOutputSchema.parse(reply).count;
}

async function passes(rcon: RconClient, condition: string): Promise<boolean> {
  const reply = await rcon.command(`execute ${condition}`);
  return reply.includes("Test passed");
}

/** How many of the gap's twelve blocks have `block` in them, at any bridge height. */
async function spanned(rcon: RconClient): Promise<number> {
  let count = 0;
  for (const x of gap) {
    for (const height of [y - 2, y - 1, y, y + 1]) {
      if (
        await passes(
          rcon,
          `if block ${String(x)} ${String(height)} 900 minecraft:spruce_slab`,
        )
      ) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

async function stand(rcon: RconClient, bot: Bot, at: Vec3): Promise<void> {
  await rcon.command(
    `minecraft:tp ${bot.username} ${String(at.x)} ${String(at.y)} ${String(at.z)}`,
  );
  await waitUntil(
    `player reaches ${at.toString()}`,
    () => bot.entity.position.distanceTo(at) < 0.5 && bot.entity.onGround,
  );
}

const VelocitySchema = z.object({
  entityId: z.number().int(),
  velocity: z.object({ x: z.number(), y: z.number(), z: z.number() }),
});

/**
 * Moves the player as fast as the server says. Mineflayer still divides a velocity by 8000, but
 * this protocol already sends it in blocks a tick, so a pull would not move the player at all.
 */
function feelVelocity(bot: Bot): void {
  bot._client.on("entity_velocity", (packet: unknown) => {
    const { entityId, velocity } = VelocitySchema.parse(packet);
    if (entityId === bot.entity.id)
      bot.entity.velocity.set(velocity.x, velocity.y, velocity.z);
  });
}

/** Uses the Skylands item in hand on what is at `target`. */
async function useAt(rcon: RconClient, bot: Bot, target: Vec3): Promise<void> {
  const eye = bot.entity.position.offset(0, 1.62, 0);
  const way = target.minus(eye);
  await faceSeen(
    rcon,
    bot,
    Math.atan2(-way.x, -way.z),
    Math.atan2(way.y, Math.hypot(way.x, way.z)),
  );
  bot.activateItem();
}

/** Empties the player's hands and gives them one Skylands item to hold. */
async function hold(rcon: RconClient, bot: Bot, item: string): Promise<void> {
  await rcon.command(`minecraft:clear ${bot.username}`);
  await waitUntil(
    "the inventory is empty",
    () => bot.inventory.items().length === 0,
  );
  await rcon.command(`skygear give ${bot.username} ${item}`);
  await waitUntil(
    `player receives ${item}`,
    () => bot.inventory.items().length === 1,
  );
  const stack = bot.inventory.items()[0];
  if (stack === undefined) throw new Error(`${item} is missing`);
  await bot.equip(stack, "hand");
}

/** Opens the Skywright's trades for the player. */
async function openTrades(rcon: RconClient, bot: Bot): Promise<void> {
  const opened = new Promise((resolve) => {
    bot.once("windowOpen", resolve);
  });
  await rcon.command(`execute as ${bot.username} at @s run skygear trade`);
  await opened;
}

async function health(rcon: RconClient, player: string): Promise<string> {
  return rcon.command(`data get entity ${player} Health`);
}

async function restart(
  server: ServerInfo,
  rcon: RconClient,
  username: string,
): Promise<{ rcon: RconClient; bot: Bot }> {
  if (server.kind !== "container")
    throw new Error("Restarting needs an owned disposable Docker server");
  const before = await serverLogs(server);
  const boots = before.match(/Done \(/gu)?.length ?? 0;
  rcon.close();
  await docker(["stop", "--time", "60", server.containerId]);
  await docker(["start", server.containerId]);
  await waitUntil(
    "Paper starts again",
    async () => {
      const logs = await serverLogs(server);
      return (logs.match(/Done \(/gu)?.length ?? 0) > boots;
    },
    180_000,
  );
  const control = await publishedPort(server.containerId, 25_575);
  const game = await publishedPort(server.containerId, 25_565);
  return {
    rcon: await RconClient.connect({
      ...control,
      password: server.rconPassword,
      timeoutMs: 15_000,
    }),
    bot: await connectBot({ ...game, username }),
  };
}

test("Skylands items: trade, hook, charm, and a bridge that outlives a restart", async ({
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
  await rcon.command(`minecraft:clear ${player}`);
  await rcon.command(`skygear give ${player} skyglass 10`);
  await rcon.command(`minecraft:give ${player} minecraft:iron_ingot 6`);
  await rcon.command(`minecraft:give ${player} minecraft:string 8`);
  await openTrades(rcon, bot);
  await expect.poll(() => carried(rcon, player, "wind_charm")).toBe(1);
  // The third trade: the first grappling hook.
  await bot.clickWindow(12, 0, 0);
  await expect.poll(() => carried(rcon, player, "grappling_hook_1")).toBe(1);
  expect(await carried(rcon, player, "skyglass")).toBe(2);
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

  const again = await restart(server, rcon, player);
  onTestFinished(() => {
    again.rcon.close();
  });
  onTestFinished(() => disconnectBot(again.bot));
  expect(await spanned(again.rcon)).toBe(gap.length);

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
  expect(
    await passes(
      again.rcon,
      `positioned 911 ${String(y)} 900 if entity @e[type=minecraft:item,distance=..20]`,
    ),
  ).toBe(false);
}, 420_000);
