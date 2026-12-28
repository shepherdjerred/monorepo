import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";
import {
  Banner,
  Button,
  Chip,
  DataTable,
  HeaderBar,
  Section,
  Select,
  State,
  Switch,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import {
  ACCOUNT_MODE_OPTIONS,
  AccountModeSchema,
  SPECIAL_POLICY_OPTIONS,
  SpecialPolicySchema,
  errorMessage,
  formatRuleActionLabel,
  formatRuleKindLabel,
  ruleKindSeverity,
  type AccountModeValue,
  type AccountPolicyItem,
  type RuleItem,
  type SpecialPolicyValue,
} from "@shepherdjerred/antispam/client/format.ts";
import { useTRPC } from "@shepherdjerred/antispam/client/trpc.ts";
import { AddRuleForm } from "@shepherdjerred/antispam/client/views/add-rule-form.tsx";
import {
  NoticeBanner,
  type Notice,
} from "@shepherdjerred/antispam/client/views/notice-banner.tsx";

type AccountPolicyUpdate = {
  readonly accountId: string;
  readonly mode?: AccountModeValue;
  readonly recruitingPolicy?: SpecialPolicyValue;
  readonly referralPolicy?: SpecialPolicyValue;
  readonly filterMarketing?: boolean;
};

function buildAccountColumns(options: {
  readonly isPending: boolean;
  readonly onUpdate: (update: AccountPolicyUpdate) => void;
}): readonly DataTableColumn<AccountPolicyItem>[] {
  return [
    {
      key: "emailAddress",
      header: "Account",
      sortValue: (row) => row.emailAddress,
      render: (row) => (
        <div className="antispam-cell-stack">
          <span className="ui-strong ui-mono">{row.emailAddress}</span>
          <div className="ui-chips">
            <Chip>{row.provider}</Chip>
            <span className="ui-muted ui-mono">{row.targetFolder}</span>
          </div>
        </div>
      ),
    },
    {
      key: "mode",
      header: "Mode",
      render: (row) => (
        <Select
          label={`Mode for ${row.emailAddress}`}
          value={row.mode}
          options={ACCOUNT_MODE_OPTIONS}
          disabled={options.isPending}
          onValueChange={(next) => {
            options.onUpdate({
              accountId: row.accountId,
              mode: AccountModeSchema.parse(next),
            });
          }}
        />
      ),
    },
    {
      key: "recruitingPolicy",
      header: "Recruiting",
      render: (row) => (
        <Select
          label={`Recruiting policy for ${row.emailAddress}`}
          value={row.recruitingPolicy}
          options={SPECIAL_POLICY_OPTIONS}
          disabled={options.isPending}
          onValueChange={(next) => {
            options.onUpdate({
              accountId: row.accountId,
              recruitingPolicy: SpecialPolicySchema.parse(next),
            });
          }}
        />
      ),
    },
    {
      key: "referralPolicy",
      header: "Referral",
      render: (row) => (
        <Select
          label={`Referral policy for ${row.emailAddress}`}
          value={row.referralPolicy}
          options={SPECIAL_POLICY_OPTIONS}
          disabled={options.isPending}
          onValueChange={(next) => {
            options.onUpdate({
              accountId: row.accountId,
              referralPolicy: SpecialPolicySchema.parse(next),
            });
          }}
        />
      ),
    },
    {
      key: "filterMarketing",
      header: "Filter marketing",
      render: (row) => (
        <Switch
          label={`Filter marketing for ${row.emailAddress}`}
          checked={row.filterMarketing}
          disabled={options.isPending}
          onCheckedChange={(checked) => {
            options.onUpdate({
              accountId: row.accountId,
              filterMarketing: checked,
            });
          }}
        />
      ),
    },
  ];
}

function buildRuleColumns(options: {
  readonly isUpdating: boolean;
  readonly isDeleting: boolean;
  readonly onToggle: (row: RuleItem, enabled: boolean) => void;
  readonly onDelete: (id: string) => void;
}): readonly DataTableColumn<RuleItem>[] {
  return [
    {
      key: "kind",
      header: "Kind",
      sortValue: (row) => row.kind,
      render: (row) => (
        <Chip severity={ruleKindSeverity(row.kind)}>
          {formatRuleKindLabel(row.kind)}
        </Chip>
      ),
    },
    {
      key: "rule",
      header: "Rule",
      fill: true,
      wrap: true,
      sortValue: (row) => row.promptText ?? row.matchValue ?? "",
      render: (row) =>
        row.kind === "llm_prompt" ? (
          <span>{row.promptText ?? "—"}</span>
        ) : (
          <span className="ui-mono">
            {row.matchField ?? "field"}: {row.matchValue ?? "—"}
          </span>
        ),
    },
    {
      key: "action",
      header: "Action",
      sortValue: (row) => row.action,
      render: (row) => <Chip>{formatRuleActionLabel(row.action)}</Chip>,
    },
    {
      key: "scope",
      header: "Scope",
      sortValue: (row) => row.scopeAccountId ?? "",
      render: (row) => (
        <span className="ui-mono">{row.scopeAccountId ?? "All accounts"}</span>
      ),
    },
    {
      key: "enabled",
      header: "Enabled",
      render: (row) => (
        <Switch
          label={row.enabled ? "Enabled" : "Disabled"}
          checked={row.enabled}
          disabled={options.isUpdating}
          onCheckedChange={(checked) => {
            options.onToggle(row, checked);
          }}
        />
      ),
    },
    {
      key: "actions",
      header: "Actions",
      render: (row) => (
        <Button
          variant="danger"
          disabled={options.isDeleting}
          onClick={() => {
            options.onDelete(row.id);
          }}
        >
          <Trash2Icon aria-hidden="true" />
          Delete
        </Button>
      ),
    },
  ];
}

export function RulesView(): React.JSX.Element {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<Notice | null>(null);

  const accountsQuery = useQuery(trpc.accounts.list.queryOptions());
  const rulesQuery = useQuery(trpc.rules.list.queryOptions());

  const updatePolicyMutation = useMutation(
    trpc.accounts.updatePolicy.mutationOptions({
      onSuccess: async (updated) => {
        setNotice({
          severity: "ok",
          text: `Updated policy for ${updated.emailAddress}.`,
        });
        await queryClient.invalidateQueries({
          queryKey: trpc.accounts.list.queryKey(),
        });
      },
      onError: (error) => {
        setNotice({
          severity: "error",
          text: `Failed to update account policy: ${errorMessage(error)}`,
        });
      },
    }),
  );

  const upsertRuleMutation = useMutation(
    trpc.rules.upsert.mutationOptions({
      onSuccess: async () => {
        setNotice({ severity: "ok", text: "Rule saved." });
        await queryClient.invalidateQueries({
          queryKey: trpc.rules.list.queryKey(),
        });
      },
      onError: (error) => {
        setNotice({
          severity: "error",
          text: `Failed to save rule: ${errorMessage(error)}`,
        });
      },
    }),
  );

  const deleteRuleMutation = useMutation(
    trpc.rules.delete.mutationOptions({
      onSuccess: async () => {
        setNotice({ severity: "ok", text: "Rule deleted." });
        await queryClient.invalidateQueries({
          queryKey: trpc.rules.list.queryKey(),
        });
      },
      onError: (error) => {
        setNotice({
          severity: "error",
          text: `Failed to delete rule: ${errorMessage(error)}`,
        });
      },
    }),
  );

  const accounts = accountsQuery.data ?? [];
  const rules = rulesQuery.data ?? [];

  const accountColumns = buildAccountColumns({
    isPending: updatePolicyMutation.isPending,
    onUpdate: (update) => {
      updatePolicyMutation.mutate(update);
    },
  });

  const ruleColumns = buildRuleColumns({
    isUpdating: upsertRuleMutation.isPending,
    isDeleting: deleteRuleMutation.isPending,
    onToggle: (row, enabled) => {
      upsertRuleMutation.mutate({
        id: row.id,
        kind: row.kind,
        scopeAccountId: row.scopeAccountId,
        matchField: row.matchField,
        matchValue: row.matchValue,
        promptText: row.promptText,
        action: row.action,
        enabled,
      });
    },
    onDelete: (id) => {
      deleteRuleMutation.mutate({ id });
    },
  });

  return (
    <main id="main">
      <title>Rules &amp; Policies · Antispam</title>
      <HeaderBar title="Rules & Policies" />

      <NoticeBanner
        notice={notice}
        onDismiss={() => {
          setNotice(null);
        }}
      />

      <Section title="Account policies" count={accounts.length}>
        {accountsQuery.isError && accountsQuery.data !== undefined ? (
          <Banner severity="warning" role="status">
            Failed to refresh accounts: {errorMessage(accountsQuery.error)}.
            Showing the last loaded policies.
          </Banner>
        ) : null}

        {accountsQuery.isPending ? (
          <State kind="loading">Loading account policies…</State>
        ) : accountsQuery.isError && accountsQuery.data === undefined ? (
          <State kind="error">
            Failed to load account policies: {errorMessage(accountsQuery.error)}
          </State>
        ) : (
          <DataTable
            caption="Per-account antispam policies"
            hideCaption
            rows={accounts}
            rowKey={(row) => row.accountId}
            rowLabel={(row) => row.emailAddress}
            columns={accountColumns}
            emptyMessage="No accounts configured yet."
          />
        )}
      </Section>

      <Section title="Add rule">
        <AddRuleForm
          accounts={accounts}
          isPending={upsertRuleMutation.isPending}
          onSubmitRule={(input, reset) => {
            upsertRuleMutation.mutate(input, { onSuccess: reset });
          }}
        />
      </Section>

      <Section title="Rules" count={rules.length}>
        {rulesQuery.isError && rulesQuery.data !== undefined ? (
          <Banner severity="warning" role="status">
            Failed to refresh rules: {errorMessage(rulesQuery.error)}. Showing
            the last loaded rules.
          </Banner>
        ) : null}

        {rulesQuery.isPending ? (
          <State kind="loading">Loading rules…</State>
        ) : rulesQuery.isError && rulesQuery.data === undefined ? (
          <State kind="error">
            Failed to load rules: {errorMessage(rulesQuery.error)}
          </State>
        ) : (
          <DataTable
            caption="Deterministic and LLM prompt rules"
            hideCaption
            rows={rules}
            rowKey={(row) => row.id}
            rowLabel={(row) =>
              row.promptText ??
              `${row.matchField ?? "rule"}: ${row.matchValue ?? row.id}`
            }
            columns={ruleColumns}
            emptyMessage="No rules configured yet."
          />
        )}
      </Section>
    </main>
  );
}
