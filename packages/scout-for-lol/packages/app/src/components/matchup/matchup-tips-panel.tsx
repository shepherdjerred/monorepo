import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { GeneratedTipList } from "@scout-for-lol/design-system/domain/tips/generated-tip-list";
import { GameFactProvider } from "@scout-for-lol/design-system/domain/tooltips/game-fact";
import { loadGameFact } from "@scout-for-lol/data/game-facts/client.ts";
import { useQuery } from "@tanstack/react-query";
import {
  isTipsContractViolation,
  loadChampionTips,
  rethrowBrokenTips,
  matchupTips,
  type MatchupTips,
} from "#src/lib/matchup/matchup-tips.ts";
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
 * its schema, or declares another champion, is a broken contract and fails
 * loudly.
 */
export function MatchupTipsSection(props: {
  champion: Side;
  opponent: Side;
  lane: Lane;
}) {
  const { champion, opponent, lane } = props;
  const tips = useQuery({
    queryKey: ["matchup-tips", champion.key, opponent.key, lane],
    staleTime: Infinity,
    retry: (count, error) => !isTipsContractViolation(error) && count < 2,
    queryFn: async () => {
      const [championFile, opponentFile] = await Promise.all([
        loadChampionTips(champion.key),
        loadChampionTips(opponent.key),
      ]);
      return (
        matchupTips({
          champion: { ...champion, file: championFile },
          opponent: { ...opponent, file: opponentFile },
          lane,
        }) ?? null
      );
    },
  });
  rethrowBrokenTips(tips.error);
  return tips.data === undefined || tips.data === null ? null : (
    <MatchupTipsPanel tips={tips.data} />
  );
}
