import { useState } from "react";
import {
  championTrigger,
  gameFactAttributes,
} from "@scout-for-lol/data/game-facts/trigger.ts";
import { ChampionFace } from "@scout-for-lol/design-system/domain/profile/champion-face";
import { formatPercent } from "@scout-for-lol/design-system/domain/profile/win-rate-bar";
import type { MatchupRow } from "#src/components/champions/matchups.ts";

export type LinkedMatchupRow = MatchupRow & {
  href: string | undefined;
};

export type MatchupSide = {
  heading: string;
  rows: readonly LinkedMatchupRow[];
};

function ChevronRightIcon() {
  return (
    <svg
      aria-hidden="true"
      className="champions-vs-chevron"
      width="16"
      height="16"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m7.5 4.5 5.5 5.5-5.5 5.5" />
    </svg>
  );
}

function ChevronDownIcon(props: { expanded: boolean }) {
  return (
    <svg
      aria-hidden="true"
      className="champions-vs-toggle-chevron"
      data-expanded={props.expanded ? "true" : "false"}
      width="16"
      height="16"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m5 7.5 5 5 5-5" />
    </svg>
  );
}

function MatchupListRow(props: { row: LinkedMatchupRow; hasLane: boolean }) {
  const { row, hasLane } = props;
  const content = (
    <>
      <ChampionFace champion={row.id} size={46} alt="" />
      <span className="champions-vs-text">
        <b>{row.name}</b>
        {row.note !== null && (
          <span className="champions-note">{row.note}</span>
        )}
      </span>
      <span className="champions-vs-fig">
        <span className="scout-sr-only">Wins the game </span>
        <b>{formatPercent(row.winRate)}</b>
        <span className="champions-quiet">
          {row.games.toLocaleString("en-US")} games
        </span>
      </span>
      {hasLane &&
        (row.lane === null ? (
          <span className="champions-vs-fig" />
        ) : (
          <span className="champions-vs-fig">
            <span className="scout-sr-only">Ahead at 15 minutes </span>
            <b>{formatPercent(row.lane.aheadRate)}</b>
            <span className="champions-quiet">
              {row.lane.games.toLocaleString("en-US")} games
            </span>
          </span>
        ))}
      {row.href === undefined ? (
        <span aria-hidden="true" />
      ) : (
        <ChevronRightIcon />
      )}
    </>
  );

  if (row.href === undefined) {
    return (
      <li>
        <div
          className="champions-vs"
          {...gameFactAttributes(championTrigger(row.id))}
        >
          {content}
        </div>
      </li>
    );
  }
  return (
    <li>
      <a
        className="champions-vs"
        href={row.href}
        {...gameFactAttributes(championTrigger(row.id))}
      >
        {content}
      </a>
    </li>
  );
}

/**
 * Interactive Matchups list: SSRs the 3+3 summary with explicit right-chevron
 * affordances on every linked row, and lets the reader expand to reach every
 * matchup page in the active role.
 */
export function ChampionMatchupsPanel(props: {
  roleName: string;
  hasLane: boolean;
  summarySides: readonly MatchupSide[];
  allSides: readonly MatchupSide[];
}) {
  const [expanded, setExpanded] = useState(false);
  const summaryCount = props.summarySides.reduce(
    (total, side) => total + side.rows.length,
    0,
  );
  const allCount = props.allSides.reduce(
    (total, side) => total + side.rows.length,
    0,
  );
  const canExpand = allCount > summaryCount;
  const sides = expanded ? props.allSides : props.summarySides;

  return (
    <>
      <div
        className="champions-versus"
        data-lane={props.hasLane ? "true" : "false"}
      >
        {sides.map((side) => (
          <div key={side.heading}>
            <div className="champions-vs-head">
              <h3 className="champions-mini">{side.heading}</h3>
              <span className="champions-quiet" aria-hidden="true">
                Wins the game
              </span>
              {props.hasLane && (
                <span className="champions-quiet" aria-hidden="true">
                  Ahead at 15
                </span>
              )}
              <span aria-hidden="true" />
            </div>
            <ul className="champions-vs-list">
              {side.rows.map((row) => (
                <MatchupListRow
                  key={row.slug}
                  row={row}
                  hasLane={props.hasLane}
                />
              ))}
            </ul>
          </div>
        ))}
      </div>
      {canExpand && (
        <div className="champions-vs-more">
          <button
            type="button"
            className="scout-chip champions-vs-toggle"
            aria-expanded={expanded}
            onClick={() => {
              setExpanded((current) => !current);
            }}
          >
            <span>
              {expanded
                ? "Show top matchups"
                : `Show all ${allCount.toString()} ${props.roleName} matchups`}
            </span>
            <ChevronDownIcon expanded={expanded} />
          </button>
        </div>
      )}
    </>
  );
}
