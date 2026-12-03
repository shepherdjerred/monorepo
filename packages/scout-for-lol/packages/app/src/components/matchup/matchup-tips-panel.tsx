import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { GeneratedTipList } from "@scout-for-lol/design-system/domain/tips/generated-tip-list";
import { GameFactProvider } from "@scout-for-lol/design-system/domain/tooltips/game-fact";
import { loadGameFact } from "@scout-for-lol/data/game-facts/client.ts";
import { useChampionTips } from "#src/lib/tips/champion-tips-query.ts";
import { matchupTips, type MatchupTips } from "#src/lib/tips/tip-selection.ts";
import type { Lane } from "@scout-for-lol/data";

/** The generated tips, led by the abilities they name; the other side is closed. */
export function MatchupTipsPanel(props: { tips: MatchupTips }) {
  return (
    <Panel asChild>
      <section aria-labelledby="tips-h">
        <h2
          id="tips-h"
          className="m-0 font-display text-2xl leading-tight font-bold"
        >
          Scout&apos;s tips
        </h2>
        <GameFactProvider loader={loadGameFact}>
          <GeneratedTipList
            className="mt-4"
            tips={props.tips.tips}
            reverse={props.tips.reverse}
          />
        </GameFactProvider>
      </section>
    </Panel>
  );
}

type Side = { key: string; name: string };

/**
 * Reads both champions' tips files and shows the matchup's tips, or nothing
 * while they load or when the generated matrix has none for this pair. A
 * download that fails leaves the page without tips; a file that does not match
 * its schema is a broken contract and fails loudly.
 */
export function MatchupTipsSection(props: {
  champion: Side;
  opponent: Side;
  lane: Lane;
}) {
  const { champion, opponent, lane } = props;
  const read = useChampionTips([champion.key, opponent.key]);
  const [championFile, opponentFile] = read.files;
  const tips = read.pending
    ? undefined
    : matchupTips({
        champion: { ...champion, file: championFile },
        opponent: { ...opponent, file: opponentFile },
        lane,
      });
  return tips === undefined ? null : <MatchupTipsPanel tips={tips} />;
}
