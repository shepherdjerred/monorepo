import type { AgentLink, AgentSnapshot } from "@shepherdjerred/agents/contract";
import {
  describeSnapshotChanges,
  groupAgentLinks,
  snapshotEventLabel,
  snapshotEventSeverity,
} from "@shepherdjerred/agents/format";
import {
  Chip,
  RelativeTime,
  Section,
  State,
  Timeline,
} from "@shepherdjerred/console-ui";
import { Link } from "@tanstack/react-router";

function HubLinkRow({ link }: { readonly link: AgentLink }): React.JSX.Element {
  return (
    <div className="hub-agents-row-head">
      <div className="hub-agents-identity">
        <Chip>{link.kind}</Chip>
        <span className="hub-agents-key">{link.refId}</span>
        {link.kind === "trace" ? (
          <Link
            to="/llm/traces"
            search={{ traceId: link.refId }}
            className="hub-agents-link"
          >
            {link.title ?? link.refId}
          </Link>
        ) : link.url === null ? (
          <strong>{link.title ?? link.refId}</strong>
        ) : (
          <a
            href={link.url}
            target="_blank"
            rel="noreferrer"
            className="hub-agents-link"
          >
            {link.title ?? link.refId}
          </a>
        )}
      </div>
      <div className="hub-agents-chips">
        <Chip>{link.role}</Chip>
        {link.status === null ? null : (
          <Chip severity="info">{link.status}</Chip>
        )}
        <span className="hub-agents-muted">
          <RelativeTime value={link.updatedAt} />
        </span>
      </div>
    </div>
  );
}

function HubLinkGroup({
  title,
  links,
}: {
  readonly title: string;
  readonly links: readonly AgentLink[];
}): React.JSX.Element | null {
  if (links.length === 0) return null;
  return (
    <Section title={title} count={links.length}>
      <ul className="hub-agents-list">
        {links.map((link) => (
          <li key={link.id} className="hub-agents-row">
            <HubLinkRow link={link} />
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function HubLinksTab({
  links,
}: {
  readonly links: readonly AgentLink[];
}): React.JSX.Element {
  if (links.length === 0) {
    return (
      <State kind="empty">No cross-references linked to this agent.</State>
    );
  }
  const grouped = groupAgentLinks(links);
  const prCount =
    grouped.prsWithDeliveries.length + grouped.standaloneDeliveries.length;

  return (
    <>
      <HubLinkGroup title="Issues & Forum" links={grouped.issuesAndForum} />
      <HubLinkGroup
        title="Incidents & Alerts"
        links={grouped.incidentsAndAlerts}
      />
      {prCount === 0 ? null : (
        <Section title="PRs & Transitive Deliveries" count={prCount}>
          <ul className="hub-agents-list">
            {grouped.prsWithDeliveries.map(({ pr, deliveries }) => (
              <li key={pr.id} className="hub-agents-row">
                <HubLinkRow link={pr} />
                {deliveries.length === 0 ? null : (
                  <ul
                    className="hub-agents-derived"
                    aria-label={`Transitive deliveries for ${pr.refId}`}
                  >
                    {deliveries.map((delivery) => (
                      <li key={delivery.id} className="hub-agents-derived-item">
                        <div className="hub-agents-identity">
                          <Chip severity="info">delivery</Chip>
                          <span className="hub-agents-key">
                            {delivery.refId}
                          </span>
                          {delivery.url === null ? (
                            <strong>{delivery.title ?? delivery.refId}</strong>
                          ) : (
                            <a
                              href={delivery.url}
                              target="_blank"
                              rel="noreferrer"
                              className="hub-agents-inline-link"
                            >
                              {delivery.title ?? delivery.refId}
                            </a>
                          )}
                          <span className="hub-agents-muted">
                            {`via ${pr.refId}`}
                          </span>
                        </div>
                        {delivery.status === null ? null : (
                          <Chip>{delivery.status}</Chip>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
            {grouped.standaloneDeliveries.map((delivery) => (
              <li key={delivery.id} className="hub-agents-row">
                <HubLinkRow link={delivery} />
              </li>
            ))}
          </ul>
        </Section>
      )}
      <HubLinkGroup title="Artifacts" links={grouped.artifacts} />
      <HubLinkGroup title="LLM Traces" links={grouped.traces} />
      <HubLinkGroup title="Other references" links={grouped.other} />
    </>
  );
}

export function HubTimelineTab({
  snapshots,
}: {
  readonly snapshots: readonly AgentSnapshot[];
}): React.JSX.Element {
  return (
    <Section title="State & metadata history" count={snapshots.length}>
      <div className="hub-agents-pad">
        <Timeline
          label="Agent event history"
          emptyMessage="No snapshots recorded for this agent yet."
          items={snapshots.map((snapshot) => {
            const diffs = describeSnapshotChanges(snapshot);
            return {
              id: snapshot.id,
              when: snapshot.recordedAt,
              title: snapshotEventLabel(snapshot.eventKind),
              severity: snapshotEventSeverity(snapshot.eventKind),
              detail:
                diffs.length === 0 ? undefined : (
                  <span className="hub-agents-key">{diffs.join(" · ")}</span>
                ),
            };
          })}
        />
      </div>
    </Section>
  );
}
