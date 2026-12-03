import { MatchupTipsSection } from "#src/components/matchup/matchup-tips-panel.tsx";
import { laneMatchupOf, viewerOf, type DetailMatch } from "./match-model.ts";

/**
 * Scout's tips for the viewer's champion into the player who laned against
 * them. Nothing when the game has no lane matchup, the champions have no tips,
 * or the tips could not be downloaded.
 */
export function MatchTips(props: { match: DetailMatch }) {
  const matchup = laneMatchupOf(props.match, viewerOf(props.match));
  return matchup === null ? null : (
    <MatchupTipsSection
      champion={matchup.champion}
      opponent={matchup.opponent}
      lane={matchup.lane}
    />
  );
}
