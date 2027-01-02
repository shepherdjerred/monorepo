/** The people behind a number: today's Explore list. */
import {
  DataTable,
  Panel,
  Select,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import {
  EXPLORE_PAGE_SIZE,
  type ExploreResponse,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import type { ServerExploreResponse } from "@shepherdjerred/storm-stats/shared/next/server-explore.ts";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import {
  formatCalendarDayLabel,
  formatCount,
  formatInt,
  formatPlatform,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { useServerAddress } from "./address.ts";
import { downloadCsv } from "./csv.ts";
import { useNarrow } from "./narrow.ts";
import { hoursText } from "./numbers.ts";

type Row = ExploreResponse["rows"][number];

const SORTS = [
  { value: "hours", label: "Most hours played", column: "activeHours" },
  { value: "sessions", label: "Most sessions", column: "sessions" },
  { value: "recent", label: "Newest players", column: "firstDay" },
  { value: "name", label: "Name", column: "name" },
] as const;

const hours = (value: number | null) =>
  value === null ? "—" : hoursText(value);

const COLUMNS: readonly DataColumn<Row>[] = [
  {
    key: "name",
    header: "Player",
    rowHeader: true,
    cell: (row) => <PlayerLink uuid={row.uuid} name={row.name} />,
  },
  {
    key: "platform",
    header: "Platform",
    cell: (row) => formatPlatform(row.platform),
  },
  {
    key: "firstDay",
    header: "First seen",
    cell: (row) => (
      <span className="serverDate">{formatCalendarDayLabel(row.firstDay)}</span>
    ),
  },
  {
    key: "activeHours",
    header: "Hours played",
    align: "end",
    cell: (row) => hours(row.activeHours),
  },
  {
    key: "connectedHours",
    header: "Hours connected",
    align: "end",
    cell: (row) => hours(row.connectedHours),
  },
  {
    key: "sessions",
    header: "Sessions",
    align: "end",
    cell: (row) => (row.sessions === null ? "—" : formatInt(row.sessions)),
  },
];

export function PlayerList({
  title,
  data,
  days,
}: {
  readonly title: string;
  readonly data: ServerExploreResponse;
  /** Offers one day of the range at a time. */
  readonly days?: boolean;
}) {
  const { params, set } = useServerAddress();
  const narrow = useNarrow();
  const sort =
    SORTS.find(({ value }) => value === params.get("sort")) ?? SORTS[0];
  const page = Math.max(1, Math.trunc(Number(params.get("page") ?? "1")) || 1);
  const pages = Math.max(1, Math.ceil(data.players.total / EXPLORE_PAGE_SIZE));
  // A phone keeps the name and the column the list is sorted by.
  const columns = narrow
    ? COLUMNS.filter(
        ({ key }) =>
          key === "name" ||
          key === sort.column ||
          (sort.column === "name" && key === "activeHours"),
      )
    : COLUMNS;
  const day = params.get("day");
  const charted = data.days.map(({ current }) => current.from);

  return (
    <Panel
      variant="minor"
      title={title}
      // Totals above count everyone; only people with a name can be listed.
      note={formatCount(data.players.total, "named player")}
    >
      <div className="serverFilters">
        {days === true && (day !== null || data.days.length > 1) ? (
          <Select
            label="Day"
            value={day ?? "all"}
            options={[
              { value: "all", label: "All of these dates" },
              // A day outside the chart still filters the list, so it is named.
              ...[
                ...(day === null || charted.includes(day) ? [] : [day]),
                ...charted,
              ].map((value) => ({
                value,
                label: formatCalendarDayLabel(value),
              })),
            ]}
            onChange={(next) => {
              set({ day: next === "all" ? undefined : next });
            }}
          />
        ) : null}
        <Select
          label="Sort by"
          value={sort.value}
          options={SORTS}
          onChange={(next) => {
            set({ sort: next === "hours" ? undefined : next });
          }}
        />
      </div>
      <DataTable
        caption={title}
        columns={columns}
        rows={data.players.rows}
        rowKey={(row) => row.uuid}
        empty="No players match these filters."
      />
      <div className="serverActions">
        {pages > 1 ? (
          <>
            <button
              type="button"
              className="statsButton"
              disabled={page <= 1}
              onClick={() => {
                set({ page: String(Math.min(page, pages) - 1) });
              }}
            >
              Previous
            </button>
            <span aria-live="polite">
              Page {page} of {pages}
            </span>
            <button
              type="button"
              className="statsButton"
              disabled={page >= pages}
              onClick={() => {
                set({ page: String(page + 1) });
              }}
            >
              Next
            </button>
          </>
        ) : null}
        {data.players.rows.length === 0 ? null : (
          <button
            type="button"
            className="statsButton"
            onClick={() => {
              downloadCsv(`players-${data.current.from}-page-${String(page)}`, [
                [
                  "player",
                  "platform",
                  "first_day",
                  "hours_played",
                  "hours_connected",
                  "sessions",
                ],
                ...data.players.rows.map((row) => [
                  row.name,
                  row.platform,
                  row.firstDay,
                  row.activeHours,
                  row.connectedHours,
                  row.sessions,
                ]),
              ]);
            }}
          >
            Download this page as CSV
          </button>
        )}
      </div>
    </Panel>
  );
}
