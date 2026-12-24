/** What the policies leave open: keys that nothing limits, and spent budgets. */
import { formatInt } from "#modules/llm/presentation.ts";
import type {
  BudgetPolicy,
  SharedBudget,
  VirtualKeyRecord,
} from "#modules/llm/schema.ts";
import { UNKNOWN } from "#modules/llm/workbench/format.ts";
import { Kpi } from "#modules/llm/workbench/kpi.tsx";

import { budgetStanding } from "./budget-standing.ts";

export function policyCounts(
  keys: readonly VirtualKeyRecord[],
  budgets: readonly BudgetPolicy[] | undefined,
  shared: readonly SharedBudget[] | undefined,
) {
  const live = keys.filter((key) => key.enabled && key.revoked_at === null);
  const liveIds = new Set(live.map((key) => key.id));
  const held = budgets?.filter((budget) => liveIds.has(budget.virtual_key_id));
  const withBudget = new Set(held?.map((budget) => budget.virtual_key_id));
  // A shared budget stops keys too, so a count without one would be too low.
  const severities =
    held === undefined || shared === undefined
      ? undefined
      : [...held, ...shared].map((budget) => budgetStanding(budget).severity);
  return {
    live: live.length,
    unlimited: live.filter(
      (key) => key.rpm_limit === null && key.tpm_limit === null,
    ).length,
    // Unknown until the budgets are.
    unbudgeted:
      held === undefined
        ? null
        : live.filter((key) => !withBudget.has(key.id)).length,
    over: severities?.filter((severity) => severity === "error").length,
    near: severities?.filter((severity) => severity === "warning").length,
  };
}

function figure(value: number | null | undefined): string {
  return value == null ? UNKNOWN : formatInt(value);
}

export function PolicyStrip({
  keys,
  budgets,
  sharedBudgets,
}: {
  readonly keys: readonly VirtualKeyRecord[] | undefined;
  readonly budgets: readonly BudgetPolicy[] | undefined;
  readonly sharedBudgets: readonly SharedBudget[] | undefined;
}): React.JSX.Element {
  const counts =
    keys === undefined ? null : policyCounts(keys, budgets, sharedBudgets);
  return (
    <div className="llm-slice">
      <dl className="llm-kpis" aria-label="Policy coverage">
        <Kpi
          label="Enabled keys"
          value={figure(counts?.live)}
          hint={keys === undefined ? "" : `of ${formatInt(keys.length)} issued`}
        />
        <Kpi
          label="Keys without a budget"
          value={figure(counts?.unbudgeted)}
          hint="only shared budgets stop them"
        />
        <Kpi
          label="Keys without a rate limit"
          value={figure(counts?.unlimited)}
          hint="no request or token limit"
        />
        <Kpi
          label="Budgets over the cap"
          value={figure(counts?.over)}
          hint="requests are refused"
        />
        <Kpi
          label="Over the soft limit"
          value={figure(counts?.near)}
          hint="a warning only"
        />
      </dl>
    </div>
  );
}
