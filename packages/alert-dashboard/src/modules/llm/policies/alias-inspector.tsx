/** One alias: its target, the chain to try after it, and when to move on. */
import {
  Button,
  Checkbox,
  collectErrorSummary,
  fieldErrorMessage,
  IconButton,
  State,
} from "@shepherdjerred/console-ui";
import { revalidateLogic, useForm, useSelector } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, XIcon } from "lucide-react";
import { useId, type ReactNode } from "react";

import {
  llmAliasesQuery,
  useDeleteAlias,
  useUpsertAlias,
} from "#modules/llm/api.ts";
import {
  MAX_FALLBACK_TARGETS,
  RETRYABLE_STATUSES,
  type ModelAlias,
} from "#modules/llm/schema.ts";
import { ConfirmButton } from "#modules/llm/workbench/confirm-button.tsx";
import { ContextInspector } from "#modules/llm/workbench/context-inspector.tsx";
import { FormFrame } from "#modules/llm/workbench/form-frame.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import { TextField } from "#modules/llm/workbench/text-field.tsx";

import {
  AliasFormSchema,
  aliasRequest,
  aliasToForm,
  type AliasForm,
  type AliasTarget,
} from "./alias-form.ts";
import { TargetPicker } from "./target-picker.tsx";

const NEW_ALIAS: AliasForm = {
  alias: "",
  target: { provider: "", model: "" },
  chain: [],
  retryOn: RETRYABLE_STATUSES,
  enabled: true,
};

const TARGETS = {
  alias: { label: "Alias", fieldId: "llm-alias-alias" },
  target: { label: "First target", fieldId: "llm-alias-target" },
  chain: { label: "Fallbacks", fieldId: "llm-alias-chain" },
  retryOn: { label: "Fall back on", fieldId: "llm-alias-retryOn" },
};

const STATUS_LABELS: Readonly<
  Record<(typeof RETRYABLE_STATUSES)[number], string>
> = {
  429: "429 rate limited",
  500: "500 server error",
  502: "502 bad gateway",
  503: "503 unavailable",
  529: "529 overloaded",
};

function Group({
  id,
  label,
  hint,
  error,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly error: string | undefined;
  readonly children: ReactNode;
}): React.JSX.Element {
  const noteId = useId();
  const note = error ?? hint;
  return (
    <fieldset
      id={id}
      tabIndex={-1}
      className="llm-group"
      {...(note === undefined ? {} : { "aria-describedby": noteId })}
    >
      <legend>{label}</legend>
      {children}
      {note === undefined ? null : (
        <p id={noteId} data-error={error === undefined ? undefined : ""}>
          {note}
        </p>
      )}
    </fieldset>
  );
}

/** Moves the step at `from` one place up or down. */
export function moveStep(
  chain: readonly AliasTarget[],
  from: number,
  by: -1 | 1,
): readonly AliasTarget[] {
  const step = chain[from];
  return step === undefined
    ? chain
    : chain.toSpliced(from, 1).toSpliced(from + by, 0, step);
}

function ChainEditor({
  chain,
  max,
  onChange,
}: {
  readonly chain: readonly AliasTarget[];
  readonly max: number;
  readonly onChange: (chain: readonly AliasTarget[]) => void;
}): React.JSX.Element {
  return (
    <>
      {chain.length === 0 ? null : (
        <ol className="llm-chain">
          {chain.map((step, index) => {
            const label = `Fallback ${String(index + 1)}`;
            return (
              <li key={label}>
                <TargetPicker
                  label={label}
                  target={step}
                  onChange={(next) => {
                    onChange(chain.with(index, next));
                  }}
                />
                <span>
                  <IconButton
                    icon={ArrowUpIcon}
                    label={`Move ${label} up`}
                    disabled={index === 0}
                    onClick={() => {
                      onChange(moveStep(chain, index, -1));
                    }}
                  />
                  <IconButton
                    icon={ArrowDownIcon}
                    label={`Move ${label} down`}
                    disabled={index === chain.length - 1}
                    onClick={() => {
                      onChange(moveStep(chain, index, 1));
                    }}
                  />
                  <IconButton
                    icon={XIcon}
                    label={`Remove ${label}`}
                    onClick={() => {
                      onChange(chain.toSpliced(index, 1));
                    }}
                  />
                </span>
              </li>
            );
          })}
        </ol>
      )}
      <Button
        disabled={chain.length >= max}
        onClick={() => {
          onChange([...chain, { provider: "", model: "" }]);
        }}
      >
        <PlusIcon aria-hidden="true" />
        Add fallback
      </Button>
    </>
  );
}

function AliasEditor({
  initial,
  maxFallbacks,
  onSaved,
}: {
  readonly initial: ModelAlias | null;
  readonly maxFallbacks: number;
  readonly onSaved: (alias: string) => void;
}): React.JSX.Element {
  const save = useUpsertAlias();
  const form = useForm({
    defaultValues: initial === null ? NEW_ALIAS : aliasToForm(initial),
    validationLogic: revalidateLogic(),
    validators: { onDynamic: AliasFormSchema },
    onSubmit: ({ value }) => {
      save.mutate(aliasRequest(value), {
        onSuccess: ({ alias }) => {
          onSaved(alias);
        },
      });
    },
  });
  const meta = useSelector(form.store, (state) => state.fieldMeta);
  return (
    <FormFrame
      label={initial === null ? "New alias" : "Edit alias"}
      errors={collectErrorSummary(meta, TARGETS)}
      failure={save.error}
      submit="Save alias"
      pending={save.isPending}
      onSubmit={() => form.handleSubmit()}
    >
      {initial === null ? (
        <form.Field name="alias">
          {(field) => (
            <TextField
              id={TARGETS.alias.fieldId}
              label="Alias"
              hint="The model name that callers send."
              field={field}
            />
          )}
        </form.Field>
      ) : null}
      <form.Field name="target">
        {(field) => (
          <Group
            id={TARGETS.target.fieldId}
            label="First target"
            error={fieldErrorMessage(field.state.meta)}
          >
            <TargetPicker
              label="First target"
              target={field.state.value}
              onChange={field.handleChange}
            />
          </Group>
        )}
      </form.Field>
      <form.Field name="chain">
        {(field) => (
          <Group
            id={TARGETS.chain.fieldId}
            label="Fallbacks, tried in order"
            hint="A key must allow the fallback model itself, not only this alias."
            error={fieldErrorMessage(field.state.meta)}
          >
            <ChainEditor
              chain={field.state.value}
              max={maxFallbacks}
              onChange={field.handleChange}
            />
          </Group>
        )}
      </form.Field>
      <form.Field name="retryOn">
        {(field) => (
          <Group
            id={TARGETS.retryOn.fieldId}
            label="Fall back on"
            hint="A connection that was never made also falls back. A timeout does not, because the provider may have run the request."
            error={fieldErrorMessage(field.state.meta)}
          >
            {RETRYABLE_STATUSES.map((status) => (
              <Checkbox
                key={status}
                label={STATUS_LABELS[status]}
                checked={field.state.value.includes(status)}
                onCheckedChange={(checked) => {
                  field.handleChange(
                    checked
                      ? [...field.state.value, status]
                      : field.state.value.filter((entry) => entry !== status),
                  );
                }}
              />
            ))}
          </Group>
        )}
      </form.Field>
      <form.Field name="enabled">
        {(field) => (
          <Checkbox
            label="Enabled"
            checked={field.state.value}
            onCheckedChange={field.handleChange}
          />
        )}
      </form.Field>
    </FormFrame>
  );
}

export function AliasInspector({
  name,
  onOpen,
  onClose,
}: {
  /** Null creates an alias. */
  readonly name: string | null;
  readonly onOpen: (name: string) => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  const aliases = useQuery(llmAliasesQuery());
  const remove = useDeleteAlias();
  return (
    <ContextInspector
      kind="Alias"
      title={name ?? "New alias"}
      onClose={onClose}
    >
      <ReportBlock query={aliases} label="Alias">
        {(rows) => {
          const alias = rows.find((row) => row.alias === name) ?? null;
          if (name !== null && alias === null) {
            return (
              <State kind="empty">There is no alias with this name.</State>
            );
          }
          // A gateway from before chains keeps only one fallback.
          const single =
            rows.length > 0 &&
            rows.every((row) => row.fallback_chain === undefined);
          return (
            <div className="llm-ledger">
              <AliasEditor
                key={alias?.updated_at ?? "new"}
                initial={alias}
                maxFallbacks={single ? 1 : MAX_FALLBACK_TARGETS}
                onSaved={onOpen}
              />
              {alias === null ? null : (
                <div className="llm-detail-actions llm-inspector-actions">
                  <ConfirmButton
                    label="Delete alias"
                    title={`Delete ${alias.alias}?`}
                    description="Callers that send this name get an error, unless a provider has a model with the same name."
                    confirm="Delete alias"
                    onConfirm={async () => {
                      await remove.mutateAsync(alias.alias);
                      onClose();
                    }}
                  />
                </div>
              )}
            </div>
          );
        }}
      </ReportBlock>
    </ContextInspector>
  );
}
