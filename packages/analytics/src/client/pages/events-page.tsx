import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";
import {
  Banner,
  Button,
  Chip,
  CodeBlock,
  DataTable,
  ExactTime,
  Field,
  HeaderBar,
  Section,
  Select,
  State,
  StatusDot,
  Switch,
  type DataTableColumn,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import { RouterLink, useSearchUpdate } from "@shepherdjerred/console-client";
import type { LiveEventItem, StageFilter } from "#shared/contract.ts";
import {
  SiteFilterField,
  useSiteOptions,
} from "#client/components/filters.tsx";
import { EventChip } from "#client/components/visuals.tsx";
import { errorMessage, useTRPC } from "#client/trpc.ts";

const STAGE_OPTIONS: readonly PickerOption[] = [
  { value: "prod", label: "prod" },
  { value: "beta", label: "beta" },
  { value: "dev", label: "dev" },
  { value: "all", label: "all" },
];

function extractStringProp(
  props: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const val = props[key];
    if (typeof val === "string" && val.trim().length > 0) return val.trim();
  }
  return null;
}

function joinParts(values: readonly (string | null)[], sep: string): string {
  return values
    .flatMap((v) => (v !== null && v.length > 0 ? [v] : []))
    .join(sep);
}

const EVENT_COLUMNS: readonly DataTableColumn<LiveEventItem>[] = [
  {
    key: "occurredAt",
    header: "Time",
    isRowHeader: true,
    render: (row) => (
      <span className="ui-mono">
        <ExactTime value={row.occurredAt} precision="second" />
      </span>
    ),
    sortValue: (row) => row.occurredAt,
  },
  {
    key: "event",
    header: "Event",
    render: (row) => <EventChip event={row.event} />,
    sortValue: (row) => row.event,
  },
  {
    key: "siteKey",
    header: "Site",
    render: (row) => <span className="ui-mono">{row.siteKey}</span>,
    sortValue: (row) => row.siteKey,
  },
  {
    key: "pathname",
    header: "Path",
    fill: true,
    render: (row) => (
      <span className="ui-mono ui-truncate" title={row.pathname ?? ""}>
        {row.pathname ?? "—"}
      </span>
    ),
    sortValue: (row) => row.pathname,
  },
  {
    key: "distinctId",
    header: "Person / Distinct ID",
    render: (row) => (
      <span className="ui-mono ui-truncate" title={row.distinctId}>
        {row.distinctId.slice(0, 18)}
      </span>
    ),
    sortValue: (row) => row.distinctId,
  },
  {
    key: "sessionId",
    header: "Session",
    render: (row) =>
      row.sessionId === null ? (
        <span className="ui-muted">—</span>
      ) : (
        <RouterLink
          href={`/sessions/${encodeURIComponent(row.sessionId)}`}
          className="an-link ui-mono"
        >
          {row.sessionId.slice(0, 10)}
        </RouterLink>
      ),
  },
];

function ExpandedEventRow({
  row,
}: {
  readonly row: LiveEventItem;
}): React.JSX.Element {
  const city = extractStringProp(row.properties, ["city", "$geoip_city_name"]);
  const geoLabel = joinParts([city, row.countryCode], ", ");
  const uaLabel = joinParts([row.browser, row.os, row.deviceType], " · ");
  const guild = extractStringProp(row.properties, ["guild_id", "guildId"]);

  return (
    <div className="an-expanded">
      <div className="an-expanded-chips">
        <Chip label="Source" value={row.source} />
        <Chip label="Stage" value={row.stage} />
        <Chip label="Person ID" value={row.personId} />
        {geoLabel === "" ? null : <Chip label="GeoIP" value={geoLabel} />}
        {uaLabel === "" ? null : <Chip label="UA" value={uaLabel} />}
        {guild === null ? null : (
          <Chip label="Guild" value={guild} severity="info" />
        )}
        {row.utmSource === null ? null : (
          <Chip
            label="UTM"
            value={`${row.utmSource}${row.utmCampaign === null ? "" : ` / ${row.utmCampaign}`}`}
          />
        )}
        {row.sessionId === null ? null : (
          <RouterLink
            href={`/sessions/${encodeURIComponent(row.sessionId)}`}
            className="an-link"
          >
            Open Session Timeline →
          </RouterLink>
        )}
      </div>
      <CodeBlock
        label={`JSON properties for ${row.event}`}
        code={JSON.stringify(row.properties, null, 2)}
        wrap
      />
    </div>
  );
}

export function EventsPage({
  siteKey,
  event,
  guildId,
  distinctId,
  stage,
}: {
  readonly siteKey: string | undefined;
  readonly event: string | undefined;
  readonly guildId: string | undefined;
  readonly distinctId: string | undefined;
  readonly stage: StageFilter;
}): React.JSX.Element {
  const trpc = useTRPC();
  const updateSearch = useSearchUpdate();
  const [autoRefresh, setAutoRefresh] = useState(false);

  const live = useQuery({
    ...trpc.liveEvents.queryOptions({
      siteKey,
      event,
      distinctId,
      stage,
      limit: 100,
    }),
    refetchInterval: autoRefresh ? 10_000 : false,
  });
  const siteOptions = useSiteOptions();
  const schema = useQuery(trpc.schema.queryOptions({ days: 30, stage }));

  const eventOptions = useMemo<PickerOption[]>(
    () => [
      { value: "", label: "All events" },
      ...(schema.data?.events ?? []).map((e) => ({
        value: e.event,
        label: e.event,
      })),
    ],
    [schema.data?.events],
  );

  const filteredItems = useMemo<LiveEventItem[]>(() => {
    const items = live.data?.items ?? [];
    if (guildId === undefined || guildId.trim() === "") return items;
    const needle = guildId.trim().toLowerCase();
    return items.filter((item) => {
      const propGuild = extractStringProp(item.properties, [
        "guild_id",
        "guildId",
      ]);
      return (
        propGuild?.toLowerCase().includes(needle) === true ||
        item.distinctId.toLowerCase().includes(needle)
      );
    });
  }, [guildId, live.data?.items]);

  const dotState = live.isError
    ? "offline"
    : live.isFetching
      ? "connecting"
      : autoRefresh
        ? "live"
        : "offline";

  return (
    <main id="main" className="an-main">
      <HeaderBar
        title="Live Events"
        titleId="main-heading"
        meta={
          <StatusDot
            state={dotState}
            label={autoRefresh ? "Polling every 10s" : "Manual refresh"}
          />
        }
        actions={
          <div className="an-header-controls">
            <Switch
              label="Auto-refresh (10s)"
              checked={autoRefresh}
              onCheckedChange={setAutoRefresh}
            />
            <Button
              onClick={() => {
                void live.refetch();
              }}
            >
              <RefreshCwIcon aria-hidden="true" />
              Refresh
            </Button>
          </div>
        }
      />

      <div className="an-toolbar-grid">
        <SiteFilterField
          siteKey={siteKey}
          options={siteOptions}
          onSiteChange={(next) => {
            updateSearch({ siteKey: next });
          }}
        />
        <Field label="Event">
          {({ id }) => (
            <Select
              id={id}
              label="Event"
              value={event ?? ""}
              options={eventOptions}
              onValueChange={(next) => {
                updateSearch({ event: next === "" ? undefined : next });
              }}
            />
          )}
        </Field>
        <Field label="Guild ID">
          {(control) => (
            <input
              {...control}
              type="text"
              placeholder="e.g. 1234567890"
              value={guildId ?? ""}
              onChange={(ev) => {
                const next = ev.currentTarget.value.trim();
                updateSearch(
                  { guildId: next === "" ? undefined : next },
                  { replace: true },
                );
              }}
            />
          )}
        </Field>
        <Field label="Person / Distinct ID">
          {(control) => (
            <input
              {...control}
              type="text"
              placeholder="Filter distinct ID…"
              value={distinctId ?? ""}
              onChange={(ev) => {
                const next = ev.currentTarget.value.trim();
                updateSearch(
                  { distinctId: next === "" ? undefined : next },
                  { replace: true },
                );
              }}
            />
          )}
        </Field>
        <Field label="Stage">
          {({ id }) => (
            <Select
              id={id}
              label="Stage"
              value={stage}
              options={STAGE_OPTIONS}
              onValueChange={(next) => {
                updateSearch({ stage: next });
              }}
            />
          )}
        </Field>
      </div>

      {live.isError && live.data !== undefined ? (
        <Banner
          severity="warning"
          role="status"
          actions={
            <Button
              onClick={() => {
                void live.refetch();
              }}
            >
              Retry
            </Button>
          }
        >
          Showing last loaded events:{" "}
          {errorMessage(live.error, "Unable to refresh stream.")}
        </Banner>
      ) : null}

      <Section title="Event Stream" count={filteredItems.length}>
        {live.isPending ? (
          <State kind="loading">Loading live events…</State>
        ) : live.isError && live.data === undefined ? (
          <State
            kind="error"
            action={
              <Button
                onClick={() => {
                  void live.refetch();
                }}
              >
                Retry
              </Button>
            }
          >
            {errorMessage(live.error, "Failed to load live events.")}
          </State>
        ) : (
          <DataTable
            caption="Live events"
            hideCaption
            rows={filteredItems}
            rowKey={(row) => row.id}
            rowLabel={(row) => `${row.event} on ${row.siteKey}`}
            columns={EVENT_COLUMNS}
            exportFilename="analytics-live-events"
            emptyMessage="No events match the active filters."
            renderExpanded={(row) => <ExpandedEventRow row={row} />}
          />
        )}
      </Section>
    </main>
  );
}
