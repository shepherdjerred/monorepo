import {
  Banner,
  Button,
  FigureStrip,
  HeaderBar,
  Pager,
  SearchField,
  State,
  StatusDot,
} from "@shepherdjerred/console-ui";
import type { AdminMessagesResponse } from "@shepherdjerred/mail/shared/contract.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useAdminMessages, useAdminOverview } from "./api.ts";
import {
  buildOutboxFigures,
  formatRelayMeta,
  hasActiveOutboxFilter,
  outboxDocumentTitle,
  outboxFilterHeading,
  parseOutboxFilter,
  syncDocumentTitle,
  type OutboxSearch,
} from "./format.ts";
import { buildOutboxLiveStatus } from "./mail-cli.ts";
import { MessagePreviewSheet } from "./message-preview-sheet.tsx";
import { registerSearchInput } from "./nav-state.ts";
import {
  outboxCountLabel,
  outboxPageHref,
  outboxPageInfo,
} from "./outbox-paging.ts";
import { OutboxTable } from "./outbox-table.tsx";
import { MailLink, routerLink } from "./router-link.tsx";

/** One page of messages, or why it has none, and the links to the others. */
function OutboxPageView({
  data,
  search,
  filtered,
  onOpenPreview,
  onOpenDetails,
}: {
  readonly data: AdminMessagesResponse;
  readonly search: OutboxSearch;
  readonly filtered: boolean;
  readonly onOpenPreview: (id: string) => void;
  readonly onOpenDetails: (id: string) => void;
}): React.JSX.Element {
  const offset = search.offset ?? 0;
  const { older, lastPage } = outboxPageInfo(
    offset,
    data.items.length,
    data.total,
  );
  if (lastPage !== undefined) {
    return (
      <State
        kind="empty"
        action={
          <MailLink className="ui-btn" href={outboxPageHref(search, lastPage)}>
            Go to the last page
          </MailLink>
        }
      >
        This page is past the end of the list.
      </State>
    );
  }
  if (data.items.length === 0) {
    return (
      <State kind="empty">
        {filtered
          ? "No outbound messages match the current filter."
          : "No outbound messages stored yet."}
      </State>
    );
  }
  return (
    <>
      <OutboxTable
        items={data.items}
        onOpenPreview={onOpenPreview}
        onOpenDetails={onOpenDetails}
      />
      {older !== undefined || offset > 0 ? (
        <Pager
          label="Outbox pages"
          {...(offset > 0 ? { newerHref: outboxPageHref(search, 0) } : {})}
          {...(older === undefined
            ? {}
            : { olderHref: outboxPageHref(search, older) })}
          renderLink={routerLink}
        />
      ) : null}
    </>
  );
}

function OutboxResults({
  messages,
  search,
  filtered,
  onRetry,
  onOpenPreview,
  onOpenDetails,
}: {
  readonly messages: Loaded<AdminMessagesResponse>;
  readonly search: OutboxSearch;
  readonly filtered: boolean;
  readonly onRetry: () => void;
  readonly onOpenPreview: (id: string) => void;
  readonly onOpenDetails: (id: string) => void;
}): React.JSX.Element {
  return (
    <LoadingBlock
      values={{ messages }}
      fallback={<State kind="loading">Loading outbound messages…</State>}
      renderError={([failure]) => (
        <Banner
          severity="error"
          role="alert"
          actions={<Button onClick={onRetry}>Retry</Button>}
        >
          {Loaded.messageOf(failure.error)}
        </Banner>
      )}
    >
      {({ messages: data }, { errors }) => (
        <>
          {errors.length > 0 && (
            <Banner severity="warning" role="status">
              Showing the last known outbound messages. Refresh failed.
            </Banner>
          )}
          <OutboxPageView
            data={data}
            search={search}
            filtered={filtered}
            onOpenPreview={onOpenPreview}
            onOpenDetails={onOpenDetails}
          />
        </>
      )}
    </LoadingBlock>
  );
}

export function OutboxPage({
  search,
  onQueryChange,
  onClearFilters,
}: {
  /** The route's validated search. */
  readonly search: OutboxSearch;
  /** Writes `?q=` (the raw text; the filter trims it). */
  readonly onQueryChange: (value: string) => void;
  readonly onClearFilters: () => void;
}): React.JSX.Element {
  const navigate = useNavigate();
  const [previewId, setPreviewId] = useState<string | null>(null);
  const filter = parseOutboxFilter(search);
  const heading = outboxFilterHeading(filter);
  const pageTitle = outboxDocumentTitle(filter);
  syncDocumentTitle(pageTitle);

  const overviewQuery = useAdminOverview();
  const offset = search.offset ?? 0;
  const messagesQuery = useAdminMessages(filter, offset);
  const overview = Loaded.fromQuery(overviewQuery);
  const messages = Loaded.fromQuery(messagesQuery);
  const { map: mapLoaded } = Loaded;
  const overviewData = Loaded.getOrElse(overview, undefined);
  const figures = Loaded.getOrElse(
    mapLoaded(overview, buildOutboxFigures),
    null,
  );
  const liveStatus = buildOutboxLiveStatus(overviewData);
  const loadedItems = Loaded.getOrElse(
    mapLoaded(messages, (data) => data.items),
    [],
  );

  function retry() {
    void messagesQuery.refetch();
    void overviewQuery.refetch();
  }

  function openDetails(id: string): void {
    void navigate({ href: `/messages/${encodeURIComponent(id)}` });
  }

  const rawSearchValue = search.q ?? "";
  const isFiltered = hasActiveOutboxFilter(filter);

  const relayMeta = Loaded.match(overview, {
    available: (data, meta) =>
      `${formatRelayMeta(data.relay)}${meta.errors.length > 0 ? " · Last known status" : ""}`,
    error: () => "Relay status unavailable",
    loading: () => "Loading relay status…",
  });

  const loadedCount = Loaded.getOrElse(
    mapLoaded(messages, (data) =>
      outboxCountLabel(offset, data.items.length, data.total),
    ),
    undefined,
  );
  const countLabel =
    loadedCount ??
    (messages.status === "error" ? "Messages unavailable" : "Loading…");

  return (
    <main id="main">
      <title>{pageTitle}</title>
      <HeaderBar
        title={heading}
        titleId="main-heading"
        meta={relayMeta}
        actions={
          liveStatus === null ? undefined : (
            <StatusDot state={liveStatus.state} label={liveStatus.label} />
          )
        }
      />

      {figures !== null && <FigureStrip figures={figures} />}

      <div className="ui-toolbar">
        <search aria-label="Search outbound messages" className="mail-search">
          <SearchField
            label="Search"
            ref={registerSearchInput}
            name="q"
            value={rawSearchValue}
            placeholder="Recipient, subject, ID, or tag"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="search"
            onChange={(event) => {
              onQueryChange(event.target.value);
            }}
          />
        </search>

        {isFiltered ? (
          <Button onClick={onClearFilters}>Clear filters</Button>
        ) : null}

        <span className="ui-count ui-toolbar-end">{countLabel}</span>
      </div>

      <OutboxResults
        messages={messages}
        search={search}
        filtered={isFiltered}
        onRetry={retry}
        onOpenPreview={setPreviewId}
        onOpenDetails={openDetails}
      />

      <MessagePreviewSheet
        items={loadedItems}
        previewId={previewId}
        onPreviewIdChange={setPreviewId}
      />
    </main>
  );
}
