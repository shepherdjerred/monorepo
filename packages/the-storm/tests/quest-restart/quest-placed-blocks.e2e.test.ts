import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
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
import { connectBot, disconnectBot, waitUntil } from "#e2e/harness/bot.ts";
import { RconClient } from "#e2e/harness/rcon.ts";
import { copyStormDatabase, querySqlite } from "#e2e/harness/storm-data.ts";

const ore = "deepslate_iron_ore";
const placed = new Vec3(718, 80, 0);
const pushed = [new Vec3(721, 80, 0), new Vec3(722, 80, 0)] as const;
const pulled = new Vec3(732, 80, 0);
const ProgressSchema = z.array(z.strictObject({ progress: z.number().int() }));

function coords(position: Vec3): string {
  return [position.x, position.y, position.z].join(" ");
}

async function moveTo(rcon: RconClient, bot: Bot, target: Vec3) {
  const standing = target.offset(0.5, 0, 2.5);
  await rcon.command(`minecraft:tp ${bot.username} ${coords(standing)}`);
  await waitUntil(
    `player reaches ${coords(standing)}`,
    () => bot.entity.position.distanceTo(standing) < 0.5,
  );
}

async function placeOre(rcon: RconClient, bot: Bot, target: Vec3) {
  await moveTo(rcon, bot, target);
  const support = target.offset(0, -1, 0);
  await waitUntil(
    "placement support arrives",
    () => bot.blockAt(support)?.name === "obsidian",
  );
  const block = bot.blockAt(support);
  if (block === null) throw new Error("Ore placement support is missing");
  await bot.placeBlock(block, new Vec3(0, 1, 0));
  await waitUntil("player places ore", () => bot.blockAt(target)?.name === ore);
}

async function mineOre(rcon: RconClient, bot: Bot, target: Vec3) {
  await moveTo(rcon, bot, target);
  expect(
    await rcon.command(`execute if block ${coords(target)} minecraft:${ore}`),
  ).toContain("Test passed");
  expect(
    await rcon.command(
      `storm-fixture-quest-mine ${bot.username} ${coords(target)}`,
    ),
  ).toContain("Quest fixture block mined.");
  expect(
    await rcon.command(`execute if block ${coords(target)} minecraft:air`),
  ).toContain("Test passed");
}

test("Paper restart and pistons preserve placed ore, while ordinary mining earns credit", async ({
  bot,
  rcon,
  server,
  onTestFinished,
}) => {
  if (server.kind !== "container") {
    throw new Error(
      "Quest restart acceptance requires an owned disposable Docker server",
    );
  }
  const directory = await mkdtemp(path.join(tmpdir(), "storm-quest-restart-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const player = z.uuid().parse(bot.player.uuid);
  let snapshot = 0;
  const progress = async () => {
    snapshot += 1;
    const database = await copyStormDatabase(
      server,
      path.join(directory, String(snapshot)),
    );
    return ProgressSchema.parse(
      await querySqlite(
        database,
        `SELECT progress FROM quests_objective WHERE player_id = '${player}' AND quest_id = 'a-vein-worth-mapping' AND position = 0`,
      ),
    )[0]?.progress;
  };

  await expect
    .poll(
      () =>
        rcon.command(
          `quests admin stage ${bot.username} a-vein-worth-mapping seam`,
        ),
      { timeout: 15_000 },
    )
    .toMatch(/seam.*a-vein-worth-mapping/u);
  await expect.poll(progress, { timeout: 10_000 }).toBe(0);
  await rcon.command("forceload add 716 -3 738 6");
  await rcon.command("fill 716 80 -3 738 83 6 minecraft:air");
  await rcon.command("fill 716 79 -3 738 79 6 minecraft:obsidian");
  await rcon.command("setblock 720 80 0 minecraft:piston[facing=east]");
  await rcon.command("setblock 730 80 0 minecraft:sticky_piston[facing=east]");
  await rcon.command("setblock 731 80 0 minecraft:slime_block");
  await rcon.command(`minecraft:gamemode creative ${bot.username}`);
  await rcon.command(`minecraft:give ${bot.username} minecraft:${ore} 4`);
  await waitUntil("player receives ore", () =>
    bot.inventory.items().some((item) => item.name === ore),
  );
  const stack = bot.inventory.items().find((item) => item.name === ore);
  if (stack === undefined)
    throw new Error("Ore is missing from the player inventory");
  await bot.equip(stack, "hand");
  for (const position of [placed, ...pushed, pulled]) {
    await placeOre(rcon, bot, position);
  }

  await rcon.command("setblock 720 80 -1 minecraft:redstone_block");
  await rcon.command("setblock 730 80 -1 minecraft:redstone_block");
  await waitUntil("both piston chains finish extending", async () => {
    const result = await rcon.command(
      `execute if block 722 80 0 minecraft:${ore} if block 723 80 0 minecraft:${ore} if block 733 80 0 minecraft:${ore}`,
    );
    return result.includes("Test passed");
  });
  const initialLogs = await serverLogs(server);
  const boots = initialLogs.match(/Done \(/gu)?.length ?? 0;
  await rcon.command("save-all flush");
  rcon.close();
  await docker(["stop", "--time", "30", server.containerId]);
  await docker(["start", server.containerId]);
  await waitUntil(
    "Paper starts again",
    async () => {
      const logs = await serverLogs(server);
      return (logs.match(/Done \(/gu)?.length ?? 0) > boots;
    },
    120_000,
  );

  const ports = await Promise.all([
    publishedPort(server.containerId, 25_575),
    publishedPort(server.containerId, 25_565),
  ]);
  const restored = await RconClient.connect({
    ...ports[0],
    password: server.rconPassword,
  });
  onTestFinished(() => restored.close());
  const reconnected = await connectBot({ ...ports[1], username: bot.username });
  onTestFinished(() => disconnectBot(reconnected));
  await restored.command(`minecraft:gamemode survival ${reconnected.username}`);
  await restored.command(
    `minecraft:give ${reconnected.username} minecraft:diamond_pickaxe`,
  );
  await waitUntil("player receives pickaxe", () =>
    reconnected.inventory
      .items()
      .some((item) => item.name === "diamond_pickaxe"),
  );
  const pickaxe = reconnected.inventory
    .items()
    .find((item) => item.name === "diamond_pickaxe");
  if (pickaxe === undefined) throw new Error("The player's pickaxe is missing");
  await reconnected.equip(pickaxe, "hand");
  await restored.command("setblock 730 80 -1 minecraft:air");
  await waitUntil(
    "sticky piston pulls the slime and attached ore",
    async () => {
      const result = await restored.command(
        `execute if block 731 80 0 minecraft:slime_block if block 732 80 0 minecraft:${ore}`,
      );
      return result.includes("Test passed");
    },
  );

  // The natural control also proves the reconnected player's quest is loaded.
  const control = new Vec3(735, 80, 0);
  await restored.command(`setblock ${coords(control)} minecraft:${ore}`);
  await mineOre(restored, reconnected, control);
  await expect.poll(progress, { timeout: 10_000 }).toBe(1);

  for (const position of [placed, pushed[1], new Vec3(723, 80, 0), pulled]) {
    await mineOre(restored, reconnected, position);
  }
  await restored.command(`setblock ${coords(control)} minecraft:${ore}`);
  await mineOre(restored, reconnected, control);
  await expect.poll(progress, { timeout: 10_000 }).toBe(2);
}, 180_000);
