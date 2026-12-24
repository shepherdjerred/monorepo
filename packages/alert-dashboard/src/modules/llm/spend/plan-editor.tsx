import { Checkbox, collectErrorSummary } from "@shepherdjerred/console-ui";
import { revalidateLogic, useForm, useSelector } from "@tanstack/react-form";

import type { Plan } from "#modules/llm/reports/schema.ts";
import { errorTargets, FormFrame } from "#modules/llm/workbench/form-frame.tsx";
import { TextField } from "#modules/llm/workbench/text-field.tsx";

import { useUpdatePlan } from "./api.ts";
import { PlanFormSchema, planRequest, planToForm } from "./ledger-forms.ts";

const FIELDS = [
  { name: "name", id: "llm-plan-name", label: "Plan name" },
  {
    name: "fee",
    id: "llm-plan-fee",
    label: "Monthly fee (USD)",
    inputMode: "decimal",
  },
  {
    name: "credit",
    id: "llm-plan-credit",
    label: "API credit a month (USD)",
    inputMode: "decimal",
    hint: "Credit already granted keeps its amount.",
  },
  {
    name: "cycleDay",
    id: "llm-plan-cycleDay",
    label: "Renews on day",
    inputMode: "numeric",
    hint: "1 to 28",
  },
  {
    name: "flagshipTokens",
    id: "llm-plan-flagshipTokens",
    label: "Free flagship tokens a day",
    inputMode: "numeric",
  },
  {
    name: "miniTokens",
    id: "llm-plan-miniTokens",
    label: "Free mini tokens a day",
    inputMode: "numeric",
  },
] as const;

const TTL_FIELD = {
  name: "ttlMonths",
  id: "llm-plan-ttlMonths",
  label: "Credit lasts (months)",
  hint: "Blank if it never expires",
  inputMode: "numeric",
} as const;
const TARGETS = errorTargets([...FIELDS, TTL_FIELD]);

export function PlanEditor({
  plan,
  onDone,
}: {
  readonly plan: Plan;
  readonly onDone: () => void;
}): React.JSX.Element {
  const update = useUpdatePlan(plan.provider);
  const form = useForm({
    defaultValues: planToForm(plan),
    validationLogic: revalidateLogic(),
    validators: { onDynamic: PlanFormSchema },
    onSubmit: ({ value }) => {
      update.mutate(planRequest(value), { onSuccess: onDone });
    },
  });
  const meta = useSelector(form.store, (state) => state.fieldMeta);
  return (
    <FormFrame
      label="Edit plan"
      errors={collectErrorSummary(meta, TARGETS)}
      failure={update.error}
      submit="Save plan"
      pending={update.isPending}
      onSubmit={() => form.handleSubmit()}
    >
      {FIELDS.map((spec) => (
        <form.Field key={spec.name} name={spec.name}>
          {(field) => <TextField {...spec} field={field} />}
        </form.Field>
      ))}
      <form.Field name="rollover">
        {(field) => (
          <Checkbox
            label="Unused credit rolls over"
            checked={field.state.value}
            onCheckedChange={(checked) => {
              field.handleChange(checked);
            }}
          />
        )}
      </form.Field>
      <form.Subscribe selector={(state) => state.values.rollover}>
        {(rollover) =>
          rollover ? (
            <form.Field name="ttlMonths">
              {(field) => <TextField {...TTL_FIELD} field={field} />}
            </form.Field>
          ) : null
        }
      </form.Subscribe>
    </FormFrame>
  );
}
