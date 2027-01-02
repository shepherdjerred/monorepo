import type { ReactNode } from "react";
import { BarList } from "@shepherdjerred/storm-theme/react";
import { damageLabel } from "@shepherdjerred/storm-stats/shared/format/death-causes.ts";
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

/**
 * A cause as the game names it: an enemy such as `zombie`, a damage cause such
 * as `fall`, or `unknown` when it saw none.
 */
function causeName(cause: string): string {
  if (cause === "unknown") return "Unknown";
  const name = cause.replace(/^minecraft:/u, "");
  return damageLabel(name) ?? formatTitleIdentifier(name);
}

/** Deaths by plain cause: several of the game's causes can share one name. */
function causeRows(causes: NonNullable<Survival["totals"]["deathCauses"]>) {
  const deaths = new Map<string, number>();
  for (const { cause, deaths: times } of causes) {
    const label = causeName(cause);
    deaths.set(label, (deaths.get(label) ?? 0) + times);
  }
  return [...deaths]
    .toSorted(([, first], [, second]) => second - first)
    .map(([label, value]) => ({ key: label, label, value }));
}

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
          rows={causeRows(totals.deathCauses ?? [])}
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
