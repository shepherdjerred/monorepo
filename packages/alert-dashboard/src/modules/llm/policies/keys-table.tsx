/** Every virtual key, with what it has used of each budget and rate limit. */
import {
  Chip,
  DataTable,
  RelativeTime,
  State,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";

import { clockTime } from "#client/time.ts";
import { formatInt } from "#modules/llm/presentation.ts";
import type { BudgetPolicy, VirtualKeyRecord } from "#modules/llm/schema.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";
import { formatTokens, UNKNOWN } from "#modules/llm/workbench/format.ts";
import { LimitBar } from "#modules/llm/workbench/micro-bars.tsx";

import { budgetStanding, byPeriod, PERIOD_LABELS } from "./budget-standing.ts";

function KeyBudgets({
  budgets,
}: {
  /** Undefined while the budgets are unknown. */
  readonly budgets: readonly BudgetPolicy[] | undefined;
}): React.JSX.Element {
  if (budgets === undefined) return <>{UNKNOWN}</>;
  if (budgets.length === 0) return <Chip severity="warning">No budget</Chip>;
  return (
    <div className="llm-budgets">
      {budgets.toSorted(byPeriod).map((budget) => {
        const { used, severity, word, text } = budgetStanding(budget);
        return (
          <LimitBar
            key={budget.id}
            value={used}
            max={budget.hard_limit_usd}
            severity={severity}
            figure={text}
            aside={
              word === null
                ? PERIOD_LABELS[budget.period]
                : `${PERIOD_LABELS[budget.period]}, ${word}`
            }
          />
        );
      })}
    </div>
  );
}

function rateSeverity(used: number | undefined, limit: number | null) {
  if (used === undefined || limit === null || limit === 0) return "ok";
  return used >= limit ? "error" : used >= limit * 0.8 ? "warning" : "ok";
}

function RateBar({
  used,
  limit,
  unit,
  format,
}: {
  readonly used: number | undefined;
  readonly limit: number | null;
  readonly unit: string;
  readonly format: (value: number) => string;
}): React.JSX.Element {
  return (
    <LimitBar
      value={used ?? null}
      max={limit}
      severity={rateSeverity(used, limit)}
      figure={`${used === undefined ? "?" : format(used)} / ${limit === null ? "no limit" : format(limit)}`}
      aside={unit}
    />
  );
}

export function keyState(key: VirtualKeyRecord): {
  readonly label: string;
  readonly severity: "ok" | "unknown";
} {
  if (key.revoked_at !== null) return { label: "Revoked", severity: "unknown" };
  return key.enabled
    ? { label: "Enabled", severity: "ok" }
    : { label: "Disabled", severity: "unknown" };
}

function columns(
  budgetsOf: (id: string) => readonly BudgetPolicy[] | undefined,
  onOpen: (id: string) => void,
  readAt: number,
): readonly DataTableColumn<VirtualKeyRecord>[] {
  return [
    {
      key: "name",
      header: "Key",
      isRowHeader: true,
      sortValue: (key) => key.name,
      render: (key) => (
        <span className="llm-entity" data-name="key">
          <button
            type="button"
            className="llm-row-btn ui-row-link"
            onClick={() => {
              onOpen(key.id);
            }}
          >
            {key.name}
          </button>
          <small>{`${key.key_prefix} · ${key.workload}`}</small>
        </span>
      ),
    },
    {
      key: "budget",
      header: "Budget",
      sortValue: (key) =>
        Math.max(
          -1,
          ...(budgetsOf(key.id) ?? []).map(
            (budget) =>
              (budgetStanding(budget).used ?? -1) /
              Math.max(budget.hard_limit_usd, 0.01),
          ),
        ),
      exportValue: (key) =>
        (budgetsOf(key.id) ?? [])
          .toSorted(byPeriod)
          .map((budget) => `${budget.period} ${budgetStanding(budget).text}`)
          .join("; "),
      render: (key) => <KeyBudgets budgets={budgetsOf(key.id)} />,
    },
    {
      key: "rate",
      // Nothing reloads this on a timer, so it says which minute it covers.
      header: `Rate, minute to ${clockTime(readAt)}`,
      sortValue: (key) => key.current_rpm,
      exportValue: (key) => key.current_rpm,
      render: (key) => (
        <div className="llm-budgets">
          <RateBar
            used={key.current_rpm}
            limit={key.rpm_limit}
            unit="requests"
            format={formatInt}
          />
          <RateBar
            used={key.current_tpm}
            limit={key.tpm_limit}
            unit="tokens"
            format={formatTokens}
          />
        </div>
      ),
    },
    {
      key: "spend",
      header: "Spend, month",
      align: "right",
      sortValue: (key) => key.spend_mtd_usd,
      render: (key) => (
        <span className="llm-two-lines" data-end="">
          {key.spend_mtd_usd === undefined
            ? UNKNOWN
            : formatRecordedUsd(key.spend_mtd_usd)}
          <small>
            {key.spend_24h_usd === undefined
              ? "24h unknown"
              : `${formatRecordedUsd(key.spend_24h_usd)} in 24h`}
          </small>
        </span>
      ),
    },
    {
      key: "state",
      header: "State",
      sortValue: (key) => keyState(key).label,
      render: (key) => {
        const { label, severity } = keyState(key);
        return (
          <span className="llm-two-lines">
            <Chip severity={severity}>{label}</Chip>
            <small>
              {key.last_used_at === undefined ? (
                "use unknown"
              ) : key.last_used_at === null ? (
                "never used"
              ) : (
                <>
                  {"used "}
                  <RelativeTime value={key.last_used_at} />
                </>
              )}
            </small>
          </span>
        );
      },
    },
  ];
}

export function KeysTable({
  keys,
  budgets,
  selectedId,
  readAt,
  onOpen,
}: {
  readonly keys: readonly VirtualKeyRecord[];
  /** When the gateway answered, in epoch milliseconds. */
  readonly readAt: number;
  readonly budgets: readonly BudgetPolicy[] | undefined;
  readonly selectedId: string | null;
  readonly onOpen: (id: string) => void;
}): React.JSX.Element {
  if (keys.length === 0) {
    return <State kind="empty">No virtual keys yet.</State>;
  }
  const byKey =
    budgets === undefined
      ? undefined
      : Map.groupBy(budgets, (budget) => budget.virtual_key_id);
  const budgetsOf = (id: string) =>
    byKey === undefined ? undefined : (byKey.get(id) ?? []);
  return (
    <DataTable
      caption="Virtual keys"
      hideCaption
      stack
      rows={keys}
      rowKey={(key) => key.id}
      columns={columns(budgetsOf, onOpen, readAt)}
      defaultSort={{ key: "name", direction: "ascending" }}
      searchText={(key) =>
        [
          key.name,
          key.workload,
          key.owner,
          key.key_prefix,
          ...(key.tags ?? []),
        ].join(" ")
      }
      searchPlaceholder="Search keys (/)"
      keyboardNavigation
      onCurrentRowChange={onOpen}
      exportFilename="llm-virtual-keys"
      {...(selectedId === null ? {} : { currentRowKey: selectedId })}
    />
  );
}
