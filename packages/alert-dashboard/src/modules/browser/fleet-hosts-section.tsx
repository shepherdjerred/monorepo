import type {
  BrowserEvent,
  DoctorReport,
  FleetHostSummary,
  FleetOverview,
} from "@shepherdjerred/browser/fleet-contract";
import { Temporal } from "@js-temporal/polyfill";
import {
  Button,
  Chip,
  Section,
  State,
  StatusGlyph,
} from "@shepherdjerred/console-ui";

export type HostSessionRow = FleetHostSummary["sessions"][number] & {
  readonly host: string;
  readonly hostKind: FleetHostSummary["kind"];
};

export type HostTabRow = FleetHostSummary["tabs"][number] & {
  readonly host: string;
  readonly hostKind: FleetHostSummary["kind"];
};

export type HostProfileRow = FleetHostSummary["profiles"][number] & {
  readonly host: string;
  readonly hostKind: FleetHostSummary["kind"];
};

export type FilteredFleet = {
  readonly hosts: readonly FleetHostSummary[];
  readonly sessions: readonly HostSessionRow[];
  readonly tabs: readonly HostTabRow[];
  readonly profiles: readonly HostProfileRow[];
  readonly events: readonly BrowserEvent[];
};

export function matchesQuery(
  query: string | undefined,
  fields: readonly (string | null | undefined)[],
): boolean {
  const needle = query?.trim().toLowerCase() ?? "";
  if (needle === "") return true;
  return fields.some((field) => field?.toLowerCase().includes(needle) === true);
}

export function filterFleet(
  overview: FleetOverview,
  hostFilter: string | undefined,
  query: string | undefined,
): FilteredFleet {
  const scopedHosts =
    hostFilter === undefined
      ? overview.hosts
      : overview.hosts.filter((h) => h.host === hostFilter);
  const hosts = scopedHosts.filter((h) =>
    matchesQuery(query, [
      h.host,
      h.kind,
      h.platform,
      h.chromiumVersion,
      ...h.extensions.map((e) => e.id),
    ]),
  );
  const sessions: HostSessionRow[] = scopedHosts.flatMap((h) =>
    h.sessions
      .filter((s) =>
        matchesQuery(query, [
          h.host,
          s.id,
          s.scope,
          s.agentId,
          s.profileName,
          s.worktree,
        ]),
      )
      .map((s) => ({ ...s, host: h.host, hostKind: h.kind })),
  );
  // Tabs carry only a session id, so join the owning session's agent: the agent
  // page links here with its agent key as the query.
  const tabs: HostTabRow[] = scopedHosts.flatMap((h) => {
    const agentBySession = new Map(h.sessions.map((s) => [s.id, s.agentId]));
    return h.tabs
      .filter((t) =>
        matchesQuery(query, [
          h.host,
          t.id,
          t.title,
          t.url,
          t.sessionId,
          t.profileName,
          agentBySession.get(t.sessionId),
        ]),
      )
      .map((t) => ({ ...t, host: h.host, hostKind: h.kind }));
  });
  const profiles: HostProfileRow[] = scopedHosts.flatMap((h) =>
    h.profiles
      .filter((p) =>
        matchesQuery(query, [h.host, p.name, p.path, ...p.extensionsLoaded]),
      )
      .map((p) => ({ ...p, host: h.host, hostKind: h.kind })),
  );
  const events = overview.recentEvents.filter(
    (e) =>
      (hostFilter === undefined || e.host === hostFilter) &&
      matchesQuery(query, [e.host, e.kind, e.agentId, e.url, e.detail]),
  );
  return { hosts, sessions, tabs, profiles, events };
}

const TIME_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

export function pluralize(count: number, singular: string): string {
  return `${String(count)} ${singular}${count === 1 ? "" : "s"}`;
}

export function formatTimestamp(iso: string): string {
  try {
    return TIME_FORMAT.format(Temporal.Instant.from(iso).epochMilliseconds);
  } catch {
    return iso;
  }
}

export function BrowserDoctorBanner({
  report,
  onDismiss,
}: {
  readonly report: DoctorReport;
  readonly onDismiss: () => void;
}): React.JSX.Element {
  return (
    <section
      className="hub-browsers-notice"
      aria-label="Browser doctor results"
    >
      <div className="hub-browsers-notice-head">
        <div className="hub-browsers-identity">
          <StatusGlyph
            severity={report.ok ? "ok" : "error"}
            label={report.ok ? "Healthy" : "Checks failed"}
          />
          <span className="hub-browsers-title">
            Doctor · {report.host} ({report.platform})
          </span>
          {report.chromiumVersion === null ? null : (
            <Chip>Chrome {report.chromiumVersion}</Chip>
          )}
        </div>
        <Button onClick={onDismiss}>Dismiss</Button>
      </div>
      <ul className="hub-browsers-checks">
        {report.checks.map((check) => (
          <li key={check.name} className="hub-browsers-check">
            <StatusGlyph
              severity={check.ok ? "ok" : "error"}
              label={check.ok ? "Pass" : "Fail"}
            />
            <span className="hub-browsers-mono">{check.name}</span>
            <span className="hub-browsers-muted">{check.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function BrowserHostsSection({
  hosts,
}: {
  readonly hosts: readonly FleetHostSummary[];
}): React.JSX.Element {
  return (
    <Section title="Hosts" count={hosts.length}>
      {hosts.length === 0 ? (
        <State kind="empty">No browser hosts match the current filters.</State>
      ) : (
        <ul className="hub-browsers-list">
          {hosts.map((host) => (
            <li key={host.host} className="hub-browsers-row">
              <div className="hub-browsers-row-head">
                <div className="hub-browsers-identity">
                  <StatusGlyph
                    severity={
                      host.online ? "ok" : host.stale ? "warning" : "error"
                    }
                    label={
                      host.online ? "Online" : host.stale ? "Stale" : "Offline"
                    }
                  />
                  <span className="hub-browsers-title">{host.host}</span>
                  <Chip>{host.kind}</Chip>
                  <Chip>{host.platform}</Chip>
                  {host.chromiumVersion === null ? null : (
                    <Chip>Chrome {host.chromiumVersion}</Chip>
                  )}
                </div>
                <span className="hub-browsers-muted">
                  Last seen {formatTimestamp(host.lastSeenAt)}
                </span>
              </div>
              <div className="hub-browsers-chips">
                <Chip severity={host.sharedPoolRunning ? "ok" : "info"}>
                  {host.sharedPoolRunning ? "Pool active" : "Pool idle"}
                </Chip>
                <Chip>{pluralize(host.sessions.length, "session")}</Chip>
                <Chip>{pluralize(host.tabs.length, "tab")}</Chip>
                <Chip>{pluralize(host.profiles.length, "profile")}</Chip>
                {host.extensions.map((ext) => (
                  <Chip
                    key={ext.id}
                    severity={ext.installed ? "ok" : "warning"}
                  >
                    {ext.id}@{ext.version}
                  </Chip>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
