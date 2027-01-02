import type { RwfBotSnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type { ColumnAccessor } from "@shepherdjerred/storm-stats/client/sort.ts";
import {
  formatCount,
  formatDecimal,
  formatInt,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import {
  ResponsiveTable,
  SortableTh,
  useClientTableSort,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import { computeWinRate } from "./domain-shared.tsx";

const RWF_BOT_ACCESSORS: Readonly<
  Record<
    | "displayName"
    | "mu"
    | "sigma"
    | "matches"
    | "wins"
    | "winRate"
    | "kills"
    | "plants"
    | "defuses",
    ColumnAccessor<RwfBotSnapshot>
  >
> = {
  displayName: { kind: "text", getValue: (row) => row.displayName },
  mu: { kind: "number", getValue: (row) => row.mu },
  sigma: { kind: "number", getValue: (row) => row.sigma },
  matches: { kind: "number", getValue: (row) => row.matches },
  wins: { kind: "number", getValue: (row) => row.wins },
  winRate: {
    kind: "number",
    getValue: (row) => computeWinRate(row.wins, row.matches),
  },
  kills: { kind: "number", getValue: (row) => row.kills },
  plants: { kind: "number", getValue: (row) => row.plants },
  defuses: { kind: "number", getValue: (row) => row.defuses },
};

export function RwfBotsTabPanel({
  bots,
}: {
  readonly bots: readonly RwfBotSnapshot[];
}) {
  const botSort = useClientTableSort({
    rows: bots,
    initial: { column: "mu", direction: "descending" },
    accessors: RWF_BOT_ACCESSORS,
    labels: {
      displayName: "Bot",
      mu: "TrueSkill μ",
      sigma: "σ",
      matches: "Matches",
      wins: "Wins",
      winRate: "Win%",
      kills: "K / D",
      plants: "Plants",
      defuses: "Defuses",
    },
  });

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Top RWF Bot Personalities</h2>
        <span className="panel-subtitle">
          TrueSkill ratings, combat stats &amp; bomb objectives for{" "}
          {formatCount(bots.length, "bot")}
        </span>
      </div>
      {botSort.sortedRows.length === 0 ? (
        <p className="panel-subtitle">No RWF bot telemetry recorded yet.</p>
      ) : (
        <ResponsiveTable caption="RWF bot personalities TrueSkill leaderboard">
          <thead>
            <tr>
              <SortableTh label="Bot" {...botSort.headerProps("displayName")} />
              <SortableTh
                label="TrueSkill μ"
                numeric
                {...botSort.headerProps("mu")}
              />
              <SortableTh label="σ" numeric {...botSort.headerProps("sigma")} />
              <SortableTh
                label="Matches"
                numeric
                {...botSort.headerProps("matches")}
              />
              <SortableTh
                label="Wins"
                numeric
                {...botSort.headerProps("wins")}
              />
              <SortableTh
                label="Win%"
                numeric
                {...botSort.headerProps("winRate")}
              />
              <SortableTh
                label="K / D"
                numeric
                {...botSort.headerProps("kills")}
              />
              <SortableTh
                label="Plants"
                numeric
                {...botSort.headerProps("plants")}
              />
              <SortableTh
                label="Defuses"
                numeric
                {...botSort.headerProps("defuses")}
              />
            </tr>
          </thead>
          <tbody>
            {botSort.sortedRows.map((row) => (
              <tr key={row.personalityId}>
                <th scope="row">{row.displayName}</th>
                <td data-label="TrueSkill μ" className="num-col">
                  <strong>{formatDecimal(row.mu, 2)}</strong>
                </td>
                <td data-label="σ" className="num-col">
                  {formatDecimal(row.sigma, 2)}
                </td>
                <td data-label="Matches" className="num-col">
                  {formatInt(row.matches)}
                </td>
                <td data-label="Wins" className="num-col">
                  {formatInt(row.wins)}
                </td>
                <td data-label="Win%" className="num-col">
                  {formatPercent(computeWinRate(row.wins, row.matches), 1)}
                </td>
                <td data-label="K / D" className="num-col mono">
                  {formatInt(row.kills)} / {formatInt(row.deaths)}
                </td>
                <td data-label="Plants" className="num-col">
                  {formatInt(row.plants)}
                </td>
                <td data-label="Defuses" className="num-col">
                  {formatInt(row.defuses)}
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    </div>
  );
}
