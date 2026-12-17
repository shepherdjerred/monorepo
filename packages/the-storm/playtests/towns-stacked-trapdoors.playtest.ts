import { defineScenario } from "@shepherdjerred/mc-harness/playtest/define.ts";

// Regression for live `lock-return ... OAK_TRAPDOOR reason=extend-failed`:
// towns read a trapdoor stacked on another as the other half of one door, so
// the third trapdoor in a stack could not join the lock and was broken and
// handed back. Each trapdoor now stays and locks on its own.
const column = { x: 420, z: 20 };
const stack = [
  { y: -60, state: "minecraft:oak_trapdoor[half=bottom,open=false]" },
  { y: -59, state: "minecraft:oak_trapdoor[half=top,open=false]" },
  { y: -58, state: "minecraft:oak_trapdoor[half=top,open=false]" },
].map(({ y, state }) => ({ at: { x: column.x, y, z: column.z }, state }));
const top = { x: column.x, y: -58, z: column.z };

export default defineScenario({
  name: "storm towns: stacked trapdoors each stay placed and locked",
  description:
    "A builder stacks three oak trapdoors; none is returned, each locks for the builder, and a stranger cannot open them",
  requires: {
    profiles: ["storm-dev"],
    plugins: ["TheStorm"],
  },
  actors: {
    builder: { at: { x: 422, y: -60, z: 20 }, gameMode: "SURVIVAL" },
    stranger: { at: { x: 422, y: -60, z: 22 }, gameMode: "SURVIVAL" },
  },
  region: { min: { x: 418, y: -61, z: 18 }, max: { x: 424, y: -56, z: 24 } },
  timeoutMs: 90_000,
  async run({ actors: { builder, stranger }, events, step, expect, sleep }) {
    await step("the builder stacks three trapdoors", async () => {
      for (const { at, state } of stack) {
        const since = await events.cursor();
        await builder.place(at, state);
        await expect
          .event(
            {
              type: "block_place",
              player: "builder",
              text: new RegExp(
                `oak_trapdoor\\[.*\\] at ${String(at.x)},${String(at.y)},${String(at.z)}$`,
                "u",
              ),
            },
            { since },
          )
          .within(2000);
        // Let the auto-lock save before the next placement extends nothing.
        await sleep(500);
      }
    });

    await step("every trapdoor is still there", async () => {
      await sleep(1500);
      for (const { at } of stack) {
        await expect.block(at).toBe("minecraft:oak_trapdoor");
      }
    });

    await step("a stranger cannot open the top trapdoor", async () => {
      await stranger.use(top);
      await sleep(250);
      await expect.block(top).toBe("minecraft:oak_trapdoor[open=false]");
    });

    await step("the builder opens the top trapdoor", async () => {
      await builder.use(top);
      await expect
        .block(top)
        .eventually("minecraft:oak_trapdoor[open=true]", { within: 2000 });
    });
  },
});
