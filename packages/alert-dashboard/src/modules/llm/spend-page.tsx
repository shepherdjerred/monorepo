import { Button } from "@shepherdjerred/console-ui";

import type { SeriesRange } from "#shared/ops-schema";
import { AiUsage } from "#client/ops/ai-usage.tsx";

import { BalanceSnapshots } from "./finance/balance-snapshots.tsx";
import { LlmConsoleShell } from "./layout.tsx";
import { CreditRunway } from "./overview/credit-runway.tsx";
import { SpendCadence } from "./overview/spend-cadence.tsx";
import { CashCadence } from "./spend/cash-cadence.tsx";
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
  TRAFFIC_FILTERS,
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
  const filters = applicableFilters(search, TRAFFIC_FILTERS);
  const selection = parseSelection(search);
  const open = search.reported === "open";
  const reported = REPORTED_RANGE[filters.range];
  return (
    <LlmConsoleShell
      title="Spend & Credits"
      lens="/llm/spend"
      supported={TRAFFIC_FILTERS}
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
      <CreditRunway compact={open} />
      <FinanceStrip filters={filters} />
      <details
        className="llm-ledger-disclosure"
        open={!open || selection?.kind === "credit"}
      >
        <summary>Plan settings and verified balances</summary>
        <PlansAndCredits range={filters.range} />
        <BalanceSnapshots />
      </details>
      <SpendCadence filters={filters} />
      <CashCadence range={filters.range} providers={filters.provider} />
      <UsageCadence filters={filters} />
      <SpendRollup filters={filters} />
      <Reconciliation filters={filters} />
      <Panel
        title="Reported outside the gateway"
        note={`provider usage, plan quotas and each tool's own figures; charts cover ${reported}, and filters do not apply`}
        actions={
          <Button
            aria-expanded={open}
            onClick={() => {
              update({ reported: open ? undefined : "open" });
            }}
          >
            {open ? "Hide" : "Show"}
          </Button>
        }
      >
        <div className="llm-reported">
          <AiUsage range={reported} open={open} />
        </div>
      </Panel>
    </LlmConsoleShell>
  );
}
