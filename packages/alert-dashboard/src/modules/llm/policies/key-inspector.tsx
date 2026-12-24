/** One virtual key: what it may do, what it has used, and every change to it. */
import {
  Banner,
  Button,
  CodeBlock,
  CopyButton,
  DescriptionList,
  State,
  Tabs,
} from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { age, formatInstant } from "#client/time.ts";
import {
  llmBudgetsQuery,
  llmKeysQuery,
  useToggleVirtualKey,
  useUpsertBudget,
} from "#modules/llm/api.ts";
import { formatInt, providerTitle } from "#modules/llm/presentation.ts";
import type { VirtualKeyRecord } from "#modules/llm/schema.ts";
import { ConfirmButton } from "#modules/llm/workbench/confirm-button.tsx";
import { ContextInspector } from "#modules/llm/workbench/context-inspector.tsx";
import { UNKNOWN } from "#modules/llm/workbench/format.ts";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";

import { useDeletePolicy, useIssueSecret, useUpdateKey } from "./api.ts";
import { BudgetForm, BudgetList, LedgerSection } from "./budget-editor.tsx";
import { PERIOD_LABELS } from "./budget-standing.ts";
import { createKeyRequest, KeyEditor, updateKeyRequest } from "./key-form.tsx";
import { keyState } from "./keys-table.tsx";
import { RotateKey } from "./rotate-key.tsx";
import { SecretBox } from "./secret-box.tsx";
import { buildSnippet, SNIPPET_KINDS, type SnippetKind } from "./snippets.ts";

function limitText(limit: number | null, unit: string): string {
  return limit === null ? "No limit" : `${formatInt(limit)} ${unit} a minute`;
}

function instantText(value: string | null | undefined, none: string): string {
  if (value === undefined) return UNKNOWN;
  return value === null ? none : formatInstant(value);
}

function keyFacts(key: VirtualKeyRecord) {
  return [
    { label: "State", value: keyState(key).label },
    { label: "Prefix", value: key.key_prefix, mono: true },
    { label: "Workload", value: key.workload },
    { label: "Owner", value: key.owner },
    {
      label: "Allowed providers",
      value:
        key.allowed_providers.length === 0
          ? "All"
          : key.allowed_providers.map(providerTitle).join(", "),
    },
    {
      label: "Allowed models",
      value:
        key.allowed_models.length === 0 ? "All" : key.allowed_models.join(", "),
      wide: true,
    },
    { label: "Requests", value: limitText(key.rpm_limit, "requests") },
    { label: "Tokens", value: limitText(key.tpm_limit, "tokens") },
    { label: "Expires", value: instantText(key.expires_at, "Never") },
    {
      label: "Last used",
      value:
        key.last_used_at == null
          ? instantText(key.last_used_at, "Never")
          : age(key.last_used_at),
    },
    {
      label: "Secret changed",
      value: instantText(key.rotated_at, "Never rotated"),
    },
    ...(key.previous_key_expires_at == null
      ? []
      : [
          {
            label: "Old secret works until",
            value: formatInstant(key.previous_key_expires_at),
          },
        ]),
    ...(key.description === undefined || key.description === ""
      ? []
      : [{ label: "Description", value: key.description, wide: true }]),
  ];
}

function Snippets({
  record,
}: {
  readonly record: VirtualKeyRecord;
}): React.JSX.Element {
  const [kind, setKind] = useState<SnippetKind>("env");
  const model = record.allowed_models.find((name) => !name.endsWith("*"));
  const code = buildSnippet(kind, {
    workload: record.workload,
    model: model ?? "<model>",
  });
  return (
    <section className="llm-ledger" aria-label="Use this key">
      <header>
        <h3>Use this key</h3>
        <CopyButton text={code} label="Copy snippet" />
      </header>
      <div className="llm-snippet">
        <Tabs
          label="Snippet for"
          options={SNIPPET_KINDS}
          value={kind}
          onChange={setKind}
        />
        <CodeBlock code={code} label="Snippet" wrap />
      </div>
    </section>
  );
}

function KeyBudgetSection({
  keyId,
}: {
  readonly keyId: string;
}): React.JSX.Element {
  const budgets = useQuery(llmBudgetsQuery());
  const save = useUpsertBudget();
  const remove = useDeletePolicy("budgets");
  return (
    <LedgerSection
      title="Budgets"
      action="Set budget"
      renderEditor={(close) => (
        <BudgetForm
          pending={save.isPending}
          failure={save.error}
          onSave={(budget) => {
            save.mutate(
              { virtual_key_id: keyId, ...budget },
              { onSuccess: close },
            );
          }}
        />
      )}
    >
      <ReportBlock query={budgets} label="Budgets">
        {(rows) => (
          <BudgetList
            budgets={rows.filter((row) => row.virtual_key_id === keyId)}
            label={(budget) => PERIOD_LABELS[budget.period]}
            empty="This key has no budget, so only shared budgets stop it."
            onDelete={(id) => remove.mutateAsync(id)}
          />
        )}
      </ReportBlock>
    </LedgerSection>
  );
}

function KeyActions({
  record,
  issue,
  onDeleted,
}: {
  readonly record: VirtualKeyRecord;
  readonly issue: ReturnType<typeof useIssueSecret>;
  readonly onDeleted: () => void;
}): React.JSX.Element {
  const toggle = useToggleVirtualKey();
  const remove = useDeletePolicy("keys");
  return (
    <>
      <div className="llm-detail-actions llm-inspector-actions">
        <RotateKey
          name={record.name}
          overlapping={record.previous_key_expires_at != null}
          pending={issue.pending}
          failure={issue.error}
          onOpen={issue.clearError}
          onRotate={(seconds) =>
            issue.rotate(record.id, { grace_seconds: seconds })
          }
        />
        <Button
          disabled={toggle.isPending}
          onClick={() => {
            toggle.mutate({
              id: record.id,
              body: { enabled: !record.enabled },
            });
          }}
        >
          {record.enabled ? "Disable" : "Enable"}
        </Button>
        <ConfirmButton
          label="Delete"
          title={`Delete ${record.name}?`}
          description="Every request with this key is refused from now on, and its budgets go. This cannot be undone. Its past spend stays in the reports."
          confirm="Delete key"
          onConfirm={async () => {
            await remove.mutateAsync(record.id);
            onDeleted();
          }}
        />
      </div>
      {toggle.error === null ? null : (
        <Banner severity="error" role="alert">
          {toggle.error.message}
        </Banner>
      )}
    </>
  );
}

function KeyDetail({
  record,
  onDeleted,
}: {
  readonly record: VirtualKeyRecord;
  readonly onDeleted: () => void;
}): React.JSX.Element {
  const issue = useIssueSecret();
  const update = useUpdateKey(record.id);
  return (
    <div className="llm-detail-stack">
      {issue.issued === null ? (
        <KeyActions record={record} issue={issue} onDeleted={onDeleted} />
      ) : (
        <SecretBox
          secret={issue.issued.plaintext_key}
          note={
            record.previous_key_expires_at == null
              ? "The old secret no longer works."
              : `The old secret works until ${formatInstant(record.previous_key_expires_at)}.`
          }
          onDone={issue.forget}
        />
      )}
      <LedgerSection
        title="Settings"
        action="Edit key"
        renderEditor={(close) => (
          <KeyEditor
            initial={record}
            pending={update.isPending}
            failure={update.error}
            onSave={(form) => {
              update.mutate(updateKeyRequest(record, form), {
                onSuccess: close,
              });
            }}
          />
        )}
      >
        <DescriptionList label="Settings" items={keyFacts(record)} />
      </LedgerSection>
      <KeyBudgetSection keyId={record.id} />
      <Snippets record={record} />
    </div>
  );
}

function NewKey({
  onOpen,
}: {
  readonly onOpen: (id: string) => void;
}): React.JSX.Element {
  const { issued, pending, error, create } = useIssueSecret();
  return issued === null ? (
    <div className="llm-ledger">
      <KeyEditor
        initial={null}
        pending={pending}
        failure={error}
        onSave={(form) => {
          void create(createKeyRequest(form));
        }}
      />
    </div>
  ) : (
    <SecretBox
      secret={issued.plaintext_key}
      note={`${issued.key.name} works now. It has no budget yet. It is also undeclared: a confirmed prune by toolkit deletes keys that packages/llm-policy does not list, so declare it there to keep it.`}
      onDone={() => {
        onOpen(issued.key.id);
      }}
    />
  );
}

export function KeyInspector({
  id,
  onOpen,
  onClose,
}: {
  /** Null creates a key. */
  readonly id: string | null;
  readonly onOpen: (id: string) => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  const keys = useQuery(llmKeysQuery());
  const record = keys.data?.find((key) => key.id === id);
  return (
    <ContextInspector
      kind="Key"
      title={id === null ? "New key" : (record?.name ?? id)}
      onClose={onClose}
    >
      {id === null ? (
        <NewKey onOpen={onOpen} />
      ) : (
        <ReportBlock query={keys} label="Key">
          {() =>
            record === undefined ? (
              <State kind="empty">There is no key with this ID.</State>
            ) : (
              <KeyDetail record={record} onDeleted={onClose} />
            )
          }
        </ReportBlock>
      )}
    </ContextInspector>
  );
}
