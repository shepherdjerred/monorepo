import {
  EntityChip,
  RichText,
  trpcErrorCode,
  trpcErrorMessage,
} from "@shepherdjerred/console-client";
import { Banner, Chip, Section, State } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import type { IssueMentionsResponse } from "#shared/mentions-contract.ts";
import { useTRPC } from "./trpc.ts";

const TERMINAL_CODES = new Set(["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND"]);

export function useIssueMentions(issueId: string): {
  readonly mentions: IssueMentionsResponse | undefined;
  readonly mentionsLoading: boolean;
  readonly mentionsError: string | null;
} {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.issues.mentions.queryOptions(
      { id: issueId },
      {
        retry: (failures, error) =>
          !TERMINAL_CODES.has(trpcErrorCode(error) ?? "") && failures < 1,
      },
    ),
  );
  return {
    mentions: query.data,
    mentionsLoading: query.isPending,
    mentionsError: query.isError
      ? trpcErrorMessage(query.error, "Unable to load mentions")
      : null,
  };
}

export function MentionedInSection({
  mentions,
  loading = false,
  error = null,
}: {
  readonly mentions?: IssueMentionsResponse | undefined;
  readonly loading?: boolean;
  readonly error?: string | null;
}): React.JSX.Element {
  const failedSources =
    mentions?.sources.filter((source) => source.status === "unavailable") ?? [];
  const items = mentions?.items ?? [];
  const hasFailure = error !== null || failedSources.length > 0;

  return (
    <Section
      title="Mentioned in"
      {...(items.length > 0 ? { count: items.length } : {})}
    >
      {error === null ? null : (
        <Banner severity="warning" label="Unavailable">
          {`Backlink lookup failed: ${error}`}
        </Banner>
      )}
      {failedSources.length > 0 ? (
        <Banner severity="warning" label="Partial results">
          {`Unavailable sources: ${failedSources
            .map((source) =>
              source.error === undefined
                ? source.source
                : `${source.source} (${source.error})`,
            )
            .join(", ")}`}
        </Banner>
      ) : null}
      {loading && mentions === undefined ? (
        <State kind="loading">Checking mentions…</State>
      ) : items.length === 0 ? (
        hasFailure ? null : (
          <State kind="empty">Not mentioned elsewhere yet.</State>
        )
      ) : (
        <ul className="er-mentions-list" aria-label="Mentioned in">
          {items.map((item) => (
            <li
              key={`${item.kind}:${item.identifier}`}
              className="er-mention-row"
            >
              <div className="er-mention-head">
                <EntityChip
                  refId={item.identifier}
                  showKind
                  currentApp="errors"
                />
                <span className="er-mention-title">{item.title}</span>
                <Chip>{item.status}</Chip>
                {item.reasons.map((reason) => (
                  <Chip key={reason}>{reason}</Chip>
                ))}
              </div>
              {item.snippet === null ? null : (
                <RichText
                  className="er-mention-snippet ui-muted"
                  text={item.snippet}
                  currentApp="errors"
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
