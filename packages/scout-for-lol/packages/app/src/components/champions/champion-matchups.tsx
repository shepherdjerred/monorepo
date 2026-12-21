import type { Lane } from "@scout-for-lol/data";
import {
  Chip,
  chipVariants,
} from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { ChampionFace } from "@scout-for-lol/design-system/domain/profile/champion-face";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import {
  allMatchupGroups,
  laneLabel,
  matchupGroups,
  matchupLines,
  type MatchupEntry,
} from "#src/lib/champions/champion-pages.ts";
import { matchupPath } from "#src/lib/matchup/matchup-path.ts";

/**
 * The viewer's matchups in one lane: the ones they win and the ones they lose,
 * each with the games behind it and how often they were ahead at 15 minutes.
 * With no matchup to show in a lane it stays only when another lane can be
 * chosen.
 */
export function MatchupsPanel(props: {
  /** The champion the page is about: each row opens its matchup against another. */
  championId: number;
  matchups: readonly MatchupEntry[];
  lanes: readonly Lane[];
  lane: Lane;
  onLane: (lane: Lane) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const groups = matchupGroups(props.matchups);
  const allGroups = allMatchupGroups(props.matchups);
  const summaryCount = groups.good.length + groups.hard.length;
  const allCount = allGroups.good.length + allGroups.hard.length;
  const canExpand = allCount > summaryCount;
  const shown = expanded ? allGroups : groups;
  const hasMatchups = summaryCount > 0;
  if (!hasMatchups && props.lanes.length < 2) return null;
  return (
    <Panel asChild>
      <section aria-labelledby="matchups-h">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <h2
            id="matchups-h"
            className="m-0 font-display text-2xl leading-tight font-bold"
          >
            Your matchups
          </h2>
          {props.lanes.length < 2 ? null : (
            <div
              role="group"
              aria-label="Lane"
              className="flex flex-wrap gap-2"
            >
              {props.lanes.map((lane) => (
                <Chip
                  key={lane}
                  pressed={lane === props.lane}
                  onClick={() => {
                    props.onLane(lane);
                  }}
                >
                  {laneLabel(lane)}
                </Chip>
              ))}
            </div>
          )}
        </div>
        {groups.lead === undefined ? null : (
          <p className="mt-3 mb-0 font-display text-3xl leading-tight text-balance">
            {groups.lead}
          </p>
        )}
        <div className="mt-5 grid gap-x-11 gap-y-5 sm:grid-cols-2">
          <MatchupColumn
            heading="Does well against"
            entries={shown.good}
            championId={props.championId}
            lane={props.lane}
          />
          <MatchupColumn
            heading="Has a hard time against"
            entries={shown.hard}
            championId={props.championId}
            lane={props.lane}
          />
        </div>
        {canExpand ? (
          <div className="mt-4 flex">
            <button
              type="button"
              className={chipVariants()}
              aria-expanded={expanded}
              onClick={() => {
                setExpanded((current) => !current);
              }}
            >
              <span>
                {expanded
                  ? "Show top matchups"
                  : `Show all ${allCount.toString()} matchups`}
              </span>
              <ChevronDown
                size={16}
                aria-hidden="true"
                className={`text-scout-subtle transition-transform ${expanded ? "rotate-180" : ""}`}
              />
            </button>
          </div>
        ) : null}
      </section>
    </Panel>
  );
}

function MatchupColumn(props: {
  heading: string;
  entries: readonly MatchupEntry[];
  championId: number;
  lane: Lane;
}) {
  if (props.entries.length === 0) return null;
  return (
    <div>
      <h3 className="m-0 text-[15px] leading-snug font-semibold text-scout-subtle">
        {props.heading}
      </h3>
      <ul className="m-0 mt-1.5 grid list-none gap-0.5 p-0 sm:-mx-3">
        {props.entries.map((entry) => (
          <MatchupItem
            key={entry.opponent.championId}
            entry={entry}
            championId={props.championId}
            lane={props.lane}
          />
        ))}
      </ul>
    </div>
  );
}

function MatchupItem(props: {
  entry: MatchupEntry;
  championId: number;
  lane: Lane;
}) {
  const { you } = props.entry;
  if (you === null)
    throw new Error("Matchups listed an opponent the viewer has not faced");
  const lines = matchupLines(you);
  return (
    <li>
      <Link
        to={matchupPath(
          props.championId,
          props.entry.opponent.championId,
          props.lane,
        )}
        className="group flex items-center gap-3.5 rounded-[var(--scout-radius-pill)] py-[7px] pr-3.5 pl-3 text-scout-ink no-underline transition-colors hover:bg-[var(--scout-surface-inset)] max-[720px]:rounded-[var(--scout-radius-panel)]"
      >
        <ChampionFace
          champion={props.entry.opponent.championId}
          size={46}
          alt=""
        />
        <span className="grid min-w-0 flex-1 leading-snug">
          <b className="font-display text-xl">{props.entry.opponent.name}</b>
          <span className="text-scout-subtle">{lines.result}</span>
          {lines.lane === undefined ? null : (
            <span className="text-scout-subtle">{lines.lane}</span>
          )}
        </span>
        <ChevronRight
          size={18}
          aria-hidden="true"
          className="shrink-0 text-scout-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-scout-brand"
        />
      </Link>
    </li>
  );
}
