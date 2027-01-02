/**
 * Which address people joined through, and the refused logins with it. The page
 * asks for this only for staff.
 */
import { DataTable, Panel, StatTiles } from "@shepherdjerred/storm-theme/react";
import { ExploreResponseSchema } from "@shepherdjerred/storm-stats/shared/explore.ts";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCalendarDayLabel,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { downloadCsv } from "@shepherdjerred/storm-stats/next/server/csv.ts";

export function StaffJoins({
  from,
  to,
}: {
  readonly from: string;
  readonly to: string;
}) {
  const report = useApiQuery(
    `/api/v1/explore?section=acquisition&from=${from}&to=${to}`,
    ExploreResponseSchema,
    "staff",
  );
  return (
    <QueryRegion query={report} label="Loading joins">
      {({ acquisition }) => {
        if (acquisition === null) return null;
        const { web, sources } = acquisition;
        const total = (key: "sessions" | "firstJoins" | "bounces") =>
          sources.reduce((sum, row) => sum + row[key], 0);
        const tiles = [
          { key: "visits", value: web.visits, label: "page views" },
          { key: "copies", value: web.copies, label: "address copies" },
          { key: "sessions", value: total("sessions"), label: "joins" },
          { key: "first", value: total("firstJoins"), label: "first joins" },
          { key: "bounces", value: total("bounces"), label: "refused logins" },
        ];
        return (
          <Panel
            variant="minor"
            title="Where joins come from"
            note={`Staff only · ${formatCalendarDayLabel(from)} to ${formatCalendarDayLabel(to)}`}
          >
            <StatTiles
              items={tiles.map(({ key, value, label }) => ({
                key,
                label,
                value: value === null ? "No data" : formatInt(value),
              }))}
            />
            <DataTable
              caption="Joins by address"
              rows={sources}
              rowKey={(row) => row.address}
              columns={[
                {
                  key: "address",
                  header: "Address",
                  rowHeader: true,
                  cell: (row) =>
                    row.address === "unattributed" ? "Other" : row.address,
                },
                {
                  key: "sessions",
                  header: "Joins",
                  align: "end",
                  cell: (row) => formatInt(row.sessions),
                },
                {
                  key: "first",
                  header: "First joins",
                  align: "end",
                  cell: (row) => formatInt(row.firstJoins),
                },
                {
                  key: "bounces",
                  header: "Refused",
                  align: "end",
                  cell: (row) => formatInt(row.bounces),
                },
              ]}
            />
            <div className="serverActions">
              <button
                type="button"
                className="statsButton"
                onClick={() => {
                  downloadCsv(`joins-${from}`, [
                    ["address", "joins", "first_joins", "refused"],
                    ...sources.map((row) => [
                      row.address,
                      row.sessions,
                      row.firstJoins,
                      row.bounces,
                    ]),
                  ]);
                }}
              >
                Download CSV
              </button>
            </div>
          </Panel>
        );
      }}
    </QueryRegion>
  );
}
