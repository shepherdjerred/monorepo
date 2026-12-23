import { Chip, type DataTableColumn } from "@shepherdjerred/console-ui";
import { Temporal } from "@js-temporal/polyfill";
import {
  isAlertingException,
  type DefaultOffExceptionStatus,
} from "@shepherdjerred/feature-flags/exception-status.ts";
import type { FlagsFlagSummary } from "@shepherdjerred/ops-model/facets.ts";
import { txtCol } from "./product-view-helpers.tsx";

function isReviewOverdue(reviewBy: string): boolean {
  try {
    return (
      Temporal.PlainDate.compare(
        Temporal.PlainDate.from(reviewBy),
        Temporal.Now.plainDateISO(),
      ) < 0
    );
  } catch {
    return false;
  }
}

function enabledPill(enabled: boolean): React.JSX.Element {
  return (
    <Chip {...(enabled ? { severity: "ok" as const } : {})}>
      {enabled ? "✓ Enabled" : "— Off"}
    </Chip>
  );
}

const EXCEPTION_STATUS_LABEL: Readonly<
  Record<DefaultOffExceptionStatus, string>
> = {
  implementing: "Implementing",
  product_review: "Product review",
  rollout_gated: "Rollout gated",
  beta_only: "Beta only",
  parked: "Parked",
  entitlement: "Entitlement",
  no_deployed_consumer: "No consumer",
};

function exceptionStatusSeverity(
  status: DefaultOffExceptionStatus,
): "info" | "warning" | undefined {
  switch (status) {
    case "product_review":
      return "info";
    case "implementing":
    case "rollout_gated":
      return "warning";
    case "beta_only":
    case "parked":
    case "entitlement":
    case "no_deployed_consumer":
      return undefined;
  }
}

function exceptionStatusChip(
  status: DefaultOffExceptionStatus,
): React.JSX.Element {
  const severity = exceptionStatusSeverity(status);
  return (
    <Chip {...(severity === undefined ? {} : { severity })}>
      {EXCEPTION_STATUS_LABEL[status]}
    </Chip>
  );
}

function exceptionReviewChip(flag: FlagsFlagSummary): React.JSX.Element | null {
  if (flag.reviewBy === undefined) return null;
  const alerting = isAlertingException({
    status: flag.exceptionStatus ?? "implementing",
    reviewBy: flag.reviewBy,
  });
  if (alerting && isReviewOverdue(flag.reviewBy)) {
    return <Chip severity="error">{`✕ Overdue (${flag.reviewBy})`}</Chip>;
  }
  if (alerting) {
    return <Chip severity="warning">{`! Review by ${flag.reviewBy}`}</Chip>;
  }
  return <Chip>{`Review by ${flag.reviewBy}`}</Chip>;
}

function renderFlagExceptionCell(flag: FlagsFlagSummary): React.JSX.Element {
  const hasAny =
    flag.exceptionStatus !== undefined ||
    flag.defaultOffReason !== undefined ||
    flag.reviewBy !== undefined ||
    flag.whereToTest !== undefined;
  if (!hasAny) {
    return <span className="muted">—</span>;
  }
  const hasPills =
    flag.exceptionStatus !== undefined || flag.reviewBy !== undefined;
  return (
    <div className="product-cell-stack">
      {hasPills ? (
        <div className="product-inline-pills">
          {flag.exceptionStatus === undefined
            ? null
            : exceptionStatusChip(flag.exceptionStatus)}
          {exceptionReviewChip(flag)}
        </div>
      ) : null}
      {flag.defaultOffReason === undefined ? null : (
        <span className="product-cell-primary">{flag.defaultOffReason}</span>
      )}
      {flag.whereToTest === undefined ? null : (
        <span className="product-cell-secondary">Test: {flag.whereToTest}</span>
      )}
    </div>
  );
}

export const FLAGS_INVENTORY_COLUMNS: readonly DataTableColumn<FlagsFlagSummary>[] =
  [
    txtCol(
      "key",
      "Flag key",
      (f) => <span className="mono">{f.key}</span>,
      (f) => f.key,
    ),
    txtCol(
      "namespace",
      "Namespace",
      (f) => <span className="mono">{f.namespace}</span>,
      (f) => f.namespace,
    ),
    txtCol(
      "prod",
      "Prod",
      (f) => enabledPill(f.prodEnabled),
      (f) => (f.prodEnabled ? 1 : 0),
    ),
    txtCol(
      "beta",
      "Beta",
      (f) => enabledPill(f.betaEnabled),
      (f) => (f.betaEnabled ? 1 : 0),
    ),
    txtCol(
      "exception",
      "Default-off exception & review",
      renderFlagExceptionCell,
      (f) => f.reviewBy ?? f.exceptionStatus ?? f.defaultOffReason ?? null,
    ),
  ];

export function matchesFlagState(
  flag: FlagsFlagSummary,
  stateFilter: string,
): boolean {
  switch (stateFilter) {
    case "prod-on":
      return flag.prodEnabled;
    case "beta-only":
      return !flag.prodEnabled && flag.betaEnabled;
    case "default-off":
      return (
        !flag.prodEnabled ||
        flag.defaultOffReason !== undefined ||
        flag.exceptionStatus !== undefined
      );
    case "product_review":
    case "implementing":
    case "rollout_gated":
    case "beta_only":
    case "parked":
    case "entitlement":
      return flag.exceptionStatus === stateFilter;
    default:
      return true;
  }
}
