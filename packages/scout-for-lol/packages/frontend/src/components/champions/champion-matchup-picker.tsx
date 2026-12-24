import { MatchupPicker } from "@scout-for-lol/design-system/domain/profile/matchup-picker";
import type { MatchupPickerOption } from "@scout-for-lol/design-system/domain/profile/matchup-picker-model";

/**
 * Public champion-page island wrapping the shared hero matchup picker so Astro
 * can hydrate it cleanly on the client.
 */
export function ChampionMatchupPicker(props: {
  championName: string;
  opponents: readonly MatchupPickerOption[];
}) {
  return (
    <MatchupPicker
      championName={props.championName}
      opponents={props.opponents}
      className="champions-hero-picker"
    />
  );
}
