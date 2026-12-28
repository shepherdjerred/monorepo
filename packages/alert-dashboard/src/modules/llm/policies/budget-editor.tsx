/** Budgets with what is spent of each, and a form that adds or replaces one. */
import {
  Banner,
  Button,
  collectErrorSummary,
  Meter,
  State,
} from "@shepherdjerred/console-ui";
import { revalidateLogic, useForm, useSelector } from "@tanstack/react-form";
import { useState, type ReactNode } from "react";
import { z } from "zod";

import { formatResetCountdown, formatUsd } from "#modules/llm/presentation.ts";
import { BudgetPeriodSchema } from "#modules/llm/schema.ts";
import { ConfirmButton } from "#modules/llm/workbench/confirm-button.tsx";
import { errorTargets, FormFrame } from "#modules/llm/workbench/form-frame.tsx";
import { SelectField } from "#modules/llm/workbench/select-field.tsx";
import { TextField } from "#modules/llm/workbench/text-field.tsx";

import {
  budgetStanding,
  byPeriod,
  PERIOD_LABELS,
  type BudgetLike,
} from "./budget-standing.ts";

const PERIODS = BudgetPeriodSchema.options.map((value) => ({
  value,
  label: PERIOD_LABELS[value],
}));

const dollars = (text: string): boolean =>
  Number.isFinite(Number(text)) && Number(text) >= 0;

export const BudgetFormSchema = z
  .object({
    period: BudgetPeriodSchema,
    soft: z.string().trim().refine(dollars, "Enter an amount in USD, or none."),
    hard: z
      .string()
      .trim()
      .refine(
        (text) => text !== "" && dollars(text),
        "Enter an amount in USD, 0 or more.",
      ),
  })
  .refine(({ soft, hard }) => soft === "" || Number(soft) <= Number(hard), {
    path: ["soft"],
    message: "The soft limit cannot be above the cap.",
  });

const FIELDS = [
  {
    name: "soft",
    id: "llm-budget-soft",
    label: "Soft limit (USD)",
    hint: "Warns only. Blank for none.",
    inputMode: "decimal",
  },
  {
    name: "hard",
    id: "llm-budget-hard",
    label: "Cap (USD)",
    hint: "Refuses requests once reached.",
    inputMode: "decimal",
  },
] as const;
const TARGETS = errorTargets(FIELDS);

type BudgetRequest = {
  readonly period: z.infer<typeof BudgetPeriodSchema>;
  readonly soft_limit_usd: number | null;
  readonly hard_limit_usd: number;
};

export function BudgetForm({
  pending,
  failure,
  onSave,
  children,
}: {
  readonly pending: boolean;
  readonly failure: Error | null;
  readonly onSave: (budget: BudgetRequest) => void;
  /** Fields before the period, such as which provider. */
  readonly children?: ReactNode;
}): React.JSX.Element {
  const defaultValues: z.infer<typeof BudgetFormSchema> = {
    period: "daily",
    soft: "",
    hard: "",
  };
  const form = useForm({
    defaultValues,
    validationLogic: revalidateLogic(),
    validators: { onDynamic: BudgetFormSchema },
    onSubmit: ({ value }) => {
      onSave({
        period: value.period,
        soft_limit_usd: value.soft.trim() === "" ? null : Number(value.soft),
        hard_limit_usd: Number(value.hard),
      });
    },
  });
  const meta = useSelector(form.store, (state) => state.fieldMeta);
  const limits = FIELDS.map((spec) => (
    <form.Field key={spec.name} name={spec.name}>
      {(field) => <TextField {...spec} field={field} />}
    </form.Field>
  ));
  return (
    <FormFrame
      label="Set budget"
      errors={collectErrorSummary(meta, TARGETS)}
      failure={failure}
      submit="Save budget"
      pending={pending}
      onSubmit={() => form.handleSubmit()}
    >
      {children}
      <form.Field name="period">
        {(field) => (
          <SelectField
            label="Period (UTC)"
            hint="Replaces the budget of the same period."
            value={field.state.value}
            options={PERIODS}
            onChange={(next) => {
              field.handleChange(BudgetPeriodSchema.parse(next));
            }}
          />
        )}
      </form.Field>
      {limits}
    </FormFrame>
  );
}

function BudgetRow({
  budget,
  label,
  onDelete,
}: {
  readonly budget: BudgetLike;
  readonly label: string;
  readonly onDelete: (id: string) => Promise<unknown>;
}): React.JSX.Element {
  const { used, severity, word, text } = budgetStanding(budget);
  const facts = [
    word,
    budget.soft_limit_usd === null
      ? null
      : `soft limit ${formatUsd(budget.soft_limit_usd)}`,
    budget.resets_at === undefined
      ? null
      : `resets ${formatResetCountdown(budget.resets_at)}`,
  ].filter((fact) => fact !== null);
  return (
    <li>
      {used === null ? (
        <div>
          <strong>{label}</strong>
          <span>{text}</span>
        </div>
      ) : (
        <Meter
          block
          label={label}
          value={used}
          max={budget.hard_limit_usd}
          format={formatUsd}
          severity={severity}
          detail={facts.join(", ")}
        />
      )}
      <ConfirmButton
        label="Delete"
        title={`Delete the ${label.toLowerCase()} budget?`}
        description={
          budget.enforcement?.warning_only === true
            ? "This policy will stop warning about spend. Other budgets still apply."
            : `This removes the ${formatUsd(budget.hard_limit_usd)} cap. Other budgets still apply.`
        }
        confirm="Delete budget"
        onConfirm={() => onDelete(budget.id)}
      />
    </li>
  );
}

export function BudgetList<T extends BudgetLike>({
  budgets,
  label,
  empty,
  onDelete,
}: {
  readonly budgets: readonly T[];
  readonly label: (budget: T) => string;
  readonly empty: string;
  readonly onDelete: (id: string) => Promise<unknown>;
}): React.JSX.Element {
  return budgets.length === 0 ? (
    <State kind="empty">{empty}</State>
  ) : (
    <ul>
      {budgets.toSorted(byPeriod).map((budget) => (
        <BudgetRow
          key={budget.id}
          budget={budget}
          label={label(budget)}
          onDelete={onDelete}
        />
      ))}
    </ul>
  );
}

/** A titled part of the inspector whose editor opens in place. */
export function LedgerSection({
  title,
  action,
  note,
  children,
  renderEditor,
}: {
  readonly title: string;
  /** The button that opens the editor. */
  readonly action: string;
  readonly note?: string | undefined;
  readonly children: ReactNode;
  readonly renderEditor: (close: () => void) => ReactNode;
}): React.JSX.Element {
  const [editing, setEditing] = useState(false);
  return (
    <section className="llm-ledger" aria-label={title}>
      <header>
        <h3>{title}</h3>
        <Button
          aria-expanded={editing}
          onClick={() => {
            setEditing(!editing);
          }}
        >
          {editing ? "Cancel" : action}
        </Button>
      </header>
      {note === undefined ? null : <Banner severity="warning">{note}</Banner>}
      {editing
        ? renderEditor(() => {
            setEditing(false);
          })
        : null}
      {children}
    </section>
  );
}
