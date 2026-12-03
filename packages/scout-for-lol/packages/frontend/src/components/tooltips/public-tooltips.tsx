import { loadGameFact } from "@scout-for-lol/data/game-facts/client.ts";
import { DelegatedGameFactTooltips } from "@scout-for-lol/design-system/domain/tooltips/delegated-game-fact-tooltips";
import { GameFactProvider } from "@scout-for-lol/design-system/domain/tooltips/game-fact";

/**
 * The one island of tooltip script a public page carries. Every element the
 * page marked with `data-game-fact` opens its tooltip; the facts are the
 * static files beside the game images, fetched as the pointer settles. A
 * public page has no viewer, so a tooltip holds the game's facts and no Scout
 * block.
 */
export default function PublicTooltips() {
  return (
    <GameFactProvider loader={loadGameFact}>
      <DelegatedGameFactTooltips />
    </GameFactProvider>
  );
}
