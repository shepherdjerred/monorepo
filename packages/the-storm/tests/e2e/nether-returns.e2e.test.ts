import { expect } from "vitest";
import type { RconClient } from "#e2e/harness/rcon.ts";
import { test } from "./fixtures.ts";
import { waitUntil } from "./harness/bot.ts";

// Both survival portals are at the same coordinates and share one Nether exit.
const frontier = "minecraft:frontier";
const original = "minecraft:overworld";
const nether = "minecraft:the_nether";

function atFrame(world: string): string {
  const position = world === nether ? "313 76 251" : "2504 76 2008";
  return `execute in ${world} positioned ${position}`;
}

async function atPortal(
  rcon: RconClient,
  name: string,
  world: string,
): Promise<boolean> {
  const result = await rcon.command(
    `${atFrame(world)} if entity @a[name=${name},distance=..4]`,
  );
  return result.includes("Test passed");
}

async function placeFrame(rcon: RconClient, world: string): Promise<void> {
  const at = atFrame(world);
  await rcon.command(`${at} run forceload add ~ ~`);
  await waitUntil(`${world} portal fixture chunk loaded`, async () => {
    const result = await rcon.command(`${at} if loaded ~ ~ ~`);
    return result.includes("Test passed");
  });
  for (const command of [
    "fill ~-1 ~-1 ~-1 ~3 ~4 ~3 air",
    "fill ~-1 ~-1 ~-1 ~3 ~-1 ~3 obsidian",
    "fill ~-1 ~-1 ~ ~2 ~3 ~ obsidian",
    "fill ~ ~ ~ ~1 ~2 ~ nether_portal[axis=x]",
  ]) {
    await rcon.command(`${at} run ${command}`);
  }
  expect(await rcon.command(`${at} if block ~ ~ ~ nether_portal`)).toContain(
    "Test passed",
  );
}

test("two survival worlds share a Nether portal and each player returns to their own world", async ({
  rcon,
  bot,
  secondBot,
}) => {
  const travellers = [
    { name: bot.username, world: frontier },
    { name: secondBot.username, world: original },
  ];
  const worlds = [frontier, original, nether];
  try {
    for (const world of worlds) await placeFrame(rcon, world);
    for (const { name, world } of travellers) {
      await rcon.command(
        `${atFrame(world)} run minecraft:tp ${name} ~0.5 ~ ~0.5`,
      );
    }
    for (const { name } of travellers) {
      await waitUntil(
        `${name} travelled through the shared Nether portal`,
        () => atPortal(rcon, name, nether),
      );
      await rcon.command(
        `${atFrame(nether)} run minecraft:tp ${name} ~0.5 ~ ~2.5`,
      );
    }
    for (const { name, world } of travellers) {
      await waitUntil(
        `${name} is ready to enter a portal again`,
        async () => {
          const cooldown = await rcon.command(
            `data get entity ${name} PortalCooldown`,
          );
          return cooldown.trimEnd().endsWith(": 0");
        },
        30_000,
      );
      await rcon.command(
        `${atFrame(nether)} run minecraft:tp ${name} ~0.5 ~ ~0.5`,
      );
      await waitUntil(`${name} returned to the portal in ${world}`, () =>
        atPortal(rcon, name, world),
      );
    }
  } finally {
    for (const world of worlds) {
      await rcon.command(`${atFrame(world)} run forceload remove ~ ~`);
    }
  }
});
