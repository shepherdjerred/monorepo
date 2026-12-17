import { defineScenario } from "@shepherdjerred/mc-harness/playtest/define.ts";

// Items dropped on a town's claim are anyone's to pick up unless the claim
// turns on `private-pickup`; then a stranger is refused and told whose they
// are (logged as `pickup-denied`), while the claim's own players still pick
// them up. Someone else's death drop stays protected either way.
//
// Actors spawn with `pickupItems`, so they pick items up through Paper's real
// PlayerAttemptPickupItemEvent. Actors never die as players (Storm ignores NPC
// deaths), so the death drop is summoned with the marker Storm writes when a
// player's drops spill: the dead player as thrower plus `thestorm:death_drop`.
const y = -60;
const strangerSpot = { x: 516, y, z: 4 };
const keeperSpot = { x: 524, y, z: 12 };

/** A UUID as the int array Minecraft stores it in NBT. */
function intArray(uuid: string): string {
  const hex = uuid.replaceAll("-", "");
  // Int32Array wraps each unsigned 32-bit word to the signed int NBT stores.
  const words = Int32Array.from([0, 8, 16, 24], (start) =>
    Number.parseInt(hex.slice(start, start + 8), 16),
  );
  return `[I;${words.join(",")}]`;
}

function dropAt(
  at: { x: number; y: number; z: number },
  item: string,
  tag: string,
  extra = "",
): string {
  return (
    `summon minecraft:item ${String(at.x)}.5 ${String(at.y)} ${String(at.z)}.5 ` +
    `{Item:{id:"${item}",count:1},PickupDelay:0s,Tags:["${tag}"]${extra}}`
  );
}

function stillLying(tag: string): string {
  return `execute if entity @e[type=minecraft:item,tag=${tag}]`;
}

export default defineScenario({
  name: "storm towns: claim pickup is open unless private-pickup is on",
  description:
    "A stranger picks up a claim's loose item, never someone else's death drop, and is refused and told once private-pickup is on; the claim's owner still picks up",
  requires: { profiles: ["storm-dev"], plugins: ["TheStorm"] },
  actors: {
    keeper: { at: keeperSpot, gameMode: "SURVIVAL", pickupItems: true },
    stranger: { at: strangerSpot, gameMode: "SURVIVAL", pickupItems: true },
  },
  region: { min: { x: 512, y: -61, z: 0 }, max: { x: 527, y: -56, z: 15 } },
  timeoutMs: 120_000,
  async run({ actors: { keeper, stranger }, command, step, expect, sleep }) {
    const keeperView = await keeper.observe();
    const strangerView = await stranger.observe();
    const keeperId = keeperView.actor.uuid;
    const strangerName = strangerView.actor.name;

    async function holds(
      actor: typeof stranger,
      item: string,
    ): Promise<boolean> {
      const view = await actor.observe();
      return view.inventory.some((stack) => stack.item === item);
    }

    await step("the keeper starts a camp and claims the chunk", async () => {
      await keeper.command("camp create");
      await keeper.command("claim");
      await sleep(1000);
      const refused = await stranger.attempt("place", {
        pos: { x: 517, y, z: 4 },
        block: "minecraft:stone",
      });
      expect.that(
        "the stranger cannot build on the keeper's claim",
        !refused.ok,
        refused.detail,
      );
    });

    await step("a stranger picks up a loose item on the claim", async () => {
      await command(dropAt(strangerSpot, "minecraft:diamond", "pt-loose"));
      await sleep(1500);
      await expect.inventory(stranger).toContain("minecraft:diamond", 1);
      await expect.command(stillLying("pt-loose")).toMatch(/Test failed/u);
    });

    await step("someone else's death drop stays protected", async () => {
      await command(
        dropAt(
          strangerSpot,
          "minecraft:emerald",
          "pt-death-drop",
          `,Thrower:${intArray(keeperId)},BukkitValues:{"thestorm:death_drop":1b}`,
        ),
      );
      await sleep(1500);
      expect.that(
        "the stranger did not take the death drop",
        !(await holds(stranger, "minecraft:emerald")),
      );
      await expect.command(stillLying("pt-death-drop")).toMatch(/Test passed/u);
    });

    await step(
      "with private-pickup on, the stranger is refused and told",
      async () => {
        await keeper.command("claim flag private-pickup true");
        await sleep(500);
        await command(
          dropAt(strangerSpot, "minecraft:gold_ingot", "pt-private"),
        );
        await expect
          .log(new RegExp(`pickup-denied ${strangerName} `, "u"))
          .within(5000);
        await sleep(1000);
        expect.that(
          "the stranger did not take the private item",
          !(await holds(stranger, "minecraft:gold_ingot")),
        );
        await expect.command(stillLying("pt-private")).toMatch(/Test passed/u);
      },
    );

    await step("the keeper picks up items the claim keeps", async () => {
      await keeper.goto(strangerSpot, { range: 1 });
      await sleep(1500);
      await expect.inventory(keeper).toContain("minecraft:gold_ingot", 1);
      await expect.inventory(keeper).toContain("minecraft:emerald", 1);
    });
  },
});
