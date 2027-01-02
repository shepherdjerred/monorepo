/** What players die of, in plain words. The game's own words are never shown. */
import type { DeathCause } from "@shepherdjerred/storm-stats/shared/next/adventure.ts";

export const DEATH_CAUSE_LABELS: Readonly<Record<DeathCause, string>> = {
  mobs: "Mobs",
  players: "Other players",
  falling: "Falling",
  fire: "Lava and fire",
  void: "The void",
  drowning: "Drowning",
  other: "Something else",
};

/** The game's damage causes, grouped. Anything else is "other". */
const GROUPS: ReadonlyMap<string, DeathCause> = new Map([
  ["FALL", "falling"],
  ["FLY_INTO_WALL", "falling"],
  ["LAVA", "fire"],
  ["FIRE", "fire"],
  ["FIRE_TICK", "fire"],
  ["HOT_FLOOR", "fire"],
  ["CAMPFIRE", "fire"],
  ["VOID", "void"],
  ["DROWNING", "drowning"],
]);

/** Damage something alive dealt, where the game didn't say what. */
const CREATURE: ReadonlySet<string> = new Set([
  "ENTITY_ATTACK",
  "ENTITY_SWEEP_ATTACK",
  "ENTITY_EXPLOSION",
  "PROJECTILE",
  "SONIC_BOOM",
  "THORNS",
  "DRAGON_BREATH",
]);

/** The rest of Bukkit's `DamageCause`, so none reads as an enemy's name. */
const REST: ReadonlySet<string> = new Set([
  "BLOCK_EXPLOSION",
  "CONTACT",
  "CRAMMING",
  "CUSTOM",
  "DRYOUT",
  "FALLING_BLOCK",
  "FREEZE",
  "KILL",
  "LIGHTNING",
  "MAGIC",
  "MELTING",
  "POISON",
  "STARVATION",
  "SUFFOCATION",
  "SUICIDE",
  "WITHER",
  "WORLD_BORDER",
]);

/** A cause as the game writes it, `FIRE_TICK` or `fire-tick`, grouped. */
export function damageGroup(cause: string): DeathCause {
  return GROUPS.get(spelled(cause)) ?? "other";
}

const spelled = (cause: string) => cause.replaceAll("-", "_").toUpperCase();

/** A damage cause in plain words, or null for what isn't one. */
export function damageLabel(cause: string): string | null {
  const name = spelled(cause);
  if (CREATURE.has(name)) return "A creature";
  const group = GROUPS.get(name);
  if (group !== undefined) return DEATH_CAUSE_LABELS[group];
  return REST.has(name) ? DEATH_CAUSE_LABELS.other : null;
}
