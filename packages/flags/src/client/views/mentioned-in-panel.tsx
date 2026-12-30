import { EntityChip, RichText } from "@shepherdjerred/console-client";
import { Banner, Chip, Section, State } from "@shepherdjerred/console-ui";
import { useFlagMentions } from "@shepherdjerred/flags/client/management-api.ts";
import type { FlagsMentions } from "@shepherdjerred/flags/client/trpc.ts";

function formatUnavailableNotice(
  sources: FlagsMentions["sources"] | undefined,
): string | null {
  if (sources === undefined) return null;
  const parts: string[] = [];
  for (const entry of sources) {
    if (entry.status !== "unavailable") continue;
    parts.push(
      entry.error === undefined
        ? entry.source
        : `${entry.source} (${entry.error})`,
    );
  }
  return parts.length === 0 ? null : `Unavailable sources: ${parts.join(", ")}`;
}

function MentionedInTable({
  items,
}: {
  readonly items: FlagsMentions["items"];
}): React.JSX.Element {
  return (
    <div
      className="ui-table-scroll"
      role="region"
      tabIndex={0}
      aria-label="Mentioned in"
    >
      <table className="ui-table">
        <thead>
          <tr>
            <th scope="col">Entity</th>
            <th scope="col">Summary</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={`${item.kind}:${item.identifier}`}>
              <td>
                <EntityChip
                  refId={item.identifier}
                  showKind
                  currentApp="flags"
                />
              </td>
              <td data-wrap="">
                <div className="fl-review-details">
                  <span>{item.title}</span>
                  {item.snippet === null ? null : (
                    <RichText
                      as="span"
                      className="ui-muted"
                      text={item.snippet}
                      currentApp="flags"
                    />
                  )}
                </div>
              </td>
              <td>
                <span className="ui-chips">
                  <Chip>{item.status}</Chip>
                  {item.reasons.map((reason) => (
                    <Chip key={reason}>{reason}</Chip>
                  ))}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MentionedInBody({
  items,
  refsCount,
  loading,
  hasData,
  hasFailure,
}: {
  readonly items: FlagsMentions["items"];
  readonly refsCount: number;
  readonly loading: boolean;
  readonly hasData: boolean;
  readonly hasFailure: boolean;
}): React.JSX.Element | null {
  if (loading && !hasData) {
    return <State kind="loading">Checking mentions…</State>;
  }
  if (items.length > 0) {
    return <MentionedInTable items={items} />;
  }
  if (hasFailure) return null;
  return (
    <State kind="empty">
      {refsCount === 0
        ? "No linked entity references in flag inventory."
        : "No backlinks found for linked references."}
    </State>
  );
}

/** Presentational view of read-time Tracker & Incidents backlinks for a flag. */
export function MentionedInPanelView({
  data,
  loading = false,
  error = null,
}: {
  readonly data?: FlagsMentions | undefined;
  readonly loading?: boolean;
  readonly error?: string | null;
}): React.JSX.Element {
  const refs = data?.refs ?? [];
  const items = data?.items ?? [];
  const partialNotice = formatUnavailableNotice(data?.sources);

  return (
    <Section
      title="Mentioned in"
      headingLevel={3}
      {...(items.length > 0 ? { count: items.length } : {})}
    >
      {refs.length > 0 ? (
        <div className="fl-pad fl-state-cell">
          <span className="ui-muted">Linked refs</span>
          <span className="ui-chips">
            {refs.map((ref) => (
              <EntityChip key={ref} refId={ref} currentApp="flags" />
            ))}
          </span>
        </div>
      ) : null}
      {error === null ? null : (
        <Banner severity="warning" label="Unavailable">
          {`Mentions lookup is unavailable: ${error}`}
        </Banner>
      )}
      {partialNotice === null ? null : (
        <Banner severity="warning" label="Partial results">
          {partialNotice}
        </Banner>
      )}
      <MentionedInBody
        items={items}
        refsCount={refs.length}
        loading={loading}
        hasData={data !== undefined}
        hasFailure={error !== null || partialNotice !== null}
      />
    </Section>
  );
}

/** Read-time Tracker & Incidents backlinks panel on a flag's detail view. */
export function MentionedInPanel({
  catalog,
  stage,
  flagKey,
}: {
  readonly catalog: string;
  readonly stage: string;
  readonly flagKey: string;
}): React.JSX.Element {
  const query = useFlagMentions(catalog, stage, flagKey);
  return (
    <MentionedInPanelView
      data={query.data}
      loading={query.isPending}
      error={query.isError ? query.error.message : null}
    />
  );
}
