/** Refused logins and kicks. Staff listener only. */
import {
  DataTable,
  Panel,
  StatTiles,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import { BOUNCE_CATEGORIES } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  StaffBouncesResponseSchema,
  type StaffBouncesResponse,
} from "@shepherdjerred/storm-stats/shared/staff-contract.ts";
import { ServerLayout } from "@shepherdjerred/storm-stats/next/server/layout.tsx";
import { useNarrow } from "@shepherdjerred/storm-stats/next/server/narrow.ts";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatBounceCategory,
  formatCount,
  formatDateTime,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { useSorted } from "./sort.ts";
import "./staff.css";

type Bounce = StaffBouncesResponse["recentBounces"][number];

function playerCell(row: Bounce) {
  // A refused login may have no account to open.
  return row.playerUuid === null ? (
    row.playerName
  ) : (
    <SiteLink href={`/player/${encodeURIComponent(row.playerName)}`}>
      {row.playerName}
    </SiteLink>
  );
}

const COLUMNS: readonly DataColumn<Bounce>[] = [
  {
    key: "when",
    header: "When",
    rowHeader: true,
    sortable: "descending",
    cell: (row) => formatDateTime(row.occurredAt),
  },
  {
    key: "player",
    header: "Player",
    sortable: "ascending",
    cell: playerCell,
  },
  {
    key: "category",
    header: "Why",
    sortable: "ascending",
    cell: (row) => formatBounceCategory(row.category),
  },
  {
    key: "reason",
    header: "Reason",
    cell: (row) => (row.reason === "" ? "—" : row.reason),
  },
  {
    key: "address",
    header: "Join address",
    cell: (row) => <span className="staffCode">{row.joinAddress ?? "—"}</span>,
  },
];

/** A phone has no room for the last two columns, so they go under the name. */
function narrowPlayerCell(row: Bounce) {
  return (
    <>
      {playerCell(row)}
      {row.reason === "" ? null : (
        <span className="staffDetail">{row.reason}</span>
      )}
      {row.joinAddress == null ? null : (
        <span className="staffDetail staffCode">{row.joinAddress}</span>
      )}
    </>
  );
}

/** A date short enough for a phone's column. */
const SHORT = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "numeric",
  day: "numeric",
});

const SHORT_WHEN: DataColumn<Bounce> = {
  key: "when",
  header: "When",
  rowHeader: true,
  sortable: "descending",
  cell: (row) => (
    <span className="serverDate">{SHORT.format(new Date(row.occurredAt))}</span>
  ),
};

function Bounces({ data }: { readonly data: StaffBouncesResponse }) {
  const narrow = useNarrow();
  const table = useSorted(
    data.recentBounces,
    {
      when: (row) => row.occurredAt,
      player: (row) => row.playerName,
      category: (row) => formatBounceCategory(row.category),
    },
    "when",
  );
  return (
    <>
      <Panel>
        <StatTiles
          items={BOUNCE_CATEGORIES.map((category) => {
            const found = data.byCategory.find(
              (entry) => entry.category === category,
            );
            return {
              key: category,
              value: formatInt(found?.count ?? 0),
              label: formatBounceCategory(category),
              note: formatCount(found?.uniquePlayers ?? 0, "player"),
            };
          })}
        />
      </Panel>
      <Panel
        variant="minor"
        title="Recent refused logins and kicks"
        note={`Latest ${formatInt(data.recentBounces.length)}`}
      >
        <div className="staffWrap">
          <DataTable
            caption="Recent refused logins and kicks"
            empty="None recorded."
            rows={table.rows}
            rowKey={(row) => row.eventId}
            sort={table.sort}
            onSort={table.onSort}
            columns={
              narrow
                ? COLUMNS.filter(({ key }) =>
                    ["when", "player", "category"].includes(key),
                  ).map((column) => {
                    if (column.key === "when") return SHORT_WHEN;
                    return column.key === "player"
                      ? { ...column, cell: narrowPlayerCell }
                      : column;
                  })
                : COLUMNS
            }
          />
        </div>
      </Panel>
    </>
  );
}

export function BouncesPage() {
  const bounces = useApiQuery(
    "/api/staff/bounces",
    StaffBouncesResponseSchema,
    "staff",
  );
  return (
    <ServerLayout title="Joins and bounces">
      <QueryRegion query={bounces} label="Loading refused logins">
        {(data) => <Bounces data={data} />}
      </QueryRegion>
    </ServerLayout>
  );
}
