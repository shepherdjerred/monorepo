import { EntityChip, RichText } from "@shepherdjerred/console-client";
import { Banner, Chip, Section, State } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { queryOptions, useQuery } from "@tanstack/react-query";
import {
  FindingMentionsInputSchema,
  FindingMentionsResultSchema,
  type FindingMentionsResult,
} from "#shared/finding-ref.ts";
import { securityKeys } from "#client/api.ts";
import { requestTrpc, SecurityApiError } from "#client/api-wire.ts";

function formatUnavailableSources(
  sources: FindingMentionsResult["sources"],
): string {
  return sources
    .map((entry) =>
      entry.error === undefined
        ? entry.source
        : `${entry.source}: ${entry.error}`,
    )
    .join("; ");
}

function findingMentionsQuery(ref: string) {
  return queryOptions({
    queryKey: [...securityKeys.all, "findingMentions", ref] as const,
    queryFn: async ({ signal }) => {
      try {
        const value = await requestTrpc({
          method: "GET",
          procedure: "findingMentions",
          payload: FindingMentionsInputSchema.parse({ ref }),
          output: FindingMentionsResultSchema,
          signal,
        });
        signal.throwIfAborted();
        return { kind: "data", value } as const;
      } catch (error) {
        signal.throwIfAborted();
        if (
          error instanceof SecurityApiError &&
          (error.code === "UNAUTHORIZED" ||
            error.code === "FORBIDDEN" ||
            error.code === "NOT_FOUND")
        ) {
          return { kind: "unavailable", error } as const;
        }
        throw error;
      }
    },
  });
}

export function useFindingMentions(ref: string, enabled: boolean) {
  const query = useQuery({
    ...findingMentionsQuery(ref),
    enabled,
    retry: false,
  });
  const state = Loaded.fromQueryOutcome(query);
  return {
    mentions: Loaded.getOrElse(state, undefined),
    mentionsLoading: state.status === "loading",
    mentionsError:
      state.status === "error" ? Loaded.messageOf(state.errors[0].error) : null,
  };
}

export function FindingMentionedInSection({
  result,
  loading = false,
  error = null,
}: {
  readonly result?: FindingMentionsResult | undefined;
  readonly loading?: boolean;
  readonly error?: string | null;
}): React.JSX.Element {
  const unavailable =
    result?.sources.filter((entry) => entry.status === "unavailable") ?? [];
  const entries = result?.items ?? [];
  const incomplete = error !== null || unavailable.length > 0;

  return (
    <Section
      title="Mentioned in"
      {...(entries.length > 0 ? { count: entries.length } : {})}
    >
      {error === null ? null : (
        <Banner severity="warning" label="Lookup unavailable">
          {`Could not check backlinks: ${error}`}
        </Banner>
      )}
      {unavailable.length > 0 ? (
        <Banner severity="warning" label="Partial results">
          {`Some backlink sources could not be reached (${formatUnavailableSources(unavailable)}).`}
        </Banner>
      ) : null}
      {loading && result === undefined ? (
        <State kind="loading">Checking backlinks…</State>
      ) : entries.length > 0 ? (
        <ul className="sec-list" aria-label="Mentioned in">
          {entries.map((entry) => (
            <li
              key={`${entry.kind}:${entry.identifier}`}
              className="sec-learning-card"
            >
              <div className="sec-row-center">
                <EntityChip
                  refId={entry.identifier}
                  showKind
                  currentApp="hub"
                />
                <span className="sec-sub-name">{entry.title}</span>
                <Chip>{entry.status}</Chip>
                {entry.reasons.map((reason) => (
                  <Chip key={reason}>{reason}</Chip>
                ))}
              </div>
              {entry.snippet === null ? null : (
                <RichText
                  className="ui-muted"
                  text={entry.snippet}
                  currentApp="hub"
                />
              )}
            </li>
          ))}
        </ul>
      ) : incomplete ? null : (
        <State kind="empty">Not mentioned elsewhere yet.</State>
      )}
    </Section>
  );
}
