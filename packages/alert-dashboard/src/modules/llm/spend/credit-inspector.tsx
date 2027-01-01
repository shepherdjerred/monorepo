/** One provider's position, plan and credit grants, with their editors. */
import { Button, DescriptionList, State } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { formatUsd, providerTitle } from "#modules/llm/presentation.ts";
import { financeSummaryQuery } from "#modules/llm/reports/api.ts";
import type { Plan, ProviderPosition } from "#modules/llm/reports/schema.ts";
import { ProviderSchema } from "#modules/llm/schema.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";
import { ConfirmButton } from "#modules/llm/workbench/confirm-button.tsx";
import { ContextInspector } from "#modules/llm/workbench/context-inspector.tsx";
import { formatTokens } from "#modules/llm/workbench/format.ts";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import type { Range } from "#modules/llm/workbench/search.ts";

import { useDeleteGrant } from "./api.ts";
import { GrantEditor } from "./grant-editor.tsx";
import { PlanEditor } from "./plan-editor.tsx";
import { formatDifference } from "./reconciliation.tsx";

type Credit = ProviderPosition["credits"][number];

const GRANT_LABELS: Readonly<Record<Credit["grant_type"], string>> = {
  monthly_subscription: "Monthly plan credit",
  prepaid: "Prepaid",
  promo: "Promotional",
};

function planFacts(plan: Plan) {
  const rollover = plan.credit_rollover
    ? plan.credit_ttl_months === null
      ? "rolls over, never expires"
      : `rolls over for ${String(plan.credit_ttl_months)} months`
    : "ends with the month";
  return [
    { label: "Name", value: plan.plan_name },
    { label: "Fee", value: `${formatUsd(plan.monthly_fee_usd)} a month` },
    {
      label: "API credit",
      value:
        plan.included_api_credit_usd === 0
          ? "None"
          : `${formatUsd(plan.included_api_credit_usd)} a month, ${rollover}`,
    },
    { label: "Renews on day", value: String(plan.billing_cycle_day) },
    {
      label: "Free tokens a day",
      value:
        plan.complimentary_flagship_daily_tokens +
          plan.complimentary_mini_daily_tokens ===
        0
          ? "None"
          : `${formatTokens(plan.complimentary_flagship_daily_tokens)} flagship, ${formatTokens(plan.complimentary_mini_daily_tokens)} mini`,
    },
  ];
}

function CreditRow({ credit }: { readonly credit: Credit }): React.JSX.Element {
  const remove = useDeleteGrant();
  const label = GRANT_LABELS[credit.grant_type];
  return (
    <li>
      <div>
        <strong>{label}</strong>
        <span>
          {`${formatUsd(credit.remaining_usd)} left of ${formatUsd(credit.amount_usd)}`}
        </span>
        <small>
          {`Added ${credit.granted_at.slice(0, 10)}, `}
          {credit.expires_at === null
            ? "never expires"
            : `expires ${credit.expires_at.slice(0, 10)} UTC`}
          {credit.note === "" ? "" : ` · ${credit.note}`}
        </small>
      </div>
      {credit.grant_type === "monthly_subscription" ? null : (
        <ConfirmButton
          label="Delete"
          title={`Delete this ${formatUsd(credit.amount_usd)} credit?`}
          description={`${label} credit added ${credit.granted_at.slice(0, 10)}. Every report recalculates as if it never existed, so estimates may change.`}
          confirm="Delete credit"
          onConfirm={() => remove.mutateAsync(credit.id)}
        />
      )}
    </li>
  );
}

function Ledger({
  position,
}: {
  readonly position: ProviderPosition;
}): React.JSX.Element {
  const [editing, setEditing] = useState<"plan" | "grant" | null>(null);
  const { plan, credits } = position;
  // Retired providers keep their history but cannot take new credit.
  const provider = ProviderSchema.safeParse(position.provider);
  const done = () => {
    setEditing(null);
  };
  const toggle = (editor: "plan" | "grant", label: string) => (
    <Button
      aria-expanded={editing === editor}
      onClick={() => {
        setEditing(editing === editor ? null : editor);
      }}
    >
      {editing === editor ? "Cancel" : label}
    </Button>
  );
  return (
    <div className="llm-detail-stack">
      <DescriptionList
        label="Position"
        items={[
          {
            label: "Gateway recorded",
            value: formatRecordedUsd(position.gateway_api_usd),
          },
          {
            label: "Provider billed",
            value:
              position.provider_billed_usd === null
                ? "No complete bill"
                : formatRecordedUsd(position.provider_billed_usd),
          },
          {
            label: "Outside the gateway",
            value: formatDifference(position.reconciliation_delta_usd),
          },
          {
            label: "Included credits used",
            value: formatRecordedUsd(position.included_credit_applied_usd),
          },
          {
            label: "Estimated purchased reserve use",
            value:
              position.purchased_credit_applied_usd === undefined
                ? "Unknown"
                : formatRecordedUsd(position.purchased_credit_applied_usd),
          },
          {
            label: "Est. uncovered",
            value: formatRecordedUsd(position.net_cash_api_usd),
          },
          {
            label: "Plan use at API prices",
            value: `${formatRecordedUsd(position.subscription_api_equiv_usd)} for ${formatRecordedUsd(position.subscription_fee_usd)} in fees`,
          },
        ]}
      />
      <section className="llm-ledger" aria-label="Plan">
        <header>
          <h3>Plan</h3>
          {plan === null ? null : toggle("plan", "Edit plan")}
        </header>
        {plan === null ? (
          <State kind="empty">The gateway has no plan for this provider.</State>
        ) : editing === "plan" ? (
          <PlanEditor plan={plan} onDone={done} />
        ) : (
          <DescriptionList label="Plan" items={planFacts(plan)} />
        )}
      </section>
      <section className="llm-ledger" aria-label="Credits">
        <header>
          <h3>Credits</h3>
          {provider.success ? toggle("grant", "Add credit") : null}
        </header>
        {editing === "grant" && provider.success ? (
          <GrantEditor provider={provider.data} onDone={done} />
        ) : null}
        {credits.length === 0 ? (
          <State kind="empty">No credit in these days.</State>
        ) : (
          <ul>
            {credits.map((credit) => (
              <CreditRow key={credit.id} credit={credit} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function CreditInspector({
  provider,
  range,
  onClose,
}: {
  readonly provider: string;
  readonly range: Range;
  readonly onClose: () => void;
}): React.JSX.Element {
  const finance = useQuery(financeSummaryQuery(range));
  return (
    <ContextInspector
      kind="Credit"
      title={providerTitle(provider)}
      onClose={onClose}
    >
      <ReportBlock query={finance} label="Credit ledger">
        {({ providers }) => {
          const position = providers.find((row) => row.provider === provider);
          return position === undefined ? (
            <State kind="empty">
              No plan, credit or API use for this provider in these days.
            </State>
          ) : (
            <Ledger position={position} />
          );
        }}
      </ReportBlock>
    </ContextInspector>
  );
}
