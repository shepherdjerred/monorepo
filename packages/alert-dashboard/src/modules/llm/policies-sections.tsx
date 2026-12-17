import {
  Banner,
  Button,
  Chip,
  Field,
  Section,
  Select,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Trash2Icon } from "lucide-react";
import { useState, type ComponentProps } from "react";

import { StaleNotice } from "#client/stale-notice.tsx";
import { age } from "#client/time.ts";

import {
  llmAliasesQuery,
  llmBudgetsQuery,
  useDeleteAlias,
  useUpsertAlias,
  useUpsertBudget,
} from "./api.ts";
import { formatUsd, providerTitle } from "./presentation.ts";
import {
  BudgetPeriodSchema,
  ProviderSchema,
  UpsertAliasRequestSchema,
  UpsertBudgetRequestSchema,
  type BudgetPeriod,
  type Provider,
  type VirtualKeyRecord,
} from "./schema.ts";

type FormSubmitEvent = Parameters<
  NonNullable<ComponentProps<"form">["onSubmit"]>
>[0];

const PERIOD_OPTIONS = BudgetPeriodSchema.options.map((period) => ({
  value: period,
  label: period.charAt(0).toUpperCase() + period.slice(1),
}));

const PROVIDER_OPTIONS = ProviderSchema.options.map((provider) => ({
  value: provider,
  label: providerTitle(provider),
}));

const FALLBACK_PROVIDER_OPTIONS = [
  { value: "none", label: "None" },
  ...PROVIDER_OPTIONS,
];

export function BudgetsSection({
  keys,
}: {
  readonly keys: readonly VirtualKeyRecord[];
}): React.JSX.Element {
  const budgetsQuery = useQuery(llmBudgetsQuery());
  const upsertBudget = useUpsertBudget();
  const [selectedKeyId, setSelectedKeyId] = useState<string>("");
  const [period, setPeriod] = useState<BudgetPeriod>("monthly");
  const [softUsd, setSoftUsd] = useState<string>("10");
  const [hardUsd, setHardUsd] = useState<string>("25");
  const [formError, setFormError] = useState<string | null>(null);

  const firstKeyId = keys[0]?.id ?? "";
  const effectiveKeyId = selectedKeyId === "" ? firstKeyId : selectedKeyId;
  const keyNames = new Map(keys.map((entry) => [entry.id, entry.name]));

  const loadedBudgets = Loaded.fromQuery(budgetsQuery, ["budgets"]);

  async function handleSaveBudget(event: FormSubmitEvent): Promise<void> {
    event.preventDefault();
    setFormError(null);
    const parsed = UpsertBudgetRequestSchema.safeParse({
      virtual_key_id: effectiveKeyId,
      period,
      soft_limit_usd: softUsd.trim() === "" ? null : Number(softUsd),
      hard_limit_usd: hardUsd.trim() === "" ? undefined : Number(hardUsd),
    });
    if (!parsed.success) {
      setFormError("Provide a valid virtual key, period, and USD limits.");
      return;
    }
    try {
      await upsertBudget.mutateAsync(parsed.data);
    } catch (error: unknown) {
      setFormError(
        error instanceof Error ? error.message : "Failed to save budget.",
      );
    }
  }

  return (
    <Section title="Monthly & Period Budgets">
      <div className="llm-form-box">
        {formError === null ? null : (
          <Banner severity="error" role="alert">
            {formError}
          </Banner>
        )}
        <form
          className="llm-form-grid"
          onSubmit={(event) => {
            void handleSaveBudget(event);
          }}
        >
          <Field label="Virtual Key">
            {(control) => (
              <Select
                id={control.id}
                label="Virtual Key"
                value={effectiveKeyId}
                onValueChange={setSelectedKeyId}
                options={keys.map((entry) => ({
                  value: entry.id,
                  label: entry.name,
                }))}
                placeholder="Select key…"
                fill
              />
            )}
          </Field>
          <Field label="Period">
            {(control) => (
              <Select
                id={control.id}
                label="Budget period"
                value={period}
                onValueChange={(next) => {
                  const parsed = BudgetPeriodSchema.safeParse(next);
                  if (parsed.success) setPeriod(parsed.data);
                }}
                options={PERIOD_OPTIONS}
                fill
              />
            )}
          </Field>
          <Field label="Soft Limit (USD)">
            {(control) => (
              <input
                {...control}
                type="number"
                min="0"
                step="0.01"
                value={softUsd}
                onChange={(event) => {
                  setSoftUsd(event.currentTarget.value);
                }}
              />
            )}
          </Field>
          <Field label="Hard Limit (USD)">
            {(control) => (
              <input
                {...control}
                type="number"
                min="0"
                step="0.01"
                value={hardUsd}
                onChange={(event) => {
                  setHardUsd(event.currentTarget.value);
                }}
              />
            )}
          </Field>
          <Button
            type="submit"
            variant="primary"
            disabled={effectiveKeyId === "" || upsertBudget.isPending}
          >
            Save Budget
          </Button>
        </form>
      </div>

      <LoadingBlock
        values={{ budgets: loadedBudgets }}
        fallback={<State kind="loading">Loading budgets…</State>}
        renderError={(errors) => (
          <State kind="error">
            {`Unable to load budgets: ${Loaded.messageOf(errors[0].error)}`}
          </State>
        )}
      >
        {({ budgets }, meta) => (
          <>
            <StaleNotice errors={meta.errors} label="Budgets" />
            {budgets.length === 0 ? (
              <State kind="empty">No budget policies configured.</State>
            ) : (
              <div className="llm-table-scroll">
                <table className="ui-table" aria-label="Budget policies">
                  <thead>
                    <tr>
                      <th scope="col">Virtual Key</th>
                      <th scope="col">Period</th>
                      <th scope="col" className="ui-num">
                        Soft Cap
                      </th>
                      <th scope="col" className="ui-num">
                        Hard Cap
                      </th>
                      <th scope="col">Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {budgets.map((budget) => (
                      <tr key={budget.id}>
                        <th scope="row">
                          {keyNames.get(budget.virtual_key_id) ??
                            budget.virtual_key_id}
                        </th>
                        <td>
                          <Chip>{budget.period}</Chip>
                        </td>
                        <td className="ui-num">
                          {budget.soft_limit_usd === null
                            ? "—"
                            : formatUsd(budget.soft_limit_usd)}
                        </td>
                        <td className="ui-num">
                          {formatUsd(budget.hard_limit_usd)}
                        </td>
                        <td className="llm-num">{age(budget.updated_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </LoadingBlock>
    </Section>
  );
}

export function AliasesSection(): React.JSX.Element {
  const aliasesQuery = useQuery(llmAliasesQuery());
  const upsertAlias = useUpsertAlias();
  const deleteAlias = useDeleteAlias();

  const [aliasSlug, setAliasSlug] = useState("");
  const [targetProvider, setTargetProvider] = useState<Provider>("anthropic");
  const [targetModel, setTargetModel] = useState("claude-sonnet-4-5");
  const [fallbackProvider, setFallbackProvider] = useState<string>("none");
  const [fallbackModel, setFallbackModel] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmingAlias, setConfirmingAlias] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadedAliases = Loaded.fromQuery(aliasesQuery, ["aliases"]);

  async function handleDeleteAlias(aliasName: string): Promise<void> {
    setDeleteError(null);
    try {
      await deleteAlias.mutateAsync(aliasName);
      setConfirmingAlias(null);
    } catch (error: unknown) {
      setConfirmingAlias(null);
      setDeleteError(
        error instanceof Error ? error.message : "Failed to delete alias.",
      );
    }
  }

  async function handleSaveAlias(event: FormSubmitEvent): Promise<void> {
    event.preventDefault();
    setFormError(null);
    const fallbackResult =
      fallbackProvider === "none"
        ? null
        : ProviderSchema.safeParse(fallbackProvider);
    if (fallbackResult !== null && !fallbackResult.success) {
      setFormError("Select a valid fallback provider.");
      return;
    }
    const parsedFallbackProvider = fallbackResult?.data ?? null;
    if (parsedFallbackProvider === null && fallbackModel.trim() !== "") {
      setFormError(
        "Select a fallback provider or clear the fallback model field.",
      );
      return;
    }
    const parsed = UpsertAliasRequestSchema.safeParse({
      alias: aliasSlug,
      target_provider: targetProvider,
      target_model: targetModel,
      fallback_provider: parsedFallbackProvider,
      fallback_model:
        parsedFallbackProvider === null || fallbackModel.trim() === ""
          ? null
          : fallbackModel.trim(),
      enabled: true,
    });
    if (!parsed.success) {
      setFormError("Provide an alias slug, target provider, and target model.");
      return;
    }
    try {
      await upsertAlias.mutateAsync(parsed.data);
      setAliasSlug("");
    } catch (error: unknown) {
      setFormError(
        error instanceof Error ? error.message : "Failed to save alias.",
      );
    }
  }

  return (
    <Section title="Model Aliases">
      <div className="llm-form-box">
        {formError === null ? null : (
          <Banner severity="error" role="alert">
            {formError}
          </Banner>
        )}
        <form
          className="llm-form-grid"
          onSubmit={(event) => {
            void handleSaveAlias(event);
          }}
        >
          <Field label="Alias">
            {(control) => (
              <input
                {...control}
                placeholder="e.g. smart"
                value={aliasSlug}
                onChange={(event) => {
                  setAliasSlug(event.currentTarget.value);
                }}
              />
            )}
          </Field>
          <Field label="Target Provider">
            {(control) => (
              <Select
                id={control.id}
                label="Target provider"
                value={targetProvider}
                onValueChange={(next) => {
                  const parsed = ProviderSchema.safeParse(next);
                  if (parsed.success) setTargetProvider(parsed.data);
                }}
                options={PROVIDER_OPTIONS}
                fill
              />
            )}
          </Field>
          <Field label="Target Model">
            {(control) => (
              <input
                {...control}
                value={targetModel}
                onChange={(event) => {
                  setTargetModel(event.currentTarget.value);
                }}
              />
            )}
          </Field>
          <Field label="Fallback Provider">
            {(control) => (
              <Select
                id={control.id}
                label="Fallback provider"
                value={fallbackProvider}
                onValueChange={(next) => {
                  setFallbackProvider(next);
                  if (next === "none") {
                    setFallbackModel("");
                  }
                }}
                options={FALLBACK_PROVIDER_OPTIONS}
                fill
              />
            )}
          </Field>
          <Field label="Fallback Model">
            {(control) => (
              <input
                {...control}
                placeholder="optional"
                value={fallbackModel}
                onChange={(event) => {
                  setFallbackModel(event.currentTarget.value);
                }}
              />
            )}
          </Field>
          <Button
            type="submit"
            variant="primary"
            disabled={upsertAlias.isPending}
          >
            Save Alias
          </Button>
        </form>
      </div>

      <LoadingBlock
        values={{ aliases: loadedAliases }}
        fallback={<State kind="loading">Loading model aliases…</State>}
        renderError={(errors) => (
          <State kind="error">
            {`Unable to load aliases: ${Loaded.messageOf(errors[0].error)}`}
          </State>
        )}
      >
        {({ aliases }, meta) => (
          <>
            <StaleNotice errors={meta.errors} label="Model aliases" />
            {deleteError === null ? null : (
              <Banner severity="error" role="alert">
                {deleteError}
              </Banner>
            )}
            {aliases.length === 0 ? (
              <State kind="empty">No model aliases defined.</State>
            ) : (
              <div className="llm-table-scroll">
                <table className="ui-table" aria-label="Model aliases">
                  <thead>
                    <tr>
                      <th scope="col">Alias</th>
                      <th scope="col">Target</th>
                      <th scope="col">Fallback</th>
                      <th scope="col">Status</th>
                      <th scope="col">Updated</th>
                      <th scope="col">Delete</th>
                    </tr>
                  </thead>
                  <tbody>
                    {aliases.map((alias) => {
                      const isConfirming = confirmingAlias === alias.alias;
                      return (
                        <tr key={alias.alias}>
                          <th scope="row" className="ui-mono">
                            {alias.alias}
                          </th>
                          <td className="ui-mono">
                            {`${alias.target_provider}/${alias.target_model}`}
                          </td>
                          <td className="ui-mono">
                            {alias.fallback_provider !== null &&
                            alias.fallback_model !== null
                              ? `${alias.fallback_provider}/${alias.fallback_model}`
                              : "—"}
                          </td>
                          <td>
                            <Chip severity={alias.enabled ? "ok" : "unknown"}>
                              {alias.enabled ? "Enabled" : "Disabled"}
                            </Chip>
                          </td>
                          <td className="llm-num">{age(alias.updated_at)}</td>
                          <td>
                            <Button
                              variant="danger"
                              disabled={deleteAlias.isPending}
                              aria-label={
                                isConfirming
                                  ? `Confirm delete alias ${alias.alias}`
                                  : `Delete alias ${alias.alias}`
                              }
                              onClick={() => {
                                if (!isConfirming) {
                                  setDeleteError(null);
                                  setConfirmingAlias(alias.alias);
                                  return;
                                }
                                void handleDeleteAlias(alias.alias);
                              }}
                            >
                              <Trash2Icon aria-hidden="true" />
                              {isConfirming ? "Confirm" : "Delete"}
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </LoadingBlock>
    </Section>
  );
}
