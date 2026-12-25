import type { DoctorReport } from "@shepherdjerred/browser/fleet-contract";
import { useRouteSearch } from "@shepherdjerred/console-client";
import {
  Button,
  FigureStrip,
  SearchField,
  State,
  Tabs,
  type TabOption,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { PageHeading } from "#client/ops/ops-ui.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";

import {
  browserFleetOverviewQuery,
  browsersFleetSearch,
  closeBrowserTab,
  reapBrowserSessions,
  revokeBrowserSession,
  runBrowserDoctor,
  startBrowserProfile,
  stopBrowserProfile,
  type BrowsersFleetSearch,
  type BrowsersViewTab,
} from "./api.ts";
import {
  BrowserDoctorBanner,
  BrowserHostsSection,
  filterFleet,
} from "./fleet-hosts-section.tsx";
import {
  BrowserEventsSection,
  BrowserProfilesSection,
  BrowserSessionsSection,
  BrowserTabsSection,
} from "./fleet-sections.tsx";
import { BrowserFailuresSection } from "./failures-section.tsx";
import "./browsers.css";

const VIEW_TAB_OPTIONS: readonly TabOption<BrowsersViewTab>[] = [
  { value: "all", label: "Overview" },
  { value: "failures", label: "Failures" },
  { value: "hosts", label: "Hosts" },
  { value: "sessions", label: "Sessions" },
  { value: "tabs", label: "Tabs" },
  { value: "profiles", label: "Profiles" },
  { value: "events", label: "Events" },
];

function BrowserFleetToolbar({
  search,
  hostNames,
  pendingIds,
  onUpdateSearch,
  onDoctor,
  onReap,
}: {
  readonly search: BrowsersFleetSearch;
  readonly hostNames: readonly string[];
  readonly pendingIds: ReadonlySet<string>;
  readonly onUpdateSearch: (patch: Partial<BrowsersFleetSearch>) => void;
  readonly onDoctor: () => void;
  readonly onReap: () => void;
}): React.JSX.Element {
  const hasFilters = search.host !== undefined || search.q !== undefined;
  return (
    <div
      className="hub-browsers-toolbar"
      role="search"
      aria-label="Filter browser fleet"
    >
      <div className="hub-browsers-filters">
        <SearchField
          label="Filter browsers"
          placeholder="Filter host, session, agent, tab URL…"
          value={search.q ?? ""}
          onChange={(event) => {
            // Keep the raw text so a space can be typed; matching trims it.
            const value = event.currentTarget.value;
            onUpdateSearch({ q: value.length === 0 ? undefined : value });
          }}
        />
        <label className="hub-browsers-field">
          Host
          <select
            className="hub-browsers-select"
            aria-label="Filter by host"
            value={search.host ?? ""}
            onChange={(event) => {
              const value = event.currentTarget.value;
              onUpdateSearch({ host: value.length === 0 ? undefined : value });
            }}
          >
            <option value="">All hosts</option>
            {hostNames.map((host) => (
              <option key={host} value={host}>
                {host}
              </option>
            ))}
          </select>
        </label>
        {hasFilters ? (
          <Button
            onClick={() => {
              onUpdateSearch({ host: undefined, q: undefined });
            }}
          >
            Clear filters
          </Button>
        ) : null}
      </div>
      <div className="hub-browsers-actions">
        <Button disabled={pendingIds.has("doctor")} onClick={onDoctor}>
          {pendingIds.has("doctor") ? "Running doctor…" : "Run doctor"}
        </Button>
        <Button disabled={pendingIds.has("reap")} onClick={onReap}>
          {pendingIds.has("reap") ? "Reaping…" : "Reap idle"}
        </Button>
      </div>
    </div>
  );
}

export function BrowsersFleetPageView(): React.JSX.Element {
  const search = useRouteSearch(browsersFleetSearch);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const activeTab: BrowsersViewTab = search.tab ?? "all";

  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [doctorReport, setDoctorReport] = useState<DoctorReport | null>(null);

  const overviewQuery = useQuery(browserFleetOverviewQuery());

  function updateSearch(patch: Partial<BrowsersFleetSearch>): void {
    const next = Object.fromEntries(
      Object.entries({ ...search, ...patch }).flatMap(([key, value]) =>
        typeof value === "string" && value.length > 0 ? [[key, value]] : [],
      ),
    );
    void navigate({ to: "/browsers", search: next, replace: true });
  }

  async function runOperatorAction(
    id: string,
    action: () => Promise<string>,
  ): Promise<void> {
    setPendingIds((current) => new Set([...current, id]));
    setActionNotice(null);
    try {
      const message = await action();
      setActionNotice(message);
      await queryClient.invalidateQueries({ queryKey: ["hub-browsers"] });
    } catch (error: unknown) {
      setActionNotice(
        error instanceof Error ? error.message : "Browser action failed",
      );
    } finally {
      setPendingIds(
        (current) => new Set([...current].filter((pending) => pending !== id)),
      );
    }
  }

  return (
    <main className="hub-browsers-page">
      <title>Browsers · Hub</title>
      <PageHeading
        title="Browsers"
        tabs={
          <Tabs
            label="Browser fleet sections"
            value={activeTab}
            onChange={(nextTab) => {
              updateSearch({ tab: nextTab === "all" ? undefined : nextTab });
            }}
            options={VIEW_TAB_OPTIONS}
          />
        }
      />

      <BrowserFleetToolbar
        search={search}
        hostNames={(overviewQuery.data?.hosts ?? []).map((h) => h.host)}
        pendingIds={pendingIds}
        onUpdateSearch={updateSearch}
        onDoctor={() => {
          void runOperatorAction("doctor", async () => {
            const report = await runBrowserDoctor();
            setDoctorReport(report);
            return report.ok
              ? `Doctor passed on ${report.host}.`
              : `Doctor reported issues on ${report.host}.`;
          });
        }}
        onReap={() => {
          void runOperatorAction("reap", async () => {
            const reaped = await reapBrowserSessions();
            return `Reaped ${String(reaped.length)} expired session(s).`;
          });
        }}
      />

      {actionNotice === null ? null : (
        <div className="hub-browsers-notice" role="status">
          <span className="hub-browsers-muted">{actionNotice}</span>
        </div>
      )}

      {doctorReport === null ? null : (
        <BrowserDoctorBanner
          report={doctorReport}
          onDismiss={() => {
            setDoctorReport(null);
          }}
        />
      )}

      {activeTab === "all" || activeTab === "failures" ? (
        <BrowserFailuresSection
          host={search.host}
          query={search.q}
          {...(activeTab === "all" ? { limit: 5 } : {})}
        />
      ) : null}

      <LoadingBlock
        values={{ overview: Loaded.fromQuery(overviewQuery, ["browsers"]) }}
        fallback={<State kind="loading">Loading browser fleet…</State>}
        renderError={(errors) => (
          <State kind="error">
            Unable to load browser fleet: {Loaded.messageOf(errors[0].error)}
          </State>
        )}
      >
        {({ overview }, meta) => {
          const filtered = filterFleet(overview, search.host, search.q);
          const onlineHosts = filtered.hosts.filter((h) => h.online).length;
          const runningProfiles = filtered.profiles.filter(
            (p) => p.running,
          ).length;
          const idpiAlerts = filtered.events.filter(
            (e) => e.kind === "idpi_warning" || e.kind === "idpi_blocked",
          ).length;
          const showAll = activeTab === "all";

          return (
            <>
              <StaleNotice errors={meta.errors} label="Browser fleet" />
              <FigureStrip
                label="Browser fleet summary"
                figures={[
                  {
                    label: "Hosts online",
                    value: `${String(onlineHosts)} / ${String(filtered.hosts.length)}`,
                    severity: onlineHosts > 0 ? "ok" : "warning",
                  },
                  { label: "Active sessions", value: filtered.sessions.length },
                  { label: "Open tabs", value: filtered.tabs.length },
                  { label: "Running profiles", value: runningProfiles },
                  {
                    label: "IDPI notices",
                    value: idpiAlerts,
                    severity: idpiAlerts > 0 ? "warning" : "ok",
                  },
                ]}
              />

              {showAll || activeTab === "hosts" ? (
                <BrowserHostsSection hosts={filtered.hosts} />
              ) : null}
              {showAll || activeTab === "sessions" ? (
                <BrowserSessionsSection
                  sessions={filtered.sessions}
                  pendingIds={pendingIds}
                  onRevoke={(sessionId) => {
                    void runOperatorAction(`session:${sessionId}`, async () => {
                      const changed = await revokeBrowserSession(sessionId);
                      return changed
                        ? `Revoked session ${sessionId}.`
                        : `Session ${sessionId} was already gone.`;
                    });
                  }}
                />
              ) : null}
              {showAll || activeTab === "tabs" ? (
                <BrowserTabsSection
                  tabs={filtered.tabs}
                  pendingIds={pendingIds}
                  onCloseTab={(tabId) => {
                    void runOperatorAction(`tab:${tabId}`, async () => {
                      const changed = await closeBrowserTab(tabId);
                      return changed
                        ? `Closed tab ${tabId}.`
                        : `Tab ${tabId} was already gone.`;
                    });
                  }}
                />
              ) : null}
              {showAll || activeTab === "profiles" ? (
                <BrowserProfilesSection
                  profiles={filtered.profiles}
                  pendingIds={pendingIds}
                  onStart={(name) => {
                    void runOperatorAction(`profile:${name}`, async () => {
                      await startBrowserProfile(name);
                      return `Started profile ${name}.`;
                    });
                  }}
                  onStop={(name) => {
                    void runOperatorAction(`profile:${name}`, async () => {
                      const changed = await stopBrowserProfile(name);
                      return changed
                        ? `Stopped profile ${name}.`
                        : `Profile ${name} was not running.`;
                    });
                  }}
                />
              ) : null}
              {showAll || activeTab === "events" ? (
                <BrowserEventsSection events={filtered.events} />
              ) : null}
            </>
          );
        }}
      </LoadingBlock>
    </main>
  );
}
