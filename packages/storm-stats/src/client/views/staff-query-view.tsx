import { useState, type SubmitEvent } from "react";
import { Filter, RotateCcw, Search, Users } from "lucide-react";
import {
  ACTIVITY_GROUPS,
  type ActivityGroup,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  StaffQueryResponseSchema,
  type StaffQueryResponse,
} from "@shepherdjerred/storm-stats/shared/staff-contract.ts";
import { buildStaffQueryApiUrl } from "@shepherdjerred/storm-stats/client/api-urls.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  activityGroupLabel,
  formatCount,
  formatHours,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { useAnnounce } from "@shepherdjerred/storm-stats/client/live-announcer.tsx";
import {
  buildRouteHref,
  navigate,
} from "@shepherdjerred/storm-stats/client/router.ts";
import {
  DEFAULT_STAFF_QUERY_FILTERS,
  type StaffQueryFilters,
} from "@shepherdjerred/storm-stats/client/router-staff-query.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import { useClientTableSort } from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import {
  DIRECTORY_ROW_ACCESSORS,
  DIRECTORY_ROW_LABELS,
  PlayersDirectoryTable,
} from "./players-directory-table.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/client/components/page-header.tsx";

export function StaffQueryView({
  filters,
}: {
  readonly filters: StaffQueryFilters;
}) {
  const apiUrl = buildStaffQueryApiUrl(filters);
  const query = useApiQuery(apiUrl, StaffQueryResponseSchema, "staff", {
    keepPreviousData: true,
  });

  return (
    <div className="stack-lg">
      <PageHeader>
        <div>
          <h1 id="page-heading" tabIndex={-1}>
            Player Query Builder
          </h1>
          <p className="page-subtitle">
            Slice cohorts by registration window, playtime bounds, Activity
            Index, platform, town, join address, GeoIP country, and bounce
            history.
          </p>
        </div>
        <span className="staff-badge">
          <Filter size={14} aria-hidden="true" />
          <span>Staff · Tailnet</span>
        </span>
      </PageHeader>

      <QueryBuilderForm key={apiUrl} initial={filters} />

      {renderQueryGate(query, "Running staff cohort query…", (data, view) => (
        <StaffQueryResults data={data} stale={view.stale} />
      ))}
    </div>
  );
}

function QueryBuilderForm({
  initial,
}: {
  readonly initial: StaffQueryFilters;
}) {
  const [draft, setDraft] = useState<StaffQueryFilters>(initial);
  const announce = useAnnounce();

  function toggleActivityGroup(group: ActivityGroup): void {
    setDraft((prev) => {
      const exists = prev.activityGroups.includes(group);
      return {
        ...prev,
        activityGroups: exists
          ? prev.activityGroups.filter((item) => item !== group)
          : [...prev.activityGroups, group],
      };
    });
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    navigate(buildRouteHref({ kind: "staff-query", filters: draft }));
    announce("Executed staff player cohort query.");
  }

  function handleReset(): void {
    const filters = DEFAULT_STAFF_QUERY_FILTERS;
    setDraft(filters);
    navigate(buildRouteHref({ kind: "staff-query", filters }));
    announce("Reset staff query builder filters.");
  }

  return (
    <search>
      <form
        method="GET"
        action="/staff/query"
        className="query-builder-form"
        onSubmit={handleSubmit}
      >
        <fieldset className="filter-fieldset">
          <legend>Registration &amp; Last Seen Window</legend>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="sq-reg-after">Registered After</label>
              <input
                id="sq-reg-after"
                name="registeredAfter"
                type="date"
                value={draft.registeredAfter}
                onChange={(event) => {
                  setDraft({ ...draft, registeredAfter: event.target.value });
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="sq-reg-before">Registered Before</label>
              <input
                id="sq-reg-before"
                name="registeredBefore"
                type="date"
                value={draft.registeredBefore}
                onChange={(event) => {
                  setDraft({ ...draft, registeredBefore: event.target.value });
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="sq-seen-after">Last Seen After</label>
              <input
                id="sq-seen-after"
                name="lastSeenAfter"
                type="date"
                value={draft.lastSeenAfter}
                onChange={(event) => {
                  setDraft({ ...draft, lastSeenAfter: event.target.value });
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="sq-seen-before">Last Seen Before</label>
              <input
                id="sq-seen-before"
                name="lastSeenBefore"
                type="date"
                value={draft.lastSeenBefore}
                onChange={(event) => {
                  setDraft({ ...draft, lastSeenBefore: event.target.value });
                }}
              />
            </div>
          </div>
        </fieldset>

        <div className="grid-2">
          <fieldset className="filter-fieldset">
            <legend>Activity Index Groups</legend>
            <div className="choice-row">
              {ACTIVITY_GROUPS.map((group) => {
                const inputId = `sq-group-${group}`;
                const checked = draft.activityGroups.includes(group);
                return (
                  <div key={group} className="choice-item">
                    <input
                      id={inputId}
                      type="checkbox"
                      name="activityGroups"
                      value={group}
                      checked={checked}
                      onChange={() => {
                        toggleActivityGroup(group);
                      }}
                    />
                    <label htmlFor={inputId}>{activityGroupLabel(group)}</label>
                  </div>
                );
              })}
            </div>
          </fieldset>

          <fieldset className="filter-fieldset">
            <legend>Client Platform</legend>
            <div className="choice-row">
              {(
                [
                  ["all", "All Platforms"],
                  ["java", "Java Edition"],
                  ["bedrock", "Bedrock (Geyser)"],
                ] as const
              ).map(([val, label]) => {
                const inputId = `sq-platform-${val}`;
                return (
                  <div key={val} className="choice-item">
                    <input
                      id={inputId}
                      type="radio"
                      name="platform"
                      value={val}
                      checked={draft.platform === val}
                      onChange={() => {
                        setDraft({ ...draft, platform: val });
                      }}
                    />
                    <label htmlFor={inputId}>{label}</label>
                  </div>
                );
              })}
            </div>
          </fieldset>
        </div>

        <fieldset className="filter-fieldset">
          <legend>Playtime, Ranks, Towns &amp; Network Attributes</legend>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="sq-min-hours">Min Active Hours</label>
              <input
                id="sq-min-hours"
                name="minPlaytimeHours"
                type="text"
                inputMode="decimal"
                placeholder="e.g. 5"
                value={draft.minPlaytimeHours}
                onChange={(event) => {
                  setDraft({ ...draft, minPlaytimeHours: event.target.value });
                }}
              />
            </div>

            <div className="field">
              <label htmlFor="sq-max-hours">Max Active Hours</label>
              <input
                id="sq-max-hours"
                name="maxPlaytimeHours"
                type="text"
                inputMode="decimal"
                placeholder="e.g. 250"
                value={draft.maxPlaytimeHours}
                onChange={(event) => {
                  setDraft({ ...draft, maxPlaytimeHours: event.target.value });
                }}
              />
            </div>

            <div className="field">
              <label htmlFor="sq-rank">Primary Group (LuckPerms)</label>
              <input
                id="sq-rank"
                name="primaryGroup"
                type="text"
                placeholder="e.g. default, builder"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draft.primaryGroup}
                onChange={(event) => {
                  setDraft({ ...draft, primaryGroup: event.target.value });
                }}
              />
            </div>

            <div className="field">
              <label htmlFor="sq-town">Town Name</label>
              <input
                id="sq-town"
                name="town"
                type="text"
                placeholder="e.g. Altaria"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draft.town}
                onChange={(event) => {
                  setDraft({ ...draft, town: event.target.value });
                }}
              />
            </div>

            <div className="field">
              <label htmlFor="sq-join-addr">Join Address</label>
              <input
                id="sq-join-addr"
                name="joinAddress"
                type="text"
                placeholder="e.g. ts-mc.net"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draft.joinAddress}
                onChange={(event) => {
                  setDraft({ ...draft, joinAddress: event.target.value });
                }}
              />
            </div>

            <div className="field">
              <label htmlFor="sq-country">Country Code (ISO-2)</label>
              <input
                id="sq-country"
                name="countryCode"
                type="text"
                maxLength={2}
                placeholder="e.g. US"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draft.countryCode}
                onChange={(event) => {
                  setDraft({
                    ...draft,
                    countryCode: event.target.value.toUpperCase(),
                  });
                }}
              />
            </div>
          </div>

          <div className="choice-row" style={{ marginBlockStart: "0.75rem" }}>
            <div className="choice-item">
              <input
                id="sq-has-bounce"
                type="checkbox"
                name="hasBounce"
                value="true"
                checked={draft.hasBounce}
                onChange={(event) => {
                  setDraft({ ...draft, hasBounce: event.target.checked });
                }}
              />
              <label htmlFor="sq-has-bounce">
                Only players with at least one connection bounce
              </label>
            </div>
          </div>
        </fieldset>

        <div className="form-actions">
          <button type="submit" className="btn btn-primary">
            <Search size={16} aria-hidden="true" />
            <span>Run Player Query</span>
          </button>
          <button type="button" className="btn" onClick={handleReset}>
            <RotateCcw size={16} aria-hidden="true" />
            <span>Reset Filters</span>
          </button>
        </div>
      </form>
    </search>
  );
}

function StaffQueryResults({
  data,
  stale,
}: {
  readonly data: StaffQueryResponse;
  readonly stale: boolean;
}) {
  const { summary } = data;
  const { sortedRows, toggleColumn, directionFor } = useClientTableSort({
    rows: data.players,
    initial: { column: "activePlaytime", direction: "descending" },
    accessors: DIRECTORY_ROW_ACCESSORS,
    labels: DIRECTORY_ROW_LABELS,
  });

  return (
    <div
      className={stale ? "stack-lg query-results-stale" : "stack-lg"}
      aria-busy={stale}
    >
      <section aria-label="Matched cohort summary" className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">
            <span>Matched Players</span>
            <Users size={16} aria-hidden="true" />
          </div>
          <div className="kpi-value">{formatInt(summary.matchedPlayers)}</div>
          <div className="kpi-detail">
            {formatCount(summary.totalSessions, "total session")}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Active &amp; Mean Playtime</span>
          </div>
          <div className="kpi-value">
            {formatHours(summary.totalActiveHours)}
          </div>
          <div className="kpi-detail">
            Mean: <strong>{formatHours(summary.meanActiveHours)}</strong> ·
            Connected: {formatHours(summary.totalConnectedHours)}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Activity Group Split</span>
          </div>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "0.35rem",
              marginBlockStart: "0.2rem",
            }}
          >
            <span className="pill pill-group pill-regular">
              Reg {formatInt(summary.regularCount)}
            </span>
            <span className="pill pill-group pill-active">
              Act {formatInt(summary.activeCount)}
            </span>
            <span className="pill pill-group pill-irregular">
              Irr {formatInt(summary.irregularCount)}
            </span>
            <span className="pill pill-group pill-inactive">
              Inact {formatInt(summary.inactiveCount)}
            </span>
          </div>
        </div>
      </section>

      <section className="panel" aria-labelledby="staff-query-cohort-heading">
        <div className="panel-header">
          <h2 id="staff-query-cohort-heading">Matched Query Cohort</h2>
          <span className="panel-subtitle">
            {formatCount(summary.matchedPlayers, "player")}
          </span>
        </div>
        {sortedRows.length === 0 ? (
          <p className="panel-subtitle">
            No players match the current query builder filters.
          </p>
        ) : (
          <PlayersDirectoryTable
            rows={sortedRows}
            caption={`Matched query cohort (${formatCount(summary.matchedPlayers, "player")})`}
            isStaff
            cohort
            directionFor={directionFor}
            onSort={(field) => {
              toggleColumn(field);
            }}
          />
        )}
      </section>
    </div>
  );
}
