import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { ComboRow } from "@scout-for-lol/design-system/domain/tips/combo-row";
import { GeneratedTipList } from "@scout-for-lol/design-system/domain/tips/generated-tip-list";
import { GameFactProvider } from "@scout-for-lol/design-system/domain/tooltips/game-fact";
import { loadGameFact } from "@scout-for-lol/data/game-facts/client.ts";
import { lanePlaying } from "#src/lib/live/live-game.ts";
import type { Lane } from "@scout-for-lol/data";
import { getChampionById } from "@scout-for-lol/data";
import { useChampionTips } from "#src/lib/tips/champion-tips-query.ts";
import { generalTips, type GeneralTips } from "#src/lib/tips/tip-selection.ts";

/**
 * What Scout says about playing a champion in a lane: the general tips, led by
 * the abilities they name, and the champion's combos below them.
 */
export function ChampionPlaying(props: { name: string; tips: GeneralTips }) {
  const { name, tips } = props;
  return (
    <Panel asChild>
      <section aria-labelledby="playing-h">
        <h2
          id="playing-h"
          className="m-0 font-display text-2xl leading-tight font-bold"
        >
          {`Playing ${name} ${lanePlaying(tips.lane)}`}
        </h2>
        <GameFactProvider loader={loadGameFact}>
          {tips.tips.length === 0 ? null : (
            <GeneratedTipList className="mt-4" tips={tips.tips} />
          )}
          {tips.combos.length === 0 ? null : (
            <div className="mt-5">
              {tips.combos.map((combo) => (
                <ComboRow key={combo.id} combo={combo} />
              ))}
            </div>
          )}
        </GameFactProvider>
      </section>
    </Panel>
  );
}

/**
 * The champion's tips, read after the page has painted: nothing while the file
 * loads, when the champion has none, or when the download failed. A file that
 * breaks its contract fails loudly.
 */
export function ChampionPlayingSection(props: {
  championId: number;
  name: string;
  lane: Lane | undefined;
}) {
  const key = getChampionById(props.championId)?.key;
  const read = useChampionTips(key === undefined ? [] : [key]);
  const tips = generalTips(read.files[0], props.lane);
  return tips === undefined ? null : (
    <ChampionPlaying name={props.name} tips={tips} />
  );
}
