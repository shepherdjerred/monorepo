import {
  getBrowserChampionName,
  normalizeBrowserChampionKey,
} from "#src/browser-assets.ts";
import {
  GameFactKindSchema,
  type GameFactKind,
} from "#src/game-facts/schema.ts";

/**
 * How a server-rendered page marks an element as a tooltip trigger. The page
 * renders `data-game-fact="<kind>/<key>"` with the entity's name beside it,
 * and one delegated script opens the entity's tooltip (the file at
 * `/assets/scout/game/<patch>/facts/<kind>/<key>.json`) on hover, focus or
 * tap. The key is the one the fact file is named by: a champion key (`Ahri`),
 * an ability (`Ahri-E`) or a numeric id for items, runes and summoner spells.
 */

export const GAME_FACT_ATTRIBUTE = "data-game-fact";
export const GAME_FACT_NAME_ATTRIBUTE = "data-game-fact-name";

/** One game entity a page marks as a tooltip trigger. */
export type GameFactTrigger = {
  kind: GameFactKind;
  key: string;
  /** The entity's name, which names the tooltip for assistive technology. */
  name: string;
};

export type GameFactTriggerAttributes = {
  "data-game-fact": string;
  "data-game-fact-name": string;
};

/** The attributes to put on the trigger element; nothing when there is none. */
export function gameFactAttributes(
  trigger: GameFactTrigger | undefined,
): Partial<GameFactTriggerAttributes> {
  if (trigger === undefined) return {};
  return {
    [GAME_FACT_ATTRIBUTE]: `${trigger.kind}/${trigger.key}`,
    [GAME_FACT_NAME_ATTRIBUTE]: trigger.name,
  };
}

/** Reads a trigger element's two attributes back; throws on a malformed pair. */
export function parseGameFactTrigger(
  fact: string,
  name: string | null,
): GameFactTrigger {
  const separator = fact.indexOf("/");
  const key = fact.slice(separator + 1);
  if (separator === -1 || key === "" || name === null || name === "") {
    throw new Error(`Malformed game fact trigger ${fact} (${String(name)})`);
  }
  return {
    kind: GameFactKindSchema.parse(fact.slice(0, separator)),
    key,
    name,
  };
}

/** A champion by its numeric id (as match data carries it) or Data Dragon key. */
export function championTrigger(champion: string | number): GameFactTrigger {
  return {
    kind: "champion",
    key: normalizeBrowserChampionKey(champion),
    name: getBrowserChampionName(champion),
  };
}

/** An ability by champion id and slot letter (`Q`, `W`, `E`, `R`, `passive`). */
export function abilityTrigger(
  championId: number,
  slot: string,
  name: string,
): GameFactTrigger {
  return {
    kind: "ability",
    key: `${normalizeBrowserChampionKey(championId)}-${slot}`,
    name,
  };
}
