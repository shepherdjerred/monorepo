import type { ReactNode } from "react";
import { BarList } from "@shepherdjerred/storm-theme/react";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import type { SurvivalArena } from "@shepherdjerred/storm-stats/shared/next/games/arena-schema.ts";
import type { Survival } from "@shepherdjerred/storm-stats/shared/next/games/runs.ts";
import {
  formatCount,
  formatInt,
  formatPacificDay,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import "./survival-runs.css";

const ENDINGS = { fallen: "Team fell", left: "Team left" } as const;

type Run = Survival["latest"][number];

function Team({ team, others }: Run): ReactNode {
  return (
    <span className="gamesRunTeam">
      {team.map((player) => (
        <PlayerLink key={player.uuid} {...player} />
      ))}
      {others === 0 ? null : (
        <span className="stormMuted">
          {team.length === 0
            ? formatCount(others, "player")
            : `and ${formatCount(others, "other")}`}
        </span>
      )}
    </span>
  );
}

function Bars({
  title,
  rows,
}: {
  readonly title: string;
  readonly rows: readonly {
    readonly key: string;
    readonly label: string;
    readonly value: number;
  }[];
}): ReactNode {
  return (
    <DataPanel
      title={title}
      variant="minor"
      countedSince="survival_runs"
      hasData={rows.some(({ value }) => value > 0)}
    >
      <BarList rows={rows} />
    </DataPanel>
  );
}

/** A cause as the game names it: `zombie`, or `unknown` when it saw none. */
const causeName = (cause: string) =>
  cause === "unknown"
    ? "Unknown"
    : formatTitleIdentifier(cause.replace(/^minecraft:/u, ""));

export function Runs({
  data,
  arena,
}: {
  readonly data: Survival;
  readonly arena: SurvivalArena;
}): ReactNode {
  const { latest, runs, totals } = data;
  const district = (id: string) =>
    arena.zones.find((zone) => zone.id === id)?.name ??
    formatTitleIdentifier(id);
  return (
    <>
      <DataPanel
        title={
          latest.length < runs
            ? `Latest ${formatInt(latest.length)} runs`
            : "Every run"
        }
        variant="minor"
        hasData={latest.length > 0}
      >
        <ul className="gamesRuns">
          {latest.map((run) => (
            <li key={run.runId}>
              <span className="gamesRunWho">
                <Team {...run} />
                <span className="stormMuted">
                  {formatPacificDay(run.endedAt)}
                  {run.ending === null ? "" : ` · ${ENDINGS[run.ending]}`}
                </span>
              </span>
              <b>Round {formatInt(run.round)}</b>
            </li>
          ))}
        </ul>
      </DataPanel>
      <div className="gamesColumns">
        <Bars
          title="How runs ended"
          rows={(["fallen", "left"] as const).map((ending) => ({
            key: ending,
            label: ENDINGS[ending],
            value: totals.endings[ending],
          }))}
        />
        <Bars
          title="What people die to"
          rows={(totals.deathCauses ?? []).map(({ cause, deaths }) => ({
            key: cause,
            label: causeName(cause),
            value: deaths,
          }))}
        />
        <Bars
          title="Emeralds spent on"
          rows={totals.emeraldsSpent.map(({ on, emeralds }) => ({
            key: on,
            label: formatTitleIdentifier(on),
            value: emeralds,
          }))}
        />
        <Bars
          title="District opened first"
          rows={totals.openedFirst.map((row) => ({
            key: row.district,
            label: district(row.district),
            value: row.runs,
          }))}
        />
      </div>
    </>
  );
}
