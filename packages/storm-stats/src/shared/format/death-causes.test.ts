import { expect, test } from "vitest";
import { damageLabel } from "./death-causes.ts";

// Bukkit's DamageCause, as the world combat log and survival runs spell it.
const CAUSES = `BLOCK_EXPLOSION CAMPFIRE CONTACT CRAMMING CUSTOM DRAGON_BREATH
  DROWNING DRYOUT ENTITY_ATTACK ENTITY_EXPLOSION ENTITY_SWEEP_ATTACK FALL
  FALLING_BLOCK FIRE FIRE_TICK FLY_INTO_WALL FREEZE HOT_FLOOR KILL LAVA
  LIGHTNING MAGIC MELTING POISON PROJECTILE SONIC_BOOM STARVATION SUFFOCATION
  SUICIDE THORNS VOID WITHER WORLD_BORDER`.split(/\s+/u);

const PLAIN = [
  "A creature",
  "Falling",
  "Lava and fire",
  "The void",
  "Drowning",
  "Something else",
];

test("every damage cause has a plain name, however it is spelled", () => {
  for (const cause of CAUSES) {
    const survival = cause.toLowerCase().replaceAll("_", "-");
    expect(PLAIN).toContain(damageLabel(cause));
    expect(damageLabel(survival)).toBe(damageLabel(cause));
  }
});

test("an unnamed attacker is a creature, and an enemy is no damage cause", () => {
  expect(damageLabel("ENTITY_ATTACK")).toBe("A creature");
  expect(damageLabel("zombie-brute")).toBeNull();
});
