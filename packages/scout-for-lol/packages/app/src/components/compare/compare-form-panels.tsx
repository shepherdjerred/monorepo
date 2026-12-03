import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { Fold } from "@scout-for-lol/design-system/components/surfaces/fold";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { ResultStrip } from "@scout-for-lol/design-system/domain/profile/result-strip";
import { WinRateBar } from "@scout-for-lol/design-system/domain/profile/win-rate-bar";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { SECTION_HEADING } from "#src/components/live/live-classes.ts";
import {
  tallyResults,
  type CompareData,
  type FormRow,
  type LatelyPanel,
  type TogetherPanel,
} from "#src/lib/compare/compare.ts";
import type { LanePanel, LaneRow } from "#src/lib/compare/compare-lane.ts";
import { matchPath } from "#src/lib/compare/compare-paths.ts";

const GAME_DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

/** One person's line in a side-by-side panel: their initial, name, a sentence and a visual. */
function PersonRow(props: {
  name: string;
  isYou: boolean;
  summary: string;
  children: ReactNode;
}) {
  return (
    <li
      className={`grid grid-cols-[46px_minmax(0,1fr)] items-center gap-x-3.5 gap-y-2 rounded-[var(--scout-radius-panel)] px-3 py-[7px] min-[721px]:grid-cols-[46px_minmax(0,1fr)_19rem] min-[721px]:rounded-[var(--scout-radius-pill)] ${props.isYou ? "bg-[var(--scout-brand-soft)]" : ""}`}
    >
      <PersonInitial name={props.name} you={props.isYou} />
      <span className="grid min-w-0 leading-snug">
        <b className="font-display text-xl">{props.name}</b>
        <span className="text-scout-subtle">{props.summary}</span>
      </span>
      {props.children}
    </li>
  );
}

/** A panel of one row per person, under a sentence that compares them. */
function PersonRowsPanel(props: {
  id: string;
  heading: string;
  lead: string | undefined;
  children: ReactNode;
}) {
  return (
    <Panel asChild>
      <section aria-labelledby={props.id}>
        <h2 id={props.id} className={SECTION_HEADING}>
          {props.heading}
        </h2>
        {props.lead === undefined ? null : (
          <p className="mt-3.5 mb-0 font-display text-2xl leading-tight">
            {props.lead}
          </p>
        )}
        <ul className="m-0 mt-4 grid list-none gap-0.5 p-0 sm:-mx-3.5">
          {props.children}
        </ul>
      </section>
    </Panel>
  );
}

function LatelyRow(props: { row: FormRow }) {
  const { row } = props;
  return (
    <PersonRow name={row.name} isYou={row.isYou} summary={row.summary}>
      {/* Only the counts are known, not the order, so wins come first and no
          run is picked out. */}
      <ResultStrip
        className="justify-start max-[720px]:col-start-2 min-[721px]:[&_i]:size-2.5"
        results={tallyResults(row.wins, row.games)}
        slots={row.games}
        minStreak={row.games + 1}
        label={`${row.summary} games`}
      />
    </PersonRow>
  );
}

/** Each person's recent games, side by side. */
export function CompareLatelyPanel(props: { panel: LatelyPanel }) {
  const { panel } = props;
  return (
    <PersonRowsPanel id="compare-lately-h" heading="Lately" lead={panel.lead}>
      {panel.rows.map((row) => (
        <LatelyRow key={row.side} row={row} />
      ))}
    </PersonRowsPanel>
  );
}

function LaneRowItem(props: { row: LaneRow }) {
  const { row } = props;
  return (
    <PersonRow name={row.name} isYou={row.isYou} summary={row.summary}>
      <span className="flex items-center gap-3.5 max-[720px]:col-start-2">
        <WinRateBar
          className="min-w-0 flex-1"
          value={row.percent}
          you={row.isYou}
          showValue={false}
          label={row.label}
        />
        <b aria-hidden="true" className="font-display text-xl">
          {`${row.percent.toString()}%`}
        </b>
      </span>
    </PersonRow>
  );
}

/** How often each person was ahead at 15 minutes, over the games they play lately. */
export function CompareLanePanel(props: { panel: LanePanel }) {
  const { panel } = props;
  return (
    <PersonRowsPanel id="compare-lane-h" heading="In lane" lead={panel.lead}>
      {panel.rows.map((row) => (
        <LaneRowItem key={row.side} row={row} />
      ))}
    </PersonRowsPanel>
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
