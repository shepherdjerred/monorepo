import { useInfiniteQuery } from "@tanstack/react-query";
import { useId, useState, type SubmitEvent } from "react";
import {
  Button,
  Chip,
  RelativeTime,
  SearchField,
  State,
} from "@shepherdjerred/console-ui";
import { RouterLink } from "@shepherdjerred/console-client";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  QueueFilterSchema,
  StateSchema,
  type CasePage,
  type CaseSummary,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { loadFailed, protectedResult } from "./inbox-data.ts";
import { inboxHref, PRODUCTS, VIEWS, type InboxSearch } from "./inbox-model.ts";
import { useTRPCClient } from "./trpc.ts";

export const CHANNEL_LABELS = {
  manual: "Manual intake",
  "scout-discord": "Discord DM",
  "scout-web": "Scout web",
  "github-issue": "GitHub issue",
  media: "Title report",
  "streambot-web": "Web remote",
  minecraft: "Minecraft /ticket",
  "bsk-web": "Lesson support",
} as const;

function CaseRow({
  item,
  selected,
  search,
}: {
  readonly item: CaseSummary;
  readonly selected: boolean;
  readonly search: InboxSearch;
}): React.JSX.Element {
  const product = PRODUCTS[item.product];
  const Icon = product.icon;
  return (
    <li>
      <RouterLink
        href={inboxHref({ ...search, case: item.id })}
        className="support-queue-link"
        aria-current={selected ? "page" : undefined}
      >
        <span className="support-row">
          <span className="support-queue-product">
            <Icon aria-hidden="true" /> {product.label}
          </span>
          <RelativeTime value={item.updatedAt} />
        </span>
        <strong>{item.title ?? item.id}</strong>
        <span className="support-row support-row-wrap">
          <span>
            {item.requester ?? "Requester"} · {CHANNEL_LABELS[item.channel]}
          </span>
          <span className="ui-chips">
            {item.hasDraft && <Chip severity="ok">Draft</Chip>}
            {item.priority === "high" && <Chip severity="warning">High</Chip>}
            {item.environment === "beta" && <Chip>Beta</Chip>}
          </span>
        </span>
      </RouterLink>
    </li>
  );
}

function readPages(
  pages: QueryOutcome<CasePage>[],
): QueryOutcome<CaseSummary[]> {
  const items = [];
  for (const page of pages) {
    if (page.kind === "unavailable") return page;
    items.push(...page.value.items);
  }
  return {
    kind: "data",
    value: [...new Map(items.map((item) => [item.id, item])).values()],
  };
}

/** Scope private data to the authenticated operator. The URL is the committed search. */
export function useQueue(scope: string, search: InboxSearch) {
  const client = useTRPCClient();
  const view = search.view ?? "needs-reply";
  const parsedFilter = QueueFilterSchema.safeParse(view);
  const input = {
    limit: 40,
    product: search.product,
    state: StateSchema.safeParse(view).data,
    filter: parsedFilter.data,
    search: search.q,
  };
  const query = useInfiniteQuery({
    queryKey: ["support", scope, "queue", input],
    queryFn: ({ pageParam, signal }) =>
      protectedResult(() =>
        client.list.query(
          { ...input, cursor: pageParam === "" ? undefined : pageParam },
          { signal },
        ),
      ),
    initialPageParam: "",
    getNextPageParam: (last, pages) =>
      pages.some((page) => page.kind === "unavailable") ||
      last.kind === "unavailable"
        ? undefined
        : (last.value.nextCursor ?? undefined),
  });
  return {
    ...query,
    loaded: Loaded.fromQueryOutcome({
      ...query,
      data: query.data === undefined ? undefined : readPages(query.data.pages),
    }),
  };
}

function QueueSearch({
  value,
  onSearch,
}: {
  readonly value: string;
  readonly onSearch: (query: string) => void;
}): React.JSX.Element {
  const [text, setText] = useState(value);

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    onSearch(text.trim());
  }

  return (
    <form className="support-search" onSubmit={submit}>
      <SearchField
        label="Search cases"
        placeholder="Case ID, title or requester"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
        maxLength={120}
      />
      <Button type="submit" disabled={text.trim() === value}>
        Search
      </Button>
    </form>
  );
}

export function CaseQueue({
  queue,
  search,
  selected,
  onSearch,
}: {
  readonly queue: ReturnType<typeof useQueue>;
  readonly search: InboxSearch;
  readonly selected: string | undefined;
  readonly onSearch: (query: string) => void;
}): React.JSX.Element {
  const heading = useId();
  const view = VIEWS[search.view ?? "needs-reply"];
  return (
    <section className="support-queue" aria-labelledby={heading}>
      <header className="support-queue-head">
        <h2 id={heading}>
          {search.product === undefined
            ? view.label
            : PRODUCTS[search.product].label}
        </h2>
        <QueueSearch
          key={search.q ?? ""}
          value={search.q ?? ""}
          onSearch={onSearch}
        />
      </header>
      <LoadingBlock
        values={{ items: queue.loaded }}
        fallback={<State kind="loading">Loading cases…</State>}
        renderError={(errors) => (
          <State
            kind="error"
            action={
              <Button
                onClick={() => {
                  void queue.refetch();
                }}
              >
                Retry
              </Button>
            }
          >
            {loadFailed(errors[0].error, "Cases")}
          </State>
        )}
      >
        {({ items }, meta) => (
          <>
            {meta.errors.length > 0 && (
              <p className="support-stale" role="status">
                Could not refresh cases. Showing the last available results.
              </p>
            )}
            {items.length === 0 ? (
              <State kind="empty">
                {search.q === undefined
                  ? "No cases in this queue."
                  : "No cases match your search."}
              </State>
            ) : (
              <ul className="support-case-list" role="list">
                {items.map((item) => (
                  <CaseRow
                    key={item.id}
                    item={item}
                    selected={selected === item.id}
                    search={search}
                  />
                ))}
              </ul>
            )}
            {queue.hasNextPage && (
              <div className="support-more">
                <Button
                  disabled={queue.isFetchingNextPage}
                  onClick={() => {
                    void queue.fetchNextPage();
                  }}
                >
                  {queue.isFetchingNextPage ? "Loading…" : "Load more"}
                </Button>
              </div>
            )}
          </>
        )}
      </LoadingBlock>
    </section>
  );
}
