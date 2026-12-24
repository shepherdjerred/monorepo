import {
  Banner,
  Button,
  Chip,
  ExactTime,
  FigureStrip,
  HeaderBar,
  Pager,
  SearchField,
  State,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import {
  formatMailClientLabel,
  type AdminMessagesResponse,
  type AdminMessageSummary,
} from "@shepherdjerred/mail/shared/contract.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";

import { useAdminMessages, useAdminOverview } from "./api.ts";
import {
  buildOutboxFigures,
  formatRecipientsCompact,
  formatRelayMeta,
  hasActiveOutboxFilter,
  messageStatusLabel,
  messageStatusSeverity,
  outboxDocumentTitle,
  outboxFilterHeading,
  parseOutboxFilter,
  syncDocumentTitle,
  type OutboxSearch,
} from "./format.ts";
import { registerSearchInput } from "./nav-state.ts";
import {
  outboxCountLabel,
  outboxPageHref,
  outboxPageInfo,
} from "./outbox-paging.ts";
import { MailLink, routerLink } from "./router-link.tsx";

function OutboxTable({
  items,
}: {
  readonly items: readonly AdminMessageSummary[];
}): React.JSX.Element {
  return (
    <div
      className="ui-table-scroll"
      role="region"
      aria-label="Outbound messages"
      tabIndex={0}
    >
      <table className="ui-table" data-stack="">
        <caption className="ui-sr-only">Outbound mail messages</caption>
        <thead>
          <tr>
            <th scope="col">Status</th>
            <th scope="col">Subject</th>
            <th scope="col">Sender</th>
            <th scope="col">Recipient</th>
            <th scope="col" className="ui-num">
              Attempts
            </th>
            <th scope="col">Updated</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <td data-label="Status">
                <StatusGlyph
                  severity={messageStatusSeverity(item.status)}
                  label={messageStatusLabel(item.status)}
                />
              </td>
              <th scope="row" className="ui-lead">
                <span className="mail-subject">
                  <MailLink
                    className="ui-truncate mail-subject-link"
                    href={`/messages/${encodeURIComponent(item.id)}`}
                  >
                    {item.subject.length > 0 ? item.subject : "(no subject)"}
                  </MailLink>
                  {item.tag === null ? null : <Chip>{item.tag}</Chip>}
                </span>
              </th>
              <td data-label="Sender">
                {formatMailClientLabel(item.clientId)}
              </td>
              <td data-label="Recipient" title={item.recipients.join(", ")}>
                <span className="ui-truncate ui-mono mail-recipient">
                  {formatRecipientsCompact(item.recipients)}
                </span>
              </td>
              <td data-label="Attempts" className="ui-num">
                {item.attemptCount}
              </td>
              <td data-label="Updated" className="ui-muted">
                <ExactTime value={item.updatedAt} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One page of messages, or why it has none, and the links to the others. */
function OutboxPageView({
  data,
  search,
  filtered,
}: {
  readonly data: AdminMessagesResponse;
  readonly search: OutboxSearch;
  readonly filtered: boolean;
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
      <OutboxTable items={data.items} />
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
}: {
  readonly messages: Loaded<AdminMessagesResponse>;
  readonly search: OutboxSearch;
  readonly filtered: boolean;
  readonly onRetry: () => void;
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
          <OutboxPageView data={data} search={search} filtered={filtered} />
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
  const figures = Loaded.getOrElse(
    mapLoaded(overview, buildOutboxFigures),
    null,
  );
  function retry() {
    void messagesQuery.refetch();
    void overviewQuery.refetch();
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
      <HeaderBar title={heading} titleId="main-heading" meta={relayMeta} />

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
      />
    </main>
  );
}
