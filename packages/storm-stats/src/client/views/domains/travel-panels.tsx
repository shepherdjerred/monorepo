import {
  PROTECTION_DENIALS_API_PATH,
  WORLD_CHANGES_API_PATH,
} from "@shepherdjerred/storm-stats/shared/routes.ts";
import {
  ProtectionDenialsResponseSchema,
  WorldChangesResponseSchema,
  type ProtectionDenialsResponse,
  type TravelWindow,
  type WorldChangesResponse,
} from "@shepherdjerred/storm-stats/shared/travel-contract.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatInt,
  formatTitleIdentifier,
  formatWorldLabel,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import { ResponsiveTable } from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";

/** Rows shown per table; the API returns up to 100. */
const TOP_ROWS = 10;

function windowedUrl(path: string, window: TravelWindow): string {
  return `${path}?window=${encodeURIComponent(window)}`;
}

/**
 * World travel and protection refusals for the selected window. Each panel
 * loads on its own so one failing endpoint never hides the other.
 */
export function TravelPanels({
  window,
  windowLabel,
}: {
  readonly window: TravelWindow;
  readonly windowLabel: string;
}) {
  const travel = useApiQuery(
    windowedUrl(WORLD_CHANGES_API_PATH, window),
    WorldChangesResponseSchema,
    "public",
    { keepPreviousData: true },
  );
  const protection = useApiQuery(
    windowedUrl(PROTECTION_DENIALS_API_PATH, window),
    ProtectionDenialsResponseSchema,
    "public",
    { keepPreviousData: true },
  );
  return (
    <div className="grid-2">
      <section className="panel" aria-labelledby="world-travel-heading">
        <div className="panel-header">
          <h2 id="world-travel-heading">World Travel ({windowLabel})</h2>
          <span className="panel-subtitle">
            Completed world changes by route and cause
          </span>
        </div>
        {renderQueryGate(travel, "Loading world travel…", (data, view) => (
          <div className={view.stale ? "query-results-stale" : undefined}>
            <WorldTravelContent data={data} />
          </div>
        ))}
      </section>
      <section className="panel" aria-labelledby="protection-heading">
        <div className="panel-header">
          <h2 id="protection-heading">Protection ({windowLabel})</h2>
          <span className="panel-subtitle">
            Actions refused by claims, regions, PvP and locks
          </span>
        </div>
        {renderQueryGate(
          protection,
          "Loading protection refusals…",
          (data, view) => (
            <div className={view.stale ? "query-results-stale" : undefined}>
              <ProtectionContent data={data} />
            </div>
          ),
        )}
      </section>
    </div>
  );
}

function WorldTravelContent({ data }: { readonly data: WorldChangesResponse }) {
  const flagged = data.anomalies.filter((item) => item.count > 0);
  return (
    <div className="stack-lg">
      <p className="panel-subtitle">
        <strong>{formatCount(data.totalChanges, "world change")}</strong> by{" "}
        {formatCount(data.uniquePlayers, "player")} ·{" "}
        <strong>{formatInt(data.unexpectedChanges)}</strong> unexpected
        {flagged.length > 0
          ? ` (${flagged
              .map(
                (item) =>
                  `${formatTitleIdentifier(item.anomaly)}: ${formatInt(item.count)}`,
              )
              .join(", ")})`
          : ""}
      </p>
      {data.routes.length === 0 ? (
        <p className="panel-subtitle">No world changes in this window.</p>
      ) : (
        <ResponsiveTable caption="Most common world changes" compact>
          <thead>
            <tr>
              <th scope="col">From → To</th>
              <th scope="col">How</th>
              <th scope="col" className="num-col">
                Changes
              </th>
              <th scope="col" className="num-col">
                Unexpected
              </th>
            </tr>
          </thead>
          <tbody>
            {data.routes.slice(0, TOP_ROWS).map((row) => (
              <tr
                key={`${row.fromWorld}-${row.toWorld}-${row.cause}-${row.route ?? ""}`}
              >
                <th scope="row">
                  {formatWorldLabel(row.fromWorld)} →{" "}
                  {formatWorldLabel(row.toWorld)}
                </th>
                <td data-label="How">
                  {formatTitleIdentifier(row.route ?? row.cause)}
                </td>
                <td data-label="Changes" className="num-col">
                  {formatInt(row.changes)}
                </td>
                <td data-label="Unexpected" className="num-col">
                  {formatInt(row.unexpected)}
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    </div>
  );
}

function ProtectionContent({
  data,
}: {
  readonly data: ProtectionDenialsResponse;
}) {
  return (
    <div className="stack-lg">
      <p className="panel-subtitle">
        <strong>{formatCount(data.totalDenials, "refused action")}</strong>
        {data.byLand.length > 0
          ? ` · ${data.byLand
              .map(
                (item) =>
                  `${formatTitleIdentifier(item.land)}: ${formatInt(item.count)}`,
              )
              .join(", ")}`
          : ""}
      </p>
      {data.breakdown.length === 0 ? (
        <p className="panel-subtitle">No refused actions in this window.</p>
      ) : (
        <ResponsiveTable caption="Most common refused actions" compact>
          <thead>
            <tr>
              <th scope="col">Action</th>
              <th scope="col">Reason</th>
              <th scope="col">Land</th>
              <th scope="col" className="num-col">
                Refusals
              </th>
            </tr>
          </thead>
          <tbody>
            {data.breakdown.slice(0, TOP_ROWS).map((row) => (
              <tr key={`${row.action}-${row.reason}-${row.land}`}>
                <th scope="row">{formatTitleIdentifier(row.action)}</th>
                <td data-label="Reason">{formatTitleIdentifier(row.reason)}</td>
                <td data-label="Land">{formatTitleIdentifier(row.land)}</td>
                <td data-label="Refusals" className="num-col">
                  {formatInt(row.count)}
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    </div>
  );
}
