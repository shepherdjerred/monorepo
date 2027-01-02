import { Banner } from "@shepherdjerred/console-ui/components/banner.tsx";
import { Chip } from "@shepherdjerred/console-ui/components/chip.tsx";
import { Section } from "@shepherdjerred/console-ui/components/section.tsx";
import { State } from "@shepherdjerred/console-ui/components/state.tsx";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { EntityChip, type ConsoleAppId } from "./entity-chip.tsx";
import { RichText } from "./rich-text.tsx";

const MentionedInResponseSchema = z.object({
  refs: z.array(z.string().min(1)).optional(),
  items: z.array(
    z.object({
      identifier: z.string().min(1),
      kind: z.enum(["tracker-issue", "forum-thread", "incident"]),
      title: z.string(),
      status: z.string(),
      url: z.string().min(1),
      reasons: z.array(z.enum(["relation", "link", "mention"])).min(1),
      snippet: z.string().nullable(),
      updatedAt: z.iso.datetime(),
    }),
  ),
  sources: z.array(
    z.object({
      source: z.string().min(1),
      status: z.enum(["ok", "unavailable"]),
      error: z.string().optional(),
    }),
  ),
});

export type MentionedInItem = {
  readonly identifier: string;
  readonly kind: "tracker-issue" | "forum-thread" | "incident";
  readonly title: string;
  readonly status: string;
  readonly url: string;
  readonly reasons: readonly ("relation" | "link" | "mention")[];
  readonly snippet: string | null;
  readonly updatedAt: string;
};

export type MentionedInSource = {
  readonly source: string;
  readonly status: "ok" | "unavailable";
  readonly error?: string | undefined;
};

export type MentionedInData = {
  readonly refs?: readonly string[] | undefined;
  readonly items: readonly MentionedInItem[];
  readonly sources: readonly MentionedInSource[];
};

export type MentionedInSectionProps = {
  readonly currentApp: ConsoleAppId;
  readonly mentions?: MentionedInData | undefined;
  readonly isPending?: boolean;
  readonly failureMessage?: string | null;
  readonly className?: string;
  readonly testId?: string;
};

function unavailableSummary(sources: readonly MentionedInSource[]): string {
  return sources
    .map((entry) =>
      entry.error === undefined
        ? entry.source
        : `${entry.source} (${entry.error})`,
    )
    .join(", ");
}

function MentionsBody({
  currentApp,
  items,
  isPending,
  hasData,
  hasFailure,
}: {
  readonly currentApp: ConsoleAppId;
  readonly items: readonly MentionedInItem[];
  readonly isPending: boolean;
  readonly hasData: boolean;
  readonly hasFailure: boolean;
}): React.JSX.Element | null {
  if (isPending && !hasData) {
    return <State kind="loading">Checking mentions…</State>;
  }
  if (items.length === 0) {
    return hasFailure ? null : (
      <State kind="empty">Not mentioned elsewhere yet.</State>
    );
  }
  return (
    <ul className="cc-mentions-list" aria-label="Mentioned in">
      {items.map((item) => (
        <li
          key={`${item.kind}:${item.identifier}`}
          className="cc-mentions-item"
        >
          <div className="cc-mentions-head">
            <EntityChip
              refId={item.identifier}
              showKind
              currentApp={currentApp}
            />
            <Chip>{item.status}</Chip>
            {item.reasons.map((reason) => (
              <Chip key={reason}>{reason}</Chip>
            ))}
          </div>
          <a
            className="cc-mentions-title"
            href={item.url}
            target="_blank"
            rel="noreferrer"
          >
            {item.title}
          </a>
          {item.snippet === null ? null : (
            <RichText
              as="p"
              className="cc-mentions-snippet ui-muted"
              text={item.snippet}
              currentApp={currentApp}
              urls
            />
          )}
        </li>
      ))}
    </ul>
  );
}

function MentionsBanners({
  failureMessage,
  unavailable,
}: {
  readonly failureMessage: string | null;
  readonly unavailable: readonly MentionedInSource[];
}): React.JSX.Element {
  return (
    <>
      {failureMessage === null ? null : (
        <Banner severity="warning" label="Unavailable">
          Backlink lookup failed: {failureMessage}
        </Banner>
      )}
      {unavailable.length > 0 ? (
        <Banner severity="warning" label="Partial results">
          Unavailable sources: {unavailableSummary(unavailable)}
        </Banner>
      ) : null}
    </>
  );
}

/**
 * Shared read-time "Mentioned in" backlinks section built on `EntityChip`,
 * `RichText`, and console-ui primitives. Preserves partial/failing upstream
 * `unavailable` warnings and never renders an empty state while degraded.
 */
export function MentionedInSection({
  currentApp,
  mentions,
  isPending = false,
  failureMessage = null,
  className,
  testId = "mentioned-in",
}: MentionedInSectionProps): React.JSX.Element {
  const items = mentions?.items ?? [];
  const refs = mentions?.refs ?? [];
  const unavailable = (mentions?.sources ?? []).filter(
    (entry) => entry.status === "unavailable",
  );
  const hasFailure = failureMessage !== null || unavailable.length > 0;
  const wrapperClass =
    className === undefined ? "cc-mentions" : `cc-mentions ${className}`;

  return (
    <Section
      title="Mentioned in"
      {...(items.length > 0 ? { count: items.length } : {})}
    >
      <div className={wrapperClass} data-testid={testId}>
        {refs.length > 0 ? (
          <div className="cc-mentions-refs" aria-label="Referenced entities">
            {refs.map((ref) => (
              <EntityChip key={ref} refId={ref} currentApp={currentApp} />
            ))}
          </div>
        ) : null}

        <MentionsBanners
          failureMessage={failureMessage}
          unavailable={unavailable}
        />

        <MentionsBody
          currentApp={currentApp}
          items={items}
          isPending={isPending}
          hasData={mentions !== undefined}
          hasFailure={hasFailure}
        />
      </div>
    </Section>
  );
}

/**
 * Fetches read-time backlinks from a same-origin JSON endpoint via TanStack
 * Query and renders them with `MentionedInSection`.
 */
export function RemoteMentionedInSection({
  currentApp,
  endpoint,
  className,
  testId,
}: {
  readonly currentApp: ConsoleAppId;
  readonly endpoint: string;
  readonly className?: string;
  readonly testId?: string;
}): React.JSX.Element {
  const query = useQuery({
    queryKey: ["mentioned-in", endpoint],
    queryFn: async ({ signal }) => {
      const response = await fetch(endpoint, {
        credentials: "same-origin",
        headers: { accept: "application/json" },
        signal,
      });
      if (!response.ok) {
        throw new Error(`HTTP ${String(response.status)}`);
      }
      return MentionedInResponseSchema.parse(await response.json());
    },
    retry: 1,
  });
  const failureMessage =
    query.error === null
      ? null
      : query.error instanceof Error
        ? query.error.message
        : "Unable to load mentions";
  return (
    <MentionedInSection
      currentApp={currentApp}
      mentions={query.data}
      isPending={query.isPending}
      failureMessage={failureMessage}
      {...(className === undefined ? {} : { className })}
      {...(testId === undefined ? {} : { testId })}
    />
  );
}
