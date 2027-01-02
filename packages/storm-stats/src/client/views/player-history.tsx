import type { SubmitEvent } from "react";
import {
  GAME_MODES,
  PLATFORMS,
  WORLD_BUCKETS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  HISTORY_PAGE_SIZE,
  PlayerHistoryFiltersSchema,
  PlayerHistoryResponseSchema,
  type PlayerHistoryFilters,
  type PlayerHistoryResponse,
} from "@shepherdjerred/storm-stats/shared/player-history.ts";
import { buildPlayerApiUrl } from "@shepherdjerred/storm-stats/client/api-urls.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import { SessionsAccordion } from "@shepherdjerred/storm-stats/client/components/sessions-accordion.tsx";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import {
  formatCount,
  formatDurationMs,
  formatInt,
  formatModeLabel,
  formatPlatform,
  formatWorldLabel,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import {
  navigate,
  playerProfilePath,
} from "@shepherdjerred/storm-stats/client/router.ts";
import { kv, KvPanel, PanelFrame } from "./player-profile-panels.tsx";
import { PlayerPages } from "./players-pagination.tsx";
import "@shepherdjerred/storm-stats/client/styles/players.css";

const SORT_NAMES: Record<PlayerHistoryFilters["sort"], string> = {
  newest: "Newest first",
  oldest: "Oldest first",
  active: "Most active time",
  pvp: "Most PvP kills",
  mobs: "Most mob kills",
};

function submit(event: SubmitEvent<HTMLFormElement>) {
  event.preventDefault();
  const next = new URLSearchParams({ tab: "history" });
  for (const [key, value] of new FormData(event.currentTarget)) {
    if (typeof value === "string" && value !== "") next.set(key, value);
  }
  navigate(`${globalThis.location.pathname}?${next.toString()}`);
}

function HistoryFilters({ params }: { readonly params: URLSearchParams }) {
  return (
    <search aria-label="Filter sessions">
      <form
        className="filter-form players-filter"
        method="get"
        onSubmit={submit}
      >
        <input type="hidden" name="tab" value="history" />
        <div className="field">
          <label htmlFor="history-from">From</label>
          <input
            type="date"
            name="from"
            id="history-from"
            defaultValue={params.get("from") ?? ""}
          />
        </div>
        <div className="field">
          <label htmlFor="history-to">Through</label>
          <input
            type="date"
            name="to"
            id="history-to"
            defaultValue={params.get("to") ?? ""}
          />
        </div>
        <div className="field">
          <label htmlFor="history-world">World visited</label>
          <select
            id="history-world"
            name="world"
            defaultValue={params.get("world") ?? ""}
          >
            <option value="">Any world</option>
            {WORLD_BUCKETS.map((world) => (
              <option key={world} value={world}>
                {formatWorldLabel(world)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="history-mode">Game mode</label>
          <select
            id="history-mode"
            name="mode"
            defaultValue={params.get("mode") ?? ""}
          >
            <option value="">Any mode</option>
            {GAME_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {formatModeLabel(mode)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="history-platform">Platform</label>
          <select
            id="history-platform"
            name="platform"
            defaultValue={params.get("platform") ?? ""}
          >
            <option value="">Any platform</option>
            {PLATFORMS.map((platform) => (
              <option key={platform} value={platform}>
                {formatPlatform(platform)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="history-order">Sort by</label>
          <select
            id="history-order"
            name="sort"
            defaultValue={params.get("sort") ?? "newest"}
          >
            {Object.entries(SORT_NAMES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="form-actions">
          <button className="btn btn-primary" type="submit">
            Apply
          </button>
          <button
            className="btn"
            type="reset"
            onClick={() => {
              navigate(`${globalThis.location.pathname}?tab=history`);
            }}
          >
            Reset
          </button>
        </div>
      </form>
    </search>
  );
}

function SessionResults({
  data,
  params,
  path,
}: {
  readonly data: PlayerHistoryResponse;
  readonly params: URLSearchParams;
  readonly path: string;
}) {
  const pages = Math.ceil(data.total / HISTORY_PAGE_SIZE);
  function href(page: number, sort?: PlayerHistoryFilters["sort"]) {
    const next = new URLSearchParams(params);
    next.set("page", String(page));
    if (sort !== undefined) next.set("sort", sort);
    return `${path}&${next.toString()}`;
  }
  const { bestActiveMs, bestMobKills, bestPvpKills } = data;
  if (bestActiveMs === null || bestMobKills === null || bestPvpKills === null) {
    return (
      <p role="status">
        No sessions match these filters.{" "}
        <SpaLink href={path}>Show all sessions</SpaLink>
      </p>
    );
  }
  const pageLinks =
    pages > 1 ? (
      <PlayerPages
        label="Session pages"
        page={data.page}
        totalPages={pages}
        hrefFor={href}
      />
    ) : null;
  return (
    <>
      <KvPanel
        title="Personal bests"
        subtitle="Best single session in these results. Select a record to see the session."
        items={[
          kv(
            "Active time",
            <SpaLink href={href(1, "active")}>
              {formatDurationMs(bestActiveMs)}
            </SpaLink>,
          ),
          kv(
            "PvP kills",
            <SpaLink href={href(1, "pvp")}>{formatInt(bestPvpKills)}</SpaLink>,
          ),
          kv(
            "Mob kills",
            <SpaLink href={href(1, "mobs")}>{formatInt(bestMobKills)}</SpaLink>,
          ),
        ]}
      />
      <PanelFrame
        title="Matching sessions"
        subtitle={
          <span role="status">
            {formatCount(data.total, "session")} · Page {formatInt(data.page)}{" "}
            of {formatInt(pages)}
          </span>
        }
      >
        {pageLinks}
        <SessionsAccordion
          sessions={data.sessions}
          showPlayerIdentity={false}
        />
        {pageLinks}
      </PanelFrame>
    </>
  );
}

export function PlayerHistory({ uuid }: { readonly uuid: string }) {
  const path =
    "location" in globalThis
      ? `${globalThis.location.pathname}?tab=history`
      : playerProfilePath(uuid, "history");
  const params = new URLSearchParams(
    "location" in globalThis ? globalThis.location.search : "",
  );
  params.delete("tab");
  const parsed = PlayerHistoryFiltersSchema.safeParse(
    Object.fromEntries(params),
  );
  const query = useApiQuery(
    parsed.success
      ? `${buildPlayerApiUrl(uuid)}/history?${params.toString()}`
      : null,
    PlayerHistoryResponseSchema,
  );
  return (
    <div className="stack-lg players-page">
      <PanelFrame
        title="Session history"
        subtitle="Filter by session start date in Pacific time, including both dates. World and mode match any visit. Rows show the primary world and mode."
      >
        <HistoryFilters key={params.toString()} params={params} />
        {parsed.success ? null : (
          <p role="alert">
            Check the filters and make sure the start date is on or before the
            end date. <SpaLink href={path}>Clear filters</SpaLink>
          </p>
        )}
      </PanelFrame>
      {parsed.success
        ? renderQueryGate(query, "Loading sessions…", (data) => (
            <SessionResults data={data} params={params} path={path} />
          ))
        : null}
    </div>
  );
}
