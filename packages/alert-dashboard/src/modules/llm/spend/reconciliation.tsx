/** What the gateway recorded against what each provider billed. */
import {
  Chip,
  DataTable,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";

import { providerTitle } from "#modules/llm/presentation.ts";
import { financeSummaryQuery } from "#modules/llm/reports/api.ts";
import type { ProviderPosition } from "#modules/llm/reports/schema.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";
import { includesProvider } from "#modules/llm/workbench/finance.ts";
import { ProviderDot } from "#modules/llm/workbench/micro-bars.tsx";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import type { Filters } from "#modules/llm/workbench/search.ts";

export function formatDifference(value: number | null): string {
  if (value === null) return "Unknown";
  if (Math.abs(value) < 0.005) return "None";
  return `${value > 0 ? "+" : "−"}${formatRecordedUsd(Math.abs(value))}`;
}

const COLUMNS: readonly DataTableColumn<ProviderPosition>[] = [
  {
    key: "provider",
    header: "Provider",
    isRowHeader: true,
    sortValue: (row) => row.provider,
    render: (row) => (
      <>
        <ProviderDot provider={row.provider} />
        {providerTitle(row.provider)}
      </>
    ),
  },
  {
    key: "gateway",
    header: "Gateway recorded",
    align: "right",
    sortValue: (row) => row.gateway_api_usd,
    render: (row) => formatRecordedUsd(row.gateway_api_usd),
  },
  {
    key: "billed",
    header: "Provider billed",
    align: "right",
    sortValue: (row) => row.provider_billed_usd,
    render: (row) =>
      row.provider_billed_usd === null ? (
        <Chip severity="unknown">No complete bill</Chip>
      ) : (
        formatRecordedUsd(row.provider_billed_usd)
      ),
  },
  {
    key: "provider-reported",
    header: "Provisional provider cost",
    align: "right",
    sortValue: (row) => row.provider_reported_usd ?? null,
    render: (row) =>
      row.provider_reported_usd == null
        ? "Unavailable"
        : formatRecordedUsd(row.provider_reported_usd),
  },
  {
    key: "difference",
    header: "Outside the gateway",
    align: "right",
    sortValue: (row) => row.reconciliation_delta_usd,
    render: (row) => formatDifference(row.reconciliation_delta_usd),
  },
  {
    key: "credits",
    header: "Credits used",
    align: "right",
    sortValue: (row) => row.included_credit_applied_usd,
    render: (row) => formatRecordedUsd(row.included_credit_applied_usd),
  },
  {
    key: "cash",
    header: "Est. uncovered",
    align: "right",
    sortValue: (row) => row.net_cash_api_usd,
    render: (row) => formatRecordedUsd(row.net_cash_api_usd),
  },
];

export function Reconciliation({
  filters,
}: {
  readonly filters: Filters;
}): React.JSX.Element {
  const finance = useQuery(financeSummaryQuery(filters.range));
  const { data } = finance;
  return (
    <Panel
      title="Gateway against bills"
      note={
        data === undefined
          ? undefined
          : `whole UTC days, ${data.since} to ${data.until}`
      }
    >
      <ReportBlock query={finance} label="Reconciliation">
        {({ providers }) => (
          <DataTable
            caption="Gateway records against provider bills"
            hideCaption
            stack
            rows={providers.filter((row) =>
              includesProvider(filters.provider, row.provider),
            )}
            rowKey={(row) => row.provider}
            columns={COLUMNS}
            exportFilename="llm-reconciliation"
            emptyMessage="No API use in these days."
          />
        )}
      </ReportBlock>
    </Panel>
  );
}
