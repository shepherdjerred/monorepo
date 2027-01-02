import type { ReactNode } from "react";
import { StatTiles } from "@shepherdjerred/storm-theme/react";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import type { SearchAndDestroy } from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";

export function FirstKill({
  record,
}: {
  readonly record: SearchAndDestroy["firstKill"];
}): ReactNode {
  return (
    <DataPanel
      title="First kill wins the match"
      variant="minor"
      countedSince="rwf_kills"
      hasData={record !== null}
    >
      {record === null ? null : (
        <>
          <StatTiles
            items={[
              {
                key: "share",
                value: `${formatInt((100 * record.won) / record.matches)}%`,
                label: `of the time, over ${formatInt(record.matches)} matches`,
              },
            ]}
          />
          <p className="stormMuted gamesNote">
            The side that got the first kill went on to win{" "}
            {formatInt(record.won)} of them. Draws, and matches whose first kill
            was between two bots, aren&apos;t counted.
          </p>
        </>
      )}
    </DataPanel>
  );
}
