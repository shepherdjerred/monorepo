import { defineScenario } from "@shepherdjerred/mc-harness/playtest/define.ts";

// A bed or respawn anchor explodes with a position but no world, so a claim
// must place the blast itself to protect what stands on it. `/damage … at`
// builds the same source. The skull stands clear of every claim and heritage
// site, so the server checks all 289 chunks around it before allowing it.
const y = -60;
const claimed = { x: 536, y, z: 8 };
const wild = { x: 600, y, z: 8 };
const skull = { x: 1288, y, z: 1288 };
const skullStand = { x: 1286, y, z: 1288 };

function at(pos: { x: number; y: number; z: number }): string {
  return `${String(pos.x)} ${String(pos.y)} ${String(pos.z)}`;
}

function summon(kind: string, tag: string, pos: typeof claimed): string {
  return `summon minecraft:${kind} ${at(pos)} {Tags:["${tag}"],NoAI:1b}`;
}

function blast(tag: string, pos: typeof claimed): string {
  return `damage @e[tag=${tag},limit=1] 1000 minecraft:bad_respawn_point at ${at(pos)}`;
}

function alive(tag: string): string {
  return `execute if entity @e[tag=${tag},nbt=!{Health:0.0f}]`;
}

export default defineScenario({
  name: "storm towns: worldless blasts stop at claims and withers do not freeze",
  description:
    "A bed or anchor blast spares a claim's animals and boats but not the wild's, and a wither skull is judged without freezing the server",
  requires: { profiles: ["storm-dev"], plugins: ["TheStorm"] },
  actors: {
    keeper: { at: claimed, gameMode: "SURVIVAL" },
    walker: { at: wild, gameMode: "SURVIVAL" },
    builder: { at: skullStand, gameMode: "SURVIVAL" },
  },
  region: { min: { x: 528, y: -61, z: 0 }, max: { x: 543, y: -56, z: 15 } },
  timeoutMs: 180_000,
  async run({ actors: { keeper, builder }, command, step, expect, sleep }) {
    await step("the keeper claims the chunk", async () => {
      await keeper.command("camp create");
      await keeper.command("claim");
      await sleep(1000);
    });

    await step("a blast with no world spares the claim only", async () => {
      await command(summon("cow", "pt-kept-cow", claimed));
      await command(summon("oak_boat", "pt-kept-boat", claimed));
      await command(summon("cow", "pt-wild-cow", wild));
      await command(summon("oak_boat", "pt-wild-boat", wild));
      await sleep(500);
      await command(blast("pt-kept-cow", claimed));
      await command(blast("pt-kept-boat", claimed));
      await command(blast("pt-wild-cow", wild));
      await command(blast("pt-wild-boat", wild));
      await sleep(1500);
      await expect.command(alive("pt-kept-cow")).toMatch(/Test passed/u);
      await expect.command(alive("pt-kept-boat")).toMatch(/Test passed/u);
      await expect.command(alive("pt-wild-cow")).toMatch(/Test failed/u);
      await expect.command(alive("pt-wild-boat")).toMatch(/Test failed/u);
    });

    await step("a wither skull does not freeze the server", async () => {
      await command(
        `setblock ${at({ ...skull, y: y - 1 })} minecraft:soul_sand`,
      );
      const started = performance.now();
      const placed = await builder.attempt("place", {
        pos: skull,
        block: "minecraft:wither_skeleton_skull",
      });
      const took = Math.round(performance.now() - started);
      expect.that("the skull is allowed in the wild", placed.ok, placed.detail);
      expect.that(
        "judging the skull stays far below the 10 s watchdog warning",
        took < 2000,
        `${String(took)} ms`,
      );
      await command("kill @e[tag=pt-kept-cow]");
      await command("kill @e[tag=pt-kept-boat]");
      await command(`setblock ${at(skull)} minecraft:air`);
    });
  },
});
