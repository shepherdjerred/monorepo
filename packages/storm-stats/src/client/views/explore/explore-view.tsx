import { Filters } from "./explore-filters.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/client/components/page-header.tsx";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import { ResponsiveTable } from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import {
  formatPlatform,
  formatHours,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { playerProfilePathFor } from "@shepherdjerred/storm-stats/client/router.ts";
import {
  ExploreQuerySchema,
  ExploreResponseSchema,
  EXPLORE_PAGE_SIZE,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import { displayPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { ExploreActivity, FeatureUse } from "./explore-activity.tsx";
import { ExploreCommunity, ExploreAcquisition } from "./explore-community.tsx";
import { ExploreRetention, Milestones } from "./explore-retention.tsx";
import {
  clearSelection,
  Download,
  type ExploreProps,
  makeUpdate,
  metrics,
  windows,
} from "./explore-tools.tsx";
import "@shepherdjerred/storm-stats/client/styles/explore.css";

function Breakdown({ data, filters, update }: ExploreProps) {
  const pages = Math.ceil(data.total / EXPLORE_PAGE_SIZE);
  const { page, cohort, horizon } = filters;
  const title =
    filters.section === "activity"
      ? metrics[filters.metric] + " · " + (filters.day ?? "Full period")
      : [
          "First visits",
          cohort !== undefined && "Week of " + cohort,
          horizon && windows[horizon],
        ]
          .filter(Boolean)
          .join(" · ");
  return (
    <section className="panel">
      <div className="panel-header">
        <h2>
          {title} · {data.total} players
        </h2>
        <Download
          name={"players-" + data.current.from + "-page-" + String(page)}
          label="Page"
          rows={[
            [
              "player",
              "platform",
              "first_day",
              "active_hours",
              "connected_hours",
              "sessions",
            ],
            ...data.rows.map((p) => [
              displayPlayerName(p.name, p.uuid),
              p.platform,
              p.firstDay,
              p.activeHours,
              p.connectedHours,
              p.sessions,
            ]),
          ]}
        />
      </div>
      <div className="explore-row">
        {horizon && (
          <label>
            Visit
            <select
              value={filters.result ?? "returned"}
              onChange={(event) => {
                update({ result: event.target.value });
              }}
            >
              <option value="eligible">All eligible</option>
              <option value="returned">Returned</option>
              <option value="absent">No return recorded</option>
            </select>
          </label>
        )}
        <label>
          Sort by
          <select
            value={filters.sort}
            onChange={(event) => {
              update({ sort: event.target.value });
            }}
          >
            <option value="hours">Most active hours</option>
            <option value="sessions">Most sessions</option>
            <option value="recent">Newest players</option>
            <option value="name">Player name</option>
          </select>
        </label>
        {(filters.day !== undefined ||
          cohort !== undefined ||
          horizon !== undefined) && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              update(clearSelection);
            }}
          >
            Clear selection
          </button>
        )}
        {filters.section === "retention" && (
          <span>Hours and sessions cover the selected dates.</span>
        )}
      </div>
      {data.rows.length > 0 ? (
        <ResponsiveTable caption={title}>
          <thead>
            <tr>
              {[
                "Player",
                "Platform",
                "First seen",
                "Active",
                "Connected",
                "Sessions",
              ].map((col) => (
                <th scope="col" key={col}>
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((p) => (
              <tr key={p.uuid}>
                <th scope="row">
                  <SpaLink href={playerProfilePathFor(p.name, p.uuid)}>
                    {displayPlayerName(p.name, p.uuid)}
                  </SpaLink>
                </th>
                <td>{formatPlatform(p.platform)}</td>
                <td>{p.firstDay}</td>
                <td>
                  {p.activeHours === null ? "—" : formatHours(p.activeHours)}
                </td>
                <td>
                  {p.connectedHours === null
                    ? "—"
                    : formatHours(p.connectedHours)}
                </td>
                <td>
                  {p.sessions ?? "—"}
                  {p.sessions !== null && p.sessions > 0 && (
                    <>
                      {" · "}
                      <SpaLink
                        href={playerProfilePathFor(p.name, p.uuid, "history")}
                      >
                        History
                      </SpaLink>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      ) : (
        <p>
          No players on this page. Try a longer date range or clear a filter.
        </p>
      )}
      {(pages > 1 || page > 1) && (
        <div className="explore-row">
          <button
            type="button"
            className="btn"
            disabled={page <= 1}
            onClick={() => {
              update({ page: Math.max(1, Math.min(page - 1, pages)) });
            }}
          >
            Previous
          </button>
          <span aria-live="polite">
            Page {page} of {pages}
          </span>
          <button
            type="button"
            className="btn"
            disabled={page >= pages}
            onClick={() => {
              update({ page: page + 1 });
            }}
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
}

export function ExploreView({ search }: { search: string }) {
  const params = new URLSearchParams(search);
  const parsed = ExploreQuerySchema.safeParse(Object.fromEntries(params));
  const query = useApiQuery(
    "/api/v1/explore?" + params.toString(),
    ExploreResponseSchema,
    "public",
    { keepPreviousData: true },
  );
  return (
    <div className="stack-lg explore">
      <PageHeader>
        <div>
          <h1 id="page-heading" tabIndex={-1}>
            Explore
          </h1>
          <p className="page-subtitle">
            Compare activity, follow new players and see who comes back.
          </p>
        </div>
        {search && <SpaLink href="/explore">Reset filters</SpaLink>}
      </PageHeader>
      {renderQueryGate(query, "Loading exploration…", (data, { stale }) => {
        if (!parsed.success)
          return (
            <p>
              Invalid filters. <SpaLink href="/explore">Start over</SpaLink>
            </p>
          );
        const props = {
          data,
          filters: parsed.data,
          update: makeUpdate(search, data),
        };
        const activity = props.filters.section === "activity";
        return (
          <div className="stack-lg" aria-busy={stale} inert={stale}>
            <Filters {...props} search={search} />
            {props.filters.section === "community" ? (
              <ExploreCommunity data={data} />
            ) : props.filters.section === "acquisition" ? (
              <ExploreAcquisition data={data} />
            ) : (
              <>
                {activity ? (
                  <ExploreActivity {...props} />
                ) : (
                  <ExploreRetention {...props} />
                )}
                <Breakdown {...props} />
                <Milestones {...props} />
                <FeatureUse features={data.features} />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
