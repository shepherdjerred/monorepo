import type { SeriesRange } from "#shared/ops-schema";
import { AiUsage } from "#client/ops/ai-usage.tsx";

import { LlmConsoleShell } from "./layout.tsx";
import { SpendCadence } from "./overview/spend-cadence.tsx";
import { CreditInspector } from "./spend/credit-inspector.tsx";
import { FinanceStrip } from "./spend/finance-strip.tsx";
import { PlansAndCredits } from "./spend/plans-and-credits.tsx";
import { Reconciliation } from "./spend/reconciliation.tsx";
import { SpendRollup } from "./spend/rollup.tsx";
import { UsageCadence } from "./spend/usage-cadence.tsx";
import { Panel } from "./workbench/panel.tsx";
import {
  applicableFilters,
  parseSelection,
  TOTALS_FILTERS,
  useWorkbench,
  type Range,
} from "./workbench/search.ts";

/** The ops metrics are kept for four fixed ranges. */
const REPORTED_RANGE: Readonly<Record<Range, SeriesRange>> = {
  "1h": "24h",
  "24h": "24h",
  "7d": "7d",
  "30d": "30d",
  mtd: "30d",
  "90d": "90d",
};

export function LlmSpendPage(): React.JSX.Element {
  const { search, update } = useWorkbench();
  const filters = applicableFilters(search, TOTALS_FILTERS);
  const selection = parseSelection(search);
  const reported = REPORTED_RANGE[filters.range];
  return (
    <LlmConsoleShell
      title="Spend & Credits"
      lens="/llm/spend"
      supported={TOTALS_FILTERS}
      inspector={
        selection?.kind === "credit" ? (
          <CreditInspector
            key={selection.provider}
            provider={selection.provider}
            range={filters.range}
            onClose={() => {
              update({ selected: undefined });
            }}
          />
        ) : null
      }
    >
      <FinanceStrip filters={filters} />
      <PlansAndCredits range={filters.range} />
      <SpendCadence filters={filters} />
      <UsageCadence filters={filters} />
      <SpendRollup filters={filters} />
      <Reconciliation filters={filters} />
      <Panel
        title="Reported outside the gateway"
        note={`by providers and tools themselves; charts cover ${reported}, and filters do not apply`}
      >
        <div className="llm-reported">
          <AiUsage range={reported} />
        </div>
      </Panel>
    </LlmConsoleShell>
  );
}
