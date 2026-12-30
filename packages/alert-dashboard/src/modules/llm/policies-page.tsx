import { Button, CopyButton } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";

import { llmAliasesQuery, llmBudgetsQuery, llmKeysQuery } from "./api.ts";
import { LlmConsoleShell } from "./layout.tsx";
import { AliasInspector } from "./policies/alias-inspector.tsx";
import { AliasesTable } from "./policies/aliases-table.tsx";
import { sharedBudgetsQuery } from "./policies/api.ts";
import { AuditLog } from "./policies/audit-log.tsx";
import { KeyInspector } from "./policies/key-inspector.tsx";
import { KeysTable } from "./policies/keys-table.tsx";
import { KillSwitches } from "./policies/kill-switches.tsx";
import { PolicyStrip } from "./policies/policy-strip.tsx";
import { SharedBudgets } from "./policies/shared-budgets.tsx";
import { Panel } from "./workbench/panel.tsx";
import { ReportBlock } from "./workbench/report-block.tsx";
import {
  aliasSelection,
  keySelection,
  parseSelection,
  useWorkbench,
  type Selection,
} from "./workbench/search.ts";

import "./policies/policies.css";

function PolicyInspector({
  selection,
  openKey,
  openAlias,
  onClose,
}: {
  readonly selection: Selection | null;
  readonly openKey: (id: string) => void;
  readonly openAlias: (name: string) => void;
  readonly onClose: () => void;
}): React.JSX.Element | null {
  switch (selection?.kind) {
    case "key":
      return (
        <KeyInspector
          key={selection.id}
          id={selection.id}
          onOpen={openKey}
          onClose={onClose}
        />
      );
    case "alias":
      return (
        <AliasInspector
          key={selection.name}
          name={selection.name}
          onOpen={openAlias}
          onClose={onClose}
        />
      );
    case "credit":
    case "host":
    case "model":
    case "session":
    case "trace":
    case undefined:
      return null;
  }
}

export function LlmPoliciesPage(): React.JSX.Element {
  const { search, update } = useWorkbench();
  const keys = useQuery(llmKeysQuery());
  const budgets = useQuery(llmBudgetsQuery());
  const sharedBudgets = useQuery(sharedBudgetsQuery());
  const aliases = useQuery(llmAliasesQuery());
  const selection = parseSelection(search);
  const openKey = (id: string | null): void => {
    update({ selected: keySelection(id) });
  };
  const openAlias = (name: string | null): void => {
    update({ selected: aliasSelection(name) });
  };
  return (
    <LlmConsoleShell
      title="Keys & Routing"
      lens="/llm/policies"
      inspector={
        selection?.kind === "key" || selection?.kind === "alias" ? (
          <PolicyInspector
            selection={selection}
            openKey={openKey}
            openAlias={openAlias}
            onClose={() => {
              update({ selected: undefined });
            }}
          />
        ) : null
      }
    >
      <PolicyStrip
        keys={keys.data}
        budgets={budgets.data}
        sharedBudgets={
          sharedBudgets.data?.kind === "data"
            ? sharedBudgets.data.value
            : undefined
        }
      />
      <Panel
        title="Virtual keys"
        note="budgets count API spend, per UTC period"
        actions={
          <>
            <CopyButton
              text="toolkit llm keys plan"
              label="Copy keys CLI"
              variant="text"
            />
            <Button
              variant="primary"
              onClick={() => {
                openKey(null);
              }}
            >
              <PlusIcon aria-hidden="true" />
              New key
            </Button>
          </>
        }
      >
        <ReportBlock query={keys} label="Virtual keys">
          {(rows) => (
            <KeysTable
              keys={rows}
              budgets={budgets.data}
              readAt={keys.dataUpdatedAt}
              selectedId={selection?.kind === "key" ? selection.id : null}
              onOpen={openKey}
            />
          )}
        </ReportBlock>
      </Panel>
      <SharedBudgets />
      <Panel
        title="Aliases"
        note="model names that choose a target and its fallbacks"
        actions={
          <Button
            onClick={() => {
              openAlias(null);
            }}
          >
            <PlusIcon aria-hidden="true" />
            New alias
          </Button>
        }
      >
        <ReportBlock query={aliases} label="Aliases">
          {(rows) => (
            <AliasesTable
              aliases={rows}
              selected={selection?.kind === "alias" ? selection.name : null}
              onOpen={openAlias}
            />
          )}
        </ReportBlock>
      </Panel>
      <KillSwitches />
      <AuditLog />
    </LlmConsoleShell>
  );
}
