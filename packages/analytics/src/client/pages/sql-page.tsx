import { useMemo, useState, type KeyboardEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { DownloadIcon, PlayIcon } from "lucide-react";
import {
  Banner,
  Button,
  Chip,
  Field,
  HeaderBar,
  Kbd,
  Section,
  Select,
  State,
  Textarea,
  formatDataTableCsv,
  formatDataTableJson,
  type DataTableExportColumn,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import { DynamicResultTable } from "#client/components/visuals.tsx";
import { downloadTextFile, formatMs, toExportScalar } from "#client/format.ts";
import { errorMessage, useTRPC } from "#client/trpc.ts";

export type SqlStarterPreset = {
  readonly id: string;
  readonly label: string;
  readonly query: string;
};

export const SQL_STARTER_PRESETS: readonly SqlStarterPreset[] = [
  {
    id: "top-events",
    label: "Top Events (7d)",
    query: `SELECT event, site_key, COUNT(*) AS events, COUNT(DISTINCT person_id) AS actors
FROM resolved_events
WHERE occurred_at >= NOW() - INTERVAL '7 days' AND stage = 'prod'
GROUP BY event, site_key
ORDER BY events DESC
LIMIT 50`,
  },
  {
    id: "scout-guilds",
    label: "Scout Guild Lifecycle",
    query: `SELECT date_trunc('day', occurred_at)::date AS day, event, COUNT(DISTINCT guild_id) AS guilds
FROM resolved_events
WHERE occurred_at >= NOW() - INTERVAL '30 days'
  AND event IN ('guild_installed', 'first_subscription_created', 'first_core_output_delivered', 'guild_removed')
GROUP BY 1, 2
ORDER BY 1 DESC, 2`,
  },
  {
    id: "storm-playtime",
    label: "Storm Playtime",
    query: `SELECT date_trunc('day', occurred_at AT TIME ZONE 'America/Los_Angeles')::date AS pt_day,
       COUNT(DISTINCT person_id) AS players,
       COUNT(*) AS sessions_ended
FROM resolved_events
WHERE occurred_at >= NOW() - INTERVAL '30 days'
  AND event = 'storm_session_ended' AND stage = 'prod'
  AND distinct_id NOT LIKE '%:player:455dad50-64e1-45ce-a45e-550b90c1d7b0'
GROUP BY 1
ORDER BY 1 DESC`,
  },
  {
    id: "pinterest-cpa",
    label: "Pinterest CPA",
    query: `SELECT e.name AS campaign,
       SUM(m.impressions) AS impressions,
       SUM(m.outbound_clicks) AS outbound_clicks,
       ROUND(SUM(m.spend_micros) / 1000000.0, 2) AS spend_usd,
       SUM(m.conversions) AS conversions
FROM pinterest_daily_metrics m
JOIN pinterest_entities e
  ON e.entity_type = m.entity_type AND e.entity_id = m.entity_id
WHERE m.day >= CURRENT_DATE - INTERVAL '30 days' AND m.entity_type = 'campaign'
GROUP BY e.name
ORDER BY spend_usd DESC`,
  },
  {
    id: "friction-hotspots",
    label: "Friction Hotspots",
    query: `SELECT site_key, pathname, properties->>'tag' AS tag,
       properties->>'role' AS role, properties->>'track_id' AS track_id,
       COUNT(*) FILTER (WHERE event = '$rageclick') AS rageclicks,
       COUNT(*) FILTER (WHERE event = '$dead_click') AS dead_clicks,
       COUNT(DISTINCT session_id) AS affected_sessions
FROM resolved_events
WHERE occurred_at >= NOW() - INTERVAL '7 days'
  AND event IN ('$rageclick', '$dead_click')
GROUP BY 1, 2, 3, 4, 5
ORDER BY (COUNT(*)) DESC
LIMIT 50`,
  },
  {
    id: "ai-referrals",
    label: "AI Referrals",
    query: `SELECT site_key,
       COALESCE(NULLIF(referrer_domain, ''), '(none)') AS referrer_domain,
       COALESCE(NULLIF(utm_source, ''), '(none)') AS utm_source,
       COUNT(*) AS pageviews,
       COUNT(DISTINCT person_id) AS visitors
FROM resolved_events
WHERE occurred_at >= NOW() - INTERVAL '30 days'
  AND stage = 'prod'
  AND event = '$pageview'
  AND (
    regexp_replace(LOWER(TRIM(COALESCE(referrer_domain, ''))), ':[0-9]+$', '') ~ '(^|\\.)(chatgpt\\.com|chat\\.openai\\.com|perplexity\\.ai|claude\\.ai|copilot\\.microsoft\\.com|gemini\\.google\\.com|kagi\\.com|grok\\.com|x\\.ai|meta\\.ai|chat\\.mistral\\.ai|chat\\.deepseek\\.com|poe\\.com|you\\.com)$'
    OR LOWER(TRIM(COALESCE(utm_source, ''))) IN ('chatgpt.com', 'chatgpt', 'openai', 'perplexity', 'perplexity.ai', 'claude', 'claude.ai', 'anthropic', 'copilot', 'copilot.microsoft.com', 'gemini', 'gemini.google.com', 'kagi', 'grok', 'grok.com', 'x.ai', 'meta.ai', 'meta_ai', 'mistral', 'chat.mistral.ai', 'deepseek', 'chat.deepseek.com', 'poe', 'poe.com', 'you.com')
  )
GROUP BY 1, 2, 3
ORDER BY pageviews DESC
LIMIT 50`,
  },
];

const LIMIT_OPTIONS: readonly PickerOption[] = [
  { value: "100", label: "100 rows" },
  { value: "250", label: "250 rows" },
  { value: "1000", label: "1,000 rows" },
];

export function SqlPage({
  initialPreset,
}: {
  readonly initialPreset: string | undefined;
}): React.JSX.Element {
  const trpc = useTRPC();
  const startingPreset =
    SQL_STARTER_PRESETS.find((p) => p.id === initialPreset) ??
    SQL_STARTER_PRESETS[0];

  const [query, setQuery] = useState<string>(startingPreset?.query ?? "");
  const [limit, setLimit] = useState<string>("250");

  const sqlMutation = useMutation(trpc.sql.mutationOptions());

  const runQuery = (): void => {
    const trimmed = query.trim();
    if (trimmed.length === 0) return;
    sqlMutation.mutate({
      query: trimmed,
      limit: Number.parseInt(limit, 10),
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      runQuery();
    }
  };

  const exportColumns = useMemo<
    DataTableExportColumn<Readonly<Record<string, unknown>>>[]
  >(() => {
    const cols = sqlMutation.data?.columns ?? [];
    return cols.map((col) => ({
      key: col,
      header: col,
      value: (row) => toExportScalar(row[col]),
    }));
  }, [sqlMutation.data?.columns]);

  const handleDownloadCsv = (): void => {
    if (sqlMutation.data === undefined) return;
    const csv = formatDataTableCsv(sqlMutation.data.rows, exportColumns);
    downloadTextFile("analytics-query.csv", csv, "text/csv;charset=utf-8");
  };

  const handleDownloadJson = (): void => {
    if (sqlMutation.data === undefined) return;
    const json = formatDataTableJson(sqlMutation.data.rows, exportColumns);
    downloadTextFile(
      "analytics-query.json",
      json,
      "application/json;charset=utf-8",
    );
  };

  return (
    <main id="main" className="an-main">
      <title>SQL Explorer · Analytics</title>
      <HeaderBar
        title="SQL Explorer"
        titleId="main-heading"
        meta="Read-only PostgreSQL sandbox (SELECT / WITH)"
      />

      <Section title="Query Editor">
        <div className="an-sql-body">
          <div
            className="an-sql-presets"
            role="group"
            aria-label="Starter queries"
          >
            <span className="ui-muted">Starter queries:</span>
            {SQL_STARTER_PRESETS.map((preset) => (
              <Button
                key={preset.id}
                onClick={() => {
                  setQuery(preset.query);
                }}
              >
                {preset.label}
              </Button>
            ))}
          </div>

          <Field
            label="Read-only SQL"
            hint="Press Cmd+Enter or Ctrl+Enter to execute."
          >
            {(control) => (
              <Textarea
                {...control}
                rows={8}
                className="an-sql-textarea"
                spellCheck={false}
                value={query}
                onKeyDown={handleKeyDown}
                onChange={(ev) => {
                  setQuery(ev.currentTarget.value);
                }}
              />
            )}
          </Field>

          <div className="an-sql-actions">
            <Button
              variant="primary"
              disabled={sqlMutation.isPending || query.trim().length === 0}
              onClick={runQuery}
            >
              <PlayIcon aria-hidden="true" />
              {sqlMutation.isPending ? "Running…" : "Run query"}
            </Button>
            <Kbd>⌘↵</Kbd>
            <Select
              label="Row limit"
              value={limit}
              options={LIMIT_OPTIONS}
              onValueChange={setLimit}
            />
          </div>
        </div>
      </Section>

      {sqlMutation.isError ? (
        <Banner severity="error" role="alert">
          {errorMessage(sqlMutation.error, "SQL query execution failed.")}
        </Banner>
      ) : null}

      <Section
        title="Results"
        actions={
          sqlMutation.data === undefined ? undefined : (
            <div className="an-header-controls">
              <Chip
                label="Rows"
                value={sqlMutation.data.rowCount}
                severity={sqlMutation.data.truncated ? "warning" : "ok"}
              />
              <Chip
                label="Duration"
                value={formatMs(sqlMutation.data.durationMs)}
              />
              {sqlMutation.data.truncated ? (
                <Chip severity="warning">Truncated</Chip>
              ) : null}
              <Button onClick={handleDownloadCsv}>
                <DownloadIcon aria-hidden="true" />
                CSV
              </Button>
              <Button onClick={handleDownloadJson}>
                <DownloadIcon aria-hidden="true" />
                JSON
              </Button>
            </div>
          )
        }
      >
        {sqlMutation.isPending ? (
          <State kind="loading">Executing read-only query…</State>
        ) : sqlMutation.data === undefined ? (
          <State kind="empty">
            Select a starter query or write a SELECT statement, then run it.
          </State>
        ) : (
          <DynamicResultTable
            caption="SQL query results"
            columns={sqlMutation.data.columns}
            rows={sqlMutation.data.rows}
            exportFilename="analytics-sql-results"
            emptyMessage="Query succeeded with 0 rows."
          />
        )}
      </Section>
    </main>
  );
}
