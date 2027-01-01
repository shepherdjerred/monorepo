import { Temporal } from "@js-temporal/polyfill";
import { Banner, Button, Field, State } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { StaleNotice } from "#client/stale-notice.tsx";
import { toContractDate } from "#shared/time";
import { PurchasedGrants, type Reserve } from "./purchased-grants.tsx";
import { llmBalanceSnapshotsQuery, useRecordBalanceSnapshot } from "./api.ts";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import {
  isNotAvailable,
  NotAvailable,
} from "#modules/llm/workbench/report-block.tsx";
import { formatUsd, providerTitle } from "#modules/llm/presentation.ts";
import {
  BalanceSnapshotInputSchema,
  type BalanceSnapshot,
} from "./snapshot-details.ts";

const SNAPSHOT_SOURCES = {
  console: "Provider console",
  statement: "Provider statement",
  provider_api: "Provider API",
} satisfies Record<BalanceSnapshot["source"], string>;

const SNAPSHOT_FIELDS = [
  {
    name: "accountId",
    label: "Billing account ID",
    type: "text",
    required: true,
  },
  { name: "balance", label: "Balance (USD)", type: "number", required: true },
  {
    name: "grant",
    label: "Original included grant (USD)",
    type: "number",
    required: false,
  },
  { name: "grantDate", label: "Grant date", type: "date", required: false },
  {
    name: "included",
    label: "Included remaining (USD)",
    type: "number",
    required: false,
  },
  {
    name: "purchased",
    label: "Purchased remaining (USD)",
    type: "number",
    required: false,
  },
  {
    name: "observedAt",
    label: "Observed at (UTC)",
    type: "datetime-local",
    required: true,
  },
  {
    name: "throughDate",
    label: "Usage covered through (UTC)",
    type: "date",
    required: false,
  },
  {
    name: "expiresAt",
    label: "Expires at (UTC)",
    type: "datetime-local",
    required: false,
  },
] as const;

const SNAPSHOT_TIME = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

function verifiedTime(value: string): React.JSX.Element {
  return (
    <time dateTime={value}>
      {SNAPSHOT_TIME.format(toContractDate(Temporal.Instant.from(value)))} UTC
    </time>
  );
}

function toUtcTimestamp(value: string): string | null {
  if (value === "") return null;
  return Temporal.Instant.from(`${value}Z`).toString();
}

const NO_RESERVES: Reserve[] = [];

function RecordBalanceForm(): React.JSX.Element {
  const id = useId();
  const mutation = useRecordBalanceSnapshot();
  const [message, setMessage] = useState<string | null>(null);
  const form = useForm({
    defaultValues: {
      provider: "openai",
      source: "console",
      accountId: "organization",
      grant: "",
      grantDate: "",
      included: "",
      purchased: "",
      autoReload: "",
      reserves: NO_RESERVES,
      balance: "",
      observedAt: "",
      throughDate: "",
      expiresAt: "",
    },
    onSubmit: async ({ value }) => {
      setMessage(null);
      const parsed = BalanceSnapshotInputSchema.safeParse({
        provider: value.provider,
        source: value.source,
        account_id: value.accountId,
        balance_usd:
          value.balance.trim() === "" ? Number.NaN : Number(value.balance),
        observed_at: toUtcTimestamp(value.observedAt),
        through_date: value.throughDate || null,
        expires_at: toUtcTimestamp(value.expiresAt),
        ...(value.grant && { grant_usd: Number(value.grant) }),
        ...(value.included && { included_usd: Number(value.included) }),
        ...(value.purchased && { purchased_usd: Number(value.purchased) }),
        ...(value.grantDate && { grant_date: value.grantDate }),
        ...(value.autoReload && { auto_reload: value.autoReload === "on" }),
        ...(value.reserves.length > 0 && {
          purchased_grants: value.reserves.map(({ amount, start, end }) => ({
            remaining_usd: Number(amount),
            ...(start && { granted_on: start }),
            ...(end && { expires_on: end }),
          })),
        }),
      });
      if (!parsed.success) {
        setMessage("Check the account ID, balances, grant amounts and dates.");
        return;
      }
      try {
        await mutation.mutateAsync(parsed.data);
        form.reset();
      } catch (error) {
        setMessage(Loaded.messageOf(error));
      }
    },
  });

  return (
    <details className="ui-section-body">
      <summary>Record a verified balance</summary>
      <form
        aria-label="Record a provider balance"
        action="/api/llm/finance/balance-snapshots"
        method="post"
        className="llm-form-box"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <p className="llm-muted">
          Use “organization” for an OpenAI or Anthropic forecast. Enter the
          total balance, included grant, purchased reserve and included credit
          expiry. Leave unknown amounts blank. Recording auto-reload only
          documents your setting.
        </p>
        {message !== null && (
          <Banner severity="error" role="alert">
            {message}
          </Banner>
        )}
        {mutation.isSuccess && message === null && (
          <p role="status">Balance recorded.</p>
        )}
        <div className="llm-form-grid">
          <form.Field name="provider">
            {(field) => (
              <Field id={`${id}-provider`} label="Provider">
                {(control) => (
                  <select
                    {...control}
                    name={field.name}
                    value={field.state.value}
                    onChange={(event) => {
                      field.handleChange(event.target.value);
                    }}
                  >
                    <option value="openai">OpenAI</option>
                    <option value="anthropic">Anthropic</option>
                    <option value="google">Google</option>
                  </select>
                )}
              </Field>
            )}
          </form.Field>
          <form.Field name="source">
            {(field) => (
              <Field id={`${id}-source`} label="Source">
                {(control) => (
                  <select
                    {...control}
                    name={field.name}
                    value={field.state.value}
                    onChange={(event) => {
                      field.handleChange(event.target.value);
                    }}
                  >
                    <option value="console">Provider console</option>
                    <option value="statement">Provider statement</option>
                  </select>
                )}
              </Field>
            )}
          </form.Field>
          <form.Field name="autoReload">
            {(field) => (
              <Field id={`${id}-reload`} label="Auto-reload">
                {(control) => (
                  <select
                    {...control}
                    name={field.name}
                    value={field.state.value}
                    onChange={(event) => {
                      field.handleChange(event.target.value);
                    }}
                  >
                    <option value="">Unknown</option>
                    <option value="off">Off</option>
                    <option value="on">On</option>
                  </select>
                )}
              </Field>
            )}
          </form.Field>
          {SNAPSHOT_FIELDS.map(({ name, label, type, required }) => (
            <form.Field key={name} name={name}>
              {(field) => (
                <Field id={`${id}-${name}`} label={label}>
                  {(control) => (
                    <input
                      {...control}
                      name={field.name}
                      type={type}
                      required={required}
                      min={type === "number" ? 0 : undefined}
                      step={type === "number" ? "any" : undefined}
                      value={field.state.value}
                      onChange={(event) => {
                        field.handleChange(event.target.value);
                      }}
                    />
                  )}
                </Field>
              )}
            </form.Field>
          ))}
        </div>
        <form.Field name="reserves">
          {(list) => (
            <PurchasedGrants
              reserves={list.state.value}
              onChange={list.handleChange}
            />
          )}
        </form.Field>
        <Button type="submit" disabled={mutation.isPending}>
          Save balance
        </Button>
      </form>
    </details>
  );
}

export function BalanceSnapshots(): React.JSX.Element {
  const query = useQuery(llmBalanceSnapshotsQuery());
  const snapshots = Loaded.fromQueryOutcome(query, ["snapshots"]);
  if (query.data?.kind === "unavailable" && isNotAvailable(query.data.error))
    return <NotAvailable label="Verified balances" />;

  return (
    <Panel title="Verified API Balances">
      <LoadingBlock
        values={{ snapshots }}
        fallback={<State kind="loading">Loading verified balances…</State>}
        renderError={(errors) => (
          <State
            kind="error"
            action={<Button onClick={() => void query.refetch()}>Retry</Button>}
          >
            {`Unable to load verified balances: ${Loaded.messageOf(errors[0].error)}`}
          </State>
        )}
      >
        {({ snapshots: rows }, meta) => (
          <>
            <StaleNotice errors={meta.errors} label="Verified API balances" />
            {rows.length === 0 ? (
              <State kind="empty">
                No verified provider balances recorded yet.
              </State>
            ) : (
              <div
                className="llm-table-scroll"
                role="region"
                aria-label="Scrollable verified API balances"
                tabIndex={0}
              >
                <table
                  className="ui-table"
                  aria-label="Latest verified API balances"
                >
                  <thead>
                    <tr>
                      <th scope="col">Provider and account</th>
                      <th scope="col" className="ui-num">
                        Verified balance
                      </th>
                      <th scope="col">Observed at</th>
                      <th scope="col">Included</th>
                      <th scope="col">Purchased</th>
                      <th scope="col">Auto-reload</th>
                      <th scope="col">Source</th>
                      <th scope="col" className="ui-num">
                        Matched estimate
                      </th>
                      <th scope="col" className="ui-num">
                        Verified minus estimate
                      </th>
                      <th scope="col">Expires</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.id}>
                        <th scope="row">
                          {providerTitle(row.provider)}{" "}
                          <span className="llm-muted">{row.account_id}</span>
                        </th>
                        <td className="ui-num">{formatUsd(row.balance_usd)}</td>
                        <td>{verifiedTime(row.observed_at)}</td>
                        <td>
                          {row.included_usd == null
                            ? "Unknown"
                            : formatUsd(row.included_usd)}
                        </td>
                        <td>
                          {row.purchased_usd == null
                            ? "Unknown"
                            : formatUsd(row.purchased_usd)}
                          {row.purchased_grants?.map((grant) => (
                            <div key={JSON.stringify(grant)}>
                              {formatUsd(grant.remaining_usd)} ·{" "}
                              {grant.granted_on ?? "Unknown"} –{" "}
                              {grant.expires_on ?? "Unknown"}
                            </div>
                          ))}
                        </td>
                        <td>
                          {row.auto_reload == null
                            ? "Unknown"
                            : row.auto_reload
                              ? "On"
                              : "Off"}
                        </td>
                        <td>{SNAPSHOT_SOURCES[row.source]}</td>
                        <td className="ui-num">
                          {row.estimate_usd === null
                            ? "Unavailable"
                            : formatUsd(row.estimate_usd)}
                        </td>
                        <td className="ui-num">
                          {row.difference_usd === null
                            ? "Unavailable"
                            : formatUsd(row.difference_usd)}
                        </td>
                        <td>
                          {row.expires_at == null
                            ? "Unavailable"
                            : verifiedTime(row.expires_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <RecordBalanceForm />
          </>
        )}
      </LoadingBlock>
    </Panel>
  );
}
