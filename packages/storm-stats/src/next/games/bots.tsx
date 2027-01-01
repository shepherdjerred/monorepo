import type { ReactNode } from "react";
import {
  BarList,
  DataTable,
  Panel,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import {
  BotsSchema,
  GAMES_API,
  type BotRow,
} from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";

const number = (
  header: string,
  value: (row: BotRow) => number,
): DataColumn<BotRow> => ({
  key: header,
  header,
  align: "end",
  cell: (row) => formatInt(value(row)),
});

const COLUMNS: readonly DataColumn<BotRow>[] = [
  { key: "bot", header: "Bot", rowHeader: true, cell: (row) => row.name },
  number("Matches", (row) => row.matches),
  number("Won", (row) => row.wins),
  number("Kills", (row) => row.kills),
  number("Deaths", (row) => row.deaths),
  number("Armed", (row) => row.plants),
  number("Defused", (row) => row.defuses),
  number("Rating", (row) => row.rating),
];

export function BotsSection(): ReactNode {
  const query = useApiQuery(GAMES_API.bots, BotsSchema);
  return (
    <QueryRegion query={query} label="Loading bots">
      {({ bots, playedWith }) => (
        <>
          <Panel title="Best bots" note="Best rated first" variant="minor">
            <DataTable
              caption="Bots, best rated first"
              columns={COLUMNS}
              rows={bots}
              rowKey={(row) => row.id}
              empty="No bot records yet."
            />
          </Panel>
          <DataPanel
            title="Bots people play with most"
            variant="minor"
            hasData={playedWith.length > 0}
          >
            <BarList
              rows={playedWith.map(({ id, name, matches }) => ({
                key: id,
                label: name,
                value: matches,
              }))}
            />
            <p className="stormMuted gamesNote">Matches on the same team.</p>
          </DataPanel>
        </>
      )}
    </QueryRegion>
  );
}
