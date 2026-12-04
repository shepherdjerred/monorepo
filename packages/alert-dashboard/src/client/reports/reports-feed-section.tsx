import {
  Button,
  DataTable,
  type DataTableColumn,
  Field,
  SearchField,
  Section,
  State,
  StatusGlyph,
  Tabs,
  Chip,
} from "@shepherdjerred/console-ui";
import { toneProps } from "#client/visuals/pill.ts";
import type { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { ReportVerdictSchema } from "@shepherdjerred/ops-model/reports/report-envelope.ts";
import { ExternalLinkIcon, XIcon } from "lucide-react";
import { useId, useMemo } from "react";
import { RouterLink } from "@shepherdjerred/console-client";

import { StaleNotice } from "#client/stale-notice.tsx";
import { age } from "#client/time.ts";
import {
  ReportFeedDeliveryStatusSchema,
  type ReportFeedItem,
  type ReportsFeedQueryInput,
  type ReportsFeedResponse,
  type ReportsFeedTab,
} from "#shared/reports-schema";

import {
  deliveryStatusMeta,
  formatPacificShort,
  prActionLabel,
  SEMANTIC_MAILBOXES,
  verdictLabel,
  verdictToSeverity,
} from "./reports-format.ts";

export const FEED_TABS: readonly {
  readonly id: ReportsFeedTab;
  readonly label: string;
}[] = [
  { id: "all", label: "All activity" },
  { id: "reports", label: "Scheduled reports" },
  { id: "digests", label: "Digests" },
  { id: "agent-tasks", label: "Agent tasks" },
  { id: "incidents", label: "Incident mail" },
];

const FEED_COLUMNS: readonly DataTableColumn<ReportFeedItem>[] = [
  {
    key: "when",
    header: "When",
    sortValue: (item) => item.occurredAt,
    render: (item) => (
      <div className="rep-when-cell">
        <time className="mono" dateTime={item.occurredAt}>
          {formatPacificShort(item.occurredAt)}
        </time>
        <span className="rep-cell-sub">{age(item.occurredAt)}</span>
      </div>
    ),
  },
  {
    key: "stream",
    header: "Stream & mailbox",
    sortValue: (item) => `${item.eyebrow} ${item.mailboxTo}`,
    render: (item) => (
      <div className="eng-pkg-cell">
        <span className="rep-stream-eyebrow">{item.eyebrow}</span>
        <Chip>
          <code className="ui-mono">{item.mailboxTo}</code>
        </Chip>
      </div>
    ),
  },
  {
    key: "subject",
    header: "Subject & headline",
    sortValue: (item) => item.subject,
    render: (item) => (
      <div className="rep-subject-cell">
        <RouterLink className="rep-feed-subject-link" href={item.href}>
          {item.subject}
        </RouterLink>
        <p className="eng-summary-clamp rep-feed-headline">{item.headline}</p>
      </div>
    ),
  },
  {
    key: "outcome",
    header: "Outcome",
    sortValue: (item) => item.verdict,
    render: (item) => (
      <div className="rep-outcome-cell">
        <div className="eng-pill-row">
          <StatusGlyph severity={verdictToSeverity(item.verdict)} />
          <span className="rep-verdict-word">{verdictLabel(item.verdict)}</span>
        </div>
        {item.findingCount > 0 || item.failedCheckCount > 0 ? (
          <span className="rep-cell-sub mono">
            {[
              item.findingCount > 0
                ? `${String(item.findingCount)} finding${item.findingCount === 1 ? "" : "s"}`
                : null,
              item.failedCheckCount > 0
                ? `${String(item.failedCheckCount)} failed check${item.failedCheckCount === 1 ? "" : "s"}`
                : null,
            ]
              .filter((part) => part !== null)
              .join(" · ")}
          </span>
        ) : null}
      </div>
    ),
  },
  {
    key: "delivery",
    header: "Delivery",
    sortValue: (item) => item.deliveryStatus,
    render: (item) => {
      const meta = deliveryStatusMeta(item.deliveryStatus);
      return (
        <div className="rep-delivery-cell">
          <Chip {...toneProps(meta.tone)}>{meta.label}</Chip>
          {item.skipReason === undefined ? null : (
            <span className="rep-cell-sub mono">{item.skipReason}</span>
          )}
        </div>
      );
    },
  },
  {
    key: "action",
    header: "Action",
    render: (item) =>
      item.prUrl === undefined ? (
        <RouterLink className="rep-inspect-link mono" href={item.href}>
          Inspect
        </RouterLink>
      ) : (
        <a
          className="eng-ext-link"
          href={item.prUrl}
          target="_blank"
          rel="noreferrer"
        >
          {prActionLabel(item.autoMergeEnabled)}
          <ExternalLinkIcon aria-hidden="true" />
        </a>
      ),
  },
];

export function ReportsFeedSection(p: {
  readonly feed: Loaded<ReportsFeedResponse>;
  readonly searchInput: string;
  readonly query: ReportsFeedQueryInput;
  readonly onUpdateQuery: (patch: Partial<ReportsFeedQueryInput>) => void;
  readonly onResetFilters: () => void;
}): React.JSX.Element {
  const { feed, searchInput, query, onUpdateQuery, onResetFilters } = p;
  const activeTab: ReportsFeedTab = query.tab ?? "all";
  const baseId = useId();
  const searchId = `${baseId}-q`;
  const mailboxId = `${baseId}-mailbox`;
  const verdictId = `${baseId}-verdict`;
  const deliveryId = `${baseId}-delivery`;

  const hasActiveFilters = useMemo(
    () =>
      query.scheduleId !== undefined ||
      query.mailbox !== undefined ||
      query.verdict !== undefined ||
      query.delivery !== undefined ||
      query.hasPr === "1" ||
      searchInput.trim().length > 0,
    [query, searchInput],
  );

  return (
    <Section
      title="Unified report & mail history"
      actions={
        hasActiveFilters ? (
          <Button
            type="button"
            className="rep-reset-btn"
            onClick={onResetFilters}
          >
            <XIcon aria-hidden="true" />
            <span>Reset filters</span>
          </Button>
        ) : undefined
      }
    >
      <div className="ui-toolbar">
        <div className="tabs-scroll">
          <Tabs
            label="Report feed"
            value={activeTab}
            onChange={(tab) => {
              onUpdateQuery({ tab });
            }}
            options={FEED_TABS.map((tab) => ({
              value: tab.id,
              label: tab.label,
            }))}
          />
        </div>
      </div>

      <div className="rep-feed-controls">
        <div className="rep-filter-bar">
          <div className="rep-filter-search">
            <SearchField
              id={searchId}
              label="Search"
              placeholder="Subject, headline, schedule, or mailbox…"
              value={searchInput}
              onChange={(event) => {
                const next = event.currentTarget.value;
                onUpdateQuery({ q: next.length === 0 ? undefined : next });
              }}
            />
          </div>

          <Field label="Mailbox" id={mailboxId}>
            {(control) => (
              <select
                {...control}
                value={query.mailbox ?? ""}
                onChange={(event) => {
                  const val = event.currentTarget.value;
                  onUpdateQuery({ mailbox: val === "" ? undefined : val });
                }}
              >
                <option value="">All mailboxes</option>
                {SEMANTIC_MAILBOXES.map((mb) => (
                  <option key={mb} value={mb}>
                    {mb}
                  </option>
                ))}
              </select>
            )}
          </Field>

          <Field label="Outcome" id={verdictId}>
            {(control) => (
              <select
                {...control}
                value={query.verdict ?? ""}
                onChange={(event) => {
                  const parsed = ReportVerdictSchema.safeParse(
                    event.currentTarget.value,
                  );
                  onUpdateQuery({
                    verdict: parsed.success ? parsed.data : undefined,
                  });
                }}
              >
                <option value="">All outcomes</option>
                {ReportVerdictSchema.options.map((v) => (
                  <option key={v} value={v}>
                    {verdictLabel(v)}
                  </option>
                ))}
              </select>
            )}
          </Field>

          <Field label="Delivery" id={deliveryId}>
            {(control) => (
              <select
                {...control}
                value={query.delivery ?? ""}
                onChange={(event) => {
                  const parsed = ReportFeedDeliveryStatusSchema.safeParse(
                    event.currentTarget.value,
                  );
                  onUpdateQuery({
                    delivery: parsed.success ? parsed.data : undefined,
                  });
                }}
              >
                <option value="">All delivery states</option>
                {ReportFeedDeliveryStatusSchema.options.map((d) => (
                  <option key={d} value={d}>
                    {deliveryStatusMeta(d).label}
                  </option>
                ))}
              </select>
            )}
          </Field>

          <div className="rep-filter-toggle-wrap">
            <Button
              type="button"
              className={`rep-has-pr-btn${query.hasPr === "1" ? " rep-filter-stream-btn-on" : ""}`}
              aria-pressed={query.hasPr === "1"}
              onClick={() => {
                onUpdateQuery({
                  hasPr: query.hasPr === "1" ? undefined : "1",
                });
              }}
            >
              Has PR
            </Button>
          </div>
        </div>

        {query.scheduleId === undefined ? null : (
          <div className="rep-active-schedule-banner">
            <span>
              Filtered to stream:{" "}
              <Chip>
                <code className="ui-mono">{query.scheduleId}</code>
              </Chip>
            </span>
            <Button
              type="button"
              className="rep-clear-chip-btn"
              onClick={() => {
                onUpdateQuery({ scheduleId: undefined });
              }}
            >
              <XIcon aria-hidden="true" />
              <span>Clear stream</span>
            </Button>
          </div>
        )}
      </div>

      <div
        role="group"
        aria-label="Report feed content"
        className="rep-tabpanel"
      >
        <LoadingBlock
          values={{ feed }}
          fallback={<State kind="loading">Loading matching runs…</State>}
          renderError={() => (
            <State kind="error">
              Matching report and mail entries are unavailable.
            </State>
          )}
        >
          {({ feed: feedData }, meta) => (
            <>
              <StaleNotice errors={meta.errors} />
              <DataTable
                key={`${activeTab}:${query.scheduleId ?? ""}`}
                caption="Unified reports and outbound mail feed"
                hideCaption
                rows={feedData.items}
                rowKey={(item) => `${item.kind}:${item.id}`}
                rowLabel={(item) => item.subject}
                columns={FEED_COLUMNS}
                initialCap={10}
                exportFilename="hub-reports-feed"
                emptyMessage="No report runs, digests, or incident emails match these filters."
              />
            </>
          )}
        </LoadingBlock>
      </div>
    </Section>
  );
}
