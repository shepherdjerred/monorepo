/** Countries, ping, join addresses and clients. Staff listener only. */
import {
  BarList,
  DataTable,
  Panel,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import {
  StaffNetworkResponseSchema,
  type StaffNetworkResponse,
} from "@shepherdjerred/storm-stats/shared/staff-contract.ts";
import { ServerLayout } from "@shepherdjerred/storm-stats/next/server/layout.tsx";
import { useNarrow } from "@shepherdjerred/storm-stats/next/server/narrow.ts";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatDateTime,
  formatEndReason,
  formatInt,
  formatPing,
  formatPlatform,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { ConnectionReports } from "./connection-reports.tsx";
import { useSorted } from "./sort.ts";
import "./staff.css";
import { percentText } from "@shepherdjerred/storm-stats/next/server/numbers.ts";

type Country = StaffNetworkResponse["countries"][number];
type Address = StaffNetworkResponse["joinAddresses"][number];

const SHARE_ROWS = 8;

function Countries({ rows }: { readonly rows: readonly Country[] }) {
  const table = useSorted(
    rows,
    {
      country: (row) => row.countryName,
      players: (row) => row.players,
      share: (row) => row.sharePercent,
      ping: (row) => row.pingAvgMs,
    },
    "players",
  );
  return (
    <Panel variant="minor" title="Countries and ping">
      <DataTable
        caption="Players by country"
        empty="No countries recorded yet."
        rows={table.rows}
        rowKey={(row) => row.countryCode}
        sort={table.sort}
        onSort={table.onSort}
        columns={[
          {
            key: "country",
            header: "Country",
            rowHeader: true,
            sortable: "ascending",
            cell: (row) => `${row.countryName} (${row.countryCode})`,
          },
          {
            key: "players",
            header: "Players",
            align: "end",
            sortable: "descending",
            cell: (row) => formatInt(row.players),
          },
          {
            key: "share",
            header: "Share",
            align: "end",
            sortable: "descending",
            cell: (row) => percentText(row.sharePercent),
          },
          {
            key: "ping",
            header: "Ping",
            align: "end",
            sortable: "ascending",
            cell: (row) => formatPing(row.pingAvgMs),
          },
        ]}
      />
    </Panel>
  );
}

const ADDRESS_COLUMNS: readonly DataColumn<Address>[] = [
  {
    key: "address",
    header: "Address",
    rowHeader: true,
    sortable: "ascending",
    cell: (row) => <span className="staffCode">{row.joinAddress}</span>,
  },
  {
    key: "players",
    header: "Players",
    align: "end",
    sortable: "descending",
    cell: (row) => formatInt(row.players),
  },
  {
    key: "sessions",
    header: "Visits",
    align: "end",
    sortable: "descending",
    cell: (row) => formatInt(row.sessions),
  },
  {
    key: "seen",
    header: "Last used",
    sortable: "descending",
    cell: (row) => formatDateTime(row.lastSeenAt),
  },
];

function Addresses({ rows }: { readonly rows: readonly Address[] }) {
  const narrow = useNarrow();
  const table = useSorted(
    rows,
    {
      address: (row) => row.joinAddress,
      players: (row) => row.players,
      sessions: (row) => row.sessions,
      seen: (row) => row.lastSeenAt,
    },
    "sessions",
  );
  // A phone keeps the address, the visits and whatever is sorted.
  const columns = narrow
    ? ADDRESS_COLUMNS.filter(({ key }) =>
        ["address", "sessions", table.sort.column].includes(key),
      )
    : ADDRESS_COLUMNS;
  return (
    <Panel variant="minor" title="Join addresses">
      <DataTable
        caption="Join addresses"
        empty="No join addresses recorded yet."
        rows={table.rows}
        rowKey={(row) => row.joinAddress}
        sort={table.sort}
        onSort={table.onSort}
        columns={columns}
      />
    </Panel>
  );
}

function Network({ data }: { readonly data: StaffNetworkResponse }) {
  return (
    <>
      {data.countries.length === 0 ? null : (
        <Panel variant="minor" title="Where players are">
          <BarList
            rows={data.countries.slice(0, SHARE_ROWS).map((country) => ({
              key: country.countryCode,
              label: `${country.countryName} · ${formatCount(country.players, "player")} · ${formatPing(country.pingAvgMs)}`,
              value: country.sharePercent,
              display: percentText(country.sharePercent),
            }))}
          />
        </Panel>
      )}
      <Countries rows={data.countries} />
      <Addresses rows={data.joinAddresses} />
      <Panel variant="minor" title="Game versions">
        <DataTable
          caption="Visits by game version"
          empty="No versions recorded yet."
          rows={data.clientVersions}
          rowKey={(row) => `${row.platform}:${row.clientVersion}`}
          columns={[
            {
              key: "client",
              header: "Client",
              rowHeader: true,
              cell: (row) => formatPlatform(row.platform, row.clientVersion),
            },
            {
              key: "players",
              header: "Players",
              align: "end",
              cell: (row) => formatInt(row.players),
            },
            {
              key: "sessions",
              header: "Visits",
              align: "end",
              cell: (row) => formatInt(row.sessions),
            },
            {
              key: "share",
              header: "Share",
              align: "end",
              cell: (row) => percentText(row.sharePercent),
            },
            {
              key: "ping",
              header: "Ping",
              align: "end",
              cell: (row) => formatPing(row.pingAvgMs),
            },
          ]}
        />
      </Panel>
      <Panel variant="minor" title="How visits ended">
        <DataTable
          caption="Finished visits by how they ended"
          empty="No finished visits yet."
          rows={data.sessionEndReasons}
          rowKey={(row) => row.endReason}
          columns={[
            {
              key: "reason",
              header: "Ended by",
              rowHeader: true,
              cell: (row) => formatEndReason(row.endReason),
            },
            {
              key: "sessions",
              header: "Visits",
              align: "end",
              cell: (row) => formatInt(row.sessions),
            },
            {
              key: "share",
              header: "Share",
              align: "end",
              cell: (row) => percentText(row.sharePercent),
            },
          ]}
        />
      </Panel>
    </>
  );
}

export function NetworkPage() {
  const network = useApiQuery(
    "/api/staff/network",
    StaffNetworkResponseSchema,
    "staff",
  );
  return (
    <ServerLayout title="Network">
      <ConnectionReports />
      <QueryRegion query={network} label="Loading the network">
        {(data) => <Network data={data} />}
      </QueryRegion>
    </ServerLayout>
  );
}
