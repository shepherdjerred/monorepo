import { describe, expect } from "vitest";
import { Vec3 } from "vec3";
import { z } from "zod";
import { test } from "#e2e/fixtures.ts";
import {
  connectBot,
  disconnectBot,
  waitForMessage,
  waitUntil,
} from "#e2e/harness/bot.ts";
import { brainControlUrl } from "#e2e/harness/fake-brain.ts";

const Probe = z.object({
  zombieAdult: z.boolean(),
  zombieLevel: z.number(),
  creeperLevel: z.number(),
  melee: z.number(),
  ranged: z.number(),
  blast: z.number(),
  normalMelee: z.number(),
  normalRanged: z.number(),
  normalBlast: z.number(),
});

describe("beginner's luck on native Paper", () => {
  test("a fresh active allowance lowers real mob levels and native damage, retaining aggression", async ({
    bot,
    brain,
    rcon,
    server,
    secondBot,
  }) => {
    const beginners = brainControlUrl(brain.port, "/v1/__control/beginners");
    const response = await fetch(beginners, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([bot.player.uuid]),
    });
    expect(response.ok).toBe(true);
    await disconnectBot(bot);
    const player = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: bot.username,
    });
    await disconnectBot(secondBot);
    const veteran = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: secondBot.username,
    });
    try {
      const ready = waitForMessage(
        player,
        /You take 10% of ordinary mob damage/u,
      );
      player.chat("/beginnersluck");
      await ready;
      // Scripted NPC combat bypasses town land protection. Exercise the Citizen
      // at its real home so its normal chunk ownership stays intact.
      const citizen = '@e[nbt={BukkitValues:{"thestorm:npc":"stan"}},limit=1]';
      await rcon.command(`minecraft:tp ${player.username} -35.5 64 3.5`);
      await waitUntil(
        "newcomer reaches the NPC test site",
        () => Math.abs(player.entity.position.x + 35.5) < 0.5,
      );
      await rcon.command("fill -45 63 -5 -25 63 5 minecraft:stone");
      await waitUntil("Citizen is loaded at the test site", async () =>
        /entity data: [\d.]+f/u.test(
          await rcon.command(`data get entity ${citizen} Health`),
        ),
      );
      const citizenHealth = await rcon.command(
        `data get entity ${citizen} Health`,
      );
      const playerHealth = await rcon.command(
        `data get entity ${player.username} Health`,
      );
      await rcon.command(
        `damage ${citizen} 4 minecraft:player_attack by ${player.username}`,
      );
      expect(await rcon.command(`data get entity ${citizen} Health`)).toBe(
        citizenHealth,
      );
      await rcon.command(
        `damage ${player.username} 4 minecraft:mob_attack by ${citizen}`,
      );
      expect(
        await rcon.command(`data get entity ${player.username} Health`),
      ).toBe(playerHealth);
      const warning = waitForMessage(veteran, /Warning 1 of 2/u);
      await rcon.command(
        `damage ${citizen} 1 minecraft:player_attack by ${veteran.username}`,
      );
      await warning;
      expect(await rcon.command(`data get entity ${citizen} Health`)).not.toBe(
        citizenHealth,
      );
      // Dorran lives outside Spawn Town. Use a native client hit, then a lethal
      // projectile attributed to the same newcomer, with a veteran as the control.
      const foreman =
        '@e[nbt={BukkitValues:{"thestorm:npc":"dorran"}},limit=1]';
      const station = new Vec3(-42.5, 64, 166.5);
      await rcon.command("fill -45 63 163 -40 63 168 minecraft:stone");
      await rcon.command(`minecraft:tp ${player.username} -42.5 64 165`);
      await waitUntil("South Mines foreman visible", () =>
        Object.values(player.entities).some(
          (entity) =>
            entity.type === "player" &&
            entity.position.distanceTo(station) < 0.8,
        ),
      );
      const body = Object.values(player.entities).find(
        (entity) =>
          entity.type === "player" && entity.position.distanceTo(station) < 0.8,
      );
      if (body === undefined)
        throw new Error("Foreman left his station before attack");
      const foremanHealth = () =>
        rcon.command(`data get entity ${foreman} Health`);
      const before = await foremanHealth();
      expect(before).toMatch(/entity data: [\d.]+f/u);
      player.attack(body);
      await player.waitForTicks(12);
      expect(await foremanHealth()).toBe(before);
      await rcon.command(
        `damage ${foreman} 100 minecraft:arrow by ${player.username}`,
      );
      expect(await foremanHealth()).toBe(before);
      await rcon.command(
        `damage ${foreman} 1 minecraft:arrow by ${veteran.username}`,
      );
      expect(await foremanHealth()).not.toBe(before);
      const frontier = "execute in minecraft:frontier run";
      await rcon.command(`${frontier} forceload add 2995 -5 3005 5`);
      await waitUntil("the Frontier test platform chunks load", async () => {
        const loaded = await rcon.command(
          "execute in minecraft:frontier if loaded 2995 64 -5 if loaded 3005 64 5",
        );
        return loaded.includes("Test passed");
      });
      await rcon.command(
        `${frontier} fill 2995 64 -5 3005 64 5 minecraft:stone`,
      );
      await rcon.command(
        `execute in minecraft:frontier run minecraft:tp ${bot.username} 3000.5 65 0.5`,
      );
      await rcon.command(
        `execute in minecraft:frontier run minecraft:tp ${secondBot.username} 3003.5 65 0.5`,
      );
      await waitUntil(
        "both players arrive in Frontier",
        () =>
          Math.abs(player.entity.position.x - 3000.5) < 1 &&
          Math.abs(veteran.entity.position.x - 3003.5) < 1,
      );
      // The control account rejoined last. Let vanilla's post-login protection
      // expire before comparing actual health loss for the two players.
      await veteran.waitForTicks(65);
      const result = Probe.parse(
        JSON.parse(
          await rcon.command(
            `storm-fixture-beginners ${bot.username} ${secondBot.username}`,
          ),
        ),
      );
      expect(result.zombieAdult).toBe(true);
      expect(result.zombieLevel).toBe(1);
      expect(result.creeperLevel).toBe(1);
      expect(result.melee).toBeGreaterThan(0);
      expect(result.melee).toBeLessThan(1);
      expect(result.normalMelee, JSON.stringify(result)).toBeGreaterThan(0);
      expect(result.melee / result.normalMelee).toBeCloseTo(0.1, 4);
      expect(result.ranged / result.normalRanged).toBeCloseTo(0.1, 4);
      expect(result.blast / result.normalBlast).toBeCloseTo(0.1, 4);
    } finally {
      await disconnectBot(player);
      await disconnectBot(veteran);
      await rcon.command(
        "execute in minecraft:frontier run forceload remove 2995 -5 3005 5",
      );
      const reset = await fetch(beginners, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "[]",
      });
      expect(reset.ok).toBe(true);
    }
  }, 90_000);
});
