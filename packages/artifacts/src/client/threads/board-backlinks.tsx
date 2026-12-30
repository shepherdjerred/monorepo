import { EntityChip, RichText } from "@shepherdjerred/console-client";
import { Banner, Chip, Section, State } from "@shepherdjerred/console-ui";
import { useBoardMentions } from "#client/data/queries.ts";
import type {
  ArtifactBacklinkItem,
  ArtifactMentionSource,
  BoardMentionsResult,
} from "#shared/pagination-procedures.ts";

function formatUnavailableList(
  unavailable: readonly ArtifactMentionSource[],
): string {
  return unavailable
    .map((entry) =>
      entry.error === undefined
        ? entry.source
        : `${entry.source} (${entry.error})`,
    )
    .join(", ");
}

function BacklinkCard({
  item,
}: {
  readonly item: ArtifactBacklinkItem;
}): React.JSX.Element {
  return (
    <li className="ar-backlink-item">
      <div className="ar-backlink-head">
        <EntityChip refId={item.identifier} showKind />
        <Chip>{item.status}</Chip>
        {item.reasons.map((reason) => (
          <Chip key={reason}>{reason}</Chip>
        ))}
      </div>
      <a
        className="ar-backlink-title"
        href={item.url}
        target="_blank"
        rel="noreferrer"
      >
        {item.title}
      </a>
      {item.snippet === null ? null : (
        <RichText
          as="p"
          className="ar-backlink-snippet"
          text={item.snippet}
          urls
        />
      )}
    </li>
  );
}

function BacklinksBody({
  items,
  loading,
  hasData,
  hasUnavailable,
}: {
  readonly items: readonly ArtifactBacklinkItem[];
  readonly loading: boolean;
  readonly hasData: boolean;
  readonly hasUnavailable: boolean;
}): React.JSX.Element | null {
  if (loading && !hasData) {
    return <State kind="loading">Checking mentions…</State>;
  }
  if (items.length === 0) {
    return hasUnavailable ? null : (
      <State kind="empty">Not mentioned elsewhere yet.</State>
    );
  }
  return (
    <ul className="ar-backlink-list" aria-label="Mentioned in">
      {items.map((item) => (
        <BacklinkCard key={`${item.kind}:${item.identifier}`} item={item} />
      ))}
    </ul>
  );
}

export function BoardBacklinksView({
  data,
  loading = false,
  error = null,
}: {
  readonly data?: BoardMentionsResult | undefined;
  readonly loading?: boolean;
  readonly error?: string | null;
}): React.JSX.Element {
  const unavailable =
    data?.sources.filter((source) => source.status === "unavailable") ?? [];
  const items = data?.items ?? [];
  const refs = data?.refs ?? [];
  const hasUnavailable = error !== null || unavailable.length > 0;

  return (
    <Section
      title="Mentioned in"
      {...(items.length > 0 ? { count: items.length } : {})}
    >
      <div className="ar-backlinks" data-testid="board-backlinks">
        {refs.length > 0 ? (
          <div className="ar-backlinks-refs" aria-label="Referenced entities">
            {refs.map((ref) => (
              <EntityChip key={ref} refId={ref} />
            ))}
          </div>
        ) : null}
        {error === null ? null : (
          <Banner severity="warning" label="Unavailable">
            Backlink lookup failed: {error}
          </Banner>
        )}
        {unavailable.length > 0 ? (
          <Banner severity="warning" label="Partial results">
            Unavailable sources: {formatUnavailableList(unavailable)}
          </Banner>
        ) : null}
        <BacklinksBody
          items={items}
          loading={loading}
          hasData={data !== undefined}
          hasUnavailable={hasUnavailable}
        />
      </div>
    </Section>
  );
}

export function BoardBacklinks({
  slug,
}: {
  readonly slug: string;
}): React.JSX.Element {
  const query = useBoardMentions(slug);
  const error =
    query.error === null
      ? null
      : query.error instanceof Error
        ? query.error.message
        : "Failed to load backlinks";
  return (
    <BoardBacklinksView
      data={query.data}
      loading={query.isPending}
      error={error}
    />
  );
}
