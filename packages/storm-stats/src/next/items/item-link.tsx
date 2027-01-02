/** A game item as every page shows it: its picture and the game's name. */
import type { ReactNode } from "react";
import { ALL_ITEMS } from "@shepherdjerred/storm-stats/shared/next/items-list.ts";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { ItemIcon } from "./item-icon.tsx";

const NAMES: ReadonlyMap<string, string> = new Map(
  ALL_ITEMS.map(({ id, name }) => [id, name]),
);

/**
 * An item's name by its Minecraft id without the namespace: `oak_log` is Oak
 * Log. An id newer than the theme's list of items reads as its words.
 */
export function gameItemName(id: string): string {
  return NAMES.get(id) ?? inWords(id);
}

/** An item's picture and name, linked to its page. */
export function GameItemLink({ id }: { readonly id: string }): ReactNode {
  return (
    <SiteLink className="statsEntity" href={`/items/${encodeURIComponent(id)}`}>
      <ItemIcon id={id} size={16} />
      {gameItemName(id)}
    </SiteLink>
  );
}
