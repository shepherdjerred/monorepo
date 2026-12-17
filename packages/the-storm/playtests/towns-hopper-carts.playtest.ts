import { defineScenario } from "@shepherdjerred/mc-harness/playtest/define.ts";

// Regression for live `lock-move ... RAIL -> ... HOPPER reason=no-placer`:
// a hopper minecart was refused at every lock. A cart now carries who put it
// down in its persistent data (`thestorm:placed_by`, written on
// EntityPlaceEvent), so a cart its owner placed feeds that owner's locked
// hopper, while one placed by someone else, or by nobody, is still refused.
//
// Actors cannot put a minecart on a rail, so the carts are summoned with the
// marker the place listener writes; the move between cart and lock runs
// through Paper's real hopper transfer.
const y = -60;
const own = { x: 450, z: 4 };
const other = { x: 452, z: 4 };
const nobody = { x: 454, z: 4 };
const lanes = [own, other, nobody];

function hopperItems(lane: { x: number; z: number }): string {
  return `data get block ${String(lane.x)} ${String(y)} ${String(lane.z)} Items`;
}

function summonCart(
  lane: { x: number; z: number },
  tag: string,
  placedBy: string | undefined,
): string {
  const marker =
    placedBy === undefined
      ? ""
      : `,BukkitValues:{"thestorm:placed_by":"${placedBy}"}`;
  return (
    `summon minecraft:hopper_minecart ${String(lane.x)}.5 ${String(y + 1)} ${String(lane.z)}.5 ` +
    `{Tags:["${tag}"],Items:[{Slot:0b,id:"minecraft:cobblestone",count:8}]${marker}}`
  );
}

export default defineScenario({
  name: "storm towns: a hopper minecart feeds only its owner's locks",
  description:
    "An owner's hopper minecart empties into their locked hopper; carts placed by someone else or by nobody are refused and logged",
  requires: { profiles: ["storm-dev"], plugins: ["TheStorm"] },
  actors: {
    cartOwner: { at: { x: 456, y, z: 8 }, gameMode: "SURVIVAL" },
    cartStranger: { at: { x: 458, y, z: 20 }, gameMode: "SURVIVAL" },
  },
  region: { min: { x: 448, y: -61, z: 0 }, max: { x: 463, y: -56, z: 15 } },
  timeoutMs: 120_000,
  async run({
    actors: { cartOwner, cartStranger },
    command,
    step,
    expect,
    sleep,
  }) {
    const owner = await cartOwner.observe();
    const stranger = await cartStranger.observe();
    const ownerId = owner.actor.uuid;
    const strangerId = stranger.actor.uuid;

    await step("the owner starts a camp and claims the chunk", async () => {
      await cartOwner.command("camp create");
      await cartOwner.command("claim");
      await sleep(1000);
      const refused = await cartStranger.attempt("place", {
        pos: { x: 458, y, z: 14 },
        block: "minecraft:stone",
      });
      expect.that(
        "a stranger cannot build on the owner's claim",
        !refused.ok,
        refused.detail,
      );
    });

    await step(
      "the owner builds three locked hoppers under rails",
      async () => {
        for (const lane of lanes) {
          await cartOwner.place(
            { x: lane.x, y, z: lane.z },
            "minecraft:hopper[facing=down]",
          );
          await cartOwner.place(
            { x: lane.x, y: y + 1, z: lane.z },
            "minecraft:rail",
          );
        }
        await sleep(1000);
      },
    );

    await step("the owner's cart empties into their hopper", async () => {
      await command(summonCart(own, "pt-own-cart", ownerId));
      await expect.block({ x: own.x, y, z: own.z }).toBe("minecraft:hopper");
      await sleep(3000);
      await expect
        .command(hopperItems(own))
        .toMatch(/minecraft:cobblestone", count: 8/);
      await expect
        .command("data get entity @e[tag=pt-own-cart,limit=1] Items")
        .toMatch(/entity data: \[\]/);
    });

    await step("a cart someone else placed is refused", async () => {
      await command(summonCart(other, "pt-other-cart", strangerId));
      await expect
        .log(/lock-move .*HOPPER_MINECART -> .* HOPPER reason=other-placer/)
        .within(5000);
      await expect.command(hopperItems(other)).toMatch(/block data: \[\]/);
      await expect
        .command("data get entity @e[tag=pt-other-cart,limit=1] Items")
        .toMatch(/minecraft:cobblestone", count: 8/);
    });

    await step("a cart nobody placed is refused", async () => {
      await command(summonCart(nobody, "pt-unplaced-cart", undefined));
      await expect
        .log(/lock-move .*HOPPER_MINECART -> .* HOPPER reason=no-placer/)
        .within(5000);
      await expect.command(hopperItems(nobody)).toMatch(/block data: \[\]/);
    });
  },
});
