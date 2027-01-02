import {
  DataTable,
  type DataColumn,
  Panel,
} from "@shepherdjerred/storm-theme/react";
import {
  ADVENTURE_API,
  QuestsResponseSchema,
  type Quester,
} from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { COLLECTIONS_TOTAL } from "@shepherdjerred/storm-stats/shared/next/adventure-content.ts";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";

const QUESTER_COLUMNS: readonly DataColumn<Quester>[] = [
  {
    key: "player",
    header: "Player",
    rowHeader: true,
    cell: ({ player }) => <PlayerLink {...player} />,
  },
  {
    key: "quests",
    header: "Quests",
    align: "end",
    cell: (row) => formatInt(row.quests),
  },
  {
    key: "points",
    header: "Points",
    align: "end",
    cell: (row) => <b>{formatInt(row.points)}</b>,
  },
  {
    key: "daily",
    header: "Daily bounties",
    align: "end",
    cell: (row) => formatInt(row.daily),
  },
  {
    key: "weekly",
    header: "Weekly",
    align: "end",
    cell: (row) => formatInt(row.weekly),
  },
  {
    key: "collections",
    header: "Collections",
    align: "end",
    cell: (row) =>
      `${formatInt(row.collections)} of ${String(COLLECTIONS_TOTAL)}`,
  },
];

export function Quests() {
  const query = useApiQuery(ADVENTURE_API.quests, QuestsResponseSchema);
  return (
    <QueryRegion query={query} label="Loading quests">
      {({ rows }) =>
        rows.length === 0 ? (
          <EmptyState>Nobody has finished a quest yet.</EmptyState>
        ) : (
          <Panel title="Questers" note="All time" variant="minor">
            <div className="adventureQuests">
              <DataTable
                caption="Questers, by points"
                sort={{ column: "points", direction: "descending" }}
                rows={rows}
                rowKey={(row) => row.player.uuid}
                columns={QUESTER_COLUMNS}
              />
            </div>
          </Panel>
        )
      }
    </QueryRegion>
  );
}
