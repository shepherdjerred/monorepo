import {
  Banner,
  Button,
  Chip,
  ExactTime,
  FigureStrip,
  HeaderBar,
  SearchField,
  State,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import {
  formatMailClientLabel,
  type AdminMessagesResponse,
  type AdminMessageSummary,
} from "@shepherdjerred/mail/shared/contract.ts";
import { useCallback, useMemo } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { Link, useSearchParams } from "react-router";

import { useAdminMessages, useAdminOverview } from "./api.ts";
import {
  buildOutboxFigures,
  buildOutboxSearchParams,
  formatRecipientsCompact,
  formatRelayMeta,
  hasActiveOutboxFilter,
  messageStatusLabel,
  messageStatusSeverity,
  outboxDocumentTitle,
  outboxFilterHeading,
  parseOutboxFilter,
  syncDocumentTitle,
} from "./format.ts";
import { registerSearchInput } from "./nav-state.ts";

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
                  <Link
                    className="ui-truncate mail-subject-link"
                    to={`/messages/${encodeURIComponent(item.id)}`}
                  >
                    {item.subject.length > 0 ? item.subject : "(no subject)"}
                  </Link>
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

function OutboxResults({
  messages,
  filtered,
  onRetry,
}: {
  readonly messages: Loaded<AdminMessagesResponse>;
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
          {data.items.length === 0 ? (
            <State kind="empty">
              {filtered
                ? "No outbound messages match the current filter."
                : "No outbound messages stored yet."}
            </State>
          ) : (
            <OutboxTable items={data.items} />
          )}
        </>
      )}
    </LoadingBlock>
  );
}

export function OutboxPage(): React.JSX.Element {
  const [searchParams, setSearchParams] = useSearchParams();
  const filter = useMemo(() => parseOutboxFilter(searchParams), [searchParams]);
  const heading = outboxFilterHeading(filter);
  const pageTitle = outboxDocumentTitle(filter);
  syncDocumentTitle(pageTitle);

  const overviewQuery = useAdminOverview();
  const messagesQuery = useAdminMessages(filter);
  const overview = Loaded.fromQueryOutcome(overviewQuery);
  const messages = Loaded.fromQueryOutcome(messagesQuery);
  const figures = Loaded.getOrElse(
    Loaded.map(overview, buildOutboxFigures),
    null,
  );
  function retry() {
    void messagesQuery.refetch();
    void overviewQuery.refetch();
  }

  const rawSearchValue = searchParams.get("q") ?? "";
  const isFiltered = hasActiveOutboxFilter(filter);

  const handleSearchChange = useCallback(
    (value: string) => {
      const next = buildOutboxSearchParams({
        ...(filter.status === undefined ? {} : { status: filter.status }),
        ...(filter.client === undefined ? {} : { client: filter.client }),
        ...(value.length > 0 ? { q: value } : {}),
      });
      setSearchParams(next, { replace: true });
    },
    [filter, setSearchParams],
  );

  const handleClearFilters = useCallback(() => {
    setSearchParams(new URLSearchParams(), { replace: true });
  }, [setSearchParams]);

  const relayMeta = Loaded.match(overview, {
    available: (data, meta) =>
      `${formatRelayMeta(data.relay)}${meta.errors.length > 0 ? " · Last known status" : ""}`,
    error: () => "Relay status unavailable",
    loading: () => "Loading relay status…",
  });

  const totalCount = Loaded.getOrElse(
    Loaded.map(messages, (data) => data.total),
    undefined,
  );
  const countLabel =
    totalCount === undefined
      ? messages.status === "error"
        ? "Messages unavailable"
        : "Loading…"
      : `${String(totalCount)} message${totalCount === 1 ? "" : "s"}`;

  return (
    <main id="main">
      <title>{pageTitle}</title>
      <HeaderBar title={heading} meta={relayMeta} />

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
              handleSearchChange(event.target.value);
            }}
          />
        </search>

        {isFiltered ? (
          <Button onClick={handleClearFilters}>Clear filters</Button>
        ) : null}

        <span className="ui-count ui-toolbar-end">{countLabel}</span>
      </div>

      <OutboxResults
        messages={messages}
        filtered={isFiltered}
        onRetry={retry}
      />
    </main>
  );
}
