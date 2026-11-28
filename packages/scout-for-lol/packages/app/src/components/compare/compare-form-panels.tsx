import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { Fold } from "@scout-for-lol/design-system/components/surfaces/fold";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { ResultStrip } from "@scout-for-lol/design-system/domain/profile/result-strip";
import { Link } from "react-router";
import { SECTION_HEADING } from "#src/components/live/live-classes.ts";
import {
  tallyResults,
  type CompareData,
  type FormRow,
  type LatelyPanel,
  type TogetherPanel,
} from "#src/lib/compare/compare.ts";
import { matchPath } from "#src/lib/compare/compare-paths.ts";

const GAME_DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

function LatelyRow(props: { row: FormRow }) {
  const { row } = props;
  return (
    <li
      className={`grid grid-cols-[46px_minmax(0,1fr)] items-center gap-x-3.5 gap-y-2 rounded-[var(--scout-radius-panel)] px-3 py-[7px] min-[721px]:grid-cols-[46px_minmax(0,1fr)_19rem] min-[721px]:rounded-[var(--scout-radius-pill)] ${row.isYou ? "bg-[var(--scout-brand-soft)]" : ""}`}
    >
      <PersonInitial name={row.name} you={row.isYou} />
      <span className="grid min-w-0 leading-snug">
        <b className="font-display text-xl">{row.name}</b>
        <span className="text-scout-subtle">{row.summary}</span>
      </span>
      {/* Only the counts are known, not the order, so wins come first and no
          run is picked out. */}
      <ResultStrip
        className="justify-start max-[720px]:col-start-2 min-[721px]:[&_i]:size-2.5"
        results={tallyResults(row.wins, row.games)}
        slots={row.games}
        minStreak={row.games + 1}
        label={`${row.summary} games`}
      />
    </li>
  );
}

/** Each person's recent games, side by side. */
export function CompareLatelyPanel(props: { panel: LatelyPanel }) {
  const { panel } = props;
  return (
    <Panel asChild>
      <section aria-labelledby="compare-lately-h">
        <h2 id="compare-lately-h" className={SECTION_HEADING}>
          Lately
        </h2>
        {panel.lead === undefined ? null : (
          <p className="mt-3.5 mb-0 font-display text-2xl leading-tight">
            {panel.lead}
          </p>
        )}
        <ul className="m-0 mt-4 grid list-none gap-0.5 p-0 sm:-mx-3.5">
          {panel.rows.map((row) => (
            <LatelyRow key={row.side} row={row} />
          ))}
        </ul>
      </section>
    </Panel>
  );
}

/** The games they played on the same team, newest first when opened. */
export function CompareTogetherPanel(props: {
  data: CompareData;
  panel: TogetherPanel;
}) {
  const { panel } = props;
  return (
    <Panel asChild>
      <section aria-labelledby="compare-together-h">
        <h2 id="compare-together-h" className={SECTION_HEADING}>
          Together
        </h2>
        <p className="mt-3.5 mb-0 font-display text-2xl leading-tight">
          {panel.lead}
        </p>
        <ResultStrip
          className="mt-5 justify-start gap-2"
          results={panel.results}
          slots={panel.results.length}
          label={panel.label}
        />
        <Fold className="mt-4" summary={panel.seeAll}>
          <ul className="m-0 grid list-none gap-0.5 p-0">
            {panel.matches.map((match) => (
              <li key={match.matchId}>
                <Link
                  to={matchPath(props.data.left.playerId, match.matchId)}
                  className="flex items-center justify-between gap-4 rounded-[var(--scout-radius-pill)] px-3 py-2 hover:bg-[var(--scout-surface-inset)]"
                >
                  <b>{match.win ? "Won" : "Lost"}</b>
                  <span className="text-scout-subtle">
                    {GAME_DATE.format(match.gameCreationMs)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Fold>
      </section>
    </Panel>
  );
}
