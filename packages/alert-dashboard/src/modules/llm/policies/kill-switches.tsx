/** Switches that refuse requests to one provider, model or key, or all of them. */
import {
  Banner,
  Button,
  Chip,
  Combobox,
  DataTable,
  Dialog,
  DialogClose,
  Field,
  State,
  type DataTableColumn,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { PowerIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";

import { age } from "#client/time.ts";
import {
  llmKeysQuery,
  llmKillSwitchesQuery,
  useUpsertKillSwitch,
} from "#modules/llm/api.ts";
import { providerTitle } from "#modules/llm/presentation.ts";
import type { KillSwitch } from "#modules/llm/schema.ts";
import { ConfirmButton } from "#modules/llm/workbench/confirm-button.tsx";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import { SelectField } from "#modules/llm/workbench/select-field.tsx";

import { useDeletePolicy } from "./api.ts";
import {
  PROVIDER_OPTIONS,
  typedOption,
  useAliasOptions,
  useModelOptions,
} from "./model-options.ts";

/** Stopping everything has its own button in the page header. */
const ScopeSchema = z.enum(["provider", "model", "virtual_key"]);
type Scope = z.infer<typeof ScopeSchema>;

const SCOPE_LABELS: Readonly<Record<KillSwitch["scope"], string>> = {
  global: "Everything",
  provider: "Provider",
  model: "Model",
  virtual_key: "Key",
};
const SCOPES = ScopeSchema.options.map((value) => ({
  value,
  label: SCOPE_LABELS[value],
}));

function switchTarget(
  item: Pick<KillSwitch, "scope" | "target">,
  keyName: (id: string) => string,
): string {
  switch (item.scope) {
    case "global":
      return "All API traffic";
    case "provider":
      return providerTitle(item.target);
    case "virtual_key":
      return keyName(item.target);
    case "model":
      return item.target;
  }
}

function useTargetOptions(scope: Scope): readonly PickerOption[] {
  const keys = useQuery(llmKeysQuery());
  const models = useModelOptions({ kept: [] });
  const aliases = useAliasOptions();
  switch (scope) {
    case "provider":
      return PROVIDER_OPTIONS;
    case "model":
      return [...aliases, ...models];
    case "virtual_key":
      return (keys.data ?? []).map((key) => ({
        value: key.id,
        label: key.name,
        description: key.workload,
      }));
  }
}

/** The dialog is both the form and its confirmation. */
function BlockDialog(): React.JSX.Element {
  const upsert = useUpsertKillSwitch();
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<Scope>("provider");
  const [target, setTarget] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const options = useTargetOptions(scope);

  function block(): void {
    if (target === null) {
      setMissing(true);
      return;
    }
    upsert.mutate(
      {
        scope,
        target,
        reason: reason.trim() === "" ? "Stopped from Hub" : reason.trim(),
        active: true,
      },
      {
        onSuccess: () => {
          setOpen(false);
        },
      },
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) return;
        upsert.reset();
        setTarget(null);
        setReason("");
        setMissing(false);
      }}
      size="sm"
      trigger={
        <Button variant="danger">
          <PowerIcon aria-hidden="true" />
          Block…
        </Button>
      }
      title="Block a provider, model or key?"
      description="The gateway refuses every API request that matches until you allow it again. Subscription traffic is not stopped."
      actions={
        <>
          <DialogClose render={<Button>Cancel</Button>} />
          <Button variant="danger" disabled={upsert.isPending} onClick={block}>
            {upsert.isPending ? "Saving…" : "Block requests"}
          </Button>
        </>
      }
    >
      <div className="llm-form">
        <SelectField
          label="What to block"
          value={scope}
          options={SCOPES}
          onChange={(next) => {
            setScope(ScopeSchema.parse(next));
            setTarget(null);
          }}
        />
        <Field
          label={SCOPE_LABELS[scope]}
          error={
            missing && target === null
              ? `Choose a ${SCOPE_LABELS[scope].toLowerCase()}.`
              : undefined
          }
        >
          {(control) => (
            <Combobox
              key={scope}
              id={control.id}
              label={SCOPE_LABELS[scope]}
              options={options}
              value={target}
              onValueChange={setTarget}
              placeholder={`Choose a ${SCOPE_LABELS[scope].toLowerCase()}`}
              {...(scope === "model"
                ? {
                    onCreate: typedOption,
                    createLabel: (query: string) => `Block “${query}”`,
                  }
                : {})}
            />
          )}
        </Field>
        <Field label="Reason" hint="Callers see it in the refusal.">
          {(control) => (
            <input
              {...control}
              value={reason}
              onChange={(event) => {
                setReason(event.currentTarget.value);
              }}
            />
          )}
        </Field>
        {upsert.error === null ? null : (
          <Banner severity="error" role="alert">
            {upsert.error.message}
          </Banner>
        )}
      </div>
    </Dialog>
  );
}

function SwitchActions({
  item,
  target,
}: {
  readonly item: KillSwitch;
  readonly target: string;
}): React.JSX.Element {
  const upsert = useUpsertKillSwitch();
  const remove = useDeletePolicy("kill-switches");
  const set = (active: boolean) =>
    upsert.mutateAsync({
      scope: item.scope,
      target: item.target,
      reason: item.reason,
      active,
    });
  return (
    <div className="llm-row-actions">
      {item.active ? (
        <ConfirmButton
          label="Allow"
          tone="primary"
          title={`Allow ${target} again?`}
          description="Requests that match reach their provider again, unless another switch or budget stops them."
          confirm="Allow requests"
          onConfirm={() => set(false)}
        />
      ) : (
        <ConfirmButton
          label="Block"
          title={`Block ${target}?`}
          description="The gateway refuses every API request that matches until you allow it again. Subscription traffic is not stopped."
          confirm="Block requests"
          onConfirm={() => set(true)}
        />
      )}
      <ConfirmButton
        label="Delete"
        title={`Delete the switch for ${target}?`}
        description={
          item.active
            ? "It blocks requests now, so they are allowed again when it goes."
            : "It blocks nothing now. The change log keeps its history."
        }
        confirm="Delete switch"
        onConfirm={() => remove.mutateAsync(item.id)}
      />
    </div>
  );
}

function columns(
  keyName: (id: string) => string,
): readonly DataTableColumn<KillSwitch>[] {
  return [
    {
      key: "target",
      header: "Blocks",
      isRowHeader: true,
      sortValue: (item) => switchTarget(item, keyName),
      render: (item) => (
        <span className="llm-two-lines">
          <strong>{switchTarget(item, keyName)}</strong>
          <small>{SCOPE_LABELS[item.scope]}</small>
        </span>
      ),
    },
    {
      key: "state",
      header: "State",
      sortValue: (item) => Number(item.active),
      render: (item) => (
        <Chip severity={item.active ? "error" : "unknown"}>
          {item.active ? "Blocking" : "Off"}
        </Chip>
      ),
    },
    {
      key: "reason",
      header: "Reason",
      wrap: true,
      render: (item) => (
        <span className="llm-reason">
          {item.reason === "" ? "—" : item.reason}
        </span>
      ),
    },
    {
      key: "updated",
      header: "Changed",
      sortValue: (item) => item.updated_at,
      render: (item) => age(item.updated_at),
    },
    {
      key: "actions",
      header: "Actions",
      render: (item) => (
        <SwitchActions item={item} target={switchTarget(item, keyName)} />
      ),
    },
  ];
}

export function KillSwitches(): React.JSX.Element {
  const switches = useQuery(llmKillSwitchesQuery());
  const keys = useQuery(llmKeysQuery());
  // A switch names its key by ID or by name.
  const keyName = (id: string): string =>
    keys.data?.find((key) => key.id === id)?.name ?? id;
  return (
    <Panel
      title="Kill switches"
      note="refuse API requests whatever the key or budget; subscription traffic is not checked"
      actions={<BlockDialog />}
    >
      <ReportBlock query={switches} label="Kill switches">
        {(rows) =>
          rows.length === 0 ? (
            <State kind="empty">Nothing has been blocked.</State>
          ) : (
            <DataTable
              caption="Kill switches"
              hideCaption
              stack
              rows={rows}
              rowKey={(item) => item.id}
              columns={columns(keyName)}
              defaultSort={{ key: "state", direction: "descending" }}
            />
          )
        }
      </ReportBlock>
    </Panel>
  );
}
