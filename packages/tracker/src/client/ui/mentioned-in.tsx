import { useQuery } from "@tanstack/react-query";
import { RichText, RouterLink } from "@shepherdjerred/console-client";
import { Banner, Chip, Section, State } from "@shepherdjerred/console-ui";
import { ExternalLink } from "lucide-react";
import { useTRPC } from "#client/data/api.ts";
import type { BacklinkItem, BacklinksResult } from "#shared/mentions.ts";

const KIND_LABELS: Readonly<Record<BacklinkItem["kind"], string>> = {
  "tracker-issue": "Issue",
  "forum-thread": "Forum",
  incident: "Incident",
};

function BacklinkRow({ item }: { readonly item: BacklinkItem }) {
  const internalPath =
    item.kind === "tracker-issue"
      ? `/issues/${item.identifier}`
      : item.kind === "forum-thread"
        ? `/forum/${item.identifier}`
        : null;

  return (
    <li className="detail-row">
      <span className="ui-chips">
        <Chip>{KIND_LABELS[item.kind]}</Chip>
        <Chip>{item.status}</Chip>
      </span>
      {internalPath === null ? (
        <a
          className="detail-row-title"
          href={item.url}
          target="_blank"
          rel="noreferrer"
        >
          <span className="identifier">{item.identifier}</span> {item.title}{" "}
          <ExternalLink size={12} aria-hidden="true" />
        </a>
      ) : (
        <RouterLink className="detail-row-title" href={internalPath}>
          <span className="identifier">{item.identifier}</span> {item.title}
        </RouterLink>
      )}
      <span className="ui-chips">
        {item.reasons.map((reason) => (
          <Chip key={reason}>{reason}</Chip>
        ))}
      </span>
      {item.snippet !== null && (
        <RichText
          className="ui-muted"
          text={item.snippet}
          currentApp="tracker"
        />
      )}
    </li>
  );
}

export function MentionedInView({
  data,
  loading = false,
  error = null,
}: {
  readonly data?: BacklinksResult | undefined;
  readonly loading?: boolean;
  readonly error?: string | null;
}) {
  const unavailable =
    data?.sources.filter((source) => source.status === "unavailable") ?? [];
  const items = data?.items ?? [];

  return (
    <Section
      title="Mentioned in"
      {...(items.length > 0 ? { count: items.length } : {})}
    >
      {error !== null && (
        <Banner severity="warning" label="Unavailable">
          Backlink lookup is unavailable: {error}
        </Banner>
      )}
      {unavailable.length > 0 && (
        <Banner severity="warning" label="Partial results">
          Unavailable sources:{" "}
          {unavailable
            .map((source) =>
              source.error === undefined
                ? source.source
                : `${source.source} (${source.error})`,
            )
            .join(", ")}
        </Banner>
      )}
      {loading && data === undefined ? (
        <State kind="loading">Checking mentions…</State>
      ) : items.length === 0 ? (
        error === null && unavailable.length === 0 ? (
          <State kind="empty">Not mentioned elsewhere yet.</State>
        ) : null
      ) : (
        <ul className="detail-rows" aria-label="Mentioned in">
          {items.map((item) => (
            <BacklinkRow key={`${item.kind}:${item.identifier}`} item={item} />
          ))}
        </ul>
      )}
    </Section>
  );
}

export function MentionedIn({ refId }: { readonly refId: string }) {
  const trpc = useTRPC();
  const query = useQuery(trpc.mentions.byRef.queryOptions({ ref: refId }));
  const error =
    query.error === null
      ? null
      : query.error instanceof Error
        ? query.error.message
        : "Failed to load mentions";
  return (
    <MentionedInView
      data={query.data}
      loading={query.isPending}
      error={error}
    />
  );
}
