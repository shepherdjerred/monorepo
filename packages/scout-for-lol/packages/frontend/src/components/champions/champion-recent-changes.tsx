import { gameFactAttributes } from "@scout-for-lol/data/game-facts/trigger.ts";
import { RecentChanges } from "@scout-for-lol/design-system/domain/recent-changes";
import {
  changeTrigger,
  type RecentChangesModel,
} from "#src/components/champions/recent-changes.ts";

/**
 * The champion's "Recent changes" block. The name on each row marks itself for
 * the page's tooltip script; there is no "See all changes" link because no
 * page lists every change.
 */
export function ChampionRecentChanges(
  props: RecentChangesModel & { championId: number },
) {
  const { championId, patches, windowPatches, now } = props;
  return (
    <RecentChanges
      patches={patches}
      championId={championId}
      windowPatches={windowPatches}
      now={now}
      renderAbilityLabel={({ change, label }) => (
        <span {...gameFactAttributes(changeTrigger(change, championId))}>
          {label}
        </span>
      )}
    />
  );
}
