import path from "node:path";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { expect } from "vitest";
import { z } from "zod";
import { test } from "#e2e/fixtures.ts";
import { waitForMessage, waitUntil } from "#e2e/harness/bot.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";
import { copyStormDatabase, querySqlite } from "#e2e/harness/storm-data.ts";
import {
  buildClassicStargateFrame,
  openStargateSign,
} from "#e2e/harness/stargates/gates.ts";

async function editGate(
  bot: Bot,
  rcon: RconClient,
  index: number,
  message: RegExp,
) {
  const x = 500 + index * 10;
  const right = String(x + 1);
  await rcon.command(`tp ${bot.username} ${right}.5 71 3.5`);
  await waitUntil(
    "owner reaches gate sign",
    () => Math.abs(bot.entity.position.x - (x + 1.5)) < 0.3,
  );
  const position = new Vec3(x + 1, 72, 1);
  const sign = await openStargateSign(bot, position, "birch", rcon);
  const result = waitForMessage(bot, message);
  bot.updateSign(sign, `Gate${String(index)}\nDestination\n\nA`);
  await result;
}

async function setMechanic(
  bot: Bot,
  rcon: RconClient,
  level: number,
  numeral: string,
) {
  const granted = waitForMessage(
    bot,
    new RegExp(`admin set your Mechanic to ${numeral}\\b`, "iu"),
  );
  await rcon.command(
    `perks admin set ${bot.username} mechanic ${String(level)}`,
  );
  await granted;
}

test("Mechanic levels cap total gates, and a player can own four always-open gates and create another after removal", async ({
  bot,
  rcon,
  server,
}) => {
  const started = Date.now();
  await setMechanic(bot, rcon, 2, "II");
  await rcon.command("forceload add 496 -16 544 0");
  await rcon.command("fill 496 69 0 545 69 5 minecraft:stone");
  for (let i = 0; i < 5; i++) {
    const x = 500 + i * 10;
    await buildClassicStargateFrame(rcon, x, "birch");
    if (i === 1) {
      await editGate(
        bot,
        rcon,
        i,
        /You own 1 of 1 Stargates\. Train Mechanic III in \/perks/u,
      );
      await setMechanic(bot, rcon, 5, "V");
    }
    await editGate(
      bot,
      rcon,
      i,
      i < 4
        ? new RegExp(`Stargate Gate${String(i)} created`, "u")
        : /at most four always-open Stargates/u,
    );
  }
  await rcon.command(`tp ${bot.username} 501.5 71 3.5`);
  await waitUntil(
    "owner returns to first sign",
    () => Math.abs(bot.entity.position.x - 501.5) < 0.3,
  );
  const first = bot.blockAt(new Vec3(501, 72, 1));
  if (first === null) throw new Error("First gate sign missing");
  await bot.dig(first);
  await waitUntil("first gate removed", async () => {
    const result = await rcon.command(
      "execute if block 501 72 1 minecraft:air",
    );
    return result.includes("Test passed");
  });
  await editGate(bot, rcon, 4, /Stargate Gate4 created/u);

  const database = await copyStormDatabase(
    server,
    path.join(import.meta.dirname, "../../../.cache/e2e/stargate-limit"),
  );
  const gates = z
    .array(z.object({ name: z.string(), built_at: z.number() }))
    .parse(
      await querySqlite(
        database,
        "SELECT name, built_at FROM mechanics_stargate_gate WHERE name LIKE 'Gate_' ORDER BY name",
      ),
    );
  expect(gates.map(({ name }) => name)).toEqual([
    "Gate1",
    "Gate2",
    "Gate3",
    "Gate4",
  ]);
  // Minutes of slack: the server has its own clock.
  for (const gate of gates)
    expect(Math.abs(gate.built_at - started)).toBeLessThan(10 * 60_000);
});
