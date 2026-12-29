/** Caps on what every key spends together, for one provider or for all. */
import { Button } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { providerTitle } from "#modules/llm/presentation.ts";
import { ProviderSchema, type SharedBudget } from "#modules/llm/schema.ts";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import { SelectField } from "#modules/llm/workbench/select-field.tsx";

import {
  sharedBudgetsQuery,
  useDeletePolicy,
  useSaveSharedBudget,
} from "./api.ts";
import { BudgetForm, BudgetList } from "./budget-editor.tsx";
import { PERIOD_LABELS } from "./budget-standing.ts";
import { PROVIDER_OPTIONS } from "./model-options.ts";

const ALL = "all";
const SCOPES = [{ value: ALL, label: "All providers" }, ...PROVIDER_OPTIONS];

function budgetLabel(budget: SharedBudget): string {
  const scope =
    budget.provider === null ? "All providers" : providerTitle(budget.provider);
  return `${scope}, ${PERIOD_LABELS[budget.period].toLowerCase()}`;
}

function SharedBudgetForm({
  onSaved,
}: {
  readonly onSaved: () => void;
}): React.JSX.Element {
  const save = useSaveSharedBudget();
  const [scope, setScope] = useState(ALL);
  return (
    <BudgetForm
      pending={save.isPending}
      failure={save.error}
      onSave={(budget) => {
        save.mutate(
          {
            provider: scope === ALL ? null : ProviderSchema.parse(scope),
            ...budget,
          },
          { onSuccess: onSaved },
        );
      }}
    >
      <SelectField
        label="Provider"
        value={scope}
        options={SCOPES}
        onChange={setScope}
      />
    </BudgetForm>
  );
}

export function SharedBudgets(): React.JSX.Element {
  const budgets = useQuery(sharedBudgetsQuery());
  const remove = useDeletePolicy("shared-budgets");
  const [editing, setEditing] = useState(false);
  return (
    <Panel
      title="Shared budgets"
      note="API spend by all keys together"
      actions={
        budgets.data === undefined ? null : (
          <Button
            aria-expanded={editing}
            onClick={() => {
              setEditing(!editing);
            }}
          >
            {editing ? "Cancel" : "Set shared budget"}
          </Button>
        )
      }
    >
      <ReportBlock query={budgets} label="Shared budgets">
        {(rows) => (
          <div className="llm-ledger" data-panel="">
            {editing ? (
              <SharedBudgetForm
                onSaved={() => {
                  setEditing(false);
                }}
              />
            ) : null}
            <BudgetList
              budgets={rows}
              label={budgetLabel}
              empty="No shared budget, so only the budget of each key stops it."
              onDelete={(id) => remove.mutateAsync(id)}
            />
          </div>
        )}
      </ReportBlock>
    </Panel>
  );
}
