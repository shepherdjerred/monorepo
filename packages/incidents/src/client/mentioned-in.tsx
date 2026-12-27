import { Banner, Chip, Section, State } from "@shepherdjerred/console-ui";
import { ExternalLinkIcon } from "lucide-react";
import type { BacklinksResult } from "#shared/mentions-contract.ts";

const BACKLINK_KIND_LABEL: Readonly<
  Record<BacklinksResult["items"][number]["kind"], string>
> = {
  "tracker-issue": "Issue",
  "forum-thread": "Forum",
  incident: "Incident",
};

export function MentionedInSection({
  backlinks,
  loading = false,
  error = null,
}: {
  readonly backlinks?: BacklinksResult | undefined;
  readonly loading?: boolean;
  readonly error?: string | null;
}): React.JSX.Element {
  const unavailable =
    backlinks?.sources.filter((source) => source.status === "unavailable") ??
    [];
  const items = backlinks?.items ?? [];

  return (
    <Section
      title="Mentioned in"
      {...(items.length > 0 ? { count: items.length } : {})}
    >
      {error === null ? null : (
        <Banner severity="warning" label="Unavailable">
          Backlink lookup is unavailable: {error}
        </Banner>
      )}
      {unavailable.length > 0 ? (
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
      ) : null}
      {loading && backlinks === undefined ? (
        <State kind="loading">Checking mentions…</State>
      ) : items.length === 0 ? (
        error === null && unavailable.length === 0 ? (
          <State kind="empty">Not mentioned elsewhere yet.</State>
        ) : null
      ) : (
        <ul className="inc-list" aria-label="Mentioned in">
          {items.map((item) => (
            <li
              key={`${item.kind}:${item.identifier}`}
              className="inc-list-item"
            >
              <Chip>{BACKLINK_KIND_LABEL[item.kind]}</Chip>
              <a
                className="inc-link"
                href={item.url}
                target="_blank"
                rel="noreferrer"
              >
                <span className="ui-mono">{item.identifier}</span> {item.title}
                <ExternalLinkIcon
                  className="inc-link-icon"
                  aria-hidden="true"
                />
              </a>
              <Chip>{item.status}</Chip>
              {item.reasons.map((reason) => (
                <Chip key={reason}>{reason}</Chip>
              ))}
              {item.snippet === null ? null : (
                <span className="ui-muted">{item.snippet}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
