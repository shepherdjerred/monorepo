import { defineScenario } from "@shepherdjerred/mc-harness/playtest/define.ts";

// On a claim only its owner can use, the owner's auto-locked hopper, dropper
// and crafter run without /lock hopper or /lock redstone: a hopper feeds a
// locked chest, and levers fire a dropper and a crafter into locked chests.
// Once the claim makes its switches public, anyone could work the lever, so
// the locked crafter no longer runs from redstone. (A dropper firing into a
// container moves items as an InventoryMoveItemEvent, not a dispense, so the
// transfer rule, not the redstone gate, governs it: between one owner's locks
// it still runs.)
const y = -60;
const hopperChest = { x: 466, y, z: 66 };
const hopper = { x: 466, y: y + 1, z: 66 };
const dropper = { x: 466, y, z: 70 };
const dropperChest = { x: 467, y, z: 70 };
const dropperLever = { x: 465, y, z: 70 };
const crafter = { x: 466, y, z: 74 };
const crafterChest = { x: 467, y, z: 74 };
const crafterLever = { x: 465, y, z: 74 };

function at(pos: { x: number; y: number; z: number }): string {
  return `${String(pos.x)} ${String(pos.y)} ${String(pos.z)}`;
}

export default defineScenario({
  name: "storm towns: an owner's locked machines run on their own claim",
  description:
    "Hopper to chest, a lever-fired dropper and a lever-fired crafter work without /lock redstone; public switches stop the crafter",
  requires: { profiles: ["storm-dev"], plugins: ["TheStorm"] },
  actors: {
    machinist: { at: { x: 472, y, z: 72 }, gameMode: "SURVIVAL" },
    passerby: { at: { x: 474, y, z: 84 }, gameMode: "SURVIVAL" },
  },
  region: { min: { x: 464, y: -61, z: 64 }, max: { x: 479, y: -56, z: 79 } },
  timeoutMs: 120_000,
  async run({ actors: { machinist, passerby }, command, step, expect, sleep }) {
    await step("the machinist starts a camp and claims the chunk", async () => {
      await machinist.command("camp create");
      await machinist.command("claim");
      await sleep(1000);
      const refused = await passerby.attempt("place", {
        pos: { x: 474, y, z: 78 },
        block: "minecraft:stone",
      });
      expect.that(
        "a passerby cannot build on the machinist's claim",
        !refused.ok,
        refused.detail,
      );
    });

    await step("a hopper feeds the machinist's locked chest", async () => {
      await machinist.place(hopperChest, "minecraft:chest[facing=north]");
      await machinist.place(hopper, "minecraft:hopper[facing=down]");
      await sleep(1000);
      await command(
        `item replace block ${at(hopper)} container.0 with minecraft:cobblestone 4`,
      );
      await sleep(3000);
      await expect
        .command(`data get block ${at(hopperChest)} Items`)
        .toMatch(/minecraft:cobblestone", count: 4/);
    });

    await step(
      "a lever fires the locked dropper into a locked chest",
      async () => {
        await machinist.place(dropper, "minecraft:dropper[facing=east]");
        await machinist.place(dropperChest, "minecraft:chest[facing=north]");
        await machinist.place(
          dropperLever,
          "minecraft:lever[face=floor,facing=north]",
        );
        await sleep(1000);
        await command(
          `item replace block ${at(dropper)} container.0 with minecraft:cobblestone 4`,
        );
        await machinist.use(dropperLever);
        await sleep(1000);
        await expect
          .command(`data get block ${at(dropperChest)} Items`)
          .toMatch(/minecraft:cobblestone", count: 1/);
      },
    );

    await step(
      "a lever fires the locked crafter into a locked chest",
      async () => {
        await machinist.place(
          crafter,
          "minecraft:crafter[orientation=east_up]",
        );
        await machinist.place(crafterChest, "minecraft:chest[facing=north]");
        await machinist.place(
          crafterLever,
          "minecraft:lever[face=floor,facing=north]",
        );
        await sleep(1000);
        await command(
          `item replace block ${at(crafter)} container.0 with minecraft:oak_log 2`,
        );
        await machinist.use(crafterLever);
        await sleep(1000);
        await expect
          .command(`data get block ${at(crafterChest)} Items`)
          .toMatch(/minecraft:oak_planks", count: 4/);
      },
    );

    await step("public switches stop the locked crafter", async () => {
      await machinist.command("claim flag public-switches true");
      await sleep(1000);
      // The passerby can work the claim's switches now, so the crafter's lock
      // no longer lets redstone run it. Off, then on: a fresh rising edge.
      await passerby.use(crafterLever);
      await sleep(500);
      await passerby.use(crafterLever);
      await sleep(1000);
      await expect.block(crafterLever).toBe("minecraft:lever[powered=true]");
      await expect
        .command(`data get block ${at(crafter)} Items`)
        .toMatch(/minecraft:oak_log", count: 1/);
      await expect
        .command(`data get block ${at(crafterChest)} Items`)
        .toMatch(/minecraft:oak_planks", count: 4/);
    });
  },
});
