import type { ActorHandle } from "@shepherdjerred/mc-harness/playtest/define.ts";
import { defineScenario } from "@shepherdjerred/mc-harness/playtest/define.ts";

// Regression: towns gave the End a full-height SAFE arrival region around its
// spawn (the dragon island at 0,0) and around the obsidian arrival platform
// (100,0), so players in the dragon fight could not place blocks or water.
// The End now has no arrival region; both spots accept ordinary building.
// Each actor stands on a levelled 5x5 pad (floor y=60) at these columns.
const pads = { islander: { x: 6, z: 6 }, arriver: { x: 76, z: 0 } };

export default defineScenario({
  name: "storm towns: survival players can build in the End",
  description:
    "Survival players on the dragon island and beside the arrival platform each place a block that stays",
  requires: {
    profiles: ["storm-dev"],
    plugins: ["TheStorm"],
  },
  world: "world_the_end",
  actors: {
    // Both stand inside the former arrival cuboids: the dragon island around
    // spawn (0,0) and the obsidian platform (100,0).
    islander: { at: { ...pads.islander, y: 61 }, gameMode: "SURVIVAL" },
    arriver: { at: { ...pads.arriver, y: 61 }, gameMode: "SURVIVAL" },
  },
  timeoutMs: 120_000,
  async setup({ command, we, sleep }) {
    // Each sandbox has its own seed, so level a pad under each actor.
    await we(
      Object.values(pads).flatMap(({ x, z }) => [
        {
          command: "//set minecraft:end_stone",
          pos1: { x: x - 2, y: 60, z: z - 2 },
          pos2: { x: x + 2, y: 60, z: z + 2 },
        },
        {
          command: "//set minecraft:air",
          pos1: { x: x - 2, y: 61, z: z - 2 },
          pos2: { x: x + 2, y: 66, z: z + 2 },
        },
      ]),
    );
    // Actors spawn before setup and may have fallen into the old terrain.
    for (const [name, { x, z }] of Object.entries(pads)) {
      await command(
        `execute in minecraft:the_end run tp ${name} ${String(x)}.5 61 ${String(z)}.5`,
      );
    }
    // The dragon would knock actors around mid-step.
    await command("kill @e[type=minecraft:ender_dragon]");
    await sleep(1000);
  },
  async run({ actors: { islander, arriver }, step, expect }) {
    async function buildsAbove(
      actor: ActorHandle,
      pad: { x: number; z: number },
    ): Promise<void> {
      // Just above the actor's head on its cleared pad.
      const at = { x: pad.x, y: 63, z: pad.z };
      const placed = await actor.attempt("place", {
        pos: at,
        block: "minecraft:cobblestone",
      });
      expect.that(
        `${actor.name} places cobblestone at ${String(at.x)},${String(at.y)},${String(at.z)}`,
        placed.ok,
        placed.detail,
      );
      await expect.block(at).toBe("minecraft:cobblestone");
    }

    await step("a player builds on the dragon island", async () => {
      await buildsAbove(islander, pads.islander);
    });

    await step("a player builds beside the arrival platform", async () => {
      await buildsAbove(arriver, pads.arriver);
    });
  },
});
