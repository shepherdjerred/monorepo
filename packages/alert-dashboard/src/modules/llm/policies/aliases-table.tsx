import {
  Chip,
  DataTable,
  State,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";

import { age } from "#client/time.ts";
import type { ModelAlias } from "#modules/llm/schema.ts";
import { ProviderDot } from "#modules/llm/workbench/micro-bars.tsx";

import { chainOf } from "./alias-form.ts";

function columns(
  onOpen: (name: string) => void,
): readonly DataTableColumn<ModelAlias>[] {
  return [
    {
      key: "alias",
      header: "Alias",
      isRowHeader: true,
      sortValue: (alias) => alias.alias,
      render: (alias) => (
        <button
          type="button"
          className="llm-row-btn ui-row-link"
          onClick={() => {
            onOpen(alias.alias);
          }}
        >
          {alias.alias}
        </button>
      ),
    },
    {
      key: "chain",
      header: "Tried in order",
      wrap: true,
      exportValue: (alias) =>
        [
          { provider: alias.target_provider, model: alias.target_model },
          ...chainOf(alias),
        ]
          .map((step) => `${step.provider}/${step.model}`)
          .join(" > "),
      render: (alias) => (
        <ol className="llm-steps">
          {[
            { provider: alias.target_provider, model: alias.target_model },
            ...chainOf(alias),
          ].map((step) => (
            <li key={`${step.provider}/${step.model}`}>
              <ProviderDot provider={step.provider} />
              {step.model}
            </li>
          ))}
        </ol>
      ),
    },
    {
      key: "statuses",
      header: "Falls back on",
      exportValue: (alias) => (alias.retry_on_statuses ?? []).join(" "),
      render: (alias) =>
        chainOf(alias).length === 0
          ? "—"
          : alias.retry_on_statuses === undefined
            ? "Unknown"
            : alias.retry_on_statuses.join(", "),
    },
    {
      key: "state",
      header: "State",
      sortValue: (alias) => Number(alias.enabled),
      render: (alias) => (
        <Chip severity={alias.enabled ? "ok" : "unknown"}>
          {alias.enabled ? "Enabled" : "Disabled"}
        </Chip>
      ),
    },
    {
      key: "updated",
      header: "Changed",
      sortValue: (alias) => alias.updated_at,
      render: (alias) => age(alias.updated_at),
    },
  ];
}

export function AliasesTable({
  aliases,
  selected,
  onOpen,
}: {
  readonly aliases: readonly ModelAlias[];
  readonly selected: string | null;
  readonly onOpen: (name: string) => void;
}): React.JSX.Element {
  return aliases.length === 0 ? (
    <State kind="empty">No aliases yet.</State>
  ) : (
    <DataTable
      caption="Aliases"
      hideCaption
      stack
      rows={aliases}
      rowKey={(alias) => alias.alias}
      columns={columns(onOpen)}
      defaultSort={{ key: "alias", direction: "ascending" }}
      keyboardNavigation
      onCurrentRowChange={onOpen}
      {...(selected === null ? {} : { currentRowKey: selected })}
      exportFilename="llm-aliases"
    />
  );
}
