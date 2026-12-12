import type { Bot } from "mineflayer";
import { describe, expect } from "vitest";
import { Vec3 } from "vec3";
import { test } from "#e2e/fixtures.ts";
import { waitForMessage, waitUntil } from "#e2e/harness/bot.ts";
import { serverLogs } from "#e2e/harness/external/files.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";

function npc(id: string): string {
  return `@e[nbt={BukkitValues:{"thestorm:npc":"${id}"}},limit=1]`;
}

async function health(rcon: RconClient, entity: string): Promise<number> {
  const response = await rcon.command(`data get entity ${entity} Health`);
  const match = /: ([\d.]+)f$/u.exec(response.trim());
  if (match?.[1] === undefined) throw new Error(`No health: ${response}`);
  return Number(match[1]);
}

async function eventually(
  description: string,
  check: () => Promise<boolean>,
): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!(await check())) {
    if (Date.now() >= deadline) throw new Error(`Timed out: ${description}`);
    await Bun.sleep(100);
  }
}

/** Server ticks, which advance even while the daylight cycle is frozen. */
async function gameTime(rcon: RconClient): Promise<number> {
  const response = await rcon.command("time query gametime");
  const match = /(\d+) tick/u.exec(response);
  if (match?.[1] === undefined) throw new Error(`No game time: ${response}`);
  return Number(match[1]);
}

async function nextDay(rcon: RconClient): Promise<void> {
  await rcon.command("time add 24000");
  // The ledger observes world clocks every think interval (20 ticks).
  await Bun.sleep(1500);
}

function waitForWelcome(bot: Bot): Promise<void> {
  const plaza = new Vec3(6.5, 73, 118.5);
  return waitUntil(
    "first-join teleport to the welcome plaza",
    () => bot.entity.position.distanceTo(plaza) < 2,
  );
}

async function expectRestored(
  rcon: RconClient,
  id: string,
  identity: string,
): Promise<void> {
  await eventually(`${id} returns alive at dawn`, async () => {
    const result = await rcon.command(
      `execute if entity @e[tag=thestorm_npc_${id},nbt={Health:20.0f}]`,
    );
    return result.includes("Test passed");
  });
  expect(await rcon.command(`data get entity ${npc(id)} UUID`)).toBe(identity);
}

describe("NPC combat on Paper with all modules", () => {
  test("two damaging warnings precede defense, and dawn restores a killed NPC", async ({
    bot,
    rcon,
    server,
  }) => {
    await nextDay(rcon);
    await rcon.command("difficulty normal");
    await rcon.command("gamerule minecraft:spawn_mobs false");
    await rcon.command("fill -60 63 -24 -14 63 24 minecraft:stone");
    await rcon.command("fill 498 63 498 502 63 502 minecraft:stone");
    await rcon.command("gamerule minecraft:advance_time false");
    await rcon.command(`minecraft:tp ${bot.username} -35.5 64 3.5`);
    await waitUntil(
      "market arrival",
      () => bot.entity.position.distanceTo(new Vec3(-35.5, 64, 3.5)) < 0.3,
    );
    const messages: string[] = [];
    const record = (message: string) => {
      messages.push(message);
    };
    bot.on("messagestr", record);
    try {
      const starting = await health(rcon, npc("stan"));
      for (const pattern of [/Warning 1 of 2/u, /Final warning/u]) {
        const warning = waitForMessage(bot, pattern);
        await rcon.command(
          `damage ${npc("stan")} 1 minecraft:player_attack by ${bot.username}`,
        );
        await warning;
        await Bun.sleep(600);
      }
      expect(await health(rcon, npc("stan"))).toBe(starting - 2);
      expect(bot.health).toBe(20);
      const defending = waitForMessage(bot, /The Watch will defend us/u);
      await rcon.command(
        `damage ${npc("stan")} 1 minecraft:player_attack by ${bot.username}`,
      );
      await defending;
      await waitUntil(
        "guards damage the attacker",
        () => bot.health < 20,
        15_000,
      );
      // Escape stops the current chase; remembered offenses still bypass another NPC's grace.
      await rcon.command(`minecraft:tp ${bot.username} 500 64 500`);
      const remembered = waitForMessage(bot, /The Watch will defend us/u);
      await rcon.command(
        `damage ${npc("darren")} 1 minecraft:arrow by ${bot.username}`,
      );
      await remembered;
      await rcon.command(`damage ${npc("stan")} 100 minecraft:generic`);
      await eventually("Stan dies", async () => {
        const exists = await rcon.command(`execute if entity ${npc("stan")}`);
        return !exists.includes("Test passed");
      });
      expect(await rcon.command("stormnpc list")).toMatch(
        /stan:.*dead; returns at dawn/u,
      );
      await rcon.command("stormnpc reload");
      await Bun.sleep(1500);
      expect(await rcon.command("stormnpc list")).toMatch(
        /stan:.*dead; returns at dawn/u,
      );
      await nextDay(rcon);
      expect(await health(rcon, npc("stan"))).toBe(20);
      const forgiven = waitForMessage(bot, /Warning 1 of 2/u);
      await rcon.command(
        `damage ${npc("stan")} 1 minecraft:player_attack by ${bot.username}`,
      );
      await forgiven;
      const logs = await serverLogs(server);
      expect(logs).not.toContain("NPC state persistence failed");
      expect(logs).not.toContain("Could not pass event EntityDamage");
      await Bun.write(".cache/e2e/npc-combat.txt", messages.join("\n"));
    } finally {
      bot.off("messagestr", record);
      await nextDay(rcon);
      await rcon.command("gamerule minecraft:advance_time true");
    }
  });

  test("guards take melee damage and lethal first hits summon immediate defense", async ({
    bot,
    rcon,
    server,
  }) => {
    await waitForWelcome(bot);
    const identities = new Map<string, string>();
    for (const id of ["darren", "market-guard"]) {
      identities.set(id, await rcon.command(`data get entity ${npc(id)} UUID`));
    }
    await rcon.command(`minecraft:tp ${npc("market-guard")} -34.5 64 4.5`);
    await rcon.command(`minecraft:tp ${bot.username} -34.5 64 3`);
    await waitUntil("visible market sentry", () =>
      Object.values(bot.entities).some(
        (entity) =>
          entity.type === "player" &&
          entity.position.distanceTo(new Vec3(-34.5, 64, 4.5)) < 0.8,
      ),
    );
    const sentry = Object.values(bot.entities).find(
      (entity) =>
        entity.type === "player" &&
        entity.position.distanceTo(new Vec3(-34.5, 64, 4.5)) < 0.8,
    );
    if (sentry === undefined) throw new Error("Sentry left before attack");
    const before = await health(rcon, npc("market-guard"));
    const warning = waitForMessage(bot, /Warning 1 of 2/u);
    bot.attack(sentry);
    await warning;
    expect(await health(rcon, npc("market-guard"))).toBeLessThan(before);
    expect(bot.health).toBe(20);
    // Stage the lethal hit in the market so the nearest free guard is the sentry on this floor.
    await rcon.command(`minecraft:tp ${npc("darren")} -36.5 64 4.5`);
    const defended = waitForMessage(bot, /The Watch will defend us/u);
    await rcon.command(
      `damage ${npc("darren")} 100 minecraft:player_attack by ${bot.username}`,
    );
    await defended;
    await waitUntil("lethal attack is defended", () => bot.health < 20, 15_000);
    expect(await rcon.command("stormnpc list")).toMatch(
      /darren:.*dead; returns at dawn/u,
    );
    await rcon.command(`minecraft:tp ${bot.username} 500 64 500`);
    await rcon.command(`damage ${npc("market-guard")} 100 minecraft:generic`);
    expect(await rcon.command("stormnpc list")).toMatch(
      /market-guard:.*dead; returns at dawn/u,
    );
    for (const type of ["item", "experience_orb"]) {
      const drops = await rcon.command(
        `execute if entity @e[type=minecraft:${type},x=-35,y=64,z=4,distance=..24]`,
      );
      expect(drops).not.toContain("Test passed");
    }
    await nextDay(rcon);
    for (const [id, identity] of identities) {
      await expectRestored(rcon, id, identity);
    }
    const logs = await serverLogs(server);
    expect(logs).not.toMatch(/Entity uuid already exists: .*EntityHumanNPC/u);
    expect(logs).not.toContain("Citizens NPC has no living body");
  });
});

test("civilians flee and call guards for hostile mobs while peaceful animals stay safe", async ({
  bot,
  rcon,
}) => {
  await waitForWelcome(bot);
  const civilian = npc("marcus");
  const home = "-35.5 58 170.5";
  const bounds = "-44 57 165 -26 60 185";
  const backup = "-44 38 165 -26 41 185";
  const hostile = "@e[tag=npc-hostile,limit=1]";
  expect(await rcon.command(`clone ${bounds} -44 38 165`)).toContain(
    "Successfully cloned",
  );
  try {
    await rcon.command("difficulty normal");
    await rcon.command("time set midnight");
    await rcon.command("fill -44 57 165 -26 57 185 minecraft:stone");
    await rcon.command("fill -44 58 165 -26 60 185 minecraft:air");
    // Leave a walkable route to Marcus's home in the otherwise empty fixture terrain.
    await rcon.command(`gamemode spectator ${bot.username}`);
    await rcon.command(`minecraft:tp ${bot.username} -31.5 58 173.5`);
    await waitUntil(
      "hostile mob chunk loaded",
      () => bot.entity.position.distanceTo(new Vec3(-31.5, 58, 173.5)) < 0.3,
    );
    await rcon.command(`minecraft:tp ${civilian} ${home}`);
    await rcon.command(
      'summon minecraft:cow -32.5 58 170.5 {Tags:["npc-peaceful"],NoAI:1b,PersistenceRequired:1b}',
    );
    await Bun.sleep(1500);
    expect(await health(rcon, "@e[tag=npc-peaceful,limit=1]")).toBe(10);
    await rcon.command(`minecraft:tp ${npc("guard-captain")} -31.5 58 167.5`);
    // Spawn protection refuses hostile spawns at Marcus's home. Bring in a mob from outside it.
    await rcon.command("forceload add -35 304");
    await eventually("the wilderness spawn chunk loads", async () => {
      const loaded = await rcon.command("execute if loaded -35 120 304");
      return loaded.includes("Test passed");
    });
    await rcon.command(
      'summon minecraft:zombie -35.5 120 304.5 {Tags:["npc-hostile"],NoAI:1b,NoGravity:1b,PersistenceRequired:1b}',
    );
    const hostileHealth = await health(rcon, hostile);
    expect(
      await rcon.command(`minecraft:tp ${hostile} -35.5 58 169.5`),
    ).toContain("Teleported");
    await eventually("Marcus flees", async () => {
      const leftStall = await rcon.command(
        `execute as ${civilian} positioned ${home} if entity @s[distance=2..]`,
      );
      return leftStall.includes("Test passed");
    });
    await eventually("Watch fights the zombie", async () => {
      const exists = await rcon.command(
        "execute if entity @e[tag=npc-hostile]",
      );
      return (
        !exists.includes("Test passed") ||
        (await health(rcon, hostile)) < hostileHealth
      );
    });
    expect(await health(rcon, "@e[tag=npc-peaceful,limit=1]")).toBe(10);
    await rcon.command(`minecraft:tp ${bot.username} 25.5 90 173.5`);
    await rcon.command("kill @e[tag=npc-hostile]");
    await eventually(
      "Marcus walks home after the last player leaves",
      async () => {
        const atHome = await rcon.command(
          `execute as ${civilian} positioned ${home} if entity @s[distance=..1]`,
        );
        return atHome.includes("Test passed");
      },
    );
  } finally {
    await rcon.command("kill @e[tag=npc-hostile]");
    await rcon.command("kill @e[tag=npc-peaceful]");
    await rcon.command("forceload remove -35 304");
    await rcon.command(`clone ${backup} -44 57 165`);
    await rcon.command(`fill ${backup} minecraft:air`);
    await rcon.command(`gamemode survival ${bot.username}`);
    await rcon.command("difficulty peaceful");
  }
});

describe("NPC spell targeting on Paper", () => {
  test("control spells refuse NPCs while damaging spells retain attributed warnings", async ({
    bot,
    rcon,
  }) => {
    await nextDay(rcon);
    // Cast at Stan's own stall: away from home he walks back out of sight.
    await rcon.command(`minecraft:tp ${npc("stan")} -12.5 63 -3.5`);
    await rcon.command(`minecraft:tp ${bot.username} -12.5 63 -6.5`);
    await waitUntil(
      "spellcaster arrival",
      () => bot.entity.position.distanceTo(new Vec3(-12.5, 63, -6.5)) < 0.3,
    );
    await bot.lookAt(new Vec3(-12.5, 64.2, -3.5), true);
    const before = await health(rcon, npc("stan"));
    const frozenBefore = await rcon.command(
      `data get entity ${npc("stan")} TicksFrozen`,
    );
    const messages: string[] = [];
    const record = (message: string) => {
      messages.push(message);
    };
    bot.on("messagestr", record);
    try {
      for (const spell of ["freeze", "entomb", "forcepush", "drainlife"]) {
        await rcon.command(`clear ${bot.username} minecraft:paper`);
        await waitUntil("previous scroll removed", () =>
          bot.inventory.items().every((item) => item.name !== "paper"),
        );
        const given = await gameTime(rcon);
        await rcon.command(`spells scroll ${spell} ${bot.username}`);
        await waitUntil("spell scroll arrives", () =>
          bot.inventory.items().some((item) => item.name === "paper"),
        );
        // The give sends the slot at once and the next player tick sends it
        // again. Grim ends an item use when a held-slot update changes the item
        // it last confirmed, so a read begun before that resend is cancelled.
        await eventually(
          "the server resends the scroll's slot",
          async () => (await gameTime(rcon)) >= given + 2,
        );
        const scroll = bot.inventory
          .items()
          .find((item) => item.name === "paper");
        if (scroll === undefined) throw new Error("Scroll disappeared");
        await bot.equip(scroll, "hand");
        const reply = waitForMessage(
          bot,
          spell === "drainlife"
            ? /Stan.*Warning 1 of 2/u
            : /No creature.*to target/u,
        );
        bot.activateItem();
        await reply;
        bot.deactivateItem();
        if (spell !== "drainlife") {
          expect(await health(rcon, npc("stan"))).toBe(before);
          expect(
            await rcon.command(`data get entity ${npc("stan")} TicksFrozen`),
          ).toBe(frozenBefore);
          expect(
            bot.inventory.items().some((item) => item.name === "paper"),
          ).toBe(true);
        }
      }
      expect(await health(rcon, npc("stan"))).toBeLessThan(before);
    } finally {
      await Bun.write(".cache/e2e/npc-spells.txt", messages.join("\n"));
      bot.deactivateItem();
      bot.off("messagestr", record);
      await nextDay(rcon);
    }
  });
});
