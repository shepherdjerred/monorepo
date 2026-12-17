import { defineScenario } from "@shepherdjerred/mc-harness/playtest/define.ts";

// A hopper minecart a player puts on a rail records who placed it
// (`thestorm:placed_by`, written on EntityPlaceEvent), so it feeds that
// player's locked hopper. Here the owner really places the cart: the actor
// uses a hopper minecart on the rail, which fires the same EntityPlaceEvent a
// client's click does.
const y = -60;
const lane = { x: 548, z: 4 };
const hopper = { x: lane.x, y, z: lane.z };
const rail = { x: lane.x, y: y + 1, z: lane.z };
const cart = `@e[type=minecraft:hopper_minecart,x=${String(lane.x)},y=${String(y + 1)},z=${String(lane.z)},distance=..2,limit=1]`;

export default defineScenario({
  name: "storm towns: a placed hopper minecart feeds its placer's lock",
  description:
    "The owner puts a hopper minecart on a rail above their locked hopper; the cart records its placer and empties into the lock",
  requires: { profiles: ["storm-dev"], plugins: ["TheStorm"] },
  actors: {
    cartOwner: { at: { x: 552, y, z: 8 }, gameMode: "SURVIVAL" },
  },
  region: { min: { x: 544, y: -61, z: 0 }, max: { x: 559, y: -56, z: 15 } },
  timeoutMs: 120_000,
  async run({ actors: { cartOwner }, command, step, expect, sleep }) {
    const owner = await cartOwner.observe();
    const ownerId = owner.actor.uuid;

    await step(
      "the owner claims the chunk and builds a locked hopper under a rail",
      async () => {
        await cartOwner.command("camp create");
        await cartOwner.command("claim");
        await sleep(1000);
        await cartOwner.place(hopper, "minecraft:hopper[facing=down]");
        await cartOwner.place(rail, "minecraft:rail");
        await sleep(500);
      },
    );

    await step("the owner puts a hopper minecart on the rail", async () => {
      await cartOwner.goto({ x: lane.x + 2, y, z: lane.z }, { range: 1 });
      await cartOwner.equip("minecraft:hopper_minecart");
      const placed = await cartOwner.use(rail);
      expect.that(
        "the use placed a hopper minecart",
        /placed minecraft:hopper_minecart/u.test(placed.detail),
        placed.detail,
      );
      await expect
        .command(`data get entity ${cart} BukkitValues`)
        .toMatch(new RegExp(`"thestorm:placed_by": "${ownerId}"`, "u"));
      const view = await cartOwner.observe();
      expect.that(
        "the cart left the owner's hand",
        !view.inventory.some(
          (stack) => stack.item === "minecraft:hopper_minecart",
        ),
      );
    });

    await step(
      "the owner's cart empties into their locked hopper",
      async () => {
        await command(
          `data modify entity ${cart} Items set value [{Slot:0b,id:"minecraft:cobblestone",count:8}]`,
        );
        await sleep(3000);
        await expect
          .command(
            `data get block ${String(hopper.x)} ${String(y)} ${String(hopper.z)} Items`,
          )
          .toMatch(/minecraft:cobblestone", count: 8/u);
      },
    );
  },
});
