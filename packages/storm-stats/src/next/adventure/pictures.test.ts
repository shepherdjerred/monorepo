import { expect, test } from "vitest";
import { itemArt } from "@shepherdjerred/storm-stats/next/ui/item-art.ts";
import { mobArt } from "./pictures.tsx";

/** Every kind of mob that can hurt a player, by the game's id. */
const DANGEROUS = (
  "bee blaze bogged breeze cave_spider creaking creeper dolphin drowned " +
  "elder_guardian ender_dragon enderman endermite evoker ghast goat guardian " +
  "hoglin husk illusioner iron_golem llama magma_cube panda phantom piglin " +
  "piglin_brute pillager polar_bear ravager shulker silverfish skeleton slime " +
  "snow_golem spider stray trader_llama vex vindicator warden witch wither " +
  "wither_skeleton wolf zoglin zombie zombie_villager zombified_piglin unknown"
).split(" ");

test("every mob that can kill has a picture", () => {
  expect(DANGEROUS.filter((mob) => mobArt(mob) === undefined)).toEqual([]);
});

test("a mob without a spawn egg is shown by something of its own", () => {
  expect(mobArt("iron_golem")).toBe(itemArt("iron_block"));
  expect(mobArt("snow_golem")).toBe(itemArt("snowball"));
});
