import type { AgentLink } from "#shared/contract.ts";
import { Chip, RelativeTime, Section, State } from "@shepherdjerred/console-ui";
import { groupAgentLinks } from "#client/format.ts";

const HUB_TRACES_BASE = "https://hub.sjer.red/traces";

function LinkItemRow({
  link,
  hrefOverride,
}: {
  readonly link: AgentLink;
  readonly hrefOverride?: string;
}): React.JSX.Element {
  const href = hrefOverride ?? link.url;
  return (
    <div className="agents-link-row">
      <div className="agents-row-identity">
        <Chip>{link.kind}</Chip>
        <span className="agents-key">{link.refId}</span>
        {href === null ? (
          <strong>{link.title ?? link.refId}</strong>
        ) : (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="agents-row-link"
          >
            {link.title ?? link.refId}
          </a>
        )}
      </div>
      <div className="agents-chips">
        <Chip>{link.role}</Chip>
        {link.status === null ? null : (
          <Chip severity="info">{link.status}</Chip>
        )}
        <span className="agents-muted">
          <RelativeTime value={link.updatedAt} />
        </span>
      </div>
    </div>
  );
}

function LinkGroupSection({
  title,
  links,
  hrefFor,
}: {
  readonly title: string;
  readonly links: readonly AgentLink[];
  readonly hrefFor?: (link: AgentLink) => string | undefined;
}): React.JSX.Element | null {
  if (links.length === 0) return null;
  return (
    <Section title={title} count={links.length}>
      <ul className="agents-link-list">
        {links.map((link) => {
          const override = hrefFor?.(link);
          return (
            <li key={link.id} className="agents-link-item">
              <LinkItemRow
                link={link}
                {...(override === undefined ? {} : { hrefOverride: override })}
              />
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

export function LinksTab({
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
  const prSectionCount =
    grouped.prsWithDeliveries.length + grouped.standaloneDeliveries.length;

  return (
    <>
      <LinkGroupSection title="Issues & Forum" links={grouped.issuesAndForum} />

      <LinkGroupSection
        title="Incidents & Alerts"
        links={grouped.incidentsAndAlerts}
      />

      {prSectionCount === 0 ? null : (
        <Section title="PRs & Transitive Deliveries" count={prSectionCount}>
          <ul className="agents-link-list">
            {grouped.prsWithDeliveries.map(({ pr, deliveries }) => (
              <li key={pr.id} className="agents-link-item">
                <LinkItemRow link={pr} />
                {deliveries.length === 0 ? null : (
                  <ul
                    className="agents-derived-list"
                    aria-label={`Transitive deliveries for ${pr.refId}`}
                  >
                    {deliveries.map((delivery) => (
                      <li key={delivery.id} className="agents-derived-item">
                        <div className="agents-row-identity">
                          <Chip severity="info">delivery</Chip>
                          <span className="agents-key">{delivery.refId}</span>
                          {delivery.url === null ? (
                            <strong>{delivery.title ?? delivery.refId}</strong>
                          ) : (
                            <a
                              href={delivery.url}
                              target="_blank"
                              rel="noreferrer"
                              className="agents-inline-link"
                            >
                              {delivery.title ?? delivery.refId}
                            </a>
                          )}
                          <span className="agents-muted">
                            {`via ${pr.refId}`}
                          </span>
                        </div>
                        <div className="agents-chips">
                          {delivery.status === null ? null : (
                            <Chip>{delivery.status}</Chip>
                          )}
                          <span className="agents-muted">
                            <RelativeTime value={delivery.updatedAt} />
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
            {grouped.standaloneDeliveries.map((delivery) => (
              <li key={delivery.id} className="agents-link-item">
                <LinkItemRow link={delivery} />
              </li>
            ))}
          </ul>
        </Section>
      )}

      <LinkGroupSection title="Artifacts" links={grouped.artifacts} />

      <LinkGroupSection
        title="LLM Traces"
        links={grouped.traces}
        hrefFor={(link) =>
          link.url ?? `${HUB_TRACES_BASE}/${encodeURIComponent(link.refId)}`
        }
      />

      <LinkGroupSection title="Other references" links={grouped.other} />
    </>
  );
}
