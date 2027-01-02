import {
  docker,
  serverLogs,
} from "@shepherdjerred/mc-harness/providers/docker/docker-cli.ts";
import { publishedPort } from "@shepherdjerred/mc-harness/providers/docker/paper-container.ts";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { expect } from "vitest";
import { z } from "zod";
import { connectBot, faceSeen, waitUntil } from "#e2e/harness/bot.ts";
import { brainControlUrl } from "#e2e/harness/fake-brain.ts";
import { RconClient } from "#e2e/harness/rcon.ts";
import { ClearCountOutputSchema } from "#e2e/harness/rcon-output.ts";
import type { ServerInfo } from "#e2e/harness/paper/server-info.ts";

// Two stone banks with a gap of twelve blocks over empty air.
export const y = 100;
export const nearBank = new Vec3(904.5, y + 1, 900.5);
export const farEdge = new Vec3(917, y, 900);
export const gap = Array.from({ length: 12 }, (_, step) => 905 + step);
/** A block high above the near bank, for a pull that ends in a long fall. */
export const overhead = new Vec3(902, y + 15, 900);

/** How many of a Skylands item `player` carries, by the item's own data. */
export async function carried(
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

export async function passes(
  rcon: RconClient,
  condition: string,
): Promise<boolean> {
  const reply = await rcon.command(`execute ${condition}`);
  return reply.includes("Test passed");
}

/** How many of the gap's twelve blocks have `block` in them, at any bridge height. */
export async function spanned(rcon: RconClient): Promise<number> {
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

export async function stand(
  rcon: RconClient,
  bot: Bot,
  at: Vec3,
  world = "minecraft:overworld",
): Promise<void> {
  await rcon.command(
    `execute in ${world} run minecraft:tp ${bot.username} ${String(at.x)} ${String(at.y)} ${String(at.z)}`,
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
export function feelVelocity(bot: Bot): void {
  bot._client.on("entity_velocity", (packet: unknown) => {
    const { entityId, velocity } = VelocitySchema.parse(packet);
    if (entityId === bot.entity.id)
      bot.entity.velocity.set(velocity.x, velocity.y, velocity.z);
  });
}

/** Uses the Skylands item in hand on what is at `target`. */
export async function useAt(
  rcon: RconClient,
  bot: Bot,
  target: Vec3,
): Promise<void> {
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

/** Gives the player one Skylands item to hold, and nothing else but the server's own compass. */
export async function hold(
  rcon: RconClient,
  bot: Bot,
  item: string,
): Promise<void> {
  const held = () =>
    bot.inventory.items().filter((stack) => stack.name !== "compass");
  await rcon.command(`minecraft:clear ${bot.username}`);
  await waitUntil("the inventory is empty", () => held().length === 0);
  await rcon.command(`skygear give ${bot.username} ${item}`);
  await waitUntil(`player receives ${item}`, () => held().length === 1);
  const stack = held()[0];
  if (stack === undefined) throw new Error(`${item} is missing`);
  await bot.equip(stack, "hand");
}

/** Opens the Skywright's trades for the player. */
export async function openTrades(rcon: RconClient, bot: Bot): Promise<void> {
  const opened = new Promise((resolve) => {
    bot.once("windowOpen", resolve);
  });
  await rcon.command(`execute as ${bot.username} at @s run skygear trade`);
  await opened;
}

/** Leaves the player with the price of a first grappling hook and two Skyglass more. */
export async function fund(rcon: RconClient, player: string): Promise<void> {
  await rcon.command(`minecraft:clear ${player}`);
  await rcon.command(`skygear give ${player} skyglass 10`);
  await rcon.command(`minecraft:give ${player} minecraft:iron_ingot 6`);
  await rcon.command(`minecraft:give ${player} minecraft:string 8`);
}

/** In the open trades, checks the free charm and buys a first grappling hook. */
export async function buyHook(rcon: RconClient, bot: Bot): Promise<void> {
  const player = bot.username;
  await expect.poll(() => carried(rcon, player, "wind_charm")).toBe(1);
  // The third trade.
  await bot.clickWindow(12, 0, 0);
  await expect.poll(() => carried(rcon, player, "grappling_hook_1")).toBe(1);
  expect(await carried(rcon, player, "skyglass")).toBe(2);
}

export async function health(
  rcon: RconClient,
  player: string,
): Promise<string> {
  return rcon.command(`data get entity ${player} Health`);
}

export async function restart(
  server: ServerInfo,
  rcon: RconClient,
  username: string,
  whileStopped: (containerId: string) => Promise<void>,
): Promise<{ rcon: RconClient; bot: Bot }> {
  if (server.kind !== "container")
    throw new Error("Restarting needs an owned disposable Docker server");
  const before = await serverLogs(server);
  const boots = before.match(/Done \(/gu)?.length ?? 0;
  rcon.close();
  await docker(["stop", "--time", "60", server.containerId]);
  await whileStopped(server.containerId);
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

/** Runs a command in Skylands. */
export async function inSkylands(
  rcon: RconClient,
  command: string,
): Promise<string> {
  return rcon.command(`execute in minecraft:skylands run ${command}`);
}

/** Sends the player to open Skylands sky, clear of every protected place, onto two banks. */
export async function standInSkylands(
  rcon: RconClient,
  bot: Bot,
): Promise<void> {
  await inSkylands(rcon, "forceload add 976 984 1032 1016");
  await waitUntil(
    "the Skylands banks are loaded",
    async () => passes(rcon, "in minecraft:skylands if loaded 1024 250 1000"),
    30_000,
  );
  await inSkylands(rcon, "fill 993 250 993 1004 250 1007 minecraft:stone");
  await inSkylands(rcon, "fill 1017 250 993 1023 250 1007 minecraft:stone");
  // The server keeps a player in place until their saved state is ready, so a first try can fail.
  const bank = new Vec3(1000.5, 251, 1000.5);
  await waitUntil("the player stands in Skylands", async () => {
    if (bot.entity.position.distanceTo(bank) < 0.5) return bot.entity.onGround;
    await inSkylands(rcon, `minecraft:tp ${bot.username} 1000.5 251 1000.5`);
    return false;
  });
}

/** Moves the saved Skylands aside, as the server does when its world is replaced. */
export async function setSkylandsAside(containerId: string): Promise<void> {
  const inspected = await docker([
    "inspect",
    "--format",
    "{{.Config.Image}}",
    containerId,
  ]);
  const saved = "/data/world/dimensions/minecraft/skylands";
  await docker([
    "run",
    "--rm",
    "--user",
    "0:0",
    "--volumes-from",
    containerId,
    "--entrypoint",
    "mv",
    inspected.stdout.trim(),
    saved,
    "/data/skylands-set-aside",
  ]);
}

/** How many Skyglass lie within three blocks of a place in Skylands. */
export async function skyglassAt(
  rcon: RconClient,
  at: string,
): Promise<number> {
  const [x, y3, z3] = at.split(" ");
  const item = `@e[type=minecraft:item,x=${String(x)},y=${String(y3)},z=${String(z3)},distance=..3,limit=1,nbt={Item:{components:{"minecraft:custom_data":{PublicBukkitValues:{"thestorm:skygear":"skyglass"}}}}}]`;
  if (!(await passes(rcon, `in minecraft:skylands if entity ${item}`)))
    return 0;
  const reply = await inSkylands(rcon, `data get entity ${item} Item.count`);
  return z.coerce
    .number()
    .int()
    .parse(/(?<count>\d+)b?$/u.exec(reply.trim())?.groups?.["count"]);
}

/** Opens Skylands to everyone, or to nobody. The server reads this every ten seconds. */
export async function setSkylandsAccess(
  port: number,
  open: boolean,
): Promise<void> {
  const url = brainControlUrl(port, "/v1/__control/skylands");
  const body = JSON.stringify({ access: { open, players: [] } });
  const response = await fetch(url, { method: "POST", body });
  expect(response.ok).toBe(true);
}

export async function inOverworld(
  rcon: RconClient,
  player: string,
): Promise<boolean> {
  return passes(
    rcon,
    `in minecraft:overworld if entity @a[name=${player},distance=0..]`,
  );
}
