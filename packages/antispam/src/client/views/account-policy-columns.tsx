import {
  Chip,
  Select,
  Switch,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import {
  ACCOUNT_MODE_OPTIONS,
  AccountModeSchema,
  SPAM_DESTINATION_OPTIONS,
  SPECIAL_POLICY_OPTIONS,
  SpecialPolicySchema,
  formatProviderLabel,
  type AccountModeValue,
  type AccountPolicyItem,
  type SpecialPolicyValue,
} from "@shepherdjerred/antispam/client/format.ts";

export type AccountPolicyUpdate = {
  readonly accountId: string;
  readonly mode?: AccountModeValue;
  readonly useNativeSpamFolder?: boolean;
  readonly recruitingPolicy?: SpecialPolicyValue;
  readonly referralPolicy?: SpecialPolicyValue;
  readonly filterMarketing?: boolean;
};

export function buildAccountColumns(options: {
  readonly isPending: boolean;
  readonly onUpdate: (update: AccountPolicyUpdate) => void;
}): readonly DataTableColumn<AccountPolicyItem>[] {
  return [
    {
      key: "emailAddress",
      header: "Account",
      wrap: true,
      sortValue: (row) => row.emailAddress,
      render: (row) => (
        <div className="antispam-cell-stack">
          <span className="ui-strong ui-mono">{row.emailAddress}</span>
          <div className="ui-chips">
            <Chip>{formatProviderLabel(row.provider)}</Chip>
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
      key: "spamDestination",
      header: "Spam destination",
      render: (row) => (
        <Select
          label={`Spam destination for ${row.emailAddress}`}
          value={row.useNativeSpamFolder ? "native" : "custom"}
          options={SPAM_DESTINATION_OPTIONS}
          disabled={options.isPending}
          onValueChange={(next) => {
            options.onUpdate({
              accountId: row.accountId,
              useNativeSpamFolder: next === "native",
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
          label={row.filterMarketing ? "On" : "Off"}
          aria-label={`Filter marketing for ${row.emailAddress}`}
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
