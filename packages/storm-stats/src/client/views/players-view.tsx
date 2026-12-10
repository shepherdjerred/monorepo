import { useState, type SubmitEvent } from "react";
import { PageHeader } from "@shepherdjerred/storm-stats/client/components/page-header.tsx";
import { RotateCcw, Search } from "lucide-react";
import {
  ActivityGroupSchema,
  PlatformSchema,
  PlayerSortFieldSchema,
  PlayersDirectoryResponseSchema,
  type PlayerSortField,
  type ViewerRole,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  buildPlayersApiUrl,
  useApiQuery,
} from "@shepherdjerred/storm-stats/client/api.ts";
import {
  activityGroupLabel,
  formatCount,
  formatInt,
  formatPlatform,
} from "@shepherdjerred/storm-stats/client/format.ts";
import { useAnnounce } from "@shepherdjerred/storm-stats/client/live-announcer.tsx";
import {
  buildRouteHref,
  DEFAULT_PLAYERS_QUERY,
  navigate,
  type PlayersRouteQuery,
} from "@shepherdjerred/storm-stats/client/router.ts";
import {
  formatSortAnnouncement,
  type SortDirection,
} from "@shepherdjerred/storm-stats/client/sort.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import { StatsGlossary } from "@shepherdjerred/storm-stats/client/components/glossary.tsx";
import { PlayersDirectoryTable } from "@shepherdjerred/storm-stats/client/views/players-directory-table.tsx";
import { PlayersPagination } from "@shepherdjerred/storm-stats/client/views/players-pagination.tsx";
import "@shepherdjerred/storm-stats/client/styles/players.css";

const TOOLBAR_SORT_OPTIONS: readonly {
  readonly value: PlayerSortField;
  readonly label: string;
}[] = [
  { value: "activePlaytime", label: "Active Playtime" },
  { value: "connectedPlaytime", label: "Connected Playtime" },
  { value: "activityIndex", label: "Activity Index" },
  { value: "sessions", label: "Sessions" },
  { value: "crystals", label: "Crystals" },
  { value: "powerLevel", label: "Skill Power" },
  { value: "pvpKills", label: "PvP Kills" },
  { value: "advancements", label: "Advancements" },
  { value: "rwfWins", label: "RWF Wins" },
  { value: "questPoints", label: "Quest Points" },
  { value: "blocksMined", label: "Blocks Mined" },
  { value: "lastSeen", label: "Last Seen" },
  { value: "firstSeen", label: "First Seen" },
  { value: "name", label: "Name (A–Z)" },
];

const EXTRA_SORT_LABELS: Readonly<Partial<Record<PlayerSortField, string>>> = {
  advancements: "Advancements",
  rwfWins: "RWF Wins",
  questPoints: "Quest Points",
  blocksMined: "Blocks Mined",
  firstSeen: "First Seen",
};

function computeNextSortDir(
  currentSort: PlayerSortField,
  currentDir: "asc" | "desc",
  clickedField: PlayerSortField,
): "asc" | "desc" {
  if (currentSort === clickedField) {
    return currentDir === "asc" ? "desc" : "asc";
  }
  return clickedField === "name" ? "asc" : "desc";
}

export function PlayersView({
  queryParams,
  viewerRole,
}: {
  readonly queryParams: PlayersRouteQuery;
  readonly viewerRole: ViewerRole;
}) {
  const apiUrl = buildPlayersApiUrl(queryParams);
  const query = useApiQuery(
    apiUrl,
    PlayersDirectoryResponseSchema,
    viewerRole === "staff" ? "staff" : "public",
    { keepPreviousData: true },
  );
  const announce = useAnnounce();

  function handleServerSort(field: PlayerSortField, label: string): void {
    const nextDir = computeNextSortDir(
      queryParams.sort,
      queryParams.dir,
      field,
    );
    const nextQuery: PlayersRouteQuery = {
      ...queryParams,
      sort: field,
      dir: nextDir,
      page: 1,
    };
    navigate(buildRouteHref({ kind: "players", query: nextQuery }), {
      preserveScroll: true,
    });
    const spokenDirection: SortDirection =
      nextDir === "asc" ? "ascending" : "descending";
    const rowCount =
      query.state.status === "done" || query.state.status === "degraded"
        ? query.state.data.items.length
        : 0;
    announce(formatSortAnnouncement(label, spokenDirection, rowCount));
  }

  function sortDirectionFor(field: PlayerSortField): SortDirection | undefined {
    if (queryParams.sort !== field) {
      return undefined;
    }
    return queryParams.dir === "asc" ? "ascending" : "descending";
  }

  const formKey = `${queryParams.q}|${queryParams.group}|${queryParams.platform}|${queryParams.sort}|${String(queryParams.pageSize)}`;
  const extraSortLabel = EXTRA_SORT_LABELS[queryParams.sort];

  return (
    <div className="stack-lg players-page">
      <PageHeader>
        <div>
          <h1 id="page-heading" tabIndex={-1}>
            Players
          </h1>
          <p className="page-subtitle">
            Every Java and Bedrock player who has joined The Storm.
          </p>
          <StatsGlossary showSkillPower />
        </div>
      </PageHeader>

      <PlayersFilterBar key={formKey} initial={queryParams} />

      {renderQueryGate(query, "Loading players…", (data, { stale }) => {
        const totalPages = Math.max(1, Math.ceil(data.total / data.pageSize));
        const startIdx =
          data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1;
        const endIdx = Math.min(data.total, data.page * data.pageSize);
        const noun = data.total === 1 ? "player" : "players";

        return (
          <section
            className={
              stale
                ? "panel players-results query-results-stale"
                : "panel players-results"
            }
            aria-labelledby="players-results-heading"
            aria-busy={stale}
          >
            <div className="panel-header">
              <h2 id="players-results-heading">
                {formatCount(data.total, "player")}
                {extraSortLabel === undefined ? null : (
                  <span className="panel-subtitle">
                    {" "}
                    · Sorted by {extraSortLabel}
                  </span>
                )}
              </h2>
              {totalPages > 1 ? (
                <PlayersPagination
                  label="Pagination, top"
                  page={data.page}
                  totalPages={totalPages}
                  queryParams={queryParams}
                />
              ) : null}
            </div>

            {data.items.length === 0 ? (
              <PlayersEmptyState query={queryParams} />
            ) : (
              <PlayersDirectoryTable
                rows={data.items}
                caption={`Players directory (${formatInt(data.total)} total)`}
                isStaff={viewerRole === "staff"}
                directionFor={sortDirectionFor}
                onSort={handleServerSort}
              />
            )}

            {data.total > 0 ? (
              <div className="players-results-bar players-results-bar-bottom">
                <p className="players-range">
                  Showing <strong>{formatInt(startIdx)}</strong>–
                  <strong>{formatInt(endIdx)}</strong> of{" "}
                  <strong>{formatInt(data.total)}</strong> {noun}
                </p>
                <PlayersPagination
                  label="Pagination"
                  page={data.page}
                  totalPages={totalPages}
                  queryParams={queryParams}
                />
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

function PlayersFilterBar({
  initial,
}: {
  readonly initial: PlayersRouteQuery;
}) {
  const [q, setQ] = useState(initial.q);
  const [group, setGroup] = useState<PlayersRouteQuery["group"]>(initial.group);
  const [platform, setPlatform] = useState<PlayersRouteQuery["platform"]>(
    initial.platform,
  );
  const [sort, setSort] = useState<PlayerSortField>(initial.sort);
  const [pageSize, setPageSize] = useState(initial.pageSize);
  const announce = useAnnounce();

  function handleSubmit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const nextDir =
      sort === initial.sort ? initial.dir : sort === "name" ? "asc" : "desc";
    const next: PlayersRouteQuery = {
      ...initial,
      q: q.trim(),
      group,
      platform,
      sort,
      dir: nextDir,
      pageSize,
      page: 1,
    };
    navigate(buildRouteHref({ kind: "players", query: next }));
    announce("Updated player directory filters.");
  }

  function handleReset(): void {
    setQ("");
    setGroup("all");
    setPlatform("all");
    setSort(DEFAULT_PLAYERS_QUERY.sort);
    setPageSize(25);
    navigate(buildRouteHref({ kind: "players", query: DEFAULT_PLAYERS_QUERY }));
    announce("Reset player directory filters.");
  }

  return (
    <search aria-label="Filter players" className="players-toolbar">
      <form
        method="GET"
        action="/players"
        className="filter-form players-filter"
        onSubmit={handleSubmit}
      >
        <div className="field players-field-search">
          <label htmlFor="players-search-q">Player Name or UUID</label>
          <input
            id="players-search-q"
            name="q"
            type="search"
            value={q}
            placeholder="e.g. Notch or 069a79f4-..."
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(event) => {
              setQ(event.target.value);
            }}
          />
        </div>

        <div className="field players-field-select">
          <label htmlFor="players-filter-group">Activity Group</label>
          <select
            id="players-filter-group"
            name="group"
            value={group}
            onChange={(event) => {
              const parsed = ActivityGroupSchema.safeParse(event.target.value);
              setGroup(parsed.success ? parsed.data : "all");
            }}
          >
            <option value="all">All Groups</option>
            <option value="regular">Regular</option>
            <option value="active">Active</option>
            <option value="irregular">Irregular</option>
            <option value="inactive">Inactive</option>
          </select>
        </div>

        <div className="field players-field-select">
          <label htmlFor="players-filter-platform">Platform</label>
          <select
            id="players-filter-platform"
            name="platform"
            value={platform}
            onChange={(event) => {
              const parsed = PlatformSchema.safeParse(event.target.value);
              setPlatform(parsed.success ? parsed.data : "all");
            }}
          >
            <option value="all">All Platforms</option>
            <option value="java">Java Edition</option>
            <option value="bedrock">Bedrock (Geyser)</option>
          </select>
        </div>

        <div className="field players-field-select">
          <label htmlFor="players-filter-sort">Sort By</label>
          <select
            id="players-filter-sort"
            name="sort"
            value={sort}
            onChange={(event) => {
              const parsed = PlayerSortFieldSchema.safeParse(
                event.target.value,
              );
              if (!parsed.success) {
                return;
              }
              const nextSort = parsed.data;
              setSort(nextSort);
              const nextQuery: PlayersRouteQuery = {
                ...initial,
                q: q.trim(),
                group,
                platform,
                sort: nextSort,
                dir: nextSort === "name" ? "asc" : "desc",
                pageSize,
                page: 1,
              };
              navigate(buildRouteHref({ kind: "players", query: nextQuery }), {
                preserveScroll: true,
              });
            }}
          >
            {TOOLBAR_SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div className="field players-field-size">
          <label htmlFor="players-filter-size">Per Page</label>
          <select
            id="players-filter-size"
            name="pageSize"
            value={String(pageSize)}
            onChange={(event) => {
              setPageSize(Number.parseInt(event.target.value, 10) || 25);
            }}
          >
            <option value="25">25 rows</option>
            <option value="50">50 rows</option>
            <option value="100">100 rows</option>
          </select>
        </div>

        <div className="form-actions players-filter-actions">
          <button type="submit" className="btn btn-primary">
            <Search size={16} aria-hidden="true" />
            <span>Search</span>
          </button>
          <button type="button" className="btn" onClick={handleReset}>
            <RotateCcw size={16} aria-hidden="true" />
            <span>Reset</span>
          </button>
        </div>
      </form>
    </search>
  );
}

function activeFilterLabels(query: PlayersRouteQuery): readonly string[] {
  const labels: string[] = [];
  if (query.q.length > 0) {
    labels.push(`Name or UUID “${query.q}”`);
  }
  if (query.group !== "all") {
    labels.push(`Activity group: ${activityGroupLabel(query.group)}`);
  }
  if (query.platform !== "all") {
    labels.push(`Platform: ${formatPlatform(query.platform)}`);
  }
  return labels;
}

function PlayersEmptyState({ query }: { readonly query: PlayersRouteQuery }) {
  const filters = activeFilterLabels(query);
  if (filters.length === 0) {
    return (
      <p className="block-message players-empty">
        No players have joined The Storm yet.
      </p>
    );
  }
  return (
    <div className="block-message players-empty">
      <p>No players match these filters:</p>
      <ul className="players-empty-filters">
        {filters.map((label) => (
          <li key={label}>{label}</li>
        ))}
      </ul>
      <p>
        <SpaLink href="/players" className="btn">
          Clear filters
        </SpaLink>
      </p>
    </div>
  );
}
