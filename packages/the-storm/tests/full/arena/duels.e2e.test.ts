import path from "node:path";
import type { Bot } from "mineflayer";
import { expect } from "vitest";
import { test } from "#e2e/fixtures.ts";
import {
  connectBot,
  disconnectBot,
  waitForMessage,
  waitUntil,
} from "#e2e/harness/bot.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";
import { packageRoot } from "#e2e/harness/paths.ts";

// The full profile has Spawn's actual protected regions but no imported builds.
async function buildCourt(rcon: RconClient) {
  const world = "execute in minecraft:overworld";
  await rcon.command(`${world} run minecraft:forceload add 67 166 107 198`);
  await waitUntil("Copper Gulch chunks", async () => {
    const result = await rcon.command(
      `${world} if loaded 67 77 166 if loaded 107 77 198`,
    );
    return result.includes("Test passed");
  });
  await rcon.command(`${world} run minecraft:fill 67 78 166 107 96 198 air`);
  await rcon.command(`${world} run minecraft:fill 67 77 166 107 77 198 stone`);
  await rcon.command(`${world} run minecraft:setblock 87 77 182 gold_block`);
  for (const z of [179, 182, 185]) {
    await rcon.command(
      `${world} run minecraft:setblock 75 77 ${z.toString()} red_concrete`,
    );
    await rcon.command(
      `${world} run minecraft:setblock 99 77 ${z.toString()} blue_concrete`,
    );
  }
  for (const x of [81, 93]) {
    for (const z of [169, 195]) {
      await rcon.command(
        `${world} run minecraft:setblock ${x.toString()} 82 ${z.toString()} dark_oak_log`,
      );
    }
  }
}

async function command(player: Bot, text: string, response: RegExp) {
  const reply = waitForMessage(player, response);
  player.chat(text);
  await reply;
}

async function watch(rcon: RconClient, viewer: Bot) {
  const home = viewer.entity.position.clone();
  await command(
    viewer,
    "/duel spectate",
    /Watching Copper Gulch.*\/duel leave/u,
  );
  await waitUntil(
    "spectator camera",
    () => viewer.game.gameMode === "spectator",
  );
  // Ask Paper about the camera, as a frozen client can still move locally for a tick.
  const target = viewer.entity.position.offset(0, 1.5, 0);
  await viewer.creative.flyTo(target);
  await waitUntil("server accepted the camera movement", async () => {
    const where = `${target.x.toString()} ${target.y.toString()} ${target.z.toString()}`;
    const found = await rcon.command(
      `execute positioned ${where} if entity @a[name=${viewer.username},distance=..0.6]`,
    );
    return found.includes("Test passed");
  });
  viewer.chat("/duel leave");
  await waitUntil(
    "viewer back at their origin",
    () =>
      viewer.game.gameMode === "survival" &&
      viewer.entity.position.distanceTo(home) < 1,
  );
}

test(
  "duel cameras can fly and return, while fighters swap armor and launch with a wind charge",
  { timeout: 90_000 },
  async ({ bot, secondBot, rcon, server }) => {
    const viewer = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: `v_${bot.username}`,
    });
    const transcript: string[] = [];
    for (const client of [bot, secondBot, viewer]) {
      client.on("messagestr", (line) => {
        if (/\[(?:Games|Duels)\]|Copper Gulch/u.test(line)) {
          transcript.push(`${client.username}  ${line}`);
        }
      });
    }
    try {
      await buildCourt(rcon);
      // Check both the playing surface and the surrounding stands while the court is idle.
      for (const spot of ["87 78 182", "93 83 195"]) {
        await rcon.command(
          `minecraft:summon pig ${spot} {Tags:["duel-probe"],NoAI:1b}`,
        );
        expect(
          await rcon.command("execute if entity @e[tag=duel-probe]"),
        ).toContain("Test failed");
      }
      await rcon.command(
        `minecraft:item replace entity ${bot.username} armor.head with iron_helmet`,
      );
      await rcon.command(
        `minecraft:item replace entity ${bot.username} hotbar.0 with diamond_helmet`,
      );
      await rcon.command(
        `minecraft:item replace entity ${bot.username} hotbar.1 with wind_charge 3`,
      );
      await command(bot, "/duel host 1v1 byo", /is hosting .*Copper Gulch/u);
      await command(secondBot, "/duel join blue", /joined Blue/u);
      await command(bot, "/duel ready", /is ready/u);
      secondBot.chat("/duel ready");
      await waitUntil(
        "BYO copy on the court",
        () =>
          bot.game.gameMode === "adventure" &&
          bot.inventory.slots[36]?.name === "diamond_helmet",
      );
      bot.setQuickBarSlot(0);
      bot.activateItem();
      await waitUntil(
        "equipped and exchanged helmets",
        () =>
          bot.inventory.slots[5]?.name === "diamond_helmet" &&
          bot.inventory.slots[36]?.name === "iron_helmet",
      );
      await watch(rcon, viewer);
      // Let Blue walk into the same blast. A shot from 24 blocks away can miss due to
      // projectile spread. Movement only starts when the server releases the countdown.
      await secondBot.lookAt(bot.entity.position.offset(0, 1.6, 0), true);
      secondBot.setControlState("forward", true);
      try {
        await waitUntil(
          "both fighters in blast range",
          () => secondBot.entity.position.distanceTo(bot.entity.position) < 1.6,
          20_000,
        );
      } finally {
        secondBot.setControlState("forward", false);
      }
      bot.setQuickBarSlot(1);
      await bot.look(0, -Math.PI / 2, true);
      await bot.waitForTicks(5);
      const ground = bot.entity.position.y;
      const before = secondBot.entity.position.clone();
      bot.activateItem();
      await Promise.all([
        waitUntil(
          "wind charge pushed the opponent",
          () => secondBot.entity.position.distanceTo(before) > 1,
        ),
        waitUntil(
          "wind charge lifted its shooter",
          () => bot.entity.position.y > ground + 1,
        ),
      ]);
      expect(bot.inventory.slots[37]?.count).toBe(2);
      bot.chat("/duel leave");
      await waitUntil(
        "original gear restored",
        () =>
          bot.game.gameMode === "survival" &&
          bot.inventory.slots[37]?.count === 3,
      );
      expect(bot.inventory.slots[5]?.name).toBe("iron_helmet");
      expect(bot.inventory.slots[36]?.name).toBe("diamond_helmet");
    } finally {
      await disconnectBot(viewer);
      await rcon.command(
        "execute in minecraft:overworld run minecraft:forceload remove 67 166 107 198",
      );
      await Bun.write(
        path.join(packageRoot, ".cache/duels", bot.username, "chat.txt"),
        transcript.join("\n"),
      );
    }
  },
);
