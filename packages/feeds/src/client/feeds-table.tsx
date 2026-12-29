import { useMemo } from "react";
import { RouterLink } from "@shepherdjerred/console-client";
import {
  Button,
  Chip,
  DataTable,
  Dialog,
  DialogClose,
  RelativeTime,
  Section,
  State,
  StatusGlyph,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { FeedHealthItem } from "@shepherdjerred/feeds/shared/contract.ts";
import {
  feedHealthStatus,
  formatAutoReadBadge,
  sortFeedsForHealth,
} from "./model.ts";

export type FeedsTableProps = {
  readonly feeds: readonly FeedHealthItem[];
  readonly nowSeconds?: number | undefined;
  readonly deletingId?: number | undefined;
  readonly onEdit: (feed: FeedHealthItem) => void;
  readonly onDelete: (feed: FeedHealthItem) => void;
};

function feedHealthSortRank(feed: FeedHealthItem): number {
  if (feed.consecutiveFailures > 0) return 1000 + feed.consecutiveFailures;
  if (feed.lastStatus === 200 || feed.lastStatus === 304) return 0;
  return feed.lastPolledAt === null || feed.lastStatus === null ? 1 : 500;
}

function feedSearchText(feed: FeedHealthItem): string {
  const status = feedHealthStatus(feed);
  return [
    feed.title,
    feed.category,
    feed.source,
    status.label,
    feed.displayUrl,
    feed.lastError ?? "",
  ].join(" ");
}

export function FeedsTable({
  feeds,
  nowSeconds,
  deletingId,
  onEdit,
  onDelete,
}: FeedsTableProps): React.JSX.Element {
  const orderedFeeds = useMemo(() => sortFeedsForHealth(feeds), [feeds]);
  const columns = useMemo<readonly DataTableColumn<FeedHealthItem>[]>(
    () => [
      {
        key: "feed",
        header: "Feed",
        wrap: true,
        sortValue: (feed) => feed.title,
        render: (feed) => {
          const feedHref = `/feed/${String(feed.id)}`;
          return (
            <div className="fd-feed-name">
              <div className="fd-entry-title-row">
                <RouterLink href={feedHref} className="fd-entry-link">
                  {feed.title}
                </RouterLink>
              </div>
              <div className="fd-chip-line">
                {feed.unreadCount > 0 ? (
                  <Chip label="Unread" value={feed.unreadCount} />
                ) : null}
                {feed.hidden ? (
                  <Chip label="Stream" value="Hidden" severity="unknown" />
                ) : null}
              </div>
            </div>
          );
        },
      },
      {
        key: "status",
        header: "Status",
        sortValue: feedHealthSortRank,
        exportValue: (feed) => feedHealthStatus(feed).label,
        render: (feed) => {
          const status = feedHealthStatus(feed);
          return (
            <StatusGlyph severity={status.severity} label={status.label} />
          );
        },
      },
      {
        key: "category",
        header: "Category",
        sortValue: (feed) => feed.category,
        render: (feed) => feed.category,
      },
      {
        key: "source",
        header: "Source",
        sortValue: (feed) => feed.source,
        render: (feed) => (
          <Chip {...(feed.source === "user" ? { severity: "info" } : {})}>
            {feed.source === "code" ? "Code" : "User"}
          </Chip>
        ),
      },
      {
        key: "endpoint",
        header: "Endpoint & Rules",
        exportValue: (feed) => feed.displayUrl,
        render: (feed) => (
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
        ),
      },
      {
        key: "lastPoll",
        header: "Last Poll",
        wrap: true,
        sortValue: (feed) => feed.lastPolledAt,
        render: (feed) => (
          <div className="fd-poll-stack">
            <div className="fd-poll-line">
              {feed.lastStatus === null ? null : (
                <span className="ui-mono">HTTP {String(feed.lastStatus)}</span>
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
        ),
      },
      {
        key: "actions",
        header: "Actions",
        render: (feed) => {
          const isDeleting = deletingId === feed.id;
          return feed.source === "user" ? (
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
          );
        },
      },
    ],
    [deletingId, nowSeconds, onDelete, onEdit],
  );

  return (
    <div className="fd-feeds-table">
      <DataTable
        caption="Configured feeds"
        hideCaption
        stack
        rows={orderedFeeds}
        rowKey={(feed) => String(feed.id)}
        rowLabel={(feed) => feed.title}
        columns={columns}
        searchText={feedSearchText}
        searchPlaceholder="Filter feeds…"
        countNoun={{ one: "feed", other: "feeds" }}
        emptyMessage="No feeds configured."
      />
    </div>
  );
}

export function FeedsSection({
  feeds,
  onRetry,
  deletingId,
  onEditFeed,
  onDeleteFeed,
}: {
  readonly feeds: Loaded<readonly FeedHealthItem[]>;
  readonly onRetry: () => void;
  readonly deletingId: number | undefined;
  readonly onEditFeed: (feed: FeedHealthItem) => void;
  readonly onDeleteFeed: (feed: FeedHealthItem) => void;
}): React.JSX.Element {
  return (
    <Section title="Feeds" count={Loaded.getOrElse(feeds, undefined)?.length}>
      <LoadingBlock
        values={{ feeds }}
        fallback={<State kind="loading">Loading feeds…</State>}
        renderError={([failure]) => (
          <State kind="error" action={<Button onClick={onRetry}>Retry</Button>}>
            {Loaded.messageOf(failure.error)}
          </State>
        )}
      >
        {({ feeds: data }, { errors: [failure] }) => (
          <>
            {failure !== undefined && (
              <p className="fd-banner-error" role="status">
                Showing the last known feeds. Refresh failed:{" "}
                {Loaded.messageOf(failure.error)}
              </p>
            )}
            {data.length === 0 ? (
              <State kind="empty">No feeds configured.</State>
            ) : (
              <FeedsTable
                feeds={data}
                deletingId={deletingId}
                onEdit={onEditFeed}
                onDelete={onDeleteFeed}
              />
            )}
          </>
        )}
      </LoadingBlock>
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
