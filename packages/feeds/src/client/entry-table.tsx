import { useRef, type MouseEvent, type RefObject } from "react";
import { CircleCheckIcon, CircleIcon, StarIcon } from "lucide-react";
import {
  Button,
  Chip,
  IconButton,
  Kbd,
  RelativeTime,
  SearchField,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type {
  EntryListItem,
  EntryView,
} from "@shepherdjerred/feeds/shared/contract.ts";
import { entryHostname, type EntriesRoute } from "./model.ts";

function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

export type SearchToolbarProps = {
  readonly pathname: string;
  readonly route: EntriesRoute;
  readonly query: string;
  readonly inputRef?: RefObject<HTMLInputElement | null> | undefined;
  readonly onQueryChange: (next: string) => void;
};

export function EntriesSearchToolbar({
  pathname,
  route,
  query,
  inputRef,
  onQueryChange,
}: SearchToolbarProps): React.JSX.Element {
  const lastCompositionEndAt = useRef<number | null>(null);

  return (
    <search className="fd-search">
      <form
        method="GET"
        action={pathname}
        className="ui-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          onQueryChange(query);
        }}
      >
        {route.category !== undefined && route.view === "all" ? (
          <input type="hidden" name="view" value="all" />
        ) : null}
        <SearchField
          label="Search"
          ref={inputRef}
          name="q"
          value={query}
          placeholder="Filter headlines or body…"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          onCompositionEnd={(event) => {
            lastCompositionEndAt.current = event.nativeEvent.timeStamp;
          }}
          onChange={(event) => {
            onQueryChange(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (event.nativeEvent.isComposing) return;
            const endedAt = lastCompositionEndAt.current;
            if (
              endedAt !== null &&
              Math.abs(event.nativeEvent.timeStamp - endedAt) < 50
            ) {
              return;
            }
            onQueryChange(event.currentTarget.value);
          }}
        />
        <Button type="submit">Search</Button>
        <span className="ui-muted fd-shortcuts-hint">
          Shortcuts: <Kbd>j</Kbd>/<Kbd>k</Kbd> move · <Kbd>o</Kbd> open ·{" "}
          <Kbd>m</Kbd> read · <Kbd>s</Kbd> star · <Kbd>/</Kbd> search ·{" "}
          <Kbd>r</Kbd> refresh
        </span>
      </form>
    </search>
  );
}

export type EntryTableProps = {
  readonly entries: readonly EntryListItem[];
  readonly view: EntryView;
  readonly activeIndex: number | undefined;
  readonly nextCursor: number | null;
  readonly totalMatching: number;
  readonly isLoadingMore?: boolean | undefined;
  readonly nowSeconds?: number | undefined;
  readonly onSelectIndex?: ((index: number) => void) | undefined;
  readonly onToggleRead: (entry: EntryListItem) => void;
  readonly onToggleStar: (entry: EntryListItem) => void;
  readonly onLoadMore?: (() => void) | undefined;
  readonly onNavigate?: ((href: string) => void) | undefined;
};

export function EntryTable({
  entries,
  view,
  activeIndex,
  nextCursor,
  totalMatching,
  isLoadingMore = false,
  nowSeconds,
  onSelectIndex,
  onToggleRead,
  onToggleStar,
  onLoadMore,
  onNavigate,
}: EntryTableProps): React.JSX.Element {
  const showAutoReadBadge = view === "all" || view === "auto-read";

  return (
    <>
      <div
        tabIndex={0}
        role="region"
        aria-label="Feed entries"
        className="ui-table-scroll"
      >
        <table className="ui-table" data-stack>
          <thead>
            <tr>
              <th scope="col">Entry</th>
              <th scope="col" className="fd-col-feed">
                Feed
              </th>
              <th scope="col" className="fd-col-meta">
                Published
              </th>
              <th scope="col" className="fd-col-actions">
                <span className="ui-sr-only">Star and read status</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry, index) => {
              const isActive = index === activeIndex;
              const host = entryHostname(entry.url);
              const metaParts: string[] = [];
              if (entry.author.trim().length > 0) {
                metaParts.push(entry.author.trim());
              }
              if (host.length > 0) {
                metaParts.push(host);
              }
              const feedHref = `/feed/${String(entry.feed.id)}`;

              return (
                <tr
                  key={entry.id}
                  data-unread={entry.isRead ? undefined : ""}
                  data-current={isActive ? "" : undefined}
                  onClick={() => {
                    onSelectIndex?.(index);
                  }}
                >
                  <th scope="row" className="fd-cell-title" data-wrap>
                    <div className="fd-entry-headline">
                      {entry.isRead ? null : (
                        <span className="fd-unread-dot" aria-hidden="true" />
                      )}
                      <a
                        href={entry.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="fd-entry-link"
                      >
                        {entry.title}
                      </a>
                      {showAutoReadBadge && entry.autoReadMatched ? (
                        <span className="fd-inline-chip">
                          <Chip
                            label="Rule"
                            value="Auto-read"
                            severity="info"
                          />
                        </span>
                      ) : null}
                    </div>
                  </th>
                  <td className="fd-cell-feed" data-label="Feed">
                    <a
                      href={feedHref}
                      className="fd-feed-chip-link"
                      onClick={(event) => {
                        event.stopPropagation();
                        if (
                          onNavigate !== undefined &&
                          isPlainLeftClick(event)
                        ) {
                          event.preventDefault();
                          onNavigate(feedHref);
                        }
                      }}
                    >
                      <Chip
                        label={entry.feed.category}
                        value={entry.feed.title}
                      />
                    </a>
                  </td>
                  <td className="fd-cell-meta" data-label="Published">
                    <div className="fd-meta-stack">
                      {metaParts.length === 0 ? null : (
                        <span
                          className="ui-muted ui-truncate fd-meta-source"
                          title={metaParts.join(" · ")}
                        >
                          {metaParts.join(" · ")}
                        </span>
                      )}
                      <RelativeTime
                        value={entry.publishedAt * 1000}
                        {...(nowSeconds === undefined
                          ? {}
                          : { now: nowSeconds * 1000 })}
                      />
                    </div>
                  </td>
                  <td className="fd-cell-actions" data-label="Actions">
                    <div className="fd-row-actions">
                      <IconButton
                        icon={StarIcon}
                        label={entry.isStarred ? "Remove star" : "Star entry"}
                        aria-pressed={entry.isStarred}
                        {...(entry.isStarred
                          ? { className: "fd-star-active" }
                          : {})}
                        onClick={(event) => {
                          event.stopPropagation();
                          onToggleStar(entry);
                        }}
                      />

                      <IconButton
                        icon={entry.isRead ? CircleIcon : CircleCheckIcon}
                        label={entry.isRead ? "Mark unread" : "Mark read"}
                        aria-pressed={!entry.isRead}
                        {...(entry.isRead
                          ? {}
                          : { className: "fd-unread-active" })}
                        onClick={(event) => {
                          event.stopPropagation();
                          onToggleRead(entry);
                        }}
                      />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {nextCursor === null ? null : (
        <div className="ui-section-foot">
          <Button
            type="button"
            disabled={isLoadingMore}
            onClick={() => {
              onLoadMore?.();
            }}
          >
            {isLoadingMore ? "Loading…" : "Load more"}
          </Button>
          <span className="ui-count">
            Showing {entries.length} of {totalMatching}
          </span>
        </div>
      )}
    </>
  );
}

export type EntriesSectionProps = {
  readonly route: EntriesRoute;
  readonly title: string;
  readonly pathname: string;
  readonly query: string;
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly data: Loaded<{
    readonly entries: readonly EntryListItem[];
    readonly nextCursor: number | null;
    readonly totalMatching: number;
  }>;
  readonly onRetry: () => void;
  readonly isFetchingNextPage: boolean;
  readonly activeIndex: number | undefined;
  readonly onQueryChange: (next: string) => void;
  readonly onSelectIndex: (index: number) => void;
  readonly onToggleRead: (entry: EntryListItem) => void;
  readonly onToggleStar: (entry: EntryListItem) => void;
  readonly onLoadMore: () => void;
  readonly onNavigate: (href: string) => void;
};

export function EntriesSection(props: EntriesSectionProps): React.JSX.Element {
  const trimmed = props.query.trim();
  const available = Loaded.getOrElse(props.data, undefined);
  return (
    <Section
      title="Entries"
      count={
        available === undefined
          ? undefined
          : `${String(available.entries.length)} of ${String(available.totalMatching)}`
      }
    >
      <EntriesSearchToolbar
        pathname={props.pathname}
        route={props.route}
        query={props.query}
        inputRef={props.searchInputRef}
        onQueryChange={props.onQueryChange}
      />
      <LoadingBlock
        values={{ view: props.data }}
        fallback={<State kind="loading">Loading entries…</State>}
        renderError={([failure]) => (
          <State
            kind="error"
            action={<Button onClick={props.onRetry}>Retry</Button>}
          >
            {Loaded.messageOf(failure.error)}
          </State>
        )}
      >
        {({ view }, { errors: [failure] }) => (
          <>
            {failure !== undefined && (
              <p className="fd-banner-error" role="status">
                Showing the last known entries. Update failed:{" "}
                {Loaded.messageOf(failure.error)}
              </p>
            )}
            {view.entries.length === 0 ? (
              <State kind="empty">
                {trimmed.length > 0
                  ? `No entries match “${trimmed}”.`
                  : "No entries in this view."}
              </State>
            ) : (
              <EntryTable
                {...view}
                view={props.route.view}
                activeIndex={props.activeIndex}
                isLoadingMore={props.isFetchingNextPage}
                onSelectIndex={props.onSelectIndex}
                onToggleRead={props.onToggleRead}
                onToggleStar={props.onToggleStar}
                onLoadMore={props.onLoadMore}
                onNavigate={props.onNavigate}
              />
            )}
          </>
        )}
      </LoadingBlock>
    </Section>
  );
}
