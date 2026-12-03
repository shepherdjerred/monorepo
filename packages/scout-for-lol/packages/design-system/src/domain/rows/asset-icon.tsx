import type { GameFactTrigger } from "@scout-for-lol/data/game-facts/trigger.ts";
import { GameAssetImage } from "#src/assets/index.tsx";
import { cn } from "#src/lib/cn.ts";

/** A game icon a row can show: an item, rune, summoner spell, ability or lane. */
export type AssetRef = {
  kind: "item" | "rune" | "spell" | "ability" | "lane";
  key: string | number;
  /**
   * The game entity the icon stands for. A row that shows the icon marks its
   * element with it so a page's tooltip script can open the entity's tooltip.
   */
  tooltip?: GameFactTrigger;
};

/**
 * A small square icon from the game assets. The label is the icon's accessible
 * name; pass an empty string when the words beside it already say it.
 */
export function AssetIcon({
  asset,
  label,
  className,
}: {
  asset: AssetRef;
  label: string;
  className?: string;
}) {
  return (
    <span className={cn("scout-asset-icon", className)} data-kind={asset.kind}>
      <GameAssetImage kind={asset.kind} assetKey={asset.key} alt={label} />
    </span>
  );
}
