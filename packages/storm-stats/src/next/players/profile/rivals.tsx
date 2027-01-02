import type { ReactNode } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import {
  playerRivalsPath,
  PlayerPageRivalsSchema,
  type PlayerPageRivals,
} from "@shepherdjerred/storm-stats/shared/next/players-rivals.ts";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { ErrorState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatInt,
  formatPacificDay,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";

const SHARED = "Both players have turned this on in their settings.";

function standing({ wins, losses }: PlayerPageRivals["rivals"][number]) {
  const score = `${formatInt(wins)} to ${formatInt(losses)}`;
  if (wins > losses) return `Leads ${score}`;
  return wins < losses ? `Trails ${score}` : `Even, ${score}`;
}

function People({
  rows,
}: {
  readonly rows: readonly {
    readonly uuid: string;
    readonly name: string;
    readonly skinHash: string | null;
    readonly detail: string;
  }[];
}) {
  return (
    <ul className="profilePeople">
      {rows.map(({ detail, ...person }) => (
        <li key={person.uuid}>
          <PlayerLink {...person} />
          <span>{detail}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Who this player fights and plays with. There is no loading box and no empty
 * one: a panel that came and went would say something about their setting.
 * After a failed refresh the old lists are dropped, since someone on them may
 * have just turned the setting off.
 */
export function Rivals({ uuid }: { readonly uuid: string }): ReactNode {
  const { state, refetch } = useApiQuery(
    playerRivalsPath(uuid),
    PlayerPageRivalsSchema,
  );
  if (state.status === "loading") return null;
  if (state.status !== "done") {
    return (
      <ErrorState
        message={Loaded.messageOf(state.errors[0].error)}
        onRetry={refetch}
      />
    );
  }
  const { data } = state;
  return (
    <>
      <DataPanel
        variant="minor"
        title="Rivals"
        note={`Search and Destroy, counted since ${formatPacificDay(data.since)}. Leads and trails are this player’s. ${SHARED}`}
        hasData={data.rivals.length > 0}
      >
        <People
          rows={data.rivals.map((rival) => ({
            uuid: rival.uuid,
            name: rival.name,
            skinHash: rival.skinHash,
            detail: standing(rival),
          }))}
        />
      </DataPanel>
      <DataPanel
        variant="minor"
        title="Plays most with"
        note={`Time both were playing in the same world in the last 30 days, not counting Hearthland (Spawn), arenas, matches or time away. ${SHARED}`}
        hasData={data.playsMost.length > 0}
      >
        <People
          rows={data.playsMost.map(({ hours, ...person }) => ({
            ...person,
            detail: `${formatInt(hours)} ${hours === 1 ? "hour" : "hours"}`,
          }))}
        />
      </DataPanel>
    </>
  );
}
