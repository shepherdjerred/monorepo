import type { MouseEvent } from "react";
import {
  Button,
  Chip,
  Dialog,
  DialogClose,
  RelativeTime,
  Section,
  State,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import type { FeedHealthItem } from "@shepherdjerred/feeds/shared/contract.ts";
import {
  feedHealthStatus,
  formatAutoReadBadge,
  sortFeedsForHealth,
} from "./model.ts";

function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

export type FeedsTableProps = {
  readonly feeds: readonly FeedHealthItem[];
  readonly nowSeconds?: number | undefined;
  readonly deletingId?: number | undefined;
  readonly onEdit: (feed: FeedHealthItem) => void;
  readonly onDelete: (feed: FeedHealthItem) => void;
  readonly onNavigate?: ((href: string) => void) | undefined;
};

export function FeedsTable({
  feeds,
  nowSeconds,
  deletingId,
  onEdit,
  onDelete,
  onNavigate,
}: FeedsTableProps): React.JSX.Element {
  const orderedFeeds = sortFeedsForHealth(feeds);
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label="Configured feeds"
      className="ui-table-scroll"
    >
      <table className="ui-table fd-feeds-table" data-stack>
        <thead>
          <tr>
            <th scope="col">Feed</th>
            <th scope="col">Status</th>
            <th scope="col">Category</th>
            <th scope="col">Source</th>
            <th scope="col">Endpoint &amp; Rules</th>
            <th scope="col">Last Poll</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {orderedFeeds.map((feed) => {
            const status = feedHealthStatus(feed);
            const feedHref = `/feed/${String(feed.id)}`;
            const isDeleting = deletingId === feed.id;

            return (
              <tr key={feed.id}>
                <th scope="row" className="fd-feed-name" data-wrap>
                  <div className="fd-entry-title-row">
                    <a
                      href={feedHref}
                      className="fd-entry-link"
                      onClick={(event) => {
                        if (
                          onNavigate !== undefined &&
                          isPlainLeftClick(event)
                        ) {
                          event.preventDefault();
                          onNavigate(feedHref);
                        }
                      }}
                    >
                      {feed.title}
                    </a>
                  </div>
                  <div className="fd-chip-line">
                    {feed.unreadCount > 0 ? (
                      <Chip label="Unread" value={feed.unreadCount} />
                    ) : null}
                    {feed.hidden ? (
                      <Chip label="Stream" value="Hidden" severity="unknown" />
                    ) : null}
                  </div>
                </th>
                <td className="fd-feed-status" data-label="Status">
                  <StatusGlyph
                    severity={status.severity}
                    label={status.label}
                  />
                </td>
                <td className="fd-feed-category" data-label="Category">
                  {feed.category}
                </td>
                <td className="fd-feed-source" data-label="Source">
                  <Chip
                    {...(feed.source === "user" ? { severity: "info" } : {})}
                  >
                    {feed.source === "code" ? "Code" : "User"}
                  </Chip>
                </td>
                <td className="fd-feed-endpoint" data-label="Endpoint">
                  <div className="fd-endpoint-stack">
                    <span
                      className="ui-mono ui-truncate fd-url"
                      title={feed.displayUrl}
                    >
                      {feed.displayUrl}
                    </span>
                    {feed.autoRead === null ? null : (
                      <Chip
                        label="Auto-read"
                        value={formatAutoReadBadge(feed.autoRead)}
                      />
                    )}
                  </div>
                </td>
                <td className="fd-feed-poll" data-label="Last poll" data-wrap>
                  <div className="fd-poll-stack">
                    <div className="fd-poll-line">
                      {feed.lastStatus === null ? null : (
                        <span className="ui-mono">
                          HTTP {String(feed.lastStatus)}
                        </span>
                      )}
                      {feed.lastPolledAt === null ? (
                        <span className="ui-muted">Never</span>
                      ) : (
                        <RelativeTime
                          value={feed.lastPolledAt * 1000}
                          {...(nowSeconds === undefined
                            ? {}
                            : { now: nowSeconds * 1000 })}
                        />
                      )}
                      {feed.consecutiveFailures > 0 ? (
                        <span className="fd-failure-streak">
                          ({String(feed.consecutiveFailures)} failed)
                        </span>
                      ) : null}
                    </div>
                    {feed.lastError === null ? null : (
                      <p className="fd-feed-error">{feed.lastError}</p>
                    )}
                  </div>
                </td>
                <td className="fd-feed-actions" data-label="Actions">
                  {feed.source === "user" ? (
                    <div className="fd-row-actions">
                      <Button
                        type="button"
                        onClick={() => {
                          onEdit(feed);
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => {
                          onDelete(feed);
                        }}
                      >
                        {isDeleting ? "Deleting…" : "Delete"}
                      </Button>
                    </div>
                  ) : (
                    <span className="ui-muted">Code</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function FeedsSection({
  feeds,
  isPending,
  errorMessage,
  deletingId,
  onEditFeed,
  onDeleteFeed,
  onNavigate,
}: {
  readonly feeds: readonly FeedHealthItem[] | undefined;
  readonly isPending: boolean;
  readonly errorMessage: string | undefined;
  readonly deletingId: number | undefined;
  readonly onEditFeed: (feed: FeedHealthItem) => void;
  readonly onDeleteFeed: (feed: FeedHealthItem) => void;
  readonly onNavigate: (href: string) => void;
}): React.JSX.Element {
  return (
    <Section title="Feeds" count={feeds?.length}>
      {isPending ? (
        <State kind="loading">Loading feeds…</State>
      ) : errorMessage === undefined ? (
        feeds === undefined || feeds.length === 0 ? (
          <State kind="empty">No feeds configured.</State>
        ) : (
          <FeedsTable
            feeds={feeds}
            deletingId={deletingId}
            onEdit={onEditFeed}
            onDelete={onDeleteFeed}
            onNavigate={onNavigate}
          />
        )
      ) : (
        <State kind="error">{errorMessage}</State>
      )}
    </Section>
  );
}

export function DeleteFeedDialog({
  target,
  isDeleting,
  onClose,
  onConfirm,
}: {
  readonly target: FeedHealthItem | undefined;
  readonly isDeleting: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}): React.JSX.Element {
  return (
    <Dialog
      open={target !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="sm"
      title="Delete user feed?"
      description={
        <>
          Remove <strong className="ui-strong">{target?.title ?? ""}</strong>{" "}
          and all of its stored entries?
        </>
      }
      actions={
        <>
          <DialogClose render={<Button type="button" />}>Cancel</DialogClose>
          <Button
            type="button"
            variant="danger"
            disabled={isDeleting}
            onClick={onConfirm}
          >
            {isDeleting ? "Deleting…" : "Delete feed"}
          </Button>
        </>
      }
    />
  );
}
