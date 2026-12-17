import { defineScenario } from "@shepherdjerred/mc-harness/playtest/define.ts";

// A piston farm inside one claim: the owner's lever extends a piston into a
// pumpkin, which breaks; the drop falls into the owner's locked hopper, which
// passes it into their locked chest.
const y = -60;
const chest = { x: 482, y, z: 4 };
const hopper = { x: 482, y: y + 1, z: 4 };
const pumpkin = { x: 482, y: y + 2, z: 4 };
const piston = { x: 481, y: y + 2, z: 4 };
const lever = { x: 481, y: y + 3, z: 4 };

export default defineScenario({
  name: "storm towns: a piston farm inside one claim fills its owner's chest",
  description:
    "A lever-powered piston breaks a pumpkin; the owner's locked hopper carries it into their locked chest",
  requires: { profiles: ["storm-dev"], plugins: ["TheStorm"] },
  actors: { farmer: { at: { x: 488, y, z: 8 }, gameMode: "SURVIVAL" } },
  region: { min: { x: 480, y: -61, z: 0 }, max: { x: 495, y: -55, z: 15 } },
  timeoutMs: 90_000,
  async run({ actors: { farmer }, step, expect, sleep }) {
    await step("the farmer starts a camp and claims the chunk", async () => {
      await farmer.command("camp create");
      await farmer.command("claim");
      await sleep(1000);
    });

    await step("the farmer builds the farm", async () => {
      await farmer.place(chest, "minecraft:chest[facing=north]");
      await farmer.place(hopper, "minecraft:hopper[facing=down]");
      await farmer.place(pumpkin, "minecraft:pumpkin");
      await farmer.place(piston, "minecraft:piston[facing=east]");
      await farmer.place(lever, "minecraft:lever[face=floor,facing=north]");
      await sleep(1000);
    });

    await step("the lever breaks the pumpkin into the chest", async () => {
      await farmer.use(lever);
      await expect.block(pumpkin).eventually("minecraft:air", { within: 3000 });
      await sleep(2000);
      await expect
        .command(
          `data get block ${String(chest.x)} ${String(chest.y)} ${String(chest.z)} Items`,
        )
        .toMatch(/minecraft:pumpkin", count: 1/);
    });
  },
});
