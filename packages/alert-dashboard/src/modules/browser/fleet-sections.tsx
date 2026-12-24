import type { BrowserEvent } from "@shepherdjerred/browser/fleet-contract";
import {
  Button,
  Chip,
  Section,
  State,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import { Link } from "@tanstack/react-router";

import {
  formatTimestamp,
  pluralize,
  type HostProfileRow,
  type HostSessionRow,
  type HostTabRow,
} from "./fleet-hosts-section.tsx";

function eventSeverity(
  kind: BrowserEvent["kind"],
): "ok" | "warning" | "error" | "info" {
  if (
    kind === "idpi_blocked" ||
    kind === "navigation_error" ||
    kind === "action_error"
  ) {
    return "error";
  }
  if (kind === "idpi_warning") return "warning";
  if (kind === "doctor_run") return "ok";
  return "info";
}

export function BrowserSessionsSection({
  sessions,
  pendingIds,
  onRevoke,
}: {
  readonly sessions: readonly HostSessionRow[];
  readonly pendingIds: ReadonlySet<string>;
  readonly onRevoke: (sessionId: string) => void;
}): React.JSX.Element {
  return (
    <Section title="Active sessions" count={sessions.length}>
      {sessions.length === 0 ? (
        <State kind="empty">No active isolated sessions.</State>
      ) : (
        <ul className="hub-browsers-list">
          {sessions.map((session) => (
            <li
              key={`${session.host}:${session.id}`}
              className="hub-browsers-row"
            >
              <div className="hub-browsers-row-head">
                <div className="hub-browsers-identity">
                  <span className="hub-browsers-title">
                    {session.profileName ?? session.agentId ?? session.id}
                  </span>
                  {session.profileName !== null || session.agentId !== null ? (
                    <span className="hub-browsers-mono">{session.id}</span>
                  ) : null}
                  <Chip>{session.host}</Chip>
                  <Chip>{session.scope}</Chip>
                  <Chip>{session.mode}</Chip>
                  <Chip>
                    {session.engine} · {session.headed ? "headed" : "headless"}
                  </Chip>
                </div>
                {session.hostKind === "cluster" ? (
                  <Button
                    disabled={pendingIds.has(`session:${session.id}`)}
                    onClick={() => {
                      onRevoke(session.id);
                    }}
                  >
                    {pendingIds.has(`session:${session.id}`)
                      ? "Revoking…"
                      : "Revoke"}
                  </Button>
                ) : (
                  <span className="hub-browsers-muted">Workstation local</span>
                )}
              </div>
              <div className="hub-browsers-chips">
                <span className="hub-browsers-muted">
                  {pluralize(session.tabIds.length, "tab")} · expires{" "}
                  {formatTimestamp(session.expiresAt)}
                </span>
                {session.worktree === null ? null : (
                  <Chip>{session.worktree}</Chip>
                )}
                {session.agentId === null ? null : (
                  <Link
                    to="/agents/$key"
                    params={{ key: session.agentId }}
                    className="hub-browsers-link"
                  >
                    Agent: {session.agentId}
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function BrowserTabsSection({
  tabs,
  pendingIds,
  onCloseTab,
}: {
  readonly tabs: readonly HostTabRow[];
  readonly pendingIds: ReadonlySet<string>;
  readonly onCloseTab: (tabId: string) => void;
}): React.JSX.Element {
  return (
    <Section title="Open tabs" count={tabs.length}>
      {tabs.length === 0 ? (
        <State kind="empty">No open tabs.</State>
      ) : (
        <ul className="hub-browsers-list">
          {tabs.map((tab) => (
            <li key={`${tab.host}:${tab.id}`} className="hub-browsers-row">
              <div className="hub-browsers-row-head">
                <div className="hub-browsers-identity">
                  <span className="hub-browsers-title">
                    {tab.title || "(untitled)"}
                  </span>
                  <Chip>{tab.host}</Chip>
                  <Chip>
                    {tab.profileName === null
                      ? `session: ${tab.sessionId}`
                      : `profile: ${tab.profileName}`}
                  </Chip>
                </div>
                {tab.hostKind === "cluster" ? (
                  <Button
                    disabled={pendingIds.has(`tab:${tab.id}`)}
                    onClick={() => {
                      onCloseTab(tab.id);
                    }}
                  >
                    {pendingIds.has(`tab:${tab.id}`) ? "Closing…" : "Close tab"}
                  </Button>
                ) : (
                  <span className="hub-browsers-muted">Workstation local</span>
                )}
              </div>
              <span className="hub-browsers-url">{tab.url}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function BrowserProfilesSection({
  profiles,
  pendingIds,
  onStart,
  onStop,
}: {
  readonly profiles: readonly HostProfileRow[];
  readonly pendingIds: ReadonlySet<string>;
  readonly onStart: (name: string) => void;
  readonly onStop: (name: string) => void;
}): React.JSX.Element {
  return (
    <Section title="Persistent profiles" count={profiles.length}>
      {profiles.length === 0 ? (
        <State kind="empty">No persistent profiles configured.</State>
      ) : (
        <ul className="hub-browsers-list">
          {profiles.map((profile) => (
            <li
              key={`${profile.host}:${profile.name}`}
              className="hub-browsers-row"
            >
              <div className="hub-browsers-row-head">
                <div className="hub-browsers-identity">
                  <StatusGlyph
                    severity={profile.running ? "ok" : "unknown"}
                    label={profile.running ? "Running" : "Stopped"}
                  />
                  <span className="hub-browsers-title">{profile.name}</span>
                  <Chip>{profile.host}</Chip>
                  <Chip>{profile.headed ? "headed" : "headless"}</Chip>
                  <Chip>{pluralize(profile.tabCount, "tab")}</Chip>
                </div>
                {profile.hostKind === "cluster" ? (
                  profile.running ? (
                    <Button
                      disabled={pendingIds.has(`profile:${profile.name}`)}
                      onClick={() => {
                        onStop(profile.name);
                      }}
                    >
                      {pendingIds.has(`profile:${profile.name}`)
                        ? "Stopping…"
                        : "Stop"}
                    </Button>
                  ) : (
                    <Button
                      disabled={pendingIds.has(`profile:${profile.name}`)}
                      onClick={() => {
                        onStart(profile.name);
                      }}
                    >
                      {pendingIds.has(`profile:${profile.name}`)
                        ? "Starting…"
                        : "Start"}
                    </Button>
                  )
                ) : (
                  <span className="hub-browsers-muted">Workstation local</span>
                )}
              </div>
              <div className="hub-browsers-chips">
                <span className="hub-browsers-mono">{profile.path}</span>
                {profile.extensionsLoaded.map((ext) => (
                  <Chip key={ext} severity="ok">
                    {ext}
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

export function BrowserEventsSection({
  events,
}: {
  readonly events: readonly BrowserEvent[];
}): React.JSX.Element {
  return (
    <Section title="Recent events & IDPI log" count={events.length}>
      {events.length === 0 ? (
        <State kind="empty">No recent browser events.</State>
      ) : (
        <ul className="hub-browsers-list">
          {events.map((event) => (
            <li key={event.id} className="hub-browsers-row">
              <div className="hub-browsers-row-head">
                <div className="hub-browsers-identity">
                  <Chip severity={eventSeverity(event.kind)}>{event.kind}</Chip>
                  <Chip>{event.host}</Chip>
                  {event.agentId === null ? null : (
                    <Link
                      to="/agents/$key"
                      params={{ key: event.agentId }}
                      className="hub-browsers-link"
                    >
                      {event.agentId}
                    </Link>
                  )}
                </div>
                <span className="hub-browsers-muted">
                  {formatTimestamp(event.timestamp)}
                </span>
              </div>
              <span className="hub-browsers-title">{event.detail}</span>
              {event.url === null ? null : (
                <span className="hub-browsers-url">{event.url}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
