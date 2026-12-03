import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { WinRateBar } from "@scout-for-lol/design-system/domain/profile/win-rate-bar";
import {
  laneDomain,
  laneFigure,
  type LaneModel,
} from "#src/lib/matchup/matchup-lane.ts";

/**
 * How the lane stood at 15 minutes for everyone in scope, as a rate against an
 * even lane with the games it rests on.
 */
export function LanePanel(props: { lane: LaneModel }) {
  const { lane } = props;
  return (
    <Panel asChild>
      <section aria-labelledby="lane-h">
        <h2
          id="lane-h"
          className="m-0 font-display text-2xl leading-tight font-bold"
        >
          In lane
        </h2>
        <p className="mt-3 mb-0 font-display text-3xl leading-tight text-balance">
          {lane.lead}
        </p>
        <p className="mt-4 mb-0 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="font-semibold">{lane.label}</span>
          <b className="font-display text-2xl">{laneFigure(lane)}</b>
          <span className="text-scout-subtle">{`of ${lane.games.toString()} ${lane.games === 1 ? "game" : "games"}`}</span>
        </p>
        <WinRateBar
          className="mt-3"
          variant="range"
          value={lane.aheadRate}
          even
          range={lane.range}
          domain={laneDomain(lane.range)}
        />
      </section>
    </Panel>
  );
}

/** What the lane says about the result: each fact with the games it rests on. */
export function NumbersSay(props: { facts: readonly string[] }) {
  return (
    <Panel variant="open" asChild>
      <section aria-labelledby="says-h">
        <h2
          id="says-h"
          className="m-0 font-display text-2xl leading-tight font-bold"
        >
          What the numbers say
        </h2>
        <ul className="m-0 mt-3 grid list-none gap-2 p-0 text-lg">
          {props.facts.map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      </section>
    </Panel>
  );
}
