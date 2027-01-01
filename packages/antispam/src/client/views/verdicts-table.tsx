import { FlagIcon, ShieldCheckIcon, Undo2Icon } from "lucide-react";
import {
  Banner,
  Button,
  Chip,
  DataTable,
  State,
  formatPercent,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import {
  actionStatusSeverity,
  aliasClassSeverity,
  canActOnVerdict,
  errorMessage,
  formatActionStatusLabel,
  formatAliasClassLabel,
  formatVerdictLabel,
  verdictSeverity,
  type LabelVerdictValue,
  type VerdictItem,
} from "@shepherdjerred/antispam/client/format.ts";
import { VerdictDetails } from "./verdict-details.tsx";

type BuildColumnOptions = {
  readonly pendingVerdictId: string | null;
  readonly isMutating: boolean;
  readonly onUndo: (id: string) => void;
  readonly onRescue: (id: string) => void;
  readonly onFlagSpam: (id: string) => void;
  readonly onMarkNativeSpam: (id: string) => void;
};

function buildVerdictColumns(
  options: BuildColumnOptions,
): readonly DataTableColumn<VerdictItem>[] {
  return [
    {
      key: "sender",
      header: "Sender & alias",
      wrap: true,
      sortValue: (row) => row.fromAddress,
      render: (row) => (
        <div className="antispam-cell-stack">
          <span className="ui-strong ui-mono">{row.fromAddress}</span>
          {row.deliveredTo === null ? null : (
            <span className="ui-muted ui-mono">{row.deliveredTo}</span>
          )}
          <div>
            <Chip severity={aliasClassSeverity(row.aliasClass)}>
              {formatAliasClassLabel(row.aliasClass)}
            </Chip>
          </div>
        </div>
      ),
    },
    {
      key: "subject",
      header: "Subject & reason",
      fill: true,
      wrap: true,
      sortValue: (row) => row.subject,
      render: (row) => (
        <div className="antispam-cell-stack">
          <span className="ui-strong">{row.subject}</span>
          <span className="ui-muted antispam-reason">{row.reason}</span>
          {row.pitchIndicators.length === 0 ? null : (
            <div className="ui-chips">
              <Chip>
                {String(row.pitchIndicators.length)}{" "}
                {row.pitchIndicators.length === 1 ? "signal" : "signals"}
              </Chip>
            </div>
          )}
        </div>
      ),
    },
    {
      key: "verdict",
      header: "Verdict",
      sortValue: (row) => row.confidence,
      render: (row) => (
        <div className="ui-chips">
          <Chip severity={verdictSeverity(row.verdict)}>
            {formatVerdictLabel(row.verdict)}
          </Chip>
          <Chip label="Conf" value={formatPercent(row.confidence)} />
          <Chip>{row.tierUsed}</Chip>
        </div>
      ),
    },
    {
      key: "actionStatus",
      header: "Status",
      sortValue: (row) => row.actionStatus,
      render: (row) => (
        <Chip severity={actionStatusSeverity(row.actionStatus)}>
          {formatActionStatusLabel(row.actionStatus)}
        </Chip>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      render: (row) => {
        const isBusy =
          options.pendingVerdictId === row.id && options.isMutating;
        if (!canActOnVerdict(row.actionStatus)) {
          return (
            <div className="antispam-inline-row">
              <Button
                disabled={isBusy}
                onClick={() => {
                  options.onFlagSpam(row.id);
                }}
              >
                <FlagIcon aria-hidden="true" />
                Flag Spam
              </Button>
            </div>
          );
        }
        return (
          <div className="antispam-inline-row">
            {row.actionStatus === "shadow_would_move" ? (
              <Button
                variant="danger"
                disabled={isBusy}
                onClick={() => {
                  options.onMarkNativeSpam(row.id);
                }}
              >
                <FlagIcon aria-hidden="true" />
                Mark Spam
              </Button>
            ) : null}
            <Button
              disabled={isBusy}
              onClick={() => {
                options.onUndo(row.id);
              }}
            >
              <Undo2Icon aria-hidden="true" />
              Undo
            </Button>
            <Button
              variant="primary"
              disabled={isBusy}
              onClick={() => {
                options.onRescue(row.id);
              }}
            >
              <ShieldCheckIcon aria-hidden="true" />
              Rescue &amp; Allow Sender
            </Button>
          </div>
        );
      },
    },
  ];
}

export type VerdictsTableProps = {
  readonly rows: readonly VerdictItem[];
  readonly hasActiveFilters: boolean;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly error: unknown;
  readonly pendingVerdictId: string | null;
  readonly isMutating: boolean;
  readonly onUndo: (id: string) => void;
  readonly onRescue: (id: string) => void;
  readonly onFlagSpam: (id: string) => void;
  readonly onMarkNativeSpam: (id: string) => void;
  readonly onLabel: (input: {
    readonly id: string;
    readonly trueVerdict: LabelVerdictValue;
    readonly applyAction: "none" | "mark_native_spam" | "rescue_inbox";
  }) => void;
  readonly onNotice: (severity: "ok" | "error", text: string) => void;
};

export function VerdictsTable({
  rows,
  hasActiveFilters,
  isPending,
  isError,
  error,
  pendingVerdictId,
  isMutating,
  onUndo,
  onRescue,
  onFlagSpam,
  onMarkNativeSpam,
  onLabel,
  onNotice,
}: VerdictsTableProps): React.JSX.Element {
  if (isPending) {
    return <State kind="loading">Loading verdicts…</State>;
  }
  if (isError && rows.length === 0) {
    return (
      <State kind="error">Failed to load verdicts: {errorMessage(error)}</State>
    );
  }
  const columns = buildVerdictColumns({
    pendingVerdictId,
    isMutating,
    onUndo,
    onRescue,
    onFlagSpam,
    onMarkNativeSpam,
  });
  return (
    <>
      {isError ? (
        <Banner severity="warning" role="status">
          Failed to refresh verdicts: {errorMessage(error)}. Showing the last
          loaded results.
        </Banner>
      ) : null}
      <DataTable
        caption="Antispam verdicts"
        hideCaption
        rows={rows}
        rowKey={(row) => row.id}
        rowLabel={(row) => `${row.fromAddress} — ${row.subject}`}
        columns={columns}
        renderExpanded={(row) => (
          <VerdictDetails
            row={row}
            isBusy={pendingVerdictId === row.id && isMutating}
            onLabel={onLabel}
            onNotice={onNotice}
          />
        )}
        emptyMessage={
          hasActiveFilters
            ? "No verdicts match the current filters."
            : "No verdicts recorded yet."
        }
      />
    </>
  );
}
