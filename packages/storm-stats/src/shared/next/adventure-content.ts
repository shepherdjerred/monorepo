import content from "./adventure-content.json";

// What the Adventure page needs to know about the game's own content: how many
// collections there are, and each spell's name and the item it is held as.
// `adventure-content.test.ts` holds this file to the plugin's configuration.

export const COLLECTIONS_TOTAL: number = content.collections;

const spells: ReadonlyMap<
  string,
  { readonly name: string; readonly item: string }
> = new Map(Object.entries(content.spells));

/** A spell by the id the server counts it under, or undefined. */
export function findSpell(id: string) {
  return spells.get(id);
}
