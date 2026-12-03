import { CompareHero } from "#src/components/compare/compare-hero.tsx";
import {
  CompareLanePanel,
  CompareLatelyPanel,
  CompareTogetherPanel,
} from "#src/components/compare/compare-form-panels.tsx";
import {
  CompareAgainst,
  CompareChampions,
} from "#src/components/compare/compare-meetings.tsx";
import { CompareRankPanel } from "#src/components/compare/compare-rank-panel.tsx";
import { lanePanel } from "#src/lib/compare/compare-lane.ts";
import { LiveShell } from "#src/components/live/live-shell.tsx";
import {
  againstPanel,
  championRows,
  latelyPanel,
  rankPanel,
  togetherPanel,
  type CompareData,
} from "#src/lib/compare/compare.ts";

/**
 * Two players side by side. A section with nothing to show is left out: no
 * rank for one of them, no lane data yet, no games together, no meetings, no
 * shared champions.
 */
export function CompareView(props: { data: CompareData }) {
  const { data } = props;
  const rank = rankPanel(data);
  const lately = latelyPanel(data);
  const lane = lanePanel(data);
  const together = togetherPanel(data);
  const against = againstPanel(data);
  const champions = championRows(data);
  return (
    <LiveShell>
      <CompareHero data={data} />
      <div className="grid items-start gap-7 min-[1181px]:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-7">
          {rank === undefined ? null : (
            <CompareRankPanel data={data} panel={rank} />
          )}
          {lately === undefined ? null : <CompareLatelyPanel panel={lately} />}
          {lane === undefined ? null : <CompareLanePanel panel={lane} />}
        </div>
        <div className="grid min-w-0 gap-7">
          {together === undefined ? null : (
            <CompareTogetherPanel data={data} panel={together} />
          )}
          {against === undefined ? null : <CompareAgainst panel={against} />}
          {champions.length === 0 ? null : (
            <CompareChampions rows={champions} />
          )}
        </div>
      </div>
    </LiveShell>
  );
}
