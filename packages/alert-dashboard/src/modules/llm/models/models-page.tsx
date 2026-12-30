/** The price catalog beside what was really used, and what it lacks. */
import { RouterLink } from "@shepherdjerred/console-client";
import { Chip, RelativeTime } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";

import { LlmConsoleShell } from "#modules/llm/layout.tsx";
import { formatInt, providerTitle } from "#modules/llm/presentation.ts";
import { catalogQuery } from "#modules/llm/reports/api.ts";
import type {
  CatalogReport,
  ObservedModel,
} from "#modules/llm/reports/schema.ts";
import { formatRatio } from "#modules/llm/workbench/format.ts";
import type { Providers } from "#modules/llm/workbench/finance.ts";
import { Kpi } from "#modules/llm/workbench/kpi.tsx";
import { ProviderDot } from "#modules/llm/workbench/micro-bars.tsx";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import {
  modelSelection,
  parseSelection,
  useWorkbench,
  type FilterKey,
} from "#modules/llm/workbench/search.ts";

import { ModelInspector, requestsHref } from "./model-inspector.tsx";
import { modelRows, sumOf, unmappedModels } from "./model-rows.ts";
import { ModelsTable } from "./models-table.tsx";

import "./models.css";

const SUPPORTED: ReadonlySet<FilterKey> = new Set(["provider"]);

function Unmapped({
  models,
}: {
  readonly models: readonly ObservedModel[];
}): React.JSX.Element {
  return (
    <Panel
      title="Not in the catalog"
      note="requests sent to these names have no price, so every total leaves them out"
      actions={
        <Chip severity="warning">{`${formatInt(models.length)} to add`}</Chip>
      }
    >
      <ul
        className="llm-attention"
        aria-label="Models that are not in the catalog"
      >
        {models.map((row) => (
          <li key={`${row.provider}/${row.model}`}>
            <ProviderDot provider={row.provider} />
            <RouterLink href={requestsHref(row.model)}>{row.model}</RouterLink>
            <span className="llm-muted">
              {`${providerTitle(row.provider)}, ${formatInt(row.request_count)} requests, last used `}
              <RelativeTime value={row.last_seen_at} />
            </span>
          </li>
        ))}
      </ul>
      <p className="llm-slice-note">
        Add each name to <code>packages/llm-models/src/catalog.json</code>, as a
        model or as a pricing alias of one.
      </p>
    </Panel>
  );
}

function Catalog({
  report,
  providers,
  selected,
  onOpen,
}: {
  readonly report: CatalogReport;
  readonly providers: Providers;
  readonly selected: string | null;
  readonly onOpen: (id: string) => void;
}): React.JSX.Element {
  const rows = modelRows(report, providers);
  const unmapped = unmappedModels(report, providers);
  const observed = [...rows.flatMap((row) => row.observed), ...unmapped];
  const requests = sumOf(observed, "request_count");
  const unpriced = sumOf(observed, "unpriced_request_count");
  return (
    <>
      <div className="llm-slice">
        <dl className="llm-kpis" aria-label="Catalog coverage">
          <Kpi
            label="Models in the catalog"
            value={formatInt(rows.length)}
            hint={`${formatInt(rows.filter((row) => row.requests > 0).length)} used in 30 days`}
          />
          <Kpi
            label="Requests, 30 days"
            value={formatInt(requests)}
            hint="API and plan together"
          />
          <Kpi
            label="Requests without a price"
            value={formatInt(unpriced)}
            hint={
              requests === 0
                ? "no requests"
                : `${formatRatio(unpriced / requests)} of all`
            }
          />
          <Kpi
            label="Names not in the catalog"
            value={formatInt(unmapped.length)}
            hint={
              unmapped.length === 0 ? "every name is known" : "listed below"
            }
          />
        </dl>
        <p className="llm-slice-note">
          Use covers the last 30 days, whatever the range above.
        </p>
      </div>
      {unmapped.length === 0 ? null : <Unmapped models={unmapped} />}
      <Panel title="Model catalog" note="prices in USD, use in 30 days">
        <ModelsTable
          rows={rows}
          totalRequests={requests}
          selected={selected}
          onOpen={onOpen}
        />
      </Panel>
    </>
  );
}

export function LlmModelsPage(): React.JSX.Element {
  const { search, update } = useWorkbench();
  const catalog = useQuery(catalogQuery());
  const selection = parseSelection(search);
  const selected = selection?.kind === "model" ? selection.id : null;
  return (
    <LlmConsoleShell
      title="Models"
      lens="/llm/models"
      supported={SUPPORTED}
      inspector={
        selected === null ? null : (
          <ModelInspector
            key={selected}
            id={selected}
            onClose={() => {
              update({ selected: undefined });
            }}
          />
        )
      }
    >
      <ReportBlock query={catalog} label="Model catalog">
        {(report) => (
          <Catalog
            report={report}
            providers={search.provider}
            selected={selected}
            onOpen={(id) => {
              update({ selected: modelSelection(id) });
            }}
          />
        )}
      </ReportBlock>
    </LlmConsoleShell>
  );
}
