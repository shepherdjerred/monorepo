import { RouterLink } from "@shepherdjerred/console-client";
import { useQuery } from "@tanstack/react-query";

import { LlmConsoleShell } from "./layout.tsx";
import { Attention } from "./overview/attention.tsx";
import { CreditRunway } from "./overview/credit-runway.tsx";
import { QuotaPanel } from "./overview/quota-panel.tsx";
import { SpendCadence } from "./overview/spend-cadence.tsx";
import { formatInt } from "./presentation.ts";
import { sessionsQuery, SESSIONS_LIMIT } from "./reports/api.ts";
import type { SessionRow } from "./reports/schema.ts";
import { SessionInspector } from "./traces/session-inspector.tsx";
import { SessionsTable } from "./traces/sessions-table.tsx";
import { Panel } from "./workbench/panel.tsx";
import { ReportBlock } from "./workbench/report-block.tsx";
import {
  applicableFilters,
  isNarrowed,
  lensHref,
  parseSelection,
  TRAFFIC_FILTERS,
  useWorkbench,
  type Filters,
} from "./workbench/search.ts";
import { SliceStrip } from "./workbench/slice-strip.tsx";

const TOP_SESSIONS = 8;

function sessionTokens(row: SessionRow): number {
  return row.input_tokens + row.cache_read_tokens + row.output_tokens;
}

function TopSessions({
  filters,
}: {
  readonly filters: Filters;
}): React.JSX.Element {
  const sessions = useQuery(sessionsQuery(filters));
  const count = sessions.data?.length;
  return (
    <Panel
      title="Largest sessions"
      note={
        count === undefined
          ? undefined
          : `${isNarrowed(filters) ? "by matching turns, " : ""}${formatInt(Math.min(TOP_SESSIONS, count))} of ${count === SESSIONS_LIMIT ? `the newest ${formatInt(count)}` : formatInt(count)}, by tokens`
      }
      actions={
        <RouterLink href={lensHref("/llm/traces", filters)}>
          All sessions
        </RouterLink>
      }
    >
      <ReportBlock query={sessions} label="Sessions">
        {(rows) => (
          <SessionsTable
            caption="Largest sessions by tokens"
            sessions={rows
              .toSorted(
                (left, right) => sessionTokens(right) - sessionTokens(left),
              )
              .slice(0, TOP_SESSIONS)}
            searchable={false}
            matching={isNarrowed(filters)}
          />
        )}
      </ReportBlock>
    </Panel>
  );
}

export function LlmOverviewPage(): React.JSX.Element {
  const { search, update } = useWorkbench();
  const filters = applicableFilters(search, TRAFFIC_FILTERS);
  const selection = parseSelection(search);
  return (
    <LlmConsoleShell
      title="Overview"
      lens="/llm"
      supported={TRAFFIC_FILTERS}
      inspector={
        selection?.kind === "session" ? (
          <SessionInspector
            key={selection.key}
            sessionKey={selection.key}
            onClose={() => {
              update({ selected: undefined, turn: undefined });
            }}
          />
        ) : null
      }
    >
      <SliceStrip filters={filters} />
      <SpendCadence
        filters={filters}
        actions={
          <RouterLink href={lensHref("/llm/spend", filters)}>Spend</RouterLink>
        }
      />
      <CreditRunway range={filters.range} />
      <QuotaPanel />
      <Attention filters={filters} />
      <TopSessions filters={filters} />
    </LlmConsoleShell>
  );
}
