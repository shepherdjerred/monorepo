import { useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { Panel, Select } from "@shepherdjerred/storm-theme/react";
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
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatDurationMs,
  formatInt,
  formatModeLabel,
  formatPlatform,
  formatWorldLabel,
} from "@shepherdjerred/storm-stats/web/format.ts";
import { Pagination } from "@shepherdjerred/storm-stats/next/players/pagination.tsx";
import { SessionList } from "@shepherdjerred/storm-stats/next/players/recent-sessions.tsx";
import { FactsPanel } from "./parts.tsx";

const FILTERS = ["from", "to", "world", "mode", "platform", "sort", "page"];

const SORTS: Readonly<Record<PlayerHistoryFilters["sort"], string>> = {
  newest: "Newest first",
  oldest: "Oldest first",
  active: "Most time playing",
  pvp: "Most player kills",
  mobs: "Most mob kills",
};

/** The history filters of an address, leaving `?tab=` out. */
function historyParams(search: string): URLSearchParams {
  const all = new URLSearchParams(search);
  const params = new URLSearchParams();
  for (const name of FILTERS) {
    const value = all.get(name);
    if (value !== null && value !== "") params.set(name, value);
  }
  return params;
}

type Choice<Value extends string> = {
  readonly name: string;
  readonly label: string;
  /** What choosing none of them is called. */
  readonly every: string;
  readonly values: readonly Value[];
  readonly format: (value: Value) => string;
};

function Filters({
  params,
  onChange,
}: {
  readonly params: URLSearchParams;
  readonly onChange: (name: string, value: string) => void;
}) {
  const choice = <const Value extends string>({
    name,
    label,
    every,
    values,
    format,
  }: Choice<Value>) => (
    <Select<string>
      label={label}
      value={params.get(name) ?? ""}
      options={[
        { value: "", label: every },
        ...values.map((value) => ({ value, label: format(value) })),
      ]}
      onChange={(value) => {
        onChange(name, value);
      }}
    />
  );
  const day = (name: string, label: string) => (
    <label className="playersField">
      {label}
      <input
        key={params.get(name) ?? ""}
        type="date"
        defaultValue={params.get(name) ?? ""}
        onChange={(event) => {
          onChange(name, event.currentTarget.value);
        }}
      />
    </label>
  );
  return (
    <search aria-label="Filter sessions" className="profileForm">
      {day("from", "From")}
      {day("to", "Through")}
      {choice({
        name: "world",
        label: "World",
        every: "Any world",
        values: WORLD_BUCKETS,
        format: formatWorldLabel,
      })}
      {choice({
        name: "mode",
        label: "Mode",
        every: "Any mode",
        values: GAME_MODES,
        format: formatModeLabel,
      })}
      {choice({
        name: "platform",
        label: "Platform",
        every: "Any platform",
        values: PLATFORMS,
        format: (value) => formatPlatform(value),
      })}
      <Select
        label="Sort by"
        value={PlayerHistoryFiltersSchema.shape.sort.parse(
          params.get("sort") ?? undefined,
        )}
        options={PlayerHistoryFiltersSchema.shape.sort
          .unwrap()
          .options.map((value) => ({ value, label: SORTS[value] }))}
        onChange={(value) => {
          onChange("sort", value);
        }}
      />
    </search>
  );
}

function Results({
  data,
  href,
}: {
  readonly data: PlayerHistoryResponse;
  readonly href: (changes: Readonly<Record<string, string>>) => string;
}) {
  const { bestActiveMs, bestMobKills, bestPvpKills, total, page } = data;
  // When the page was opened; "3 hours ago" is measured from it.
  const [nowIso] = useState(() => new Date().toISOString());
  if (bestActiveMs === null || bestMobKills === null || bestPvpKills === null)
    return (
      <Panel>
        <p role="status">No sessions match these filters.</p>
      </Panel>
    );
  const best = (sort: PlayerHistoryFilters["sort"], value: string) => (
    <SiteLink href={href({ sort, page: "" })}>{value}</SiteLink>
  );
  const pages = Math.ceil(total / HISTORY_PAGE_SIZE);
  return (
    <>
      <FactsPanel
        title="Personal bests"
        note="Best single session in these results"
        items={[
          ["Time playing", best("active", formatDurationMs(bestActiveMs))],
          ["Player kills", best("pvp", formatInt(bestPvpKills))],
          ["Mob kills", best("mobs", formatInt(bestMobKills))],
        ]}
      />
      <Panel
        flush
        variant="minor"
        title={formatCount(total, "session")}
        note={`Page ${formatInt(page)} of ${formatInt(pages)}`}
      >
        <SessionList sessions={data.sessions} nowIso={nowIso} named={false} />
      </Panel>
      <Pagination
        page={page}
        pages={pages}
        hrefFor={(next) => href({ page: String(next) })}
      />
    </>
  );
}

export function SessionsSection({
  uuid,
  path,
}: {
  readonly uuid: string;
  readonly path: string;
}): ReactNode {
  const navigate = useNavigate();
  const search = useLocation({ select: (location) => location.searchStr });
  const params = historyParams(search);
  const parsed = PlayerHistoryFiltersSchema.safeParse(
    Object.fromEntries(params),
  );
  const href = (changes: Readonly<Record<string, string>>) => {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(changes))
      if (value === "") next.delete(name);
      else next.set(name, value);
    const rest = next.toString();
    return `${path}?tab=history${rest === "" ? "" : `&${rest}`}`;
  };
  const query = useApiQuery(
    parsed.success
      ? `/api/v1/players/${uuid}/history?${params.toString()}`
      : null,
    PlayerHistoryResponseSchema,
    "public",
    { keepPreviousData: true },
  );
  return (
    <>
      <Panel variant="minor" title="Session history">
        {parsed.success ? (
          <Filters
            params={params}
            onChange={(name, value) => {
              void navigate({
                href: href({ [name]: value, page: "" }),
                replace: true,
                resetScroll: false,
              });
            }}
          />
        ) : (
          <p role="alert">
            Those filters don’t work. The first date can’t be after the last.{" "}
            <SiteLink href={`${path}?tab=history`}>Clear filters</SiteLink>
          </p>
        )}
        {params.size > 0 && parsed.success ? (
          <SiteLink href={`${path}?tab=history`}>Show all sessions</SiteLink>
        ) : null}
        <p className="stormMuted">
          Dates are Pacific. World and mode match any part of a session.
        </p>
      </Panel>
      {parsed.success ? (
        <QueryRegion query={query} label="Loading sessions">
          {(data) => <Results data={data} href={href} />}
        </QueryRegion>
      ) : null}
    </>
  );
}
